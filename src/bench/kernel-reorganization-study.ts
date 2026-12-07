import { z } from 'zod'
import { hashJson } from '../kernel/canonical.js'
import type { OrgEvent, ReorganizationPlan, Submission } from '../kernel/events.js'
import { applyRecord, makeRecord } from '../kernel/journal.js'
import type { JournalRecord, JournalSnapshot } from '../kernel/journal.js'
import { nextReorganization } from '../kernel/reorganization.js'
import { defineOrg, zeroUsage } from '../kernel/spec.js'
import type { OrgSpec } from '../kernel/spec.js'
import { compileOrganization, orgCompilationSchema } from '../runtime/org-compiler.js'
import { compileReorganization, reorganizationEvidenceProfile } from '../runtime/org-reorganization.js'
import {
  environmentKind, initialControlState, observeEnvironment, stepEnvironment, summarizeTrajectory,
} from './continuing-environments.js'
import type { ControlAction, EnvironmentOptions } from './continuing-environments.js'
import { scoreReading } from './continuing-signals.js'
import type { ContinuingObservation } from './continuing-signals.js'
import { bootstrapMean, mean } from './statistics.js'

const seed = z.number().int().min(0).max(0xffffffff)
const seeds = z.array(seed).min(20).max(256)
export const kernelReorganizationStudySchema = z.strictObject({
  version: z.literal(1), environment: environmentKind,
  earlyGateSeeds: seeds, calibrationSeeds: seeds, holdoutSeeds: seeds,
  rounds: z.number().int().min(8).max(24), feedbackDelay: z.number().int().min(2).max(4),
  shockProbability: z.number().positive().max(0.5), earlySuccessCeiling: z.number().min(0.5).max(0.6),
  minimumConditionalCases: z.number().int().min(8).max(128), maxConditionalError: z.number().positive().max(0.8),
  analysisSeed: seed, confidenceResamples: z.number().int().min(1_000).max(20_000),
}).refine(plan => {
  const all = [...plan.earlyGateSeeds, ...plan.calibrationSeeds, ...plan.holdoutSeeds]
  return new Set(all).size === all.length && 2 * plan.minimumConditionalCases <= plan.calibrationSeeds.length
}, 'Use disjoint episode seeds and enough calibration episodes for both conditional cohorts.')
type Plan = z.infer<typeof kernelReorganizationStudySchema>

const roles = [
  { id: 'packet', kind: 'author' }, { id: 'primary', kind: 'reviewer' }, { id: 'secondary', kind: 'reviewer' },
  { id: 'defer', kind: 'reviewer' }, { id: 'handoff', kind: 'reviewer' },
].map(role => ({ ...role, name: role.id, family: role.id, model: 'synthetic-reading-v1', route: 'simulated', instruction: 'Read the assigned coded signal.' }))
function studySpec(last: 'defer' | 'handoff') {
  return defineOrg({ version: 1, id: 'continuing-institution', name: 'Continuing institution',
    roles: roles.filter(role => role.id !== (last === 'defer' ? 'handoff' : 'defer')),
    phases: [
      { id: 'packet', kind: 'draft', visibility: 'self-only', participants: ['packet'] },
      { id: 'screen', kind: 'review', visibility: 'evidence-only', participants: ['primary', 'secondary'] },
      { id: 'decision', kind: 'review', visibility: 'evidence-only', participants: [last] },
    ], budget: { ...zeroUsage, inputTokens: 3, inferenceCalls: 4 },
    adjudication: { minimumApprovals: 2, minimumFamilies: 2, requireSupportingEvidence: false },
  })
}
const fixedTwo = studySpec('defer')
const fixedThree = studySpec('handoff')
const reading = new Map([['primary', 0], ['secondary', 1], ['handoff', 2]])
function select(observation: ContinuingObservation, source: number) {
  const score = scoreReading(observation, source)
  return score === 0 ? (observation.observations[source].code === 'north' ? 'a' : 'b') : score > 0 ? 'a' : 'b'
}
const rule = { id: 'consult-handoff', from: hashJson(fixedTwo), afterPhase: 'screen',
  trigger: { kind: 'disagreement' as const, minimumPerSide: 1 } }

function kernelChoice(run: string, spec: OrgSpec, observation: ContinuingObservation, reorganization?: ReorganizationPlan) {
  const records: JournalRecord[] = []
  let frame: JournalSnapshot | undefined
  function append(event: OrgEvent) {
    const sequence = records.length + 1
    const record = makeRecord({ version: 1, run, sequence, id: 'event-' + sequence, at: sequence, previous: frame?.head.hash ?? null, event })
    frame = applyRecord(frame, record)
    records.push(record)
  }
  const artifact = { ref: 'observation.json', sha256: hashJson(observation) }
  append({ type: 'run.opened', spec, artifact, objective: 'Choose which action to take based on the assigned readings.', reorganization })
  const saved = () => frame!.state
  while (saved().status === 'running') {
    const start = saved()
    const phase = start.spec.phases[start.phase]
    for (const role of phase.participants) {
      const source = reading.get(role)
      const signal = source === undefined ? undefined : select(observation, source)
      const submitted: Submission = role === 'packet' ? { kind: 'claim', text: 'The observation packet is pinned.', evidence: [] }
        : { kind: 'assessment', verdict: signal === 'a' ? 'approve' : signal === 'b' ? 'reject' : 'abstain',
          text: signal ? 'The assigned reading favors action ' + signal + '.' : 'Close without an additional reading.', evidence: [] }
      const usage = { ...zeroUsage, inferenceCalls: 1, inputTokens: source === undefined ? 0 : 1 }
      const id = 'request-' + role
      append({ type: 'budget.reserved', id, role, limit: usage })
      append({ type: 'inference.completed', id, accounting: 'measured', usage, result: { kind: 'report', submission: submitted },
        receipt: { provider: 'simulated', model: 'synthetic-reading-v1', requestHash: hashJson({ artifact, role }), durationMs: 0 } })
    }
    append({ type: 'phase.closed', phase: phase.id, reorganization: nextReorganization(saved())?.id })
  }
  const state = saved()
  const votes = state.outcomes.flatMap(({ outcome }) => outcome.kind === 'assessment' ? [outcome.verdict] : [])
  const rejects = votes.filter(verdict => verdict === 'reject').length
  const action: ControlAction = state.decision?.verdict === 'approved' ? 'a' : rejects >= 2 ? 'b' : 'hedge'
  const split = votes[0] !== votes[1]
  return { action, split, readings: state.spent.inputTokens, calls: state.spent.inferenceCalls,
    reorganized: state.reorganizationHistory.length !== 0, head: records.at(-1)!.hash, records }
}

function trajectory(world: EnvironmentOptions, plan: Plan, arm: 'two' | 'three' | 'adaptive', reorganization?: ReorganizationPlan,
  capture?: (records: JournalRecord[]) => void, stopAfterSplit = false) {
  let state = initialControlState()
  const cycles = []
  for (let index = 0; index < plan.rounds; index++) {
    const { records, ...control } = kernelChoice(`${arm}-${world.seed}-${state.round}`, arm === 'three' ? fixedThree : fixedTwo,
      observeEnvironment(world, state), reorganization)
    state = stepEnvironment(world, state, control.action)
    cycles.push({ ...control, transition: state.history.at(-1)! })
    if (control.reorganized) capture?.(records)
    if (stopAfterSplit && state.round - 1 >= plan.feedbackDelay + 3 && control.split) break
  }
  return { ...summarizeTrajectory(state.history), cycles,
    readings: cycles.reduce((total, cycle) => total + cycle.readings, 0),
    calls: cycles.reduce((total, cycle) => total + cycle.calls, 0), changes: cycles.filter(cycle => cycle.reorganized).length }
}

export function runKernelReorganizationStudy(plan: Plan) {
  const world = (seed: number): EnvironmentOptions => ({ kind: plan.environment, seed, shockProbability: plan.shockProbability, feedbackDelay: plan.feedbackDelay })
  const gate = plan.earlyGateSeeds.map(seed => {
    let state = initialControlState()
    for (let index = 0; index < 2; index++) state = stepEnvironment(world(seed), state, select(observeEnvironment(world(seed), state), 0))
    return { seed, first: state.history[0].favorable, second: state.history[1].favorable }
  })
  const early = { first: mean(gate.map(item => Number(item.first))), second: mean(gate.map(item => Number(item.second))) }
  const calibration = plan.calibrationSeeds.map(seed => {
    const result = trajectory(world(seed), plan, 'three', undefined, undefined, true)
    const candidate = result.cycles.at(-1)!
    return { seed, sample: candidate.split && candidate.transition.round >= plan.feedbackDelay + 3 ? candidate : null }
  })
  const samples = calibration.flatMap(item => item.sample ? [item.sample] : [])
  const clean = samples.filter(sample => sample.transition.preferred === 'a')
  const flawed = samples.filter(sample => sample.transition.preferred === 'b')
  const evidenceProfile = hashJson({ version: 1, environment: plan.environment, policy: 'signed-readings', calibration: 'first-warm-disagreement' })
  const scope = reorganizationEvidenceProfile(evidenceProfile, rule)
  const compilation = orgCompilationSchema.parse({
    version: 1, workload: plan.environment, evidenceProfile: scope, availableRoutes: ['simulated'], budget: fixedTwo.budget,
    maxP95LatencyMs: 1, maxFalseApproval: plan.maxConditionalError, maxFalseRejection: plan.maxConditionalError,
    candidates: [{ spec: fixedThree, ...(Math.min(clean.length, flawed.length) >= plan.minimumConditionalCases && { calibration: {
      specHash: hashJson(fixedThree), workload: plan.environment, evidenceProfile: scope, datasetHash: hashJson(calibration),
      clean: { count: clean.length, errors: clean.filter(sample => sample.action !== 'a').length },
      flawed: { count: flawed.length, errors: flawed.filter(sample => sample.action === 'a').length }, p95LatencyMs: 0, meanCostMicros: 0,
    } }) }],
  })
  const qualification = compileOrganization(compilation, 1)
  const eligible = qualification.selection !== undefined && Math.max(early.first, early.second) <= plan.earlySuccessCeiling
  const input = { version: 1 as const, evidenceProfile, maximumChanges: 1, rules: [{ ...rule, compilation: { plan: compilation, planHash: hashJson(compilation) } }] }
  const reorganization = eligible ? compileReorganization(fixedTwo, input) : undefined
  let sampleJournal: JournalRecord[] | undefined
  const episodes = reorganization ? plan.holdoutSeeds.map(seed => ({ seed,
    two: trajectory(world(seed), plan, 'two'), three: trajectory(world(seed), plan, 'three'),
    adaptive: trajectory(world(seed), plan, 'adaptive', reorganization, records => { sampleJournal ??= records }),
  })) : []
  const options = { seed: plan.analysisSeed, resamples: plan.confidenceResamples, alpha: 0.05 / 4 }
  const contrasts = eligible ? (['two', 'three'] as const).map(control => ({ control,
    pairedLoss: bootstrapMean(episodes.map(episode => episode.adaptive.cumulativeLoss - episode[control].cumulativeLoss), options),
    pairedReadings: bootstrapMean(episodes.map(episode => episode.adaptive.readings - episode[control].readings), options),
    differingActions: episodes.reduce((total, episode) => total + episode.adaptive.cycles.filter((cycle, i) => cycle.action !== episode[control].cycles[i].action).length, 0),
  })) : []
  return { version: 1, complete: true, configHash: hashJson(plan), eligible, early, gate, calibration,
    conditionalCases: { clean: clean.length, flawed: flawed.length }, qualification, input, sampleJournal, episodes, contrasts }
}
