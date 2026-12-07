import { z } from 'zod'
import { checkedMemoryProof, memoryRevisionInterval, openCheckedMemoryHistory } from './memory-environment.js'

const observationSchema = z.strictObject({ observedUtc: z.iso.datetime(), windKnots: z.number().int().min(5).max(250) })
export const ibtracsMemoryHistory = z.strictObject({
  seed: z.number().int().min(0).max(0xffffffff),
  storm: z.string().regex(/^\d{7}[NS]\d{5}$/),
  observations: z.array(observationSchema).min(1).max(Math.ceil(100 / memoryRevisionInterval)),
})
type IbtracsHistory = z.infer<typeof ibtracsMemoryHistory>
const cutoffSchedule = [40, 40, 40, 50, 64, 34]
const windColumn = 'wind_knots'
const rules = 'Decide whether the current archived wind estimate warrants a high-wind catalog label. Release the label when the estimate in knots is at or above the cutoff and hold it when the estimate is below. Defer when the current estimate is uncertain. Older revisions describe earlier observations. The current check becomes available two cycles after the active observation changes.'

export function windLabelAction(windKnots: number, cutoffKnots: number): 'release' | 'hold' {
  return windKnots >= cutoffKnots ? 'release' : 'hold'
}

export function prepareIbtracsHistory(history: IbtracsHistory) {
  const times = history.observations.map(observation => Date.parse(observation.observedUtc))
  if (times.some((time, index) => !Number.isFinite(time) || (index > 0 && time <= times[index - 1]))) {
    throw new Error('Each IBTrACS history needs distinct observations ordered by UTC time.')
  }
  const proofs = history.observations.map(({ observedUtc, windKnots }, index) => {
    const artifactText = `storm,observed_utc,${windColumn}\n${history.storm},${observedUtc},${windKnots}\n`
    const check = { id: 'wind-estimate', kind: 'csv-integer-total' as const, column: windColumn, expected: String(windKnots) }
    return checkedMemoryProof({ organization: 'ibtracs-episode-' + history.seed, revision: index + 1, artifactText, artifactRef: 'active-observation',
      archiveName: 'IBTrACS wind history', objective: 'Verify the archived wind estimate in knots.',
      instruction: 'Verify the reported wind value in the pinned IBTrACS projection.', claim: 'The archived wind estimate is ' + windKnots + ' knots.',
      review: 'The checked source supports the stated wind estimate.', check })
  })
  return { ...history, proofs }
}

export function createIbtracsMemoryEpisode(history: ReturnType<typeof prepareIbtracsHistory>) {
  const scope = { organization: 'ibtracs-episode-' + history.seed, subject: 'archived-wind-estimate' }
  const source = openCheckedMemoryHistory(scope, history.proofs, (fact, revision) => {
    if (fact.predicate !== 'csv-integer-total' || fact.column !== windColumn) throw new Error('The source did not record an IBTrACS wind estimate.')
    return { revision, windKnots: Number(fact.value), source: 'checked observation' as const }
  })
  return {
    ...source,
    next(cycle: number) {
      const { revision, age, proof, contexts } = source.next(cycle)
      const cutoffKnots = cutoffSchedule[age]
      const windKnots = Number(proof.check.expected)
      const preferred = windLabelAction(windKnots, cutoffKnots)
      const observation = { revision, cycle, cutoffKnots, rules }
      const world = { cycle, revision, age, cutoffKnots, windKnots, preferred, shock: false }
      return { world, observation, contexts }
    },
  }
}
