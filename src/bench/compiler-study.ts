import { z } from 'zod'
import { hashJson } from '../kernel/canonical.js'
import { charterPolicyTrainingSchema, chooseCharterPolicy, fitCharterPolicy } from '../runtime/org-policy.js'
import {
  compareWithInformedControl, environmentKind, initialControlState, observeEnvironment, stepEnvironment, summarizeTrajectory,
} from './continuing-environments.js'
import type { ControlAction, EnvironmentKind, EnvironmentOptions } from './continuing-environments.js'
import { scoreReading as score } from './continuing-signals.js'
import type { ContinuingObservation as Observation } from './continuing-signals.js'
import { bootstrapMean, mean } from './statistics.js'

const seed = z.number().int().min(0).max(0xffffffff)
const seeds = z.array(seed).min(20).max(256)
export const compilerStudySchema = z.strictObject({
  version: z.literal(1), development: environmentKind, holdout: environmentKind,
  developmentSeeds: seeds, earlyGateSeeds: seeds, holdoutSeeds: seeds,
  rounds: z.number().int().min(8).max(32), feedbackDelay: z.number().int().min(2).max(4),
  shockProbability: z.number().positive().max(0.5), earlySuccessCeiling: z.number().min(0.5).max(0.6),
  minimumEpisodes: z.number().int().min(5).max(256), shrinkage: z.number().int().min(1).max(128),
  readingCostMilli: z.number().int().min(0).max(10_000), analysisSeed: seed,
  confidenceResamples: z.number().int().min(1_000).max(20_000),
}).refine(plan => {
  const seeds = [...plan.developmentSeeds, ...plan.earlyGateSeeds, ...plan.holdoutSeeds]
  return plan.development !== plan.holdout && plan.minimumEpisodes <= plan.developmentSeeds.length && new Set(seeds).size === seeds.length
}, 'Use disjoint seeds, different development and holdout families, and enough development episodes.')
type Study = z.infer<typeof compilerStudySchema>

// These IDs describe simulated controllers whose cost is a reading allowance.
const controllers = [1, 2, 3].map(readings => ({ readings, hash: hashJson({ version: 1, readings, controller: 'calibrated-readings' }) }))
const featureProfile = hashJson({ version: 1, context: 'primary-prediction-relative-to-latest-visible-feedback' })

function context(observation: Observation) {
  if (observation.delayedFeedback.length < 3) return 'cold'
  const latest = observation.delayedFeedback.at(-1)!.preferred
  return (score(observation, 0) >= 0 ? 'a' : 'b') === latest ? 'aligned' : 'changed'
}

function act(observation: Observation, readings: number): ControlAction {
  let weight = score(observation, 0)
  if (readings > 1) {
    if (observation.delayedFeedback.length === 0) return 'hedge'
    weight += score(observation, 1)
    if (readings > 2) weight += score(observation, 2) * 0.6
    weight += observation.delayedFeedback.at(-1)!.preferred === 'a' ? 0.45 : -0.45
    if (Math.abs(weight) < 0.5) return 'hedge'
  }
  return weight >= 0 ? 'a' : 'b'
}

const worldFor = (plan: Study, kind: EnvironmentKind, seed: number): EnvironmentOptions => ({
  kind, seed, shockProbability: plan.shockProbability, feedbackDelay: plan.feedbackDelay,
})

function developmentEpisode(world: EnvironmentOptions, plan: Study) {
  let state = initialControlState()
  const lossesByContext = new Map<string, number[][]>()
  for (let round = 0; round < plan.rounds; round++) {
    const observation = observeEnvironment(world, state)
    const key = context(observation)
    const observations = lossesByContext.get(key) ?? []
    const alternatives = controllers.map(controller => stepEnvironment(world, state, act(observation, controller.readings)))
    observations.push(alternatives.map((next, index) => next.history.at(-1)!.loss * 1_000 + plan.readingCostMilli * controllers[index].readings))
    lossesByContext.set(key, observations)
    state = alternatives[0]
  }
  return {
    id: hashJson(world), workload: world.kind,
    contexts: [...lossesByContext].map(([context, observations]) => ({
      context, losses: controllers.map(({ hash }, index) => ({
        specHash: hash, lossMilli: Math.round(mean(observations.map(row => row[index]))),
      })),
    })),
  }
}

function trajectory(world: EnvironmentOptions, rounds: number, choose: (context: string) => number, oracleLoss?: number) {
  let state = initialControlState()
  let totalReadings = 0
  let reallocations = 0
  let previous: number | undefined
  const trace = []
  for (let round = 0; round < rounds; round++) {
    const observation = observeEnvironment(world, state)
    const bucket = context(observation)
    const readings = choose(bucket)
    totalReadings += readings
    if (previous !== undefined && previous !== readings) reallocations++
    previous = readings
    state = stepEnvironment(world, state, act(observation, readings))
    trace.push({ context: bucket, readings, outcome: state.history.at(-1)! })
  }
  const summary = summarizeTrajectory(state.history)
  return { ...summary, totalReadings, reallocations, trace,
    ...(oracleLoss !== undefined && { regret: summary.cumulativeLoss - oracleLoss }) }
}

export function runCompilerStudy(plan: Study) {
  const training = charterPolicyTrainingSchema.parse({
    version: 1, featureProfile, minimumEpisodes: plan.minimumEpisodes, shrinkage: plan.shrinkage,
    candidates: controllers.map(controller => controller.hash),
    episodes: plan.developmentSeeds.map(seed => developmentEpisode(worldFor(plan, plan.development, seed), plan)),
  })
  const policy = fitCharterPolicy(training)
  const qualified = new Set(policy.candidates)
  const learned = (bucket: string) => {
    const chosen = chooseCharterPolicy(policy, bucket, qualified)
    return controllers.find(controller => controller.hash === chosen)?.readings ?? 1
  }
  const gate = plan.earlyGateSeeds.map(seed => {
    const baseline = trajectory(worldFor(plan, plan.holdout, seed), 2, () => 1)
    return { seed, first: baseline.trace[0].outcome.favorable, second: baseline.trace[1].outcome.favorable }
  })
  const early = { first: mean(gate.map(row => +row.first)), second: mean(gate.map(row => +row.second)) }
  const eligible = Math.max(early.first, early.second) <= plan.earlySuccessCeiling
  const episodes = eligible ? plan.holdoutSeeds.map(seed => {
    const world = worldFor(plan, plan.holdout, seed)
    const oracle = summarizeTrajectory(compareWithInformedControl(world, plan.rounds).history).cumulativeLoss
    return { seed, oracle, learned: trajectory(world, plan.rounds, learned, oracle),
      static: controllers.map(({ readings }) => trajectory(world, plan.rounds, () => readings, oracle)) }
  }) : []
  const contrasts = eligible ? controllers.map(({ readings }, index) => {
    const paired = { seed: plan.analysisSeed, resamples: plan.confidenceResamples, alpha: 0.05 / (2 * controllers.length) }
    const loss = bootstrapMean(episodes.map(row => row.learned.cumulativeLoss - row.static[index].cumulativeLoss), paired)
    const resource = bootstrapMean(episodes.map(row => row.learned.totalReadings - row.static[index].totalReadings), paired)
    const lossUpper = loss.interval![1]
    const resourceUpper = resource.interval![1]
    return { fixedReadings: readings, pairedLoss: loss, pairedReadings: resource,
      observedPareto: loss.estimate <= 0 && resource.estimate <= 0 && (loss.estimate < 0 || resource.estimate < 0),
      intervalPareto: lossUpper <= 0 && resourceUpper <= 0 && (lossUpper < 0 || resourceUpper < 0) }
  }) : []
  return { version: 1, complete: true, configHash: hashJson(plan), controllers, training, policy, policyHash: hashJson(policy),
    early, gate, eligible, episodes, contrasts }
}
