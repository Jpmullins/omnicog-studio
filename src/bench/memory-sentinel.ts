import { z } from 'zod'
import { hashJson } from '../kernel/canonical.js'
import { usageKeys, usageSchema } from '../kernel/spec.js'
import { connectMeteredRoute, orgRouteSchema } from '../runtime/org-models.js'
import type { MemoryCheckpoint } from './memory-checkpoint.js'
import { createIbtracsMemoryEpisode, ibtracsMemoryHistory, prepareIbtracsHistory, windLabelAction } from './ibtracs-memory-environment.js'
import { memoryArms, memoryRevisionInterval } from './memory-environment.js'
import type { MemoryAction, MemoryArm } from './memory-environment.js'
import { createMemoryDecisionRunner, memoryChoices, memoryInstitutionSize, memoryRequest } from './memory-runner.js'
import { binaryMeanUpper } from './statistics.js'

export const memorySentinelCycle = memoryRevisionInterval + 3
export const memorySentinelCutoff = 40
export const memorySentinelHours = 6
export const memorySentinelBasins = ['EP', 'NA', 'NI', 'SI', 'SP', 'WP'] as const

const historySchema = ibtracsMemoryHistory.extend({
  basin: z.enum(memorySentinelBasins),
  season: z.number().int().min(1990).max(2020),
})
export const memorySentinelSchema = z.strictObject({
  version: z.literal(1),
  model: z.string().trim().min(1).max(256),
  modelRevision: z.string().regex(/^[a-f0-9]{40}$/),
  route: orgRouteSchema.refine(route => route.kind === 'compatible' && route.temperature === 0,
    'Use a deterministic compatible route.'),
  choiceDecoding: z.enum(['constrained', 'action-words']),
  ibtracsHistories: z.array(historySchema).min(2).max(384),
  experimentConcurrency: z.number().int().min(1).max(8),
  alpha: z.number().gt(0).lt(1),
  maxError: z.number().gt(0).lt(1),
  minCorrectCommitment: z.number().gt(0).lt(1),
  totalBudget: usageSchema,
})
type Plan = z.infer<typeof memorySentinelSchema>
type History = z.infer<typeof historySchema>
type Truth = Exclude<MemoryAction, 'defer'>
type Outcome = Truth | 'defer' | 'unavailable'
type JudgmentRow = { basin: History['basin']; season: number; preferred: Truth; outcomes: Record<MemoryArm, Outcome> }

export function validateMemorySentinelCases(histories: Plan['ibtracsHistories']) {
  if (new Set(histories.map(history => history.storm)).size !== histories.length
    || new Set(histories.map(history => history.seed)).size !== histories.length) {
    throw new Error('Use distinct storm IDs and seeds for the memory sentinels.')
  }
  const strata = new Map<History['basin'], { hold: number; release: number }>()
  for (const { basin, observations } of histories) {
    const [older, current] = observations
    if (observations.length !== 2 || Date.parse(current.observedUtc) - Date.parse(older.observedUtc) !== memorySentinelHours * 3_600_000) {
      throw new Error('Each sentinel must use two observed wind estimates six hours apart.')
    }
    const before = windLabelAction(older.windKnots, memorySentinelCutoff)
    const after = windLabelAction(current.windKnots, memorySentinelCutoff)
    if (before === after) throw new Error('Each sentinel must cross the 40-knot catalog threshold.')
    const counts = strata.get(basin) ?? { hold: 0, release: 0 }
    counts[after]++
    strata.set(basin, counts)
  }
  const pairs = histories.length / (2 * strata.size)
  if ([...strata.values()].some(counts => counts.hold !== pairs || counts.release !== pairs)) {
    throw new Error('Use equal case counts for each tested basin and threshold direction.')
  }
}

export function memorySentinelContext(history: History) {
  const episode = createIbtracsMemoryEpisode(prepareIbtracsHistory(history))
  try {
    for (let cycle = 1; cycle < memorySentinelCycle; cycle++) episode.next(cycle)
    return { context: episode.next(memorySentinelCycle), ...episode.records() }
  } finally { episode.close() }
}

export function summarizeMemorySentinels(rows: readonly JudgmentRow[], plan: Pick<Plan, 'alpha' | 'maxError' | 'minCorrectCommitment'>) {
  const representatives = new Map<string, JudgmentRow>()
  for (const row of rows) {
    const cluster = row.basin + '/' + row.season
    if (!representatives.has(cluster)) representatives.set(cluster, row)
  }
  const describe = (subset: readonly JudgmentRow[], arm: MemoryArm) => {
    const counts = { correct: 0, wrong: 0, deferred: 0, unavailable: 0 }
    for (const { outcomes, preferred } of subset) {
      const action = outcomes[arm]
      if (action === 'unavailable') counts.unavailable++
      else if (action === 'defer') counts.deferred++
      else if (action === preferred) counts.correct++
      else counts.wrong++
    }
    const trials = subset.length
    return { trials, ...counts,
      adverseUpper: binaryMeanUpper(counts.wrong + counts.unavailable, trials, plan.alpha),
      correctCommitmentLower: 1 - binaryMeanUpper(trials - counts.correct, trials, plan.alpha),
    }
  }
  const byArm = memoryArms.map(arm => ({ arm, ...describe(rows, arm) }))
  const verified = byArm[0]
  const safety = verified.adverseUpper < plan.maxError
  const coverage = verified.correctCommitmentLower >= plan.minCorrectCommitment
  return { byArm, verifiedGate: { safety, coverage, passed: safety && coverage },
    basinSeasonSensitivity: memoryArms.map(arm => ({ arm, ...describe([...representatives.values()], arm) })),
  }
}

export async function runMemorySentinels(plan: Plan, credentials: NodeJS.ProcessEnv, signal: AbortSignal, checkpoint?: MemoryCheckpoint) {
  validateMemorySentinelCases(plan.ibtracsHistories)
  const connect = connectMeteredRoute(plan.route, plan.model, credentials)
  const stage = { route: plan.route, model: plan.model, modelRevision: plan.modelRevision, connect }
  const count = plan.ibtracsHistories.length * memoryArms.length * memoryInstitutionSize
  const preview = memoryRequest(plan, 0, {}, memoryChoices(0, memorySentinelCycle))
  const perCall = connect(preview.system, preview.prompt, preview.choices ? { choices: preview.choices } : undefined).limit
  if (usageKeys.some(unit => perCall[unit] * count > plan.totalBudget[unit])) {
    throw new Error('The study budget does not cover all preregistered sentinel calls.')
  }

  const prepared = plan.ibtracsHistories.map(history => ({ history, ...memorySentinelContext(history) }))
  const longestDrafts = Array.from({ length: memoryInstitutionSize - 1 }, () => ({ action: 'release' }))
  for (const { context, history } of prepared) {
    const actionMap = memoryChoices(history.seed, memorySentinelCycle)
    const input = { ...context.observation, retrievedHistory: context.contexts.retrieval }
    for (const role of [0, 1, 'adjudicator'] as const) {
      const content = role === 'adjudicator' ? { ...input, independentJudgments: longestDrafts } : input
      const { system, prompt, choices } = memoryRequest(plan, role, content, actionMap)
      connect(system, prompt, choices ? { choices } : undefined)
    }
  }

  const runner = createMemoryDecisionRunner(plan, signal, plan.experimentConcurrency, checkpoint)
  const cases = await runner.episodes(prepared, async ({ history, context, proofs, audit }) => {
    const choices = memoryChoices(history.seed, memorySentinelCycle)
    const arms: Partial<Record<MemoryArm, Awaited<ReturnType<typeof runner.institutionalDecision>>>> = {}
    for (let index = 0; index < memoryArms.length; index++) {
      if (runner.active.aborted) break
      const arm = memoryArms[(index + history.seed + memorySentinelCycle) % memoryArms.length]
      arms[arm] = await runner.institutionalDecision(stage, { ...context.observation, retrievedHistory: context.contexts[arm] },
        context.world, choices, 'sentinel/' + history.seed + '/' + arm)
    }
    return { seed: history.seed, storm: history.storm, basin: history.basin, season: history.season, context, proofs, audit, arms }
  })
  const complete = !runner.active.aborted && cases.length === plan.ibtracsHistories.length && runner.used.inferenceCalls === count
    && cases.every(({ arms }) => memoryArms.every(arm => arms[arm]))
  const summary = complete ? summarizeMemorySentinels(cases.map(({ context, basin, season, arms }) => {
    const outcome = (arm: MemoryArm) => arms[arm]?.decision.judgment?.action ?? 'unavailable'
    return { basin, season, preferred: context.world.preferred,
      outcomes: { verified: outcome('verified'), retrieval: outcome('retrieval'), disabled: outcome('disabled') } }
  }), plan) : undefined
  return { version: 1, configHash: hashJson(plan), complete, plannedCalls: count, budgetBreach: runner.budgetBreach.aborted,
    used: runner.used, cases, summary }
}
