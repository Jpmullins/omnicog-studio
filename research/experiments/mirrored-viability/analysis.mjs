import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { continuingExperimentSchema } from '../../../build/src/bench/continuing-runner.js'
import { bootstrapMean, mean } from '../../../build/src/bench/statistics.js'
import { hashJson } from '../../../build/src/kernel/canonical.js'

const policies = { extendedSingle: 'baseline', organization: 'institution', bestOfTwo: 'shadow', bayesian: 'bayes' }
const usageFields = ['inferenceCalls', 'inputTokens', 'outputTokens']
const metrics = ['cumulativeLoss', ...usageFields]

function episodeMetrics(trajectory, modelFree) {
  const totals = { cumulativeLoss: trajectory.cumulativeLoss, inferenceCalls: 0, inputTokens: 0, outputTokens: 0 }
  if (modelFree) return totals
  for (const cycle of trajectory.receipts) {
    for (const receipt of [...cycle.drafts, cycle.decision]) {
      assert.ok(receipt.measured, 'The resource analysis requires measured inference usage.')
      for (const field of usageFields) totals[field] += receipt.usage[field]
    }
  }
  return totals
}

function meanMetrics(episodes) {
  return Object.fromEntries(metrics.map(metric => [metric, mean(episodes.map(episode => episode[metric]))]))
}

export function analyzeMirroredResources(input, run) {
  const plan = continuingExperimentSchema.parse(input)
  assert.equal(run.complete, true)
  assert.equal(run.configHash, hashJson(plan))
  assert.deepEqual(run.reports.map(report => report.kind), plan.environments)
  const resampling = { seed: plan.analysisSeed, resamples: plan.confidenceResamples, alpha: 0.05 }
  const environments = run.reports.map(report => {
    assert.equal(report.eligible, true)
    assert.equal(report.holdout.length, 2 * plan.holdoutSeeds.length)
    const seedPairs = plan.holdoutSeeds.map(seed => {
      const rows = report.holdout.filter(row => row.seed === seed)
      assert.deepEqual(rows.map(row => Boolean(row.mirrored)).sort(), [false, true])
      return Object.fromEntries(Object.entries(policies).map(([policy, key]) => [policy,
        meanMetrics(rows.map(row => episodeMetrics(row[key], key === 'bayes'))),
      ]))
    })
    const meanPerEpisode = Object.fromEntries(Object.keys(policies).map(policy => [policy,
      meanMetrics(seedPairs.map(pair => pair[policy])),
    ]))
    const organizationMinusControl = Object.fromEntries(['extendedSingle', 'bestOfTwo'].map(policy => [policy,
      Object.fromEntries(metrics.map(metric => [metric,
        bootstrapMean(seedPairs.map(pair => pair.organization[metric] - pair[policy][metric]), resampling),
      ])),
    ]))
    return { environment: report.kind, pairs: seedPairs.length, meanPerEpisode, organizationMinusControl }
  })
  return { version: 1, reportHash: hashJson(run), resampling, environments }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [plan, archive] = await Promise.all([
    readFile(new URL('./plan.json', import.meta.url), 'utf8'), readFile(new URL('./run.json.gz', import.meta.url)),
  ])
  const analysis = analyzeMirroredResources(JSON.parse(plan), JSON.parse(gunzipSync(archive)))
  process.stdout.write(JSON.stringify(analysis, null, 2) + '\n')
}
