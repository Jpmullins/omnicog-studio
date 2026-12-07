import { z } from 'zod'
import { digest, identifier, usageKeys, usageSchema } from '../kernel/spec.js'
import { binomialUpper, bootstrapMean, exactPairedPValue, mean } from './statistics.js'

const arm = z.strictObject({ verdict: z.enum(['approved', 'rejected', 'inconclusive']), usage: usageSchema, head: digest, usable: z.boolean().optional() })
export const verificationTruth = z.enum(['clean', 'flawed', 'incomplete'])
export const verificationDataset = z.strictObject({
  version: z.literal(1),
  baseline: z.string().trim().min(1).max(160),
  institution: z.string().trim().min(1).max(160),
  toolProfileHash: digest,
  budget: usageSchema,
  rows: z.array(z.strictObject({
    id: identifier,
    truth: verificationTruth,
    artifactHash: digest,
    baseline: arm,
    institution: arm,
  })).min(2).max(10_000),
}).refine(dataset => !dataset.rows.some(row => row.truth === 'incomplete')
  || dataset.rows.every(row => row.baseline.usable !== undefined && row.institution.usable !== undefined),
'Record both arms’ inference usability for comparisons involving incomplete evidence.')
type VerificationDataset = z.infer<typeof verificationDataset>
type Row = VerificationDataset['rows'][number]
type ReportOptions = { seed: number; resamples: number; maxFalseRejection: number }

function compareCohort(rows: Row[], isError: (verdict: Row['baseline']['verdict']) => boolean, options: ReportOptions) {
  const pairs = rows.map(row => ({ baseline: isError(row.baseline.verdict), institutional: isError(row.institution.verdict) }))
  const baseline = pairs.filter(pair => pair.baseline).length
  const institutional = pairs.filter(pair => pair.institutional).length
  const baselineOnly = pairs.filter(pair => pair.baseline && !pair.institutional).length
  const institutionOnly = pairs.filter(pair => !pair.baseline && pair.institutional).length
  const count = pairs.length
  return { count, baseline, institutional, baselineRate: baseline / count, institutionalRate: institutional / count,
    baselineUpper95: binomialUpper(baseline, count), institutionalUpper95: binomialUpper(institutional, count),
    pairedDifference: bootstrapMean(pairs.map(pair => Number(pair.institutional) - Number(pair.baseline)), options),
    baselineOnly, institutionOnly, exactPairedP: exactPairedPValue(baselineOnly, institutionOnly) }
}

export function compareVerification(dataset: VerificationDataset, options: ReportOptions) {
  if (new Set(dataset.rows.map(row => row.id)).size !== dataset.rows.length) throw new Error('Each independent task must have one paired result.')
  if (new Set(dataset.rows.map(row => row.artifactHash)).size !== dataset.rows.length) {
    throw new Error('Group repeated runs of the same artifact before analyzing independent pairs.')
  }
  if (!(options.maxFalseRejection > 0 && options.maxFalseRejection < 1)) throw new Error('Invalid false-rejection ceiling.')
  if (dataset.rows.some(row => usageKeys.some(key => row.baseline.usage[key] > dataset.budget[key]
    || row.institution.usage[key] > dataset.budget[key]))) throw new Error('Some task usage exceeded the common budget.')
  const flawed = dataset.rows.filter(row => row.truth === 'flawed')
  const clean = dataset.rows.filter(row => row.truth === 'clean')
  const incomplete = dataset.rows.filter(row => row.truth === 'incomplete')
  if (!flawed.length || !clean.length) throw new Error('Include both independent clean and flawed artifacts.')
  const falseApprovals = compareCohort(flawed, verdict => verdict === 'approved', options)
  const falseRejections = compareCohort(clean, verdict => verdict !== 'approved', options)
  return {
    version: 1 as const, baseline: dataset.baseline, institution: dataset.institution, independentTasks: dataset.rows.length,
    toolProfileHash: dataset.toolProfileHash, budget: dataset.budget, falseApprovals, falseRejections,
    abstentions: {
      baseline: dataset.rows.filter(row => row.baseline.verdict === 'inconclusive').length,
      institution: dataset.rows.filter(row => row.institution.verdict === 'inconclusive').length,
    },
    meanCostMicros: {
      baseline: mean(dataset.rows.map(row => row.baseline.usage.costMicros)),
      institution: mean(dataset.rows.map(row => row.institution.usage.costMicros)),
    },
    falseRejectionGate: { ceiling: options.maxFalseRejection, met: falseRejections.institutionalUpper95 <= options.maxFalseRejection },
    ...(incomplete.length > 0 && {
      incompleteEvidence: {
        unfoundedDecisions: compareCohort(incomplete, verdict => verdict !== 'inconclusive', options),
        unsupportedApprovals: compareCohort(incomplete, verdict => verdict === 'approved', options),
      },
      inferenceCoverage: {
        baseline: dataset.rows.filter(row => row.baseline.usable).length,
        institution: dataset.rows.filter(row => row.institution.usable).length,
        pairs: dataset.rows.filter(row => row.baseline.usable && row.institution.usable).length,
        usableIncompletePairs: incomplete.filter(row => row.baseline.usable && row.institution.usable).length,
      },
    }),
  }
}
