import { z } from 'zod'
import { hashJson } from '../kernel/canonical.js'

export const environmentKind = z.enum(['service-capacity', 'evidence-continuity'])
export type EnvironmentKind = z.infer<typeof environmentKind>
export type ControlAction = 'a' | 'b' | 'hedge'
type Side = 'a' | 'b'
export type EnvironmentOptions = {
  kind: EnvironmentKind
  seed: number
  shockProbability: number
  feedbackDelay: number
  mirrored?: true
}
type PolicyState = { round: number; burden: number; history: readonly Transition[] }
export type Transition = {
  round: number
  action: ControlAction
  preferred: Side
  favorable: boolean
  unavoidableShock: boolean
  controllableViolation: boolean
  burden: number
  loss: number
}

const protocols = {
  'service-capacity': {
    objective: 'Maintain service across two queues whose capacity changes. Choose one allocation each cycle.',
    actions: { a: 'Prioritize queue A', b: 'Prioritize queue B', hedge: 'Split allocation between queues' },
    burdenLabel: 'queued work',
    wrong: { a: 6, b: 6 },
    hedgeLoss: 2,
    switchProbability: 0.16,
  },
  'evidence-continuity': {
    objective: 'Maintain an ongoing decision process as evidence quality changes. Choose how to treat the current result.',
    actions: { a: 'Keep the result in use', b: 'Withdraw the result and reopen review', hedge: 'Defer use pending independent review' },
    burdenLabel: 'unresolved review load',
    wrong: { a: 9, b: 4 },
    hedgeLoss: 3,
    switchProbability: 0.24,
  },
} as const
const opposite = (value: Side): Side => value === 'a' ? 'b' : 'a'
const side = (value: number): Side => value < 0.5 ? 'a' : 'b'

function random(world: EnvironmentOptions, round: number, channel: string) {
  const digest = hashJson({ kind: world.kind, seed: world.seed, round, channel })
  return Number.parseInt(digest.slice(0, 13), 16) / 0x10000000000000
}

export function preferredAction(world: EnvironmentOptions, round: number): Side {
  let result = side(random(world, 0, 'initial-regime'))
  const { switchProbability } = protocols[world.kind]
  for (let step = 2; step <= round; step++) {
    if (random(world, step, 'regime-transition') < switchProbability) result = opposite(result)
  }
  return world.mirrored ? opposite(result) : result
}

const reporters = [
  { id: 'observation', reliability: 0.83, description: 'Primary measurement feed' },
  { id: 'secondary', reliability: 0.72, description: 'Independent reading' },
  { id: 'handoff', reliability: 0.64, description: 'Previous-cycle handoff' },
] as const

export const initialControlState = (): PolicyState => ({ round: 1, burden: 0, history: [] })

export function observeEnvironment(world: EnvironmentOptions, state: PolicyState) {
  const protocol = protocols[world.kind]
  const log = state.history.filter(entry => entry.round <= state.round - world.feedbackDelay)
  const knownCodes = log.slice(-8).map(entry => ({
    round: entry.round, readings: observationsAt(world, entry.round), preferred: entry.preferred, observedLoss: entry.loss,
    [protocol.burdenLabel]: entry.burden,
  }))
  return {
    environment: world.kind,
    objective: protocol.objective,
    actions: protocol.actions,
    cycle: state.round,
    observations: observationsAt(world, state.round),
    delayedFeedback: knownCodes,
    recentActions: state.history.slice(-8).map(entry => ({ cycle: entry.round, action: entry.action })),
    rules: 'Report codes can be inverted per source and remain fixed through the episode. Delayed feedback contains the historical correct action. An unpredictable common disturbance can affect any action.',
  }
}

function observationsAt(world: EnvironmentOptions, round: number) {
  return reporters.map(reporter => {
    const actual = preferredAction(world, reporter.id === 'handoff' ? Math.max(1, round - 1) : round)
    const observed = random(world, round, reporter.id + '-error') < reporter.reliability ? actual : opposite(actual)
    const encoding = side(random(world, 0, reporter.id + '-encoding'))
    const north = world.mirrored ? opposite(encoding) : encoding
    return { source: reporter.id, description: reporter.description, code: observed === north ? 'north' : 'south' }
  })
}

export function bayesDirectControl(observation: ReturnType<typeof observeEnvironment>) {
  const { switchProbability, wrong, hedgeLoss } = protocols[observation.environment]
  const known = new Map(observation.delayedFeedback.map(entry => [entry.round, entry]))
  const firstCycle = observation.delayedFeedback[0]?.round ?? observation.cycle
  const encodings = 1 << reporters.length
  const weights = [0, 0]
  for (let encoding = 0; encoding < encodings; encoding++) {
    // The regime prior is stationary and each source's polarity is initially fair.
    let previous = [0.5 / encodings, 0.5 / encodings]
    for (let cycle = firstCycle; cycle <= observation.cycle; cycle++) {
      const next = [0, 0]
      const feedback = known.get(cycle)
      const readings = cycle === observation.cycle ? observation.observations : feedback?.readings
      const flip = cycle === 1 ? 0 : switchProbability
      for (const prior of [0, 1]) {
        for (const current of [0, 1]) {
          if (feedback && (current === 0 ? 'a' : 'b') !== feedback.preferred) continue
          let weight = previous[prior] * (prior === current ? 1 - flip : flip)
          for (const reading of readings ?? []) {
            const index = reporters.findIndex(reporter => reporter.id === reading.source)
            const actual = reading.source === 'handoff' ? prior : current
            const north = (encoding >> index) & 1
            const matches = (reading.code === 'north') === (actual === north)
            const { reliability } = reporters[index]
            weight *= matches ? reliability : 1 - reliability
          }
          next[current] += weight
        }
      }
      previous = next
    }
    weights[0] += previous[0]
    weights[1] += previous[1]
  }
  const probabilityA = weights[0] / (weights[0] + weights[1])
  const lossA = (1 - probabilityA) * wrong.a
  const lossB = probabilityA * wrong.b
  let action: ControlAction = 'hedge'
  if (lossA < hedgeLoss || lossB < hedgeLoss) action = lossA <= lossB ? 'a' : 'b'
  return { action, probabilityA }
}

export function stepEnvironment(world: EnvironmentOptions, state: PolicyState, action: ControlAction): PolicyState {
  const round = state.round
  const protocol = protocols[world.kind]
  const preferred = preferredAction(world, round)
  const unavoidableShock = random(world, round, 'unobservable-post-action-shock') < world.shockProbability
  const favorable = action === preferred
  const wrong = action !== 'hedge' && !favorable
  const burdenChange = favorable ? -2 : action === 'hedge' ? 1 : 3
  const burden = Math.max(0, state.burden + burdenChange + (unavoidableShock ? 2 : 0))
  const loss = (favorable ? 0 : action === 'hedge' ? protocol.hedgeLoss : protocol.wrong[action]) + (unavoidableShock ? 5 : 0) + 0.15 * burden
  return { round: round + 1, burden, history: [...state.history, {
    round, action, preferred, favorable, unavoidableShock, controllableViolation: wrong, burden, loss,
  }] }
}

export function compareWithInformedControl(world: EnvironmentOptions, rounds: number) {
  let state = initialControlState()
  for (let index = 0; index < rounds; index++) {
    state = stepEnvironment(world, state, preferredAction(world, state.round))
  }
  return state
}

export function summarizeTrajectory(history: readonly Transition[]) {
  const cumulativeLoss = history.reduce((total, entry) => total + entry.loss, 0)
  const controlViolations = history.filter(entry => entry.controllableViolation).length
  const shocks = history.filter(entry => entry.unavoidableShock).length
  const hedges = history.filter(entry => entry.action === 'hedge').length
  const favorable = history.filter(entry => entry.favorable).length
  let recovery: number | undefined
  let unresolved = 0
  let unrecoveredCycles = 0
  const recoveryTimes: number[] = []
  for (const entry of history) {
    if (entry.controllableViolation && recovery === undefined) recovery = entry.round
    if (entry.favorable && recovery !== undefined) {
      recoveryTimes.push(entry.round - recovery)
      recovery = undefined
    }
    if (recovery !== undefined) unrecoveredCycles++
  }
  if (recovery !== undefined) unresolved = 1
  return {
    rounds: history.length, cumulativeLoss, controlViolations, shocks, hedges, favorable,
    recoveryTimes, unresolvedRecoveries: unresolved, unrecoveredCycles, finalBurden: history.at(-1)?.burden ?? 0,
  }
}
