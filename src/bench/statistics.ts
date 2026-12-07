export function mean(values: readonly number[]): number {
  if (!values.length || values.some(value => !Number.isFinite(value))) throw new Error('Expected at least one finite observation.')
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

export function jeffreys(assents: number, trials: number): number {
  if (!Number.isSafeInteger(assents) || !Number.isSafeInteger(trials) || trials < 1 || assents < 0 || assents > trials) {
    throw new Error('Assents must be a valid count over at least one trial.')
  }
  return (assents + 0.5) / (trials + 1)
}

export const logOdds = (probability: number) => Math.log(probability) - Math.log1p(-probability)
export const brierLoss = (probability: number, truth: boolean) => (probability - Number(truth)) ** 2
export const logLoss = (probability: number, truth: boolean) => truth ? -Math.log(probability) : -Math.log1p(-probability)

export function absoluteAgreementICC(matrix: readonly (readonly number[])[]): number | undefined {
  const items = matrix.length
  const probes = matrix[0]?.length ?? 0
  if (items < 2 || probes < 2 || matrix.some(row => row.length !== probes)) {
    throw new Error('ICC(2,1) requires a balanced matrix with at least two items and two probe conditions.')
  }
  const itemMeans = matrix.map(mean)
  const probeMeans = matrix[0].map((_, probe) => mean(matrix.map(row => row[probe])))
  const grandMean = mean(itemMeans)
  const itemMS = probes * itemMeans.reduce((sum, value) => sum + (value - grandMean) ** 2, 0) / (items - 1)
  const probeMS = items * probeMeans.reduce((sum, value) => sum + (value - grandMean) ** 2, 0) / (probes - 1)
  const residualSS = matrix.reduce((sum, row, item) => sum + row.reduce(
    (subtotal, value, probe) => subtotal + (value - itemMeans[item] - probeMeans[probe] + grandMean) ** 2, 0), 0)
  const residualMS = residualSS / ((items - 1) * (probes - 1))
  const denominator = itemMS + (probes - 1) * residualMS + probes * (probeMS - residualMS) / items
  return denominator > 0 ? (itemMS - residualMS) / denominator : undefined
}

function binomialCDF(events: number, trials: number, probability: number): number {
  if (probability <= 0 || events >= trials) return 1
  if (probability >= 1) return 0
  const odds = logOdds(probability)
  let term = trials * Math.log1p(-probability)
  let logSum = term
  for (let count = 1; count <= events; count++) {
    term += Math.log(trials - count + 1) - Math.log(count) + odds
    const high = Math.max(logSum, term)
    logSum = high + Math.log1p(Math.exp(Math.min(logSum, term) - high))
  }
  return Math.min(1, Math.exp(logSum))
}

export function binomialUpper(events: number, trials: number, alpha = 0.05): number {
  if (!Number.isSafeInteger(trials) || trials < 1 || !Number.isSafeInteger(events) || events < 0 || events > trials
    || !(alpha > 0 && alpha < 1)) throw new Error('Invalid input for a binomial upper bound.')
  if (events === trials) return 1
  let lower = 0
  let upper = 1
  for (let step = 0; step < 52; step++) {
    const mid = (lower + upper) / 2
    if (binomialCDF(events, trials, mid) > alpha) lower = mid
    else upper = mid
  }
  return upper
}

// Invert the lower-tail Chernoff bound for the mean of independent,
// possibly heterogeneous binary outcomes.
export function binaryMeanUpper(events: number, trials: number, alpha: number): number {
  if (!Number.isSafeInteger(trials) || trials < 1 || !Number.isSafeInteger(events) || events < 0 || events > trials
    || !(alpha > 0 && alpha < 1)) throw new Error('Invalid input for a binary-mean upper bound.')
  if (events === trials) return 1
  if (events === 0) return -Math.expm1(Math.log(alpha) / trials)

  const observed = events / trials
  const target = -Math.log(alpha) / trials
  let lower = observed
  let upper = 1
  for (let step = 0; step < 52; step++) {
    const mid = (lower + upper) / 2
    const divergence = observed * Math.log(observed / mid) + (1 - observed) * (Math.log1p(-observed) - Math.log1p(-mid))
    if (divergence < target) lower = mid
    else upper = mid
  }
  return upper
}

export function exactPairedPValue(baseOnly: number, treatmentOnly: number): number {
  if (![baseOnly, treatmentOnly].every(value => Number.isSafeInteger(value) && value >= 0)) {
    throw new Error('Discordant-pair counts must be nonnegative integers.')
  }
  return Math.min(1, 2 * binomialCDF(Math.min(baseOnly, treatmentOnly), baseOnly + treatmentOnly, 0.5))
}

function generator(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
}

function quantile(sorted: readonly number[], probability: number) {
  const index = probability * (sorted.length - 1)
  const lower = Math.floor(index)
  const fraction = index - lower
  return (1 - fraction) * sorted[lower] + fraction * sorted[Math.ceil(index)]
}

export function bootstrapMean(values: readonly number[], options: { seed: number; resamples: number; alpha?: number }) {
  const { seed, resamples, alpha = 0.05 } = options
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff || !Number.isInteger(resamples) || resamples < 100 || resamples > 20_000
    || !(alpha > 0 && alpha < 1)) throw new Error('Invalid bootstrap configuration.')
  const estimate = mean(values)
  if (values.length < 2) return { estimate, interval: undefined }
  const random = generator(seed)
  const bootstraps = Array.from({ length: resamples }, () => {
    let total = 0
    for (let index = 0; index < values.length; index++) total += values[Math.floor(random() * values.length)]
    return total / values.length
  }).sort((a, b) => a - b)
  return { estimate, interval: [quantile(bootstraps, alpha / 2), quantile(bootstraps, 1 - alpha / 2)] as const }
}
