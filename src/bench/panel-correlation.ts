import { mean } from './statistics.js'

/** Observed class-conditional correlations and a one-factor approximation. */
export function reviewCorrelation(rows: readonly (readonly number[])[]) {
  if (rows.length < 3) return undefined
  const width = rows[0].length
  const columns = Array.from({ length: width }, (_, reviewer) => {
    const values = rows.map(row => row[reviewer])
    const average = mean(values)
    const residual = values.map(value => value - average)
    const norm = Math.sqrt(residual.reduce((sum, value) => sum + value * value, 0))
    return norm > 0 ? residual.map(value => value / norm) : undefined
  })
  const active = columns.flatMap((column, index) => column ? [index] : [])
  if (active.length < 2) return { variableReviewers: active }
  const matrix = active.map(i => active.map(j => columns[i]!.reduce((sum, value, row) => sum + value * columns[j]![row], 0)))
  const average = mean(matrix.flatMap((row, i) => row.slice(i + 1)))
  const inflation = 1 + (active.length - 1) * average
  const equalVarianceEffectiveVotes = inflation > 1e-10 ? active.length / inflation : undefined
  if (active.length < 4 || rows.length <= active.length) return { variableReviewers: active, average, equalVarianceEffectiveVotes }

  // Antigravity’s signed off-diagonal fit, with undefined constant columns
  // excluded and residual error reported alongside the estimated loadings.
  const loadings = active.map(() => 0.5)
  for (let iteration = 0; iteration < 100; iteration++) {
    let delta = 0
    for (const i of loadings.keys()) {
      let covariance = 0
      let energy = 0
      for (const j of loadings.keys()) if (i !== j) {
        covariance += matrix[i][j] * loadings[j]
        energy += loadings[j] ** 2
      }
      const loading = energy <= 1e-12 ? 0 : Math.max(-0.99, Math.min(0.99, covariance / energy))
      delta = Math.max(delta, Math.abs(loading - loadings[i]))
      loadings[i] = loading
    }
    if (delta < 1e-7) break
  }
  const sign = Math.sign(loadings.reduce((largest, value) => Math.abs(value) > Math.abs(largest) ? value : largest, 0)) || 1
  const residualMeanSquare = mean(matrix.flatMap((row, i) => row.slice(i + 1).map((corr, offset) => {
    const j = i + offset + 1
    return (corr - loadings[i] * loadings[j]) ** 2
  })))
  return { variableReviewers: active, average, equalVarianceEffectiveVotes,
    oneFactorApproximation: { loadings: loadings.map(value => value * sign), residualMeanSquare } }
}
