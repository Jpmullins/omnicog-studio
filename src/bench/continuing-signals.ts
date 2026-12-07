import type { observeEnvironment } from './continuing-environments.js'
import { jeffreys, logOdds } from './statistics.js'

export type ContinuingObservation = ReturnType<typeof observeEnvironment>

export function scoreReading(observation: ContinuingObservation, source: number) {
  const matches = observation.delayedFeedback.filter(entry => (entry.readings[source].code === 'north') === (entry.preferred === 'a')).length
  const weight = observation.delayedFeedback.length ? logOdds(jeffreys(matches, observation.delayedFeedback.length)) : 1
  return observation.observations[source].code === 'north' ? weight : -weight
}
