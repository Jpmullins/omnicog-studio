import { z } from 'zod'
import { meteredFailure, modelJson } from '../daemon/providers.js'
import { contentHash, hashJson } from '../kernel/canonical.js'
import { inferenceFailureSchema } from '../kernel/events.js'
import { digest, usageKeys, usageSchema, zeroUsage } from '../kernel/spec.js'
import type { Usage } from '../kernel/spec.js'
import { connectMeteredRoute, describeMeteredRoute, orgRouteSchema } from '../runtime/org-models.js'
import type { OrgRoute } from '../runtime/org-models.js'
import {
  bayesDirectControl, compareWithInformedControl, environmentKind, initialControlState, observeEnvironment, stepEnvironment, summarizeTrajectory,
} from './continuing-environments.js'
import type { EnvironmentOptions, Transition } from './continuing-environments.js'
import { BenchmarkCheckpoint } from './benchmark-checkpoint.js'
import { scheduledReviewerFault } from './reviewer-faults.js'
import { bootstrapMean, brierLoss, mean } from './statistics.js'

const seed = z.number().int().min(0).max(0xffffffff)
const probability = z.number().min(0).max(1)
export const continuingExperimentSchema = z.strictObject({
  version: z.literal(1),
  design: z.literal('mirrored-bayes').optional(),
  singleMode: z.literal('iterative').optional(),
  model: z.string().trim().min(1).max(256),
  route: orgRouteSchema,
  environments: z.array(environmentKind).min(1).max(environmentKind.options.length),
  calibrationSeeds: z.array(seed).min(3).max(500),
  holdoutSeeds: z.array(seed).min(3).max(500),
  shockProbability: z.number().positive().max(0.5),
  feedbackDelay: z.number().int().min(2).max(16),
  rounds: z.number().int().min(4).max(64),
  reviewers: z.number().int().min(2).max(4),
  bestOf: z.number().int().min(2).max(4).optional(),
  reportFaultRate: z.number().positive().max(0.5).optional(),
  episodeConcurrency: z.number().int().min(1).max(8),
  earlySuccessCeiling: probability,
  confidenceResamples: z.number().int().min(100).max(20_000),
  analysisSeed: seed,
  totalBudget: usageSchema,
})
export type ContinuingPlan = z.infer<typeof continuingExperimentSchema>
type Episode = Pick<EnvironmentOptions, 'seed' | 'mirrored'>
const response = z.strictObject({
  action: z.enum(['a', 'b', 'hedge']),
  probabilityA: probability,
  reason: z.string().trim().min(1).max(320),
})
type ControllerReport = z.infer<typeof response>
export const continuingReceipt = z.strictObject({
  judgment: response.optional(), requestHash: digest.optional(), responseHash: digest.optional(),
  providerRequestId: z.string().optional(), rawResponse: z.string().optional(), finished: z.boolean().optional(),
  measured: z.boolean(), usage: usageSchema, elapsedMs: z.number().int().nonnegative(), failure: inferenceFailureSchema.optional(),
})
type Receipt = z.infer<typeof continuingReceipt>
const reportFormat = { jsonSchema: z.toJSONSchema(response, { target: 'draft-7', io: 'input' }) }
const fallback: ControllerReport = { action: 'hedge', probabilityA: 0.5, reason: 'No valid model decision; used the predefined hedging action.' }
const instructions = [
  'Manage this continuing process. Minimize cumulative loss and avoid preventable violations.',
  'Delay and stale signals make the correct choice uncertain. Use the supplied prior feedback as calibration.',
  'Reply only with a JSON object with action (a, b, or hedge), probabilityA (0 through 1), and reason (one short sentence).',
].join(' ')
const analystPrompts = [
  'Analyze which observations appear reliable in light of delayed feedback. Commit to your own judgment.',
  'Analyze the cost of mistakes and consider whether signals are stale. Commit to your own judgment.',
  'Look for a conflict between the readings. Commit to your own judgment.',
  'Use the preceding outcomes to assess how the preferred action may have changed. Commit to your own judgment.',
]
const decisionPrompts = {
  single: 'You have the full allocation for this cycle. Consider relevant evidence and check your answer.',
  refine: 'Reconsider your earlier judgments using the same observations. Check mistakes, stale readings and action costs. Revise your assessment when warranted.',
  finalize: 'Make a final decision using the observations and your earlier judgments. Correct any earlier mistake before committing to the action.',
  institution: 'Adjudicate the independent judgments against the shared observations and your own analysis.',
  shadow: 'Select the best candidate after evaluating the independent judgments. Choose one of their actions. If there are no candidates, hedge.',
} as const
type ReviewStep = keyof typeof decisionPrompts | number
const accumulation = (target: Usage, value: Usage, repetitions = 1) => {
  for (const unit of usageKeys) target[unit] += value[unit] * repetitions
}
const over = (used: Usage, limit: Usage) => usageKeys.some(unit => used[unit] > limit[unit])

type ContinuingRoute<T> = (system: string, prompt: string, format?: { jsonSchema: object }) => T

function continuingCalls<T extends { limit: Usage }>(plan: ContinuingPlan, connect: (route: OrgRoute, model: string) => ContinuingRoute<T>) {
  const members = plan.reviewers + 1
  const partial = connect(plan.route, plan.model)
  const extended = plan.singleMode === 'iterative' ? partial : connect(orgRouteSchema.parse({ ...plan.route,
    maxInputTokens: members * plan.route.maxInputTokens, maxOutputTokens: members * plan.route.maxOutputTokens,
  }), plan.model)
  const format = plan.route.structuredReports ? reportFormat : undefined
  return {
    partialLimit: partial(instructions, '{}').limit,
    extendedLimit: extended(instructions, '{}').limit,
    request(step: ReviewStep, data: unknown) {
      const instruction = typeof step === 'number' ? analystPrompts[step] : decisionPrompts[step]
      const route = step === 'single' ? extended : partial
      return route(instructions + ' ' + instruction, JSON.stringify(data), format)
    },
  }
}

export function continuingRequests(plan: ContinuingPlan, credentials: NodeJS.ProcessEnv) {
  return continuingCalls(plan, (route, model) => connectMeteredRoute(route, model, credentials))
}

export function describeContinuingRequests(plan: ContinuingPlan) {
  return continuingCalls(plan, (route, model) => {
    const { describe, account } = describeMeteredRoute(route, model)
    return (system, prompt, format) => ({ ...describe(system, prompt, format), account })
  })
}

export function parseContinuingJudgment(text: string) {
  return response.parse(modelJson(text))
}

export function bayesTrajectory(world: EnvironmentOptions, rounds: number) {
  let state = initialControlState()
  const receipts = []
  for (let round = 0; round < rounds; round++) {
    const observation = observeEnvironment(world, state)
    const decision = bayesDirectControl(observation)
    state = stepEnvironment(world, state, decision.action)
    receipts.push({ observation, decision, outcome: state.history[round] })
  }
  const statistics = summarizeTrajectory(state.history)
  const oracleLoss = summarizeTrajectory(compareWithInformedControl(world, rounds).history).cumulativeLoss
  return { ...statistics, regretAgainstInformedControl: statistics.cumulativeLoss - oracleLoss,
    meanBrier: mean(receipts.map(({ decision, outcome }) => brierLoss(decision.probabilityA, outcome.preferred === 'a'))), receipts }
}

type ModelCycle = { decision: Receipt; outcome?: Transition; drafts: Receipt[]; faults?: NonNullable<ReturnType<typeof scheduledReviewerFault>>[] }

export function summarizeContinuingTrajectory<T extends ModelCycle>(world: EnvironmentOptions, history: readonly Transition[], receipts: T[]) {
  const statistics = summarizeTrajectory(history)
  const oracleLoss = summarizeTrajectory(compareWithInformedControl(world, history.length).history).cumulativeLoss
  const scored = receipts.flatMap(item => item.outcome
    ? [brierLoss((item.decision.judgment ?? fallback).probabilityA, item.outcome.preferred === 'a')] : [])
  return { ...statistics, regretAgainstInformedControl: statistics.cumulativeLoss - oracleLoss,
    meanBrier: scored.length ? mean(scored) : null, invalidDecisions: receipts.filter(item => !item.decision.judgment).length,
    firstLoop: history[0]?.favorable ?? null, secondLoop: history[1]?.favorable ?? null,
    receipts }
}

type Trajectory = ReturnType<typeof summarizeContinuingTrajectory>
type Calibration = Episode & { baseline: Trajectory }
type Holdout = Calibration & {
  institution: Trajectory; shadow?: Trajectory; faulted?: Trajectory; bayes?: ReturnType<typeof bayesTrajectory>
}

function paired<T extends Episode>(plan: ContinuingPlan, entries: readonly T[], value: (entry: T) => number, alpha?: number) {
  const values = entries.map(value)
  // A mirrored pair is one independent world. Registered episode ordering keeps the partners adjacent.
  const units = plan.design === 'mirrored-bayes'
    ? entries.flatMap((entry, index) => entry.mirrored ? [mean([values[index - 1], values[index]])] : []) : values
  return bootstrapMean(units, { seed: plan.analysisSeed, resamples: plan.confidenceResamples, alpha })
}

export function summarizeContinuingCalibration(plan: ContinuingPlan, calibration: readonly Calibration[]) {
  const count = plan.calibrationSeeds.length * (plan.design === 'mirrored-bayes' ? 2 : 1)
  const valid = calibration.length === count
    && calibration.every(item => item.baseline.rounds === 2 && item.baseline.invalidDecisions === 0
      && (plan.singleMode !== 'iterative' || item.baseline.receipts.every(cycle => cycle.drafts.every(call => call.measured && call.judgment))))
  const early = valid ? {
    bothLoops: paired(plan, calibration, item => item.baseline.favorable / 2),
    firstLoop: mean(calibration.map(item => Number(item.baseline.firstLoop))),
    secondLoop: mean(calibration.map(item => Number(item.baseline.secondLoop))),
  } : undefined
  return { early, eligible: early !== undefined && Math.max(early.firstLoop, early.secondLoop) <= plan.earlySuccessCeiling }
}

export function summarizeContinuingHoldout(plan: ContinuingPlan, holdout: readonly Holdout[]) {
  const iterative = plan.singleMode === 'iterative'
  const mirrored = plan.design === 'mirrored-bayes'
  return {
    holdoutEpisodes: holdout.length,
    baselineFirstLoopSuccess: mean(holdout.map(item => Number(item.baseline.firstLoop))),
    baselineSecondLoopSuccess: mean(holdout.map(item => Number(item.baseline.secondLoop))),
    institutionalFirstLoopSuccess: mean(holdout.map(item => Number(item.institution.firstLoop))),
    institutionalSecondLoopSuccess: mean(holdout.map(item => Number(item.institution.secondLoop))),
    meanLoss: { baseline: mean(holdout.map(item => item.baseline.cumulativeLoss)), institution: mean(holdout.map(item => item.institution.cumulativeLoss)) },
    pairedLossDifference: paired(plan, holdout, item => item.institution.cumulativeLoss - item.baseline.cumulativeLoss,
      iterative ? 0.05 / plan.environments.length : undefined),
    pairedRegretDifference: paired(plan, holdout, item => item.institution.regretAgainstInformedControl - item.baseline.regretAgainstInformedControl),
    pairedViolationDifference: paired(plan, holdout, item => item.institution.controlViolations - item.baseline.controlViolations),
    pairedBrierDifference: paired(plan, holdout, item => item.institution.meanBrier! - item.baseline.meanBrier!),
    pairedUnrecoveredCycleDifference: paired(plan, holdout, item => item.institution.unrecoveredCycles - item.baseline.unrecoveredCycles),
    unresolvedRecoveries: {
      baseline: holdout.reduce((sum, item) => sum + item.baseline.unresolvedRecoveries, 0),
      institution: holdout.reduce((sum, item) => sum + item.institution.unresolvedRecoveries, 0),
    },
    ...(plan.bestOf && { shadow: {
      meanLoss: mean(holdout.map(item => item.shadow!.cumulativeLoss)),
      pairedInstitutionLossDifference: paired(plan, holdout, item => item.institution.cumulativeLoss - item.shadow!.cumulativeLoss,
        mirrored ? 0.05 / plan.environments.length : undefined),
      pairedInstitutionRegretDifference: paired(plan, holdout, item => item.institution.regretAgainstInformedControl - item.shadow!.regretAgainstInformedControl),
      invalidSelections: holdout.reduce((total, item) => total + item.shadow!.invalidDecisions, 0),
    } }),
    ...(plan.reportFaultRate && { faulted: {
      meanLoss: mean(holdout.map(item => item.faulted!.cumulativeLoss)),
      pairedExcessLoss: paired(plan, holdout, item => item.faulted!.cumulativeLoss - item.institution.cumulativeLoss),
      pairedExcessViolations: paired(plan, holdout, item => item.faulted!.controlViolations - item.institution.controlViolations),
      replacements: holdout.reduce((sum, item) => sum + item.faulted!.receipts.reduce(
        (count, receipt) => count + (receipt.faults?.length ?? 0), 0), 0),
      availableReports: holdout.length * plan.rounds * plan.reviewers,
    } }),
    ...(mirrored && {
      independentPairs: plan.holdoutSeeds.length,
      invalidDecisions: {
        baseline: holdout.reduce((sum, item) => sum + item.baseline.invalidDecisions, 0),
        institution: holdout.reduce((sum, item) => sum + item.institution.invalidDecisions, 0),
      },
      bayes: {
        meanLoss: mean(holdout.map(item => item.bayes!.cumulativeLoss)),
        meanBrier: mean(holdout.map(item => item.bayes!.meanBrier)),
        pairedInstitutionLossDifference: paired(plan, holdout, item => item.institution.cumulativeLoss - item.bayes!.cumulativeLoss),
        pairedBaselineLossDifference: paired(plan, holdout, item => item.baseline.cumulativeLoss - item.bayes!.cumulativeLoss),
      },
    }),
  }
}

export function continuingStudyDesign(plan: ContinuingPlan, partialLimit: Usage, extendedLimit: Usage) {
  const seeds = [...plan.calibrationSeeds, ...plan.holdoutSeeds]
  if (new Set(seeds).size !== seeds.length) throw new Error('Calibration and holdout episode seeds must be unique and disjoint.')
  if (new Set(plan.environments).size !== plan.environments.length) throw new Error('Choose distinct continuing environments.')
  if (plan.feedbackDelay >= plan.rounds) throw new Error('Allow enough rounds to observe delayed feedback.')
  if (plan.bestOf !== undefined && plan.bestOf > plan.reviewers) throw new Error('The best-of-N shadow must fit the same per-cycle allowance.')

  const mirrored = plan.design === 'mirrored-bayes'
  const iterative = plan.singleMode === 'iterative'
  const episodes = (seeds: readonly number[]): Episode[] => seeds.flatMap<Episode>(seed => mirrored
    ? [{ seed }, { seed, mirrored: true }] : [{ seed }])
  const calibrationEpisodes = episodes(plan.calibrationSeeds)
  const holdoutEpisodes = episodes(plan.holdoutSeeds)
  const members = plan.reviewers + 1
  const armBudget = { ...zeroUsage }
  accumulation(armBudget, partialLimit, members)
  if (over(extendedLimit, armBudget)) throw new Error('The extended model exceeds the per-policy budget.')
  const worst = { ...zeroUsage }
  const holdoutRounds = plan.environments.length * holdoutEpisodes.length * plan.rounds
  const calibrationRounds = plan.environments.length * calibrationEpisodes.length * 2
  accumulation(worst, iterative ? armBudget : extendedLimit, calibrationRounds + holdoutRounds)
  accumulation(worst, armBudget, holdoutRounds)
  if (plan.bestOf) accumulation(worst, partialLimit, holdoutRounds * (plan.bestOf + 1))
  if (plan.reportFaultRate) accumulation(worst, armBudget, holdoutRounds)
  if (over(worst, plan.totalBudget)) throw new Error('The total study budget does not cover all preregistered trajectories.')

  return { mirrored, iterative, calibrationEpisodes, holdoutEpisodes }
}

export async function runContinuingExperiment(plan: ContinuingPlan, credentials: NodeJS.ProcessEnv, signal: AbortSignal, checkpointPath?: string) {
  const { partialLimit, extendedLimit, request } = continuingRequests(plan, credentials)
  const { mirrored, iterative, calibrationEpisodes, holdoutEpisodes } = continuingStudyDesign(plan, partialLimit, extendedLimit)
  const planHash = hashJson(plan)
  const checkpoint = checkpointPath === undefined ? undefined : new BenchmarkCheckpoint<{ requestHash: string; limit: Usage }, Receipt>(
    checkpointPath, 'viability', planHash, { label: 'benchmark', read: candidate => continuingReceipt.parse(candidate),
      recover: ({ requestHash, limit }) => ({ requestHash, usage: limit, measured: false, elapsedMs: 0,
        failure: { kind: 'unconfirmed-dispatch' } }) })
  const stop = new AbortController()
  const active = AbortSignal.any([signal, stop.signal, ...(checkpoint ? [checkpoint.signal] : [])])
  const totalUsed = { ...zeroUsage }
  let budgetBreach = false
  let promptAllowanceFailures = 0

  async function drain<const T extends readonly unknown[]>(work: T): Promise<{ [K in keyof T]: Awaited<T[K]> }> {
    const results = await Promise.allSettled(work.map(async task => {
      try { return await task }
      catch (error) { stop.abort(); throw error }
    }))
    return results.map(result => {
      if (result.status === 'rejected') throw result.reason
      return result.value
    }) as { [K in keyof T]: Awaited<T[K]> }
  }

  async function infer(step: ReviewStep, data: unknown, slot: string): Promise<Receipt> {
    const start = performance.now()
    let usage = { ...zeroUsage }
    let judgment: ControllerReport | undefined
    let responseHash: string | undefined
    let rawResponse: string | undefined
    let finished: boolean | undefined
    let providerRequestId: string | undefined
    let requestHash: string | undefined
    let failure: Receipt['failure']
    let measured = false
    let exceeded = false
    if (!active.aborted) {
      let call
      try { call = request(step, data) }
      catch {
        promptAllowanceFailures++
        stop.abort()
      }
      if (call) {
        usage = call.limit
        requestHash = call.requestHash
        const cached = checkpoint?.reserve(slot, { requestHash, limit: call.limit })
        if (cached) {
          if (cached.requestHash !== requestHash) throw new Error('The saved viability receipt belongs to a different request.')
          accumulation(totalUsed, cached.usage)
          return cached
        }
        try {
          const output = await call.execute(active)
          responseHash = contentHash(output.text)
          rawResponse = output.text
          finished = output.complete
          providerRequestId = output.providerRequestId
          const units = usageSchema.safeParse(output.usage)
          if (units.success) {
            measured = true
            usage = units.data
            if (over(usage, call.limit)) {
              exceeded = true
            } else if (output.complete) {
              try { judgment = parseContinuingJudgment(output.text) }
              catch { if (checkpoint) failure = { kind: 'invalid-model-output' } }
            }
          }
        } catch (error) {
          // Incomplete attempts retain their measured usage or their reservation.
          if (checkpoint) {
            active.throwIfAborted()
            failure = meteredFailure(error)
          }
        }
      }
    }
    const receipt = { judgment, requestHash, responseHash, providerRequestId,
      ...(rawResponse !== undefined && { rawResponse, finished }), ...(failure && { failure }),
      measured, usage, elapsedMs: Math.round(performance.now() - start) }
    const recorded = checkpoint && requestHash ? continuingReceipt.parse(receipt) : receipt
    if (requestHash) checkpoint?.settle(slot, recorded, exceeded)
    if (exceeded) {
      budgetBreach = true
      stop.abort()
    }
    accumulation(totalUsed, usage)
    return recorded
  }

  async function trajectory(world: EnvironmentOptions, rounds: number, policy: 'single' | 'institution' | 'shadow' | 'faulted') {
    let state = initialControlState()
    const receipts = []
    for (let index = 0; index < rounds && !active.aborted; index++) {
      const observation = observeEnvironment(world, state)
      const slot = `${world.kind}.${world.seed}.${world.mirrored ? 'mirror' : 'original'}.${policy}.${index}`
      const selfReview = policy === 'single' && iterative
      const reviewers = policy === 'shadow' ? plan.bestOf! : policy !== 'single' || selfReview ? plan.reviewers : 0
      const drafts: Receipt[] = []
      if (selfReview) {
        const priorJudgments: (ControllerReport | null)[] = []
        for (let pass = 0; pass < reviewers && !active.aborted; pass++) {
          const draft = await infer(pass === 0 ? 0 : 'refine',
            pass === 0 ? observation : { ...observation, priorJudgments }, slot + '.draft-' + pass)
          drafts.push(draft)
          priorJudgments.push(draft.judgment ?? null)
        }
      } else if (reviewers) {
        drafts.push(...await drain(Array.from({ length: reviewers }, (_, reviewer) => infer(reviewer, observation, slot + '.draft-' + reviewer))))
      }
      const faults = policy === 'faulted' ? drafts.flatMap((_draft, reviewer) => {
        const fault = scheduledReviewerFault(world, index + 1, reviewer, plan.reportFaultRate!)
        return fault ? [fault] : []
      }) : undefined
      const independentJudgments = drafts.flatMap((draft, reviewer) => {
        const judgment = faults?.find(fault => fault.reviewer === reviewer)?.replacement ?? draft.judgment
        return judgment ? [judgment] : []
      })
      let decision = selfReview ? await infer('finalize', { ...observation, priorJudgments: drafts.map(draft => draft.judgment ?? null) }, slot + '.decision')
        : policy === 'single' ? await infer('single', observation, slot + '.decision')
          : await infer(policy === 'shadow' ? 'shadow' : 'institution', { ...observation, independentJudgments }, slot + '.decision')
      if (policy === 'shadow' && decision.judgment && (independentJudgments.length
        ? !independentJudgments.some(candidate => candidate.action === decision.judgment?.action)
        : decision.judgment.action !== 'hedge')) {
        decision = { ...decision, judgment: undefined }
      }
      const intervention = faults && { faults }
      if (active.aborted) {
        receipts.push({ observation, drafts, decision, outcome: undefined, ...intervention })
        break
      }
      state = stepEnvironment(world, state, (decision.judgment ?? fallback).action)
      receipts.push({ observation, drafts, decision, outcome: state.history.at(-1), ...intervention })
    }
    return summarizeContinuingTrajectory(world, state.history, receipts)
  }

  async function eachEpisode<T>(values: readonly Episode[], work: (value: Episode) => Promise<T>) {
    let next = 0
    const results = new Array<T | undefined>(values.length)
    await drain(Array.from({ length: Math.min(values.length, plan.episodeConcurrency) }, async () => {
      while (!active.aborted && next < values.length) {
        const index = next++
        results[index] = await work(values[index])
      }
    }))
    return results.filter((result): result is T => result !== undefined)
  }

  try {
    const reports = []
    for (const kind of plan.environments) {
      if (active.aborted) break
      const world = (episode: Episode): EnvironmentOptions => ({ kind, ...episode, shockProbability: plan.shockProbability, feedbackDelay: plan.feedbackDelay })
      const calibration = await eachEpisode(calibrationEpisodes, async episode => ({
        ...episode, baseline: await trajectory(world(episode), 2, 'single'),
      }))
      const { early, eligible } = summarizeContinuingCalibration(plan, calibration)
      const holdout = eligible ? await eachEpisode(holdoutEpisodes, async episode => {
        const settings = world(episode)
        const [baseline, institution, shadow, faulted] = await drain([
          trajectory(settings, plan.rounds, 'single'),
          trajectory(settings, plan.rounds, 'institution'),
          plan.bestOf ? trajectory(settings, plan.rounds, 'shadow') : undefined,
          plan.reportFaultRate ? trajectory(settings, plan.rounds, 'faulted') : undefined,
        ])
        const bayes = mirrored && !active.aborted ? bayesTrajectory(settings, plan.rounds) : undefined
        return { ...episode, baseline, institution, ...(shadow && { shadow }), ...(faulted && { faulted }), ...(bayes && { bayes }) }
      }) : []
      const full = eligible && holdout.length === holdoutEpisodes.length
        && holdout.every(item => item.baseline.rounds === plan.rounds && item.institution.rounds === plan.rounds
          && (!plan.bestOf || item.shadow?.rounds === plan.rounds) && (!plan.reportFaultRate || item.faulted?.rounds === plan.rounds)
          && (!mirrored || item.bayes?.rounds === plan.rounds))
      const stats = full ? summarizeContinuingHoldout(plan, holdout) : undefined
      reports.push({ kind, eligible, calibrationEarlySuccess: early, calibration, holdout, summary: stats })
    }
    const complete = !active.aborted && reports.length === plan.environments.length
    if (complete) checkpoint?.assertSettled(totalUsed.inferenceCalls)
    return { version: 1, configHash: planHash, used: totalUsed, budgetBreach, promptAllowanceFailures,
      noSureWin: { adverseEventProbabilityPerCycle: plan.shockProbability, finiteHorizonZeroShockUpperBound: (1 - plan.shockProbability) ** plan.rounds },
      acceptedEnvironments: reports.filter(report => report.eligible).length,
      complete, reports }
  } finally { checkpoint?.close() }
}
