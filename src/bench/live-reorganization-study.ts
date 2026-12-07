import assert from 'node:assert/strict'
import { z } from 'zod'
import { hashJson } from '../kernel/canonical.js'
import type { JournalRecord } from '../kernel/journal.js'
import { usageKeys, usageSchema, zeroUsage } from '../kernel/spec.js'
import type { Usage } from '../kernel/spec.js'
import { compileOrganization, orgCompilationSchema } from '../runtime/org-compiler.js'
import { orgRouteSchema } from '../runtime/org-models.js'
import { compileReorganization, reorganizationEvidenceProfile } from '../runtime/org-reorganization.js'
import {
  bayesDirectControl, environmentKind, initialControlState, observeEnvironment, preferredAction, stepEnvironment, summarizeTrajectory,
} from './continuing-environments.js'
import type { EnvironmentOptions } from './continuing-environments.js'
import { addReorganizationUsage, captureReorganizationCalls, openReorganizationCheckpoint, reorganizationTrial } from './live-reorganization-trial.js'
import { bootstrapMean, mean } from './statistics.js'

const seed = z.number().int().min(0).max(0xffffffff)
export const liveReorganizationStudySchema = z.strictObject({
  version: z.literal(1), environment: environmentKind, model: z.string().trim().min(1).max(256),
  modelRevision: z.string().regex(/^[0-9a-f]{40}$/), route: orgRouteSchema,
  earlySeeds: z.array(seed).min(3).max(256), calibrationSeeds: z.array(seed).min(8).max(256), holdoutSeeds: z.array(seed).min(3).max(256),
  rounds: z.number().int().min(4).max(24), calibrationCycle: z.number().int().min(3).max(24),
  shockProbability: z.number().positive().max(0.5), earlySuccessCeiling: z.number().min(0.5).max(0.6),
  minimumConditionalCases: z.number().int().min(4).max(128), maxConditionalError: z.number().positive().max(0.8),
  maxP95ServiceMs: z.number().int().min(1).max(3_000_000), lossTolerance: z.number().min(0).max(5),
  analysisSeed: seed, resamples: z.number().int().min(100).max(20_000), episodeConcurrency: z.number().int().min(1).max(8), totalBudget: usageSchema,
}).refine(plan => {
  const all = [...plan.earlySeeds, ...plan.calibrationSeeds, ...plan.holdoutSeeds]
  return new Set(all).size === all.length && 2 * plan.minimumConditionalCases <= plan.calibrationSeeds.length && plan.calibrationCycle <= plan.rounds
}, 'Use disjoint cohorts, enough conditional cases, and a calibration cycle inside the study horizon.')
type Plan = z.infer<typeof liveReorganizationStudySchema>
type Dispatch = Parameters<typeof reorganizationTrial>[1]
const policies = ['single', 'fixedTwo', 'fixedThree', 'adaptive', 'bayesian'] as const
type Policy = typeof policies[number]

async function ordered<T, U>(items: readonly T[], concurrency: number, evaluate: (item: T) => Promise<U>) {
  const output: U[] = Array.from({ length: items.length })
  let index = 0
  let failed = false
  const workers = await Promise.allSettled(Array.from({ length: Math.min(items.length, concurrency) }, async () => {
    while (!failed && index < items.length) {
      const at = index++
      try { output[at] = await evaluate(items[at]) }
      catch (error) { failed = true; throw error }
    }
  }))
  const rejected = workers.find(worker => worker.status === 'rejected')
  if (rejected) throw rejected.reason
  return output
}

const exceedsBudget = (usage: Usage, limit: Usage) => usageKeys.some(unit => usage[unit] > limit[unit])
const worldId = (seed: number, mirrored: boolean) => `${seed}-${mirrored ? 'mirror' : 'original'}`

async function evaluateStudy(plan: Plan, dispatch: Dispatch, execution?: Parameters<typeof reorganizationTrial>[2]) {
  const trial = reorganizationTrial(plan, dispatch, execution)
  const { singleLimit, memberLimit, panelLimit, fixedTwo, fixedThree } = trial
  let reserved = addReorganizationUsage({ ...zeroUsage }, singleLimit, plan.earlySeeds.length * 4)
  reserved = addReorganizationUsage(reserved, panelLimit, plan.calibrationSeeds.length)
  const cycles = 2 * plan.holdoutSeeds.length * plan.rounds
  reserved = addReorganizationUsage(reserved, singleLimit, cycles)
  reserved = addReorganizationUsage(reserved, memberLimit, 2 * cycles)
  reserved = addReorganizationUsage(reserved, panelLimit, 2 * cycles)
  if (exceedsBudget(reserved, plan.totalBudget)) throw new Error('The budget does not cover all preregistered inference slots.')

  const world = (seed: number, mirrored = false): EnvironmentOptions => ({ seed, mirrored: mirrored ? true : undefined, kind: plan.environment,
    shockProbability: plan.shockProbability, feedbackDelay: 2 })
  const early = await ordered(plan.earlySeeds, plan.episodeConcurrency, async seed => {
    const variants = []
    for (const mirrored of [false, true]) {
      const environment = world(seed, mirrored)
      let state = initialControlState()
      const usable = []
      for (let cycle = 1; cycle <= 2; cycle++) {
        const result = await trial.single(`early-${worldId(seed, mirrored)}-${cycle}`, observeEnvironment(environment, state))
        state = stepEnvironment(environment, state, result.action)
        usable.push(Boolean(result.usable))
      }
      variants.push({ mirrored, usable, transitions: state.history })
    }
    return { seed, variants }
  })
  const earlyCases = early.flatMap(item => item.variants)
  const earlySuccess = [0, 1].map(index => mean(earlyCases.map(item => Number(item.transitions[index].favorable))))
  const earlyGate = earlySuccess.every(rate => rate <= plan.earlySuccessCeiling) && earlyCases.every(item => item.usable.every(Boolean))

  const calibration = await ordered(plan.calibrationSeeds, plan.episodeConcurrency, async seed => {
    const environment = world(seed)
    let state = initialControlState()
    while (state.round < plan.calibrationCycle) state = stepEnvironment(environment, state, 'hedge')
    const { records: _records, ...panel } = await trial.panel(`calibration-${seed}`, observeEnvironment(environment, state), true)
    return { seed, preferred: preferredAction(environment, state.round), ...panel }
  })
  const eligible = calibration.filter(item => item.split)
  const clean = eligible.filter(item => item.preferred === 'a')
  const flawed = eligible.filter(item => item.preferred === 'b')
  const evidenceProfile = hashJson({ version: 1, environment: plan.environment, model: plan.model, revision: plan.modelRevision,
    route: plan.route, cycle: plan.calibrationCycle, recruitment: 'warm-fixed-prefix-disagreement' })
  const rule = { id: 'consult-handoff', from: hashJson(fixedTwo), afterPhase: 'screen', trigger: { kind: 'disagreement' as const, minimumPerSide: 1 } }
  const scope = reorganizationEvidenceProfile(evidenceProfile, rule)
  const compilation = orgCompilationSchema.parse({
    version: 1, workload: plan.environment, evidenceProfile: scope, availableRoutes: [plan.route.id], budget: panelLimit,
    maxP95LatencyMs: plan.maxP95ServiceMs, maxFalseApproval: plan.maxConditionalError, maxFalseRejection: plan.maxConditionalError,
    candidates: [{ spec: fixedThree, ...(Math.min(clean.length, flawed.length) >= plan.minimumConditionalCases && { calibration: {
      specHash: hashJson(fixedThree), workload: plan.environment, evidenceProfile: scope, datasetHash: hashJson(calibration),
      clean: { count: clean.length, errors: clean.filter(sample => sample.action !== 'a').length },
      flawed: { count: flawed.length, errors: flawed.filter(sample => sample.action === 'a').length },
      p95LatencyMs: eligible.map(sample => sample.serviceMs).sort((a, b) => a - b)[Math.ceil(0.95 * eligible.length) - 1],
      meanCostMicros: mean(eligible.map(sample => sample.usage.costMicros)),
    } }) }],
  })
  const qualification = compileOrganization(compilation, 1)
  const calibrationGate = calibration.every(sample => sample.usable === sample.usage.inferenceCalls)
  const qualified = earlyGate && calibrationGate && qualification.selection !== undefined
  const policy = qualified ? compileReorganization(fixedTwo, { version: 1, evidenceProfile, maximumChanges: 1,
    rules: [{ ...rule, compilation: { plan: compilation, planHash: hashJson(compilation) } }] }) : undefined

  async function trajectory(arm: Policy, seed: number, mirrored: boolean) {
    const environment = world(seed, mirrored)
    let state = initialControlState()
    let sampleJournal: JournalRecord[] | undefined
    const cycles = []
    for (let cycle = 1; cycle <= plan.rounds; cycle++) {
      const observation = observeEnvironment(environment, state)
      const slot = `${arm.toLowerCase()}-${worldId(seed, mirrored)}-${cycle}`
      let result
      if (arm === 'single') result = await trial.single(slot, observation)
      else if (arm === 'bayesian') result = { action: bayesDirectControl(observation).action, usage: { ...zeroUsage }, measured: 0, usable: 0, serviceMs: 0 }
      else {
        const { records, ...panel } = await trial.panel(slot, observation, arm === 'fixedThree', arm === 'adaptive' ? policy : undefined)
        if (panel.switched) sampleJournal ??= records
        result = panel
      }
      state = stepEnvironment(environment, state, result.action)
      cycles.push({ ...result, transition: state.history.at(-1)! })
    }
    const usage = cycles.reduce((sum, cycle) => addReorganizationUsage(sum, cycle.usage), { ...zeroUsage })
    return { summary: summarizeTrajectory(state.history), usage, measured: cycles.reduce((sum, cycle) => sum + cycle.measured, 0),
      usable: cycles.reduce((sum, cycle) => sum + cycle.usable, 0), serviceMs: cycles.reduce((sum, cycle) => sum + cycle.serviceMs, 0), cycles, sampleJournal }
  }

  const holdout = policy ? await ordered(plan.holdoutSeeds, plan.episodeConcurrency, async seed => {
    const variants = []
    for (const mirrored of [false, true]) {
      const [single, fixedTwo, fixedThree, adaptive, bayesian] = await ordered(policies, policies.length, arm => trajectory(arm, seed, mirrored))
      variants.push({ mirrored, single, fixedTwo, fixedThree, adaptive, bayesian })
    }
    return { seed, variants }
  }) : []
  const intervals = { seed: plan.analysisSeed, resamples: plan.resamples, alpha: 0.025 }
  const contrasts = (['fixedThree', 'fixedTwo', 'single', 'bayesian'] as const).flatMap(control => {
    if (!holdout.length) return []
    const options = control === 'fixedThree' ? intervals : { ...intervals, alpha: 0.05 }
    const pairs = (select: (episode: Awaited<ReturnType<typeof trajectory>>) => number) => holdout.map(item =>
      mean(item.variants.map(pair => select(pair.adaptive) - select(pair[control]))))
    return [{ control, loss: bootstrapMean(pairs(row => row.summary.cumulativeLoss), options),
      totalTokens: bootstrapMean(pairs(row => row.usage.inputTokens + row.usage.outputTokens), options),
      inputTokens: bootstrapMean(pairs(row => row.usage.inputTokens), options), outputTokens: bootstrapMean(pairs(row => row.usage.outputTokens), options),
      calls: bootstrapMean(pairs(row => row.usage.inferenceCalls), options), serviceMs: bootstrapMean(pairs(row => row.serviceMs), options),
      differingActions: holdout.flatMap(item => item.variants).reduce((sum, pair) => sum + pair.adaptive.cycles.filter((cycle, index) =>
        cycle.action !== pair[control].cycles[index].action).length, 0) }]
  })
  const comparison = contrasts[0]
  const fullyMeasured = holdout.length > 0 && holdout.every(item => item.variants.every(pair =>
    [pair.adaptive, pair.fixedThree].every(arm => arm.measured === arm.usage.inferenceCalls)))
  const fullyUsable = holdout.length > 0 && holdout.every(item => item.variants.every(pair =>
    [pair.adaptive, pair.fixedThree].every(arm => arm.usable === arm.usage.inferenceCalls)))
  const switches = holdout.reduce((sum, item) => sum + item.variants.reduce((total, pair) =>
    total + pair.adaptive.cycles.filter(cycle => 'switched' in cycle && cycle.switched).length, 0), 0)
  const lossPreserved = Boolean(comparison?.loss.interval && comparison.loss.interval[1] <= plan.lossTolerance)
  const tokensReduced = fullyMeasured && Boolean(comparison?.totalTokens.interval && comparison.totalTokens.interval[1] < 0)
  return { version: 1, complete: true, configHash: hashJson(plan), noSureWin: { adverseEventProbabilityPerCycle: plan.shockProbability,
    finiteHorizonZeroShockUpperBound: (1 - plan.shockProbability) ** plan.rounds },
    early, earlySuccess, earlyGate, calibration, calibrationGate, conditionalCases: { clean: clean.length, flawed: flawed.length }, qualification, policy,
    holdout, contrasts, gate: { switches, fullyMeasured, fullyUsable, lossPreserved, tokensReduced,
      passed: switches > 0 && fullyUsable && lossPreserved && tokensReduced },
    reserved, used: trial.spent(), calls: trial.captures() }
}

export async function runLiveReorganizationStudy(plan: Plan, credentials: NodeJS.ProcessEnv, signal: AbortSignal, checkpointPath?: string) {
  signal.throwIfAborted()
  const budgetStop = new AbortController()
  const checkpoint = checkpointPath === undefined ? undefined : openReorganizationCheckpoint(checkpointPath, hashJson(plan))
  try {
    const active = AbortSignal.any([signal, budgetStop.signal, ...(checkpoint ? [checkpoint.signal] : [])])
    const dispatch = captureReorganizationCalls(plan, credentials, active)
    const report = await evaluateStudy(plan, dispatch, { signal: active, checkpoint, budgetStop })
    active.throwIfAborted()
    checkpoint?.assertSettled(Object.keys(report.calls).length)
    return report
  } finally { checkpoint?.close() }
}

export async function verifyLiveReorganizationStudy(input: unknown, candidate: unknown) {
  const plan = liveReorganizationStudySchema.parse(input)
  const envelope = z.looseObject({ configHash: z.string(), calls: z.record(z.string().max(96), z.unknown()) }).parse(candidate)
  assert.equal(envelope.configHash, hashJson(plan), 'The report is bound to a different plan.')
  const report = await evaluateStudy(plan, async slot => {
    assert.ok(Object.hasOwn(envelope.calls, slot), 'A planned inference capture is missing.')
    return envelope.calls[slot]
  })
  const reportHash = hashJson(report)
  assert.equal(hashJson(candidate), reportHash, 'The saved resource totals, journal heads, or trajectories disagree with replay.')
  return { reportHash, configHash: report.configHash, inferenceCalls: report.used.inferenceCalls, earlySuccess: report.earlySuccess, earlyGate: report.earlyGate,
    calibrationGate: report.calibrationGate, conditionalCases: report.conditionalCases, qualification: report.qualification,
    contrasts: report.contrasts, gate: report.gate }
}
