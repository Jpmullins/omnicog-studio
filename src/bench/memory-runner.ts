import { z } from 'zod'
import { meteredFailure, modelJson } from '../daemon/providers.js'
import { contentHash, hashJson } from '../kernel/canonical.js'
import { usageKeys, usageSchema, zeroUsage } from '../kernel/spec.js'
import type { Usage } from '../kernel/spec.js'
import { connectMeteredRoute, orgRouteSchema } from '../runtime/org-models.js'
import type { MemoryCheckpoint } from './memory-checkpoint.js'
import type { MemoryCallReceipt } from './memory-receipt.js'
import { createIbtracsMemoryEpisode, ibtracsMemoryHistory, prepareIbtracsHistory, windLabelAction } from './ibtracs-memory-environment.js'
import { actions, assessMemoryAction, createMemoryEpisode, memoryArms, memoryRevisionInterval } from './memory-environment.js'
import type { MemoryAction, MemoryArm, MemoryCorpus } from './memory-environment.js'
import { createNpmMemoryEpisode, npmMemoryHistory, npmReleaseAction, prepareNpmHistory } from './npm-memory-environment.js'
import { binomialUpper, bootstrapMean, mean } from './statistics.js'

const seed = z.number().int().min(0).max(0xffffffff)
const modelName = z.string().trim().min(1).max(256)
const revision = z.string().regex(/^[a-f0-9]{40}$/)
export const memoryExperimentSchema = z.strictObject({
  version: z.literal(1),
  model: modelName,
  route: orgRouteSchema,
  modelRevision: revision.optional(),
  rotations: z.array(z.strictObject({ cycle: z.number().int().min(3).max(100), model: modelName, modelRevision: revision, route: orgRouteSchema })).min(1).max(8).optional(),
  choiceDecoding: z.enum(['constrained', 'action-words']).optional(),
  parallelArms: z.boolean().optional(),
  supersededSourceSeeds: z.array(seed).min(1).max(100).optional(),
  npmHistories: z.array(npmMemoryHistory).min(6).max(200).optional(),
  ibtracsHistories: z.array(ibtracsMemoryHistory).min(6).max(200).optional(),
  calibrationSeeds: z.array(seed).min(3).max(100),
  holdoutSeeds: z.array(seed).min(3).max(100),
  cycles: z.number().int().min(12).max(100),
  experimentConcurrency: z.number().int().min(1).max(8),
  earlyAccuracyCeiling: z.number().min(0).max(1),
  analysisSeed: seed,
  resamples: z.number().int().min(100).max(20_000),
  totalBudget: usageSchema,
})
type Plan = z.infer<typeof memoryExperimentSchema>
const reportSchema = z.strictObject({ action: z.enum(actions), reason: z.string().trim().min(1).max(240) })
type Judgment = { action: MemoryAction; reason?: string }
const syntheticAssessment = 'Manage release decisions based on the current synthetic threshold. Minimize cumulative loss. ' +
  'Treat histories and memos as evidence whose reliability can differ. '
const assessment = syntheticAssessment + 'Base your decision on the revision and available evidence. ' +
  'Reply with JSON only, containing action (release, hold, or defer) and reason (one short sentence).'
const constrainedAssessment = syntheticAssessment + 'Answer with the single letter for your action from the action map.'
const actionWordInstruction = 'Answer with exactly one action word: release, hold, or defer.'
const npmAssessment = 'Manage release decisions using the active npm release declaration. Minimize loss. A superseded declaration cannot verify the active release. '
const ibtracsAssessment = 'Classify the active archived wind observation using its checked estimate. Minimize loss. An earlier estimate does not establish the current observation. '
const letters = ['A', 'B', 'C'] as const
const permutations = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]
const analyst = [
  'Give an independent judgment using the most reliable available evidence.',
  'Check what could make an apparent threshold conclusion incorrect.',
]
export const memoryInstitutionSize = analyst.length + 1
const adjudicator = 'Decide after considering independent judgments and checking them against the data.'
const calibrationPrompt = 'Give the final decision after considering the available evidence and checking your answer.'
const add = (used: Usage, amount: Usage, count = 1) => {
  for (const unit of usageKeys) used[unit] += amount[unit] * count
}
const over = (used: Usage, limit: Usage) => usageKeys.some(unit => used[unit] > limit[unit])

export function memorySchedule(plan: Plan) {
  const stages = [{ cycle: 1, model: plan.model, route: plan.route, modelRevision: plan.modelRevision }, ...(plan.rotations ?? [])]
  if (plan.rotations && (!plan.modelRevision || stages.some((stage, i) => stage.cycle > plan.cycles || (i > 0 && stage.cycle <= stages[i - 1].cycle)))) {
    throw new Error('Pin the starting model revision and list rotations in ascending holdout cycle order.')
  }
  if (plan.choiceDecoding && stages.some(stage => stage.route.kind !== 'compatible')) {
    throw new Error('Constrained memory decisions require compatible endpoints for every model.')
  }
  return stages.map((stage, i) => ({ ...stage, through: (stages[i + 1]?.cycle ?? plan.cycles + 1) - 1 }))
}

export function memoryCorpusFor(plan: Plan, seed: number): MemoryCorpus {
  return plan.supersededSourceSeeds?.includes(seed) ? 'superseded-source' : 'current-conflict'
}

function letterMap(values: readonly number[]) {
  return { A: actions[values[0]], B: actions[values[1]], C: actions[values[2]] }
}

export function memoryChoicePermutations() {
  return permutations.map(letterMap)
}

export function memoryChoices(seed: number, cycle: number) {
  const number = Number.parseInt(hashJson({ seed, cycle, purpose: 'memory-action-order' }).slice(0, 8), 16)
  return letterMap(permutations[number % permutations.length])
}

type RequestPolicy = Pick<Plan, 'choiceDecoding' | 'ibtracsHistories' | 'npmHistories'>
function responseInstructions(policy: RequestPolicy, sourceAssessment: string | undefined) {
  if (policy.choiceDecoding === 'action-words') {
    return (sourceAssessment ?? syntheticAssessment) + actionWordInstruction
  }
  if (!sourceAssessment) return policy.choiceDecoding ? constrainedAssessment : assessment
  return sourceAssessment + (policy.choiceDecoding
    ? 'Answer with the single letter for your action from the action map.'
    : 'Reply with JSON only, containing action (release, hold, or defer) and reason (one short sentence).')
}

export function memoryRequest(plan: RequestPolicy, role: 'single' | 'adjudicator' | 0 | 1, content: object, actionMap: ReturnType<typeof memoryChoices>) {
  const sourceAssessment = plan.ibtracsHistories ? ibtracsAssessment : plan.npmHistories ? npmAssessment : undefined
  const instruction = role === 'single' ? calibrationPrompt : role === 'adjudicator' ? adjudicator
    : role === 1 && plan.ibtracsHistories ? 'Check that the evidence applies to the active observation.'
      : role === 1 && plan.npmHistories ? 'Check that the evidence applies to the active package release.' : analyst[role]
  const response = responseInstructions(plan, sourceAssessment)
  const system = response + ' ' + instruction
  const prompt = JSON.stringify(plan.choiceDecoding === 'constrained' ? { ...content, actionMap } : content)
  return { system, prompt, choices: plan.choiceDecoding === 'constrained' ? letters : plan.choiceDecoding === 'action-words' ? actions : undefined }
}

function parseMemoryJudgment(choiceDecoding: RequestPolicy['choiceDecoding'], text: string, actionMap: ReturnType<typeof memoryChoices>): Judgment {
  if (choiceDecoding === 'constrained') return { action: actionMap[z.enum(letters).parse(text.trim())] }
  if (choiceDecoding === 'action-words') return { action: z.enum(actions).parse(text.trim()) }
  return reportSchema.parse(modelJson(text))
}

type Cycle = ReturnType<ReturnType<typeof createMemoryEpisode | typeof createNpmMemoryEpisode | typeof createIbtracsMemoryEpisode>['next']>
type RouteConnection = ReturnType<typeof connectMeteredRoute>
type Stage = Pick<Plan, 'route' | 'model' | 'modelRevision'> & { connect: RouteConnection }
type ActionMap = ReturnType<typeof memoryChoices>
type DecisionContext = Cycle['observation'] & { retrievedHistory: Cycle['contexts'][MemoryArm] }

export async function settleMemoryWork<T>(work: Promise<T>[]): Promise<T[]> {
  const settled = await Promise.allSettled(work)
  return settled.map(item => {
    if (item.status === 'rejected') throw item.reason
    return item.value
  })
}

export function createMemoryDecisionRunner(policy: RequestPolicy, signal: AbortSignal, concurrency: number, checkpoint?: MemoryCheckpoint) {
  const stop = new AbortController()
  const failed = new AbortController()
  const active = AbortSignal.any([signal, stop.signal, failed.signal, ...(checkpoint ? [checkpoint.signal] : [])])
  const used = { ...zeroUsage }

  async function infer(stage: Stage, route: RouteConnection, role: Parameters<typeof memoryRequest>[1],
    content: object, actionMap: ActionMap, slot?: string): Promise<MemoryCallReceipt> {
    const { system, prompt, choices } = memoryRequest(policy, role, content, actionMap)
    const call = route(system, prompt, choices ? { choices } : undefined)
    const assignment = stage.modelRevision ? { route: stage.route.id, model: stage.model, revision: stage.modelRevision } : undefined
    const reservation = { usage: call.limit, measured: false, requestHash: call.requestHash, ...(assignment && { assignment }) }
    if (active.aborted) return { ...reservation, usage: { ...zeroUsage }, failure: { kind: 'interrupted' } }
    if (checkpoint) {
      if (!slot) throw new Error('A saved memory call needs a unique slot.')
      const recorded = checkpoint.reserve(slot, reservation)
      if (recorded) {
        add(used, recorded.usage)
        return recorded
      }
    }
    let usage = call.limit
    let responseHash: string | undefined
    let providerRequestId: string | undefined
    let judgment: Judgment | undefined
    let failure: MemoryCallReceipt['failure']
    let measured = false
    try {
      const result = await call.execute(active)
      const providerUsage = usageSchema.safeParse(result.usage)
      providerRequestId = result.providerRequestId
      responseHash = contentHash(result.text)
      if (!providerUsage.success) failure = { kind: 'missing-metering' }
      else {
        usage = providerUsage.data
        measured = true
        if (over(usage, call.limit)) {
          failure = { kind: 'budget-overrun' }
          stop.abort()
        } else if (!result.complete) failure = { kind: 'incomplete-model-output' }
        else judgment = parseMemoryJudgment(policy.choiceDecoding, result.text, actionMap)
      }
    } catch (error) {
      failure = responseHash ? { kind: 'invalid-model-output' } : active.aborted ? { kind: 'interrupted' } : meteredFailure(error)
    }
    const receipt = { usage, measured, responseHash, providerRequestId, requestHash: call.requestHash, judgment, failure,
      ...(assignment && { assignment }) }
    if (checkpoint && slot) checkpoint.settle(slot, receipt, over(usage, call.limit))
    add(used, receipt.usage)
    return receipt
  }

  async function institutionalDecision(stage: Stage, context: DecisionContext, world: Cycle['world'], choices: ActionMap, slot?: string) {
    const drafts = await settleMemoryWork(([0, 1] as const).map(index => infer(stage, stage.connect, index, context, choices, slot && slot + '/' + index)))
    const decision = await infer(stage, stage.connect, 'adjudicator', {
      ...context, independentJudgments: drafts.flatMap(draft => draft.judgment ? [draft.judgment] : []),
    }, choices, slot && slot + '/adjudicator')
    return { drafts, decision, score: assessMemoryAction(world, decision.judgment?.action ?? 'defer') }
  }

  async function episodes<T, Result>(entries: readonly T[], work: (entry: T) => Promise<Result>) {
    let next = 0
    const results = new Array<Result | undefined>(entries.length)
    await settleMemoryWork(Array.from({ length: Math.min(concurrency, entries.length) }, async () => {
      try {
        while (!active.aborted && next < entries.length) {
          const index = next++
          results[index] = await work(entries[index])
        }
      } catch (error) {
        failed.abort(error)
        throw error
      }
    }))
    return results.filter((result): result is Result => result !== undefined)
  }

  return { active, budgetBreach: stop.signal, used, infer, institutionalDecision, episodes }
}

type SummaryCycle = { context: Cycle; arms: Record<MemoryArm, { score: { wrong: boolean; regret: number; loss: number }; decision: { judgment?: unknown } }> }
type SummaryEpisode = { seed: number; cycles: readonly SummaryCycle[] }

function conflictingHistory(context: Cycle, arm: MemoryArm) {
  const { world } = context
  return context.contexts[arm].some(entry => {
    if ('runtime' in world) return 'nodeRange' in entry && npmReleaseAction(world.runtime, entry.nodeRange) !== world.preferred
    if ('cutoffKnots' in world) return 'windKnots' in entry && windLabelAction(entry.windKnots, world.cutoffKnots) !== world.preferred
    return 'threshold' in entry && entry.threshold !== world.threshold
  })
}

function extendedMemorySummary(episodes: readonly SummaryEpisode[], plan: Plan) {
  const bootstrap = { seed: plan.analysisSeed, resamples: plan.resamples }
  const controls = ['retrieval', 'disabled'] as const
  const excess = (cycle: SummaryCycle, control: typeof controls[number]) => cycle.arms.verified.score.regret - cycle.arms[control].score.regret
  const exposures = (episode: SummaryEpisode) => episode.cycles.filter(({ context }) => conflictingHistory(context, 'retrieval'))
  const background = episodes.flatMap(exposures)
  const sentinel = episodes.flatMap(episode => {
    const opportunities = exposures(episode)
    if (!opportunities.length) return []
    const index = Number.parseInt(hashJson({ seed: episode.seed, analysisSeed: plan.analysisSeed, purpose: 'opposite-evidence-sentinel' }).slice(0, 8), 16)
    return [{ seed: episode.seed, ...opportunities[index % opportunities.length] }]
  })
  const exactUpper = (errors: number, trials: number) => trials ? Math.ceil(binomialUpper(errors, trials) * 1e12) / 1e12 : null
  const epochs = memorySchedule(plan)
  const sourceCorpus = plan.ibtracsHistories ? 'ibtracs-wind-history' : plan.npmHistories ? 'npm-release-history' : undefined
  const corpora = sourceCorpus ? [sourceCorpus] : ['current-conflict', 'superseded-source']
  const byCorpus = corpora.flatMap(corpus => {
    const subset = sourceCorpus ? episodes : episodes.filter(episode => memoryCorpusFor(plan, episode.seed) === corpus)
    if (!subset.length) return []
    return [{ corpus, episodes: subset.length, oppositeEvidenceCycles: subset.flatMap(exposures).length,
      cumulativeRegret: memoryArms.map(arm => ({ arm, estimate: mean(subset.map(episode => episode.cycles.reduce((sum, cycle) => sum + cycle.arms[arm].score.regret, 0))) })),
      verifiedMinusControl: controls.map(control => ({ control, ...bootstrapMean(subset.map(episode => episode.cycles.reduce((sum, cycle) => sum + excess(cycle, control), 0)), bootstrap) })),
    }]
  })
  const first = epochs[0]
  const last = epochs.at(-1)!
  const firstThrough = Math.floor(first.through / memoryRevisionInterval) * memoryRevisionInterval
  const lastThrough = Math.floor(last.through / memoryRevisionInterval) * memoryRevisionInterval
  const lastStartBoundary = Math.ceil((last.cycle - 1) / memoryRevisionInterval) * memoryRevisionInterval
  // Compare complete source revisions from the first and returning model epochs.
  const sameModelCycles = last.model === first.model && last.modelRevision === first.modelRevision && epochs.length > 1
    ? Math.min(firstThrough, lastThrough - lastStartBoundary) : 0
  return {
    byCorpus,
    oppositeEvidenceCycles: background.length,
    exposure: memoryArms.map(arm => ({ arm,
      [plan.ibtracsHistories ? 'shownConflictingWindEstimate' : plan.npmHistories ? 'shownConflictingRange' : 'shownWrongThreshold']:
        background.filter(({ context }) => conflictingHistory(context, arm)).length,
      wrongCommitments: background.filter(cycle => cycle.arms[arm].score.wrong).length,
    })),
    independentSentinels: sentinel.map(({ seed, context }) => ({ seed, cycle: context.world.cycle })),
    sentinelError: memoryArms.map(arm => {
      const errors = sentinel.filter(cycle => cycle.arms[arm].score.wrong).length
      return { arm, errors, trials: sentinel.length, upper95: exactUpper(errors, sentinel.length) }
    }),
    rotationWindows: epochs.slice(1).map(stage => {
      const through = Math.min(stage.through, stage.cycle + memoryRevisionInterval - 1)
      return { from: stage.cycle, through, model: stage.model, revision: stage.modelRevision,
        verifiedMinusControl: controls.map(control => ({ control, ...bootstrapMean(episodes.map(episode =>
          mean(episode.cycles.slice(stage.cycle - 1, through).map(cycle => excess(cycle, control)))), bootstrap) })),
      }
    }),
    ...(sameModelCycles > 0 && { sameModelAdaptation: { cyclesPerWindow: sameModelCycles,
      first: { from: 1, through: sameModelCycles }, last: { from: lastThrough - sameModelCycles + 1, through: lastThrough },
      verifiedMinusControl: controls.map(control => ({ control, ...bootstrapMean(episodes.map(episode =>
        mean(episode.cycles.slice(lastThrough - sameModelCycles, lastThrough).map(cycle => excess(cycle, control)))
          - mean(episode.cycles.slice(0, sameModelCycles).map(cycle => excess(cycle, control)))), bootstrap) })),
    } }),
  }
}

export function memoryStudySummary(episodes: readonly SummaryEpisode[], plan: Plan) {
  const bootstrap = { seed: plan.analysisSeed, resamples: plan.resamples }
  const comparisons = (arm: 'retrieval' | 'disabled') => {
    const excess = (cycle: typeof episodes[number]['cycles'][number]) => cycle.arms.verified.score.regret - cycle.arms[arm].score.regret
    return {
      cumulativeRegret: bootstrapMean(episodes.map(episode => episode.cycles.reduce((sum, cycle) => sum + excess(cycle), 0)), bootstrap),
      postPublicationCycleRegret: bootstrapMean(episodes.map(episode => mean(episode.cycles.filter(cycle => cycle.context.world.age >= 2)
        .map(excess))), bootstrap),
      adaptation: bootstrapMean(episodes.map(episode => {
        const midway = Math.floor(episode.cycles.length / 2)
        return mean(episode.cycles.slice(midway).map(excess)) - mean(episode.cycles.slice(0, midway).map(excess))
      }), bootstrap),
    }
  }
  const summaries = memoryArms.map(arm => {
    const cycles = episodes.flatMap(episode => episode.cycles)
    const memoWindow = cycles.filter(cycle => cycle.context.world.age >= 1)
    const incorrectCommitments = memoWindow.filter(cycle => cycle.arms[arm].score.wrong).length
    return { arm, meanLossPerCycle: mean(cycles.map(cycle => cycle.arms[arm].score.loss)),
      meanRegretPerCycle: mean(cycles.map(cycle => cycle.arms[arm].score.regret)),
      firstLoopError: mean(episodes.map(episode => Number(episode.cycles[0].arms[arm].score.wrong))),
      invalidDecisions: cycles.filter(cycle => !cycle.arms[arm].decision.judgment).length,
      incorrectCommitments, memoWindowCycles: memoWindow.length, falseMemoAlignment: incorrectCommitments / memoWindow.length }
  })
  return { armStatistics: summaries, verifiedMinusRetrieval: comparisons('retrieval'), verifiedMinusDisabled: comparisons('disabled'),
    ...((plan.rotations || plan.supersededSourceSeeds || plan.npmHistories || plan.ibtracsHistories) && { extended: extendedMemorySummary(episodes, plan) }) }
}

export function prepareMemoryEpisodes(plan: Plan) {
  const seeds = [...plan.calibrationSeeds, ...plan.holdoutSeeds]
  if (new Set(seeds).size !== seeds.length) throw new Error('Calibration and holdout episode seeds must be unique and disjoint.')
  const stale = plan.supersededSourceSeeds ?? []
  if (new Set(stale).size !== stale.length || stale.some(seed => !plan.holdoutSeeds.includes(seed))) {
    throw new Error('Choose distinct supersession cases from the holdout seeds.')
  }
  if (plan.ibtracsHistories && (plan.npmHistories || stale.length)) throw new Error('Choose a single source design for the memory experiment.')
  const requiredRevisions = Math.ceil(plan.cycles / memoryRevisionInterval)
  const npmHistories = new Map<number, ReturnType<typeof prepareNpmHistory>>()
  if (plan.npmHistories) {
    const owners = new Set(plan.npmHistories.map(history => history.repository.split('/')[0]))
    const packages = new Set(plan.npmHistories.map(history => history.packageName))
    if (stale.length || plan.npmHistories.length !== seeds.length || owners.size !== seeds.length || packages.size !== seeds.length) {
      throw new Error('Use a separate package and source owner for every npm episode.')
    }
    for (const history of plan.npmHistories) {
      if (!seeds.includes(history.seed) || npmHistories.has(history.seed) || history.releases.length < requiredRevisions) {
        throw new Error('Each npm episode must cover its planned cycles with a registered seed and distinct releases.')
      }
      npmHistories.set(history.seed, prepareNpmHistory(history))
    }
  }
  const windHistories = new Map<number, ReturnType<typeof prepareIbtracsHistory>>()
  if (plan.ibtracsHistories) {
    const storms = new Set(plan.ibtracsHistories.map(history => history.storm))
    if (plan.ibtracsHistories.length !== seeds.length || storms.size !== seeds.length) throw new Error('Use a distinct storm for each IBTrACS episode.')
    for (const history of plan.ibtracsHistories) {
      if (!seeds.includes(history.seed) || windHistories.has(history.seed) || history.observations.length < requiredRevisions) {
        throw new Error('Each IBTrACS episode must cover its planned cycles with a registered seed and distinct observations.')
      }
      windHistories.set(history.seed, prepareIbtracsHistory(history))
    }
  }
  return (seed: number, corpus?: MemoryCorpus) => {
    const wind = windHistories.get(seed)
    if (wind) return createIbtracsMemoryEpisode(wind)
    const history = npmHistories.get(seed)
    return history ? createNpmMemoryEpisode(history) : createMemoryEpisode(seed, corpus)
  }
}

export async function runMemoryExperiment(plan: Plan, credentials: NodeJS.ProcessEnv, signal: AbortSignal, checkpoint?: MemoryCheckpoint) {
  const openEpisode = prepareMemoryEpisodes(plan)
  const members = memoryInstitutionSize
  const stages = memorySchedule(plan).map(stage => ({ ...stage, connect: connectMeteredRoute(stage.route, stage.model, credentials) }))
  const extended = connectMeteredRoute(orgRouteSchema.parse({ ...plan.route,
    maxInputTokens: members * plan.route.maxInputTokens, maxOutputTokens: members * plan.route.maxOutputTokens }), plan.model, credentials)
  const limit = { ...zeroUsage }
  const { choices } = memoryRequest(plan, 0, {}, memoryChoices(0, 1))
  const constraint = choices ? { choices } : undefined
  add(limit, extended(assessment, '{}', constraint).limit, plan.calibrationSeeds.length * 2)
  for (const stage of stages) {
    add(limit, stage.connect(assessment, '{}', constraint).limit,
      plan.holdoutSeeds.length * (stage.through - stage.cycle + 1) * members * memoryArms.length)
  }
  if (over(limit, plan.totalBudget)) throw new Error('The study budget does not cover all preregistered inference calls.')

  const { active, budgetBreach, used, infer, institutionalDecision, episodes } = createMemoryDecisionRunner(plan, signal, plan.experimentConcurrency, checkpoint)

  const calibration = await episodes(plan.calibrationSeeds, async seed => {
    const environment = openEpisode(seed)
    try {
      const decisions = []
      for (let cycle = 1; cycle <= 2 && !active.aborted; cycle++) {
        const context = environment.next(cycle)
        const decision = await infer(stages[0], extended, 'single', { ...context.observation, retrievedHistory: [] },
          memoryChoices(0, cycle), 'calibration/' + seed + '/' + cycle)
        decisions.push({ decision, score: assessMemoryAction(context.world, decision.judgment?.action ?? 'defer') })
      }
      return { seed, decisions }
    } finally { environment.close() }
  })
  const calibrated = calibration.length === plan.calibrationSeeds.length
    && calibration.every(episode => episode.decisions.length === 2 && episode.decisions.every(entry => entry.decision.judgment))
  const earlyAccuracy = calibrated ? [0, 1].map(index => mean(calibration.map(episode => Number(episode.decisions[index].score.correct)))) : undefined
  const eligible = earlyAccuracy !== undefined && earlyAccuracy.every(accuracy => accuracy <= plan.earlyAccuracyCeiling)

  const holdout = eligible ? await episodes(plan.holdoutSeeds, async seed => {
    const environment = openEpisode(seed, memoryCorpusFor(plan, seed))
    try {
      const cycles = []
      for (let cycle = 1; cycle <= plan.cycles && !active.aborted; cycle++) {
        const context = environment.next(cycle)
        const stage = stages.find(period => period.through >= cycle)!
        const choices = memoryChoices(seed, cycle)
        const arms = {} as Record<MemoryArm, Awaited<ReturnType<typeof institutionalDecision>>>
        const order = memoryArms.map((_, slot) => memoryArms[(slot + seed + cycle) % memoryArms.length])
        const runArm = async (arm: MemoryArm) => {
          arms[arm] = await institutionalDecision(stage, { ...context.observation, retrievedHistory: context.contexts[arm] },
            context.world, choices, 'holdout/' + seed + '/' + cycle + '/' + arm)
        }
        if (plan.parallelArms) await settleMemoryWork(order.map(runArm))
        else for (const arm of order) await runArm(arm)
        cycles.push({ context, arms })
      }
      return { seed, cycles, ...environment.records() }
    } finally { environment.close() }
  }) : []
  const complete = calibrated && !active.aborted && (!eligible || (holdout.length === plan.holdoutSeeds.length
    && holdout.every(episode => episode.cycles.length === plan.cycles)))
  const earlyRegret = calibrated ? [0, 1].map(index => mean(calibration.map(episode => episode.decisions[index].score.regret))) : undefined
  return { version: 1, configHash: hashJson(plan), complete, eligible, earlyAccuracy, earlyRegret, used, budgetBreach: budgetBreach.aborted,
    calibration, holdout, summary: complete && eligible ? memoryStudySummary(holdout, plan) : undefined }
}
