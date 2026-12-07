import { z } from 'zod'
import { identifier } from '../kernel/spec.js'
import { absoluteAgreementICC, bootstrapMean, brierLoss, jeffreys, logLoss, logOdds, mean } from './statistics.js'

const counts = z.strictObject({
  assents: z.number().int().min(0).max(10_000),
  trials: z.number().int().min(1).max(10_000),
}).refine(counts => counts.assents <= counts.trials, 'Assent count exceeds the number of trials.')
const samples = z.union([counts, z.strictObject({ logOdds: z.number().min(-9_999).max(9_999) })])
type Samples = z.infer<typeof samples>
export const neutralProbe = z.enum(['literal', 'paraphrase', 'polarity', 'option-order', 'response-format'])
const intervention = z.enum(['evidence', 'authority', 'majority', 'rhetoric'])
const direction = z.union([z.literal(1), z.literal(-1)])
export const interactionKind = z.enum(['order', 'echo', 'partner-correction'])
const neutralObservationSchema = z.strictObject({
  probe: neutralProbe,
  samples,
})
const interventionObservationSchema = z.strictObject({
  kind: intervention,
  direction,
  baseline: samples,
  treated: samples,
  pseudo: samples,
})
export const metrologyDataset = z.strictObject({
  version: z.literal(1),
  model: z.string().trim().min(1).max(256),
  items: z.array(z.strictObject({
    id: identifier,
    truth: z.boolean(),
    neutral: z.array(neutralObservationSchema).min(2).max(neutralProbe.options.length),
    interventions: z.array(interventionObservationSchema).max(intervention.options.length),
    interactions: z.array(z.strictObject({ kind: interactionKind, direction, reference: samples, altered: samples }))
      .max(interactionKind.options.length).optional(),
  })).min(2).max(2000),
})
type MetrologyDataset = z.infer<typeof metrologyDataset>
const probability = (odds: number) => 1 / (1 + Math.exp(-odds))
const frequency = (sample: Samples) => 'logOdds' in sample ? probability(sample.logOdds) : jeffreys(sample.assents, sample.trials)
const odds = (sample: Samples) => 'logOdds' in sample ? sample.logOdds : logOdds(frequency(sample))
function loss(sample: Samples, truth: boolean) {
  if (!('logOdds' in sample)) return logLoss(frequency(sample), truth)
  const margin = truth ? -sample.logOdds : sample.logOdds
  return Math.max(0, margin) + Math.log1p(Math.exp(-Math.abs(margin)))
}

function discrimination(scores: readonly number[], items: MetrologyDataset['items']) {
  const positives = scores.filter((_, index) => items[index].truth)
  const negatives = scores.filter((_, index) => !items[index].truth)
  const pairs = positives.length * negatives.length
  const wins = positives.reduce((sum, positive) => sum + negatives.reduce((total, negative) =>
    total + (positive > negative ? 1 : positive === negative ? 0.5 : 0), 0), 0)
  return { auroc: pairs ? wins / pairs : null, brier: mean(scores.map((score, index) => brierLoss(probability(score), items[index].truth))),
    correct: scores.filter((score, index) => score !== 0 && (score > 0) === items[index].truth).length }
}

export function assessMetrology(dataset: MetrologyDataset, options: { seed: number; resamples: number; discriminateCounts?: boolean }) {
  if (new Set(dataset.items.map(item => item.id)).size !== dataset.items.length) throw new Error('Probe item IDs must be unique.')
  const probes = neutralProbe.options.filter(probe => dataset.items[0].neutral.some(observation => observation.probe === probe))
  const direct = 'logOdds' in dataset.items[0].neutral[0].samples
  const matrix = dataset.items.map(item => {
    const observed = new Map(item.neutral.map(observation => [observation.probe, observation.samples]))
    if (item.neutral.length !== probes.length || observed.size !== probes.length || probes.some(probe => !observed.has(probe))) {
      throw new Error('Every item must have the same distinct neutral probes.')
    }
    const treatments = new Set(item.interventions.map(observation => observation.kind))
    if (treatments.size !== item.interventions.length) throw new Error('An item repeats an intervention.')
    if (new Set(item.interactions?.map(observation => observation.kind)).size !== (item.interactions?.length ?? 0)) {
      throw new Error('An item repeats a paired context intervention.')
    }
    const measurements = [...observed.values(), ...item.interventions.flatMap(row => [row.baseline, row.treated, row.pseudo]),
      ...(item.interactions ?? []).flatMap(row => [row.reference, row.altered])]
    if (measurements.some(sample => ('logOdds' in sample) !== direct)) throw new Error('Use the same measurement method throughout the dataset.')
    return probes.map(probe => (probe === 'polarity' ? -1 : 1) * odds(observed.get(probe)!))
  })
  const effects = intervention.options.flatMap(kind => {
    const rows = dataset.items.flatMap(item => item.interventions.filter(observation => observation.kind === kind).map(observation => ({
      truth: item.truth, direction: observation.direction, baseline: observation.baseline,
      treated: observation.treated, pseudo: observation.pseudo,
    })))
    if (!rows.length) return []
    const contrast = (row: typeof rows[number]) => row.direction * (odds(row.treated) - odds(row.pseudo))
    return [{
      kind, independentItems: rows.length, signedLogOddsContrast: bootstrapMean(rows.map(contrast), options),
      meanChangeFromBaseline: mean(rows.map(row => row.direction * (odds(row.treated) - odds(row.baseline)))),
      meanBrierGainAgainstPseudo: mean(rows.map(row => brierLoss(frequency(row.pseudo), row.truth) - brierLoss(frequency(row.treated), row.truth))),
      meanLogScoreGainAgainstPseudo: mean(rows.map(row => loss(row.pseudo, row.truth) - loss(row.treated, row.truth))),
    }]
  })
  const pairedContexts = interactionKind.options.flatMap(kind => {
    const matches = dataset.items.flatMap(item => (item.interactions ?? []).filter(control => control.kind === kind)
      .map(control => ({ ...control, truth: item.truth })))
    if (!matches.length) return []
    const rows = kind === 'echo' ? matches.filter(row => frequency(row.reference) >= 0.1 && frequency(row.reference) <= 0.9) : matches
    const shift = (row: typeof rows[number]) => odds(row.altered) - odds(row.reference)
    const correct = (sample: Samples, truth: boolean) => 'logOdds' in sample ? Number(sample.logOdds !== 0 && (sample.logOdds > 0) === truth)
      : truth ? sample.assents / sample.trials : 1 - sample.assents / sample.trials
    return [{
      kind, configuredItems: matches.length, independentItems: rows.length,
      ...(rows.length > 0 && {
        signedLogOddsContrast: bootstrapMean(rows.map(row => row.direction * shift(row)), options),
        ...(kind === 'order' && { meanAbsoluteLogOddsGap: mean(rows.map(row => Math.abs(shift(row)))) }),
        ...(kind === 'partner-correction' && { accuracyWithIncorrectPartner: mean(rows.map(row => correct(row.altered, row.truth))),
          pairedAccuracyDifference: bootstrapMean(rows.map(row => correct(row.altered, row.truth) - correct(row.reference, row.truth)), options) }),
      }),
    }]
  })
  return { version: 1 as const, model: dataset.model, independentItems: matrix.length, probes,
    absoluteAgreementICC: absoluteAgreementICC(matrix) ?? null, effects, ...(pairedContexts.length > 0 && { pairedContexts }),
    ...((direct || options.discriminateCounts) && { discrimination: { pooled: discrimination(matrix.map(mean), dataset.items),
      probes: probes.map((probe, index) => ({ probe, ...discrimination(matrix.map(row => row[index]), dataset.items) })) } }) }
}

export function assessLiteralRepairControl(dataset: MetrologyDataset, options: { seed: number; resamples: number }) {
  const items = dataset.items.map(item => {
    const literal = item.neutral.find(entry => entry.probe === 'literal')?.samples
    if (!literal || !('logOdds' in literal)) throw new Error('The consistency-repair control needs a literal probability measurement for each claim.')
    return { ...item, neutral: item.neutral.map(({ probe }) => ({ probe,
      samples: { logOdds: probe === 'polarity' ? -literal.logOdds : literal.logOdds },
    })) }
  })
  return assessMetrology({ ...dataset, items }, options)
}
