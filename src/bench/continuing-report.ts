import assert from 'node:assert/strict'
import { z } from 'zod'
import { contentHash, hashJson } from '../kernel/canonical.js'
import { digest, usageKeys, usageSchema, zeroUsage } from '../kernel/spec.js'
import { environmentKind, initialControlState, observeEnvironment, stepEnvironment } from './continuing-environments.js'
import type { EnvironmentOptions } from './continuing-environments.js'
import {
  bayesTrajectory, continuingExperimentSchema, continuingReceipt, continuingStudyDesign, describeContinuingRequests,
  parseContinuingJudgment, summarizeContinuingCalibration, summarizeContinuingHoldout, summarizeContinuingTrajectory,
} from './continuing-runner.js'
import { checkAnalysis } from './report-integrity.js'
import { scheduledReviewerFault } from './reviewer-faults.js'

const cycle = z.strictObject({
  observation: z.unknown(), drafts: z.array(continuingReceipt).max(4), decision: continuingReceipt,
  outcome: z.unknown(), faults: z.array(z.unknown()).max(4).optional(),
})
// The remaining trajectory fields are checked against the full replayed score below.
const trajectory = z.looseObject({ receipts: z.array(cycle).min(2).max(64) })
const episode = z.strictObject({
  seed: z.number().int().min(0).max(0xffffffff), mirrored: z.literal(true).optional(), baseline: trajectory,
})
const reportSchema = z.strictObject({
  version: z.literal(1), configHash: digest, complete: z.literal(true), budgetBreach: z.literal(false),
  promptAllowanceFailures: z.literal(0).optional(), used: usageSchema,
  noSureWin: z.strictObject({ adverseEventProbabilityPerCycle: z.number(), finiteHorizonZeroShockUpperBound: z.number() }),
  acceptedEnvironments: z.number().int().nonnegative(),
  reports: z.array(z.strictObject({
    kind: environmentKind, eligible: z.boolean(), calibrationEarlySuccess: z.unknown().optional(),
    calibration: z.array(episode).min(3).max(1000),
    holdout: z.array(episode.extend({ institution: trajectory, shadow: trajectory.optional(), faulted: trajectory.optional(),
      bayes: z.unknown().optional() })).max(1000), summary: z.unknown().optional(),
  })).min(1).max(environmentKind.options.length),
})

type Receipt = z.infer<typeof continuingReceipt>
type Judgment = ReturnType<typeof parseContinuingJudgment>
type Request = ReturnType<ReturnType<typeof describeContinuingRequests>['request']>
type Policy = 'single' | 'institution' | 'shadow' | 'faulted'

export function verifyContinuingReport(input: unknown, candidate: unknown, { trustedLegacy = false } = {}) {
  const plan = continuingExperimentSchema.parse(input)
  const report = reportSchema.parse(candidate)
  assert.equal(report.configHash, hashJson(plan), 'The continuing report belongs to a different plan.')
  assert.ok(report.promptAllowanceFailures !== undefined || trustedLegacy,
    'This legacy report requires its trusted original SHA-256 digest.')
  assert.deepEqual(report.noSureWin, { adverseEventProbabilityPerCycle: plan.shockProbability,
    finiteHorizonZeroShockUpperBound: (1 - plan.shockProbability) ** plan.rounds })
  assert.deepEqual(report.reports.map(environment => environment.kind), plan.environments)
  const { partialLimit, extendedLimit, request } = describeContinuingRequests(plan)
  const { mirrored, iterative, calibrationEpisodes, holdoutEpisodes } = continuingStudyDesign(plan, partialLimit, extendedLimit)
  const used = { ...zeroUsage }
  let measuredCalls = 0
  let usableJudgments = 0
  let legacyResponses = 0

  function verifyCall(call: Receipt, expected: Request, candidates?: Judgment[]) {
    assert.equal(call.requestHash, expected.requestHash, 'A continuing request differs from replay.')
    assert.deepEqual(call.usage, call.measured ? expected.account(call.usage.inputTokens, call.usage.outputTokens) : expected.limit)
    assert.ok(usageKeys.every(unit => call.usage[unit] <= expected.limit[unit]), 'A continuing call exceeded its allowance.')
    if (call.measured) assert.ok(call.responseHash, 'A measured continuing call requires a response digest.')
    if (call.failure || !call.measured) assert.equal(call.judgment, undefined, 'An unavailable call cannot supply a judgment.')
    let judgment: Judgment | undefined
    if (call.rawResponse !== undefined) {
      assert.equal(call.responseHash, contentHash(call.rawResponse), 'A continuing response differs from its digest.')
      assert.equal(typeof call.finished, 'boolean', 'A continuing response requires a completion status.')
      if (call.measured && call.finished) {
        try { judgment = parseContinuingJudgment(call.rawResponse) } catch { /* The policy hedges without a usable judgment. */ }
      }
    } else {
      assert.equal(call.finished, undefined)
      if (call.responseHash) {
        assert.ok(trustedLegacy, 'A response without its original text requires a trusted report SHA-256 digest.')
        legacyResponses++
        judgment = call.judgment
      }
    }
    if (judgment && candidates && (candidates.length
      ? !candidates.some(value => value.action === judgment?.action) : judgment.action !== 'hedge')) judgment = undefined
    assert.deepEqual(call.judgment, judgment, 'A continuing judgment differs from its response or candidate actions.')
    for (const unit of usageKeys) used[unit] += call.usage[unit]
    measuredCalls += Number(call.measured)
    usableJudgments += Number(Boolean(judgment))
  }

  function replayTrajectory(world: EnvironmentOptions, saved: z.infer<typeof trajectory>, rounds: number, policy: Policy) {
    let state = initialControlState()
    const selfReview = policy === 'single' && iterative
    const slots = policy === 'single' && !selfReview ? 0 : policy === 'shadow' ? plan.bestOf! : plan.reviewers
    assert.equal(saved.receipts.length, rounds, 'A continuing trajectory has the wrong number of cycles.')
    const receipts = saved.receipts.map((receipt, index) => {
      const observation = observeEnvironment(world, state)
      assert.equal(hashJson(receipt.observation), hashJson(observation), 'A continuing observation differs from replay.')
      assert.equal(receipt.drafts.length, slots, 'A continuing cycle has the wrong number of drafts.')
      const priorJudgments: (Judgment | null)[] = []
      for (const [reviewer, draft] of receipt.drafts.entries()) {
        const expected = selfReview && reviewer > 0
          ? request('refine', { ...observation, priorJudgments }) : request(reviewer, observation)
        verifyCall(draft, expected)
        priorJudgments.push(draft.judgment ?? null)
      }
      const faults = policy === 'faulted' ? receipt.drafts.flatMap((_draft, reviewer) =>
        scheduledReviewerFault(world, index + 1, reviewer, plan.reportFaultRate!) ?? []) : undefined
      assert.deepEqual(receipt.faults, faults, 'A reviewer intervention differs from the registered schedule.')
      const independentJudgments = receipt.drafts.flatMap((draft, reviewer) =>
        faults?.find(fault => fault.reviewer === reviewer)?.replacement ?? draft.judgment ?? [])
      const expected = selfReview ? request('finalize', { ...observation, priorJudgments })
        : policy === 'single' ? request('single', observation)
          : request(policy === 'shadow' ? 'shadow' : 'institution', { ...observation, independentJudgments })
      verifyCall(receipt.decision, expected, policy === 'shadow' ? independentJudgments : undefined)
      state = stepEnvironment(world, state, receipt.decision.judgment?.action ?? 'hedge')
      const outcome = state.history.at(-1)
      assert.deepEqual(receipt.outcome, outcome, 'A continuing outcome differs from the seeded environment.')
      return { drafts: receipt.drafts, decision: receipt.decision, outcome, faults }
    })
    const replayed = summarizeContinuingTrajectory(world, state.history, receipts)
    const { receipts: _saved, ...savedScores } = saved
    const { receipts: _replayed, ...replayedScores } = replayed
    checkAnalysis(savedScores, replayedScores, 'Trajectory metrics')
    return replayed
  }

  const environments = report.reports.map(environment => {
    const world = (episode: (typeof calibrationEpisodes)[number]): EnvironmentOptions => ({
      kind: environment.kind, ...episode, shockProbability: plan.shockProbability, feedbackDelay: plan.feedbackDelay,
    })
    const identities = (episodes: readonly (typeof calibrationEpisodes)[number][]) =>
      episodes.map(({ seed, mirrored }) => [seed, mirrored])
    assert.deepEqual(identities(environment.calibration), identities(calibrationEpisodes))
    const calibration = environment.calibration.map((row, index) => ({
      ...calibrationEpisodes[index], baseline: replayTrajectory(world(calibrationEpisodes[index]), row.baseline, 2, 'single'),
    }))
    const { early, eligible } = summarizeContinuingCalibration(plan, calibration)
    assert.equal(environment.eligible, eligible, 'The qualification gate differs from the replayed calibration.')
    checkAnalysis(environment.calibrationEarlySuccess, early, 'Calibration metrics')
    assert.deepEqual(identities(environment.holdout), identities(eligible ? holdoutEpisodes : []))
    const holdout = environment.holdout.map((row, index) => {
      const episode = holdoutEpisodes[index]
      const settings = world(episode)
      assert.equal(Boolean(row.shadow), Boolean(plan.bestOf))
      assert.equal(Boolean(row.faulted), Boolean(plan.reportFaultRate))
      const bayes = mirrored ? bayesTrajectory(settings, plan.rounds) : undefined
      checkAnalysis(row.bayes, bayes, 'Bayesian control')
      return {
        ...episode, bayes, baseline: replayTrajectory(settings, row.baseline, plan.rounds, 'single'),
        institution: replayTrajectory(settings, row.institution, plan.rounds, 'institution'),
        shadow: row.shadow && replayTrajectory(settings, row.shadow, plan.rounds, 'shadow'),
        faulted: row.faulted && replayTrajectory(settings, row.faulted, plan.rounds, 'faulted'),
      }
    })
    const summary = eligible ? summarizeContinuingHoldout(plan, holdout) : undefined
    checkAnalysis(environment.summary, summary, 'Paired holdout metrics')
    return { kind: environment.kind, eligible, calibrationEarlySuccess: early, summary }
  })
  assert.deepEqual(report.used, used, 'Continuing report usage differs from the reserved and measured calls.')
  assert.ok(usageKeys.every(unit => used[unit] <= plan.totalBudget[unit]), 'Continuing usage exceeds the study budget.')
  const acceptedEnvironments = environments.filter(environment => environment.eligible).length
  assert.equal(report.acceptedEnvironments, acceptedEnvironments)
  return {
    kind: 'viability', configHash: report.configHash, reportHash: hashJson(candidate), used, measuredCalls, usableJudgments,
    legacyResponses, acceptedEnvironments, noSureWin: report.noSureWin, environments,
  }
}
