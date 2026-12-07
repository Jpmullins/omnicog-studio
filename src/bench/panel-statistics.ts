import { z } from 'zod'
import { digest, identifier } from '../kernel/spec.js'
import { reviewCorrelation } from './panel-correlation.js'
import { binomialUpper, brierLoss, mean } from './statistics.js'

const vote = z.number().min(-1).max(1)
const rows = z.array(z.strictObject({
  id: identifier, artifactHash: digest, clean: z.boolean(), votes: z.array(vote).min(2).max(32),
})).min(2).max(2000)
export const panelStudySchema = z.strictObject({
  version: z.literal(1),
  reviewers: z.array(identifier).min(2).max(32),
  falseRejectionCeiling: z.number().positive().lt(1),
  ridge: z.number().min(0.001).max(100).default(0.5),
  fit: rows, calibration: rows, threshold: rows, holdout: rows,
})
type Study = z.infer<typeof panelStudySchema>
type Row = Study['fit'][number]
const sigmoid = (value: number) => value < 0 ? Math.exp(value) / (1 + Math.exp(value)) : 1 / (1 + Math.exp(-value))
const dot = (a: readonly number[], b: readonly number[]) => a.reduce((sum, value, i) => sum + value * b[i], 0)

/**
 * L2-regularized logistic stacking ported from Antigravity’s adjudicator.
 * Each vote comes from the same ordered role across all independent splits.
 */
function fitLogisticStacking(rows: readonly Row[], ridge: number, width: number) {
  const count = rows.length
  const step = 1 / (0.25 * Math.max(...rows.map(row => 1 + dot(row.votes, row.votes))) + ridge / count)
  const weights = Array.from({ length: width }, () => 0)
  let bias = 0
  for (let iteration = 0; iteration < 600; iteration++) {
    const gradient = weights.map(weight => ridge * weight)
    let biasGradient = 0
    for (const row of rows) {
      const error = sigmoid(bias + dot(weights, row.votes)) - Number(row.clean)
      biasGradient += error
      for (const [index, value] of row.votes.entries()) gradient[index] += error * value
    }
    bias -= step * biasGradient / count
    for (const index of weights.keys()) weights[index] -= step * gradient[index] / count
    if (Math.max(Math.abs(biasGradient), ...gradient.map(Math.abs)) / count < 1e-8) break
  }
  return { bias, weights, ridge }
}

function calibrateInverseTemperature(logits: readonly number[], labels: readonly boolean[]) {
  // Cross-entropy is convex in inverse temperature. Find the zero of its
  // derivative on a bounded interval with positive slope scale.
  let lower = 0.05
  let upper = 20
  if (logits.every(value => value === 0)) return 1
  for (let iteration = 0; iteration < 60; iteration++) {
    const middle = (lower + upper) / 2
    const gradient = logits.reduce((sum, logit, index) => sum + logit * (sigmoid(logit * middle) - Number(labels[index])), 0)
    if (gradient > 0) upper = middle
    else lower = middle
  }
  return (lower + upper) / 2
}

type LabeledScore = { clean: boolean; score: number }
function measureAt(rows: readonly LabeledScore[], threshold: number) {
  const clean = rows.filter(row => row.clean)
  const flawed = rows.filter(row => !row.clean)
  const falseRejections = clean.filter(row => row.score < threshold).length
  const falseApprovals = flawed.filter(row => row.score >= threshold).length
  return { clean: clean.length, flawed: flawed.length, falseRejections, falseApprovals,
    falseRejectionRate: falseRejections / clean.length, falseApprovalRate: falseApprovals / flawed.length,
    falseRejectionUpper95: binomialUpper(falseRejections, clean.length) }
}

function chooseThreshold(rows: readonly LabeledScore[], ceiling: number) {
  const clean = rows.filter(row => row.clean).length
  if (binomialUpper(0, clean) > ceiling) return undefined
  let best = { threshold: 0, falseRejections: 0, falseApprovals: rows.length - clean }
  let rejectedClean = 0
  let rejectedFlawed = 0
  const ordered = [...rows].sort((left, right) => left.score - right.score)
  for (const [index, row] of ordered.entries()) {
    if (index && row.score !== ordered[index - 1].score
      && ordered.length - clean - rejectedFlawed < best.falseApprovals) {
      if (binomialUpper(rejectedClean, clean) > ceiling) break
      best = { threshold: row.score, falseRejections: rejectedClean, falseApprovals: ordered.length - clean - rejectedFlawed }
    }
    if (row.clean) rejectedClean++
    else rejectedFlawed++
  }
  return { threshold: best.threshold, ...measureAt(rows, best.threshold) }
}

export function analyzePanel(study: Study) {
  const splits = [study.fit, study.calibration, study.threshold, study.holdout]
  if (new Set(study.reviewers).size !== study.reviewers.length) throw new Error('Reviewer IDs must be distinct.')
  const artifactIds = new Set<string>()
  const caseIds = new Set<string>()
  for (const partition of splits) {
    if (!partition.some(row => row.clean) || !partition.some(row => !row.clean)) throw new Error('Every partition needs clean and flawed artifacts.')
    for (const row of partition) {
      if (row.votes.length !== study.reviewers.length) throw new Error('Every case needs one vote per reviewer.')
      if (artifactIds.has(row.artifactHash) || caseIds.has(row.id)) throw new Error('Panel partitions must contain disjoint artifact digests and case IDs.')
      artifactIds.add(row.artifactHash)
      caseIds.add(row.id)
    }
  }
  const model = fitLogisticStacking(study.fit, study.ridge, study.reviewers.length)
  const logit = (row: Row) => model.bias + dot(row.votes, model.weights)
  const scale = calibrateInverseTemperature(study.calibration.map(logit), study.calibration.map(row => row.clean))
  const calibrated = (row: Row) => ({ clean: row.clean, score: sigmoid(scale * logit(row)) })
  const majority = (row: Row) => ({ clean: row.clean, score: (1 + mean(row.votes)) / 2 })
  function evaluate(score: (row: Row) => LabeledScore) {
    const selection = chooseThreshold(study.threshold.map(score), study.falseRejectionCeiling)
    const holdout = study.holdout.map(score)
    const operatingPoint = selection && measureAt(holdout, selection.threshold)
    return { selection, holdoutBrier: mean(holdout.map(row => brierLoss(row.score, row.clean))),
      operatingPoint, gateMet: operatingPoint !== undefined && operatingPoint.falseRejectionUpper95 <= study.falseRejectionCeiling }
  }
  return { reviewers: study.reviewers, model, inverseTemperature: scale, ceiling: study.falseRejectionCeiling,
    splits: { fit: study.fit.length, calibration: study.calibration.length, threshold: study.threshold.length, holdout: study.holdout.length },
    fitCorrelations: {
      clean: reviewCorrelation(study.fit.filter(row => row.clean).map(row => row.votes)),
      flawed: reviewCorrelation(study.fit.filter(row => !row.clean).map(row => row.votes)),
    },
    stack: evaluate(calibrated), equalWeights: evaluate(majority) }
}

export function adjustPValues(pValues: readonly number[], procedure: 'holm' | 'benjamini-hochberg') {
  if (pValues.some(value => !Number.isFinite(value) || value < 0 || value > 1)) throw new Error('P-values must be finite probabilities.')
  const ordered = pValues.map((value, i) => ({ value, i })).sort((a, b) => a.value - b.value)
  const count = ordered.length
  const adjusted = new Array<number>(count)
  if (procedure === 'holm') {
    let running = 0
    for (const [rank, item] of ordered.entries()) {
      running = Math.max(running, Math.min(1, item.value * (count - rank)))
      adjusted[item.i] = running
    }
  } else {
    let running = 1
    for (let rank = count - 1; rank >= 0; rank--) {
      const item = ordered[rank]
      running = Math.min(running, item.value * count / (rank + 1))
      adjusted[item.i] = running
    }
  }
  return adjusted
}

export function paretoHypervolume<T extends { cost: number; quality: number }>(points: readonly T[], reference: { cost: number; quality: number }) {
  if (![reference, ...points].every(point => Number.isFinite(point.cost) && Number.isFinite(point.quality))) {
    throw new Error('Pareto coordinates and reference values must be finite.')
  }
  const ordered = points.filter(point => point.cost <= reference.cost && point.quality >= reference.quality)
    .sort((a, b) => a.cost - b.cost || b.quality - a.quality)
  const frontier: T[] = []
  let previous = reference.quality
  let volume = 0
  for (const point of ordered) {
    if (point.quality <= previous) continue
    frontier.push(point)
    volume += (reference.cost - point.cost) * (point.quality - previous)
    previous = point.quality
  }
  return { frontier, volume }
}
