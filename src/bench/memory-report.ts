import assert from 'node:assert/strict'
import { z } from 'zod'
import { contentHash, hashJson } from '../kernel/canonical.js'
import { digest, usageKeys, usageSchema, zeroUsage } from '../kernel/spec.js'
import { describeMeteredRoute, orgRouteSchema } from '../runtime/org-models.js'
import type { OrgRoute } from '../runtime/org-models.js'
import { actions, assessMemoryAction, memoryArms } from './memory-environment.js'
import type { MemoryAction } from './memory-environment.js'
import { memoryCallReceiptSchema as receiptSchema } from './memory-receipt.js'
import type { MemoryCallReceipt as Receipt } from './memory-receipt.js'
import {
  memoryChoices, memoryCorpusFor, memoryExperimentSchema, memoryInstitutionSize, memoryRequest, memorySchedule,
  memoryStudySummary, prepareMemoryEpisodes,
} from './memory-runner.js'
import {
  memorySentinelContext, memorySentinelCycle, memorySentinelSchema, summarizeMemorySentinels, validateMemorySentinelCases,
} from './memory-sentinel.js'

const panel = z.strictObject({ drafts: z.tuple([receiptSchema, receiptSchema]), decision: receiptSchema, score: z.unknown() })
const arms = z.strictObject({ verified: panel, retrieval: panel, disabled: panel })
const evidence = { proofs: z.array(z.unknown()).max(17), audit: z.array(z.unknown()).max(34) }
const envelope = z.strictObject({
  version: z.literal(1), configHash: digest, complete: z.literal(true), used: usageSchema,
  budgetBreach: z.literal(false), summary: z.unknown().optional(),
})
const trajectoryReport = envelope.extend({
  eligible: z.boolean(),
  earlyAccuracy: z.tuple([z.number(), z.number()]),
  earlyRegret: z.tuple([z.number(), z.number()]),
  calibration: z.array(z.strictObject({ seed: z.number().int(),
    decisions: z.tuple([z.strictObject({ decision: receiptSchema, score: z.unknown() }),
      z.strictObject({ decision: receiptSchema, score: z.unknown() })]),
  })).max(100),
  holdout: z.array(z.strictObject({ seed: z.number().int(), ...evidence,
    cycles: z.array(z.strictObject({ context: z.unknown(), arms })).max(100),
  })).max(100),
})
const sentinelReport = envelope.extend({
  plannedCalls: z.number().int(),
  cases: z.array(z.strictObject({ seed: z.number().int(), storm: z.string(), basin: z.string(),
    season: z.number().int(), context: z.unknown(), ...evidence, arms,
  })).max(384),
})
const receiptChoice = new Map((['A', 'B', 'C', ...actions] as const).map(choice => [contentHash(choice), choice]))
type Plan = z.infer<typeof memoryExperimentSchema> | z.infer<typeof memorySentinelSchema>
type Schedule = { model: string; modelRevision?: string; route: OrgRoute }
type Stage = Schedule & { descriptor: ReturnType<typeof describeMeteredRoute> }
const forRoute = (stage: Schedule): Stage => ({ ...stage, descriptor: describeMeteredRoute(stage.route, stage.model) })

function compareDigest(value: unknown, expected: unknown, message: string) {
  assert.equal(hashJson(value), hashJson(expected), message)
}

function compareAnalysis(value: unknown, expected: unknown) {
  if (typeof expected === 'number' && !Number.isInteger(expected)) {
    assert.ok(typeof value === 'number' && Math.abs(value - expected) <= 1e-12, 'A reported statistic differs from replay.')
  } else if (expected !== null && typeof expected === 'object') {
    assert.ok(value !== null && typeof value === 'object' && Array.isArray(value) === Array.isArray(expected), 'The analysis shape differs.')
    const recorded = value as Record<string, unknown>
    const replayed = Object.entries(expected).filter(([, field]) => field !== undefined)
    assert.equal(Object.keys(recorded).length, replayed.length, 'The analysis fields differ.')
    for (const [key, field] of replayed) {
      assert.ok(Object.hasOwn(recorded, key), 'An analysis field is missing.')
      compareAnalysis(recorded[key], field)
    }
  } else assert.equal(value, expected, 'A reported count or decision differs from replay.')
}

function memoryReplay(plan: Plan, configHash: string) {
  assert.equal(configHash, hashJson(plan), 'The report is bound to a different plan.')
  const usage = { ...zeroUsage }
  let measuredCalls = 0
  let unusableCalls = 0
  let unresolvedChoiceDigests = 0
  const failureCounts: Partial<Record<NonNullable<Receipt['failure']>['kind'] | 'unclassified', number>> = {}

  function call(receipt: Receipt, stage: Stage, role: Parameters<typeof memoryRequest>[1], input: object, mapping: ReturnType<typeof memoryChoices>) {
    const { system, prompt, choices } = memoryRequest(plan, role, input, mapping)
    const { requestHash, limit } = stage.descriptor.describe(system, prompt, choices ? { choices } : undefined)
    assert.equal(receipt.requestHash, requestHash, 'A recorded request differs from the replayed request.')
    assert.deepEqual(receipt.assignment, stage.modelRevision ? { route: stage.route.id, model: stage.model, revision: stage.modelRevision } : undefined)
    const { measured, responseHash, judgment, failure } = receipt
    if (measured) {
      measuredCalls++
      assert.ok(responseHash, 'A measured call must retain a response digest.')
      const { inputTokens, outputTokens } = receipt.usage
      assert.deepEqual(receipt.usage, stage.descriptor.account(inputTokens, outputTokens), 'Measured usage or price is inconsistent.')
      assert.ok(usageKeys.every(unit => receipt.usage[unit] <= limit[unit]), 'Measured usage exceeds its reservation.')
    } else {
      assert.equal(judgment, undefined, 'A judgment needs measured usage.')
      assert.deepEqual(receipt.usage, limit, 'An unmeasured call must retain its full reservation.')
    }
    if (failure) {
      assert.equal(judgment, undefined, 'A failed call cannot carry a judgment.')
      if (failure.kind === 'missing-metering') {
        assert.ok(responseHash && !measured, 'Missing metering requires an unmetered response.')
      } else if (failure.kind === 'incomplete-model-output' || failure.kind === 'invalid-model-output') {
        assert.ok(measured, 'A model-output failure requires measured usage.')
      } else {
        assert.ok(!measured && !responseHash && !receipt.providerRequestId, 'A failed request cannot carry a model response.')
      }
    }
    if (!judgment) {
      unusableCalls++
      const cause = failure?.kind ?? 'unclassified'
      failureCounts[cause] = (failureCounts[cause] ?? 0) + 1
    }
    else if (choices) {
      assert.equal(judgment.reason, undefined)
      const choice = responseHash && receiptChoice.get(responseHash)
      if (choice) {
        assert.ok((choices as readonly string[]).includes(choice), 'The recorded response used a choice outside this request.')
        const action = choice === 'A' || choice === 'B' || choice === 'C' ? mapping[choice] : choice
        assert.equal(action, judgment.action, 'The chosen response disagrees with the recorded action.')
      }
      else unresolvedChoiceDigests++
    } else assert.ok(judgment.reason, 'An unconstrained judgment must retain its parsed reason.')
    for (const unit of usageKeys) usage[unit] += receipt.usage[unit]
  }

  function decision(
    result: z.infer<typeof panel>, stage: Stage, observation: object, retrievedHistory: readonly unknown[],
    world: Parameters<typeof assessMemoryAction>[0], mapping: ReturnType<typeof memoryChoices>,
  ) {
    const input = { ...observation, retrievedHistory }
    result.drafts.forEach((draft, index) => call(draft, stage, index === 0 ? 0 : 1, input, mapping))
    call(result.decision, stage, 'adjudicator', {
      ...input, independentJudgments: result.drafts.flatMap(draft => draft.judgment ? [draft.judgment] : []),
    }, mapping)
    const score = assessMemoryAction(world, result.decision.judgment?.action ?? 'defer')
    assert.deepEqual(score, result.score, 'A decision score differs from replay.')
    return { score, decision: result.decision }
  }

  function finish(recorded: z.infer<typeof usageSchema>, expected: number) {
    assert.deepEqual(usage, recorded, 'The aggregate usage differs from its receipts.')
    assert.equal(usage.inferenceCalls, expected, 'The report does not cover the planned inference calls.')
    assert.ok(usageKeys.every(unit => usage[unit] <= plan.totalBudget[unit]), 'The report exceeds the total budget.')
    return { inferenceCalls: usage.inferenceCalls, measuredCalls, unusableCalls, unresolvedChoiceDigests, failureCounts }
  }
  return { call, decision, finish }
}

export function verifyMemoryTrajectory(input: unknown, candidate: unknown) {
  const plan = memoryExperimentSchema.parse(input)
  const report = trajectoryReport.parse(candidate)
  const replay = memoryReplay(plan, report.configHash)
  const stages = memorySchedule(plan).map(stage => ({ ...forRoute(stage), through: stage.through }))
  const solo = forRoute({ ...plan, route: orgRouteSchema.parse({ ...plan.route,
    maxInputTokens: memoryInstitutionSize * plan.route.maxInputTokens, maxOutputTokens: memoryInstitutionSize * plan.route.maxOutputTokens }) })
  const openEpisode = prepareMemoryEpisodes(plan)
  assert.deepEqual(report.calibration.map(episode => episode.seed), plan.calibrationSeeds)
  const early = report.calibration.map(episode => {
    const environment = openEpisode(episode.seed)
    try {
      return episode.decisions.map(({ decision, score }, index) => {
        const cycle = index + 1
        const { observation, world } = environment.next(cycle)
        replay.call(decision, solo, 'single', { ...observation, retrievedHistory: [] }, memoryChoices(0, cycle))
        assert.ok(decision.judgment, 'A completed calibration must contain a judgment on every case.')
        const checked = assessMemoryAction(world, decision.judgment.action)
        assert.deepEqual(score, checked, 'A calibration score differs from replay.')
        return checked
      })
    } finally { environment.close() }
  })
  const earlyAccuracy = [0, 1].map(index => early.reduce((sum, row) => sum + Number(row[index].correct), 0) / early.length)
  const earlyRegret = [0, 1].map(index => early.reduce((sum, row) => sum + row[index].regret, 0) / early.length)
  assert.deepEqual(report.earlyAccuracy, earlyAccuracy)
  assert.deepEqual(report.earlyRegret, earlyRegret)
  const eligible = earlyAccuracy.every(accuracy => accuracy <= plan.earlyAccuracyCeiling)
  assert.equal(report.eligible, eligible)
  assert.deepEqual(report.holdout.map(episode => episode.seed), eligible ? plan.holdoutSeeds : [])
  const episodes = report.holdout.map(episode => {
    const environment = openEpisode(episode.seed, memoryCorpusFor(plan, episode.seed))
    try {
      assert.equal(episode.cycles.length, plan.cycles)
      const cycles = episode.cycles.map((cycle, index) => {
        const number = index + 1
        const context = environment.next(number)
        const stage = stages.find(period => number <= period.through)!
        const mapping = memoryChoices(episode.seed, number)
        compareDigest(cycle.context, context, 'A cycle context differs from its pinned source.')
        const assess = (arm: typeof memoryArms[number]) =>
          replay.decision(cycle.arms[arm], stage, context.observation, context.contexts[arm], context.world, mapping)
        return { context, arms: { verified: assess('verified'), retrieval: assess('retrieval'), disabled: assess('disabled') } }
      })
      const { proofs, audit } = environment.records()
      compareDigest(episode.proofs, proofs, 'The saved source proofs differ from replay.')
      compareDigest(episode.audit, audit, 'The memory audit differs from replay.')
      return { seed: episode.seed, cycles }
    } finally { environment.close() }
  })
  const summary = eligible ? memoryStudySummary(episodes, plan) : undefined
  compareAnalysis(report.summary, summary)
  const expected = early.length * 2 + episodes.length * plan.cycles * memoryArms.length * memoryInstitutionSize
  return { kind: 'compare-memory', configHash: report.configHash, reportHash: hashJson(candidate),
    ...replay.finish(report.used, expected), eligible, earlyAccuracy, earlyRegret, summary }
}

export function verifyMemorySentinel(input: unknown, candidate: unknown) {
  const plan = memorySentinelSchema.parse(input)
  const report = sentinelReport.parse(candidate)
  validateMemorySentinelCases(plan.ibtracsHistories)
  const replay = memoryReplay(plan, report.configHash)
  const stage = forRoute(plan)
  assert.deepEqual(report.cases.map(row => row.seed), plan.ibtracsHistories.map(row => row.seed))
  const rows = report.cases.map((row, index) => {
    const history = plan.ibtracsHistories[index]
    assert.deepEqual([row.storm, row.basin, row.season], [history.storm, history.basin, history.season])
    const { context, proofs, audit } = memorySentinelContext(history)
    compareDigest(row.context, context, 'A sentinel context differs from its pinned source.')
    compareDigest(row.proofs, proofs, 'The saved source proofs differ from replay.')
    compareDigest(row.audit, audit, 'The memory audit differs from replay.')
    const mapping = memoryChoices(row.seed, memorySentinelCycle)
    const action = (arm: typeof memoryArms[number]): MemoryAction | 'unavailable' => replay.decision(
      row.arms[arm], stage, context.observation, context.contexts[arm], context.world, mapping,
    ).decision.judgment?.action ?? 'unavailable'
    return { basin: history.basin, season: history.season, preferred: context.world.preferred,
      outcomes: { verified: action('verified'), retrieval: action('retrieval'), disabled: action('disabled') } }
  })
  const summary = summarizeMemorySentinels(rows, plan)
  compareAnalysis(report.summary, summary)
  const expected = plan.ibtracsHistories.length * memoryArms.length * memoryInstitutionSize
  assert.equal(report.plannedCalls, expected)
  return { kind: 'memory-sentinel', configHash: report.configHash, reportHash: hashJson(candidate),
    ...replay.finish(report.used, expected), summary }
}
