import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { handoffStudySchema } from '../../../build/src/bench/handoff-study.js'
import { wptBrowsers, wptCase, wptPath, wptVerdict } from '../../../build/src/bench/wpt-verification.js'
import { contentHash } from '../../../build/src/kernel/canonical.js'
import { readPublishedReports } from '../wpt-compatibility/corpus.mjs'

const folder = new URL('./', import.meta.url)
const outcomes = ['supports', 'contradicts', 'inconclusive']
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0

export async function makePublishedHandoffPlan() {
  const { registration, reports } = await readPublishedReports(folder)
  const prior = await readFile(new URL('../wpt-compatibility/plan.json', folder))
  assert.equal(contentHash(prior), registration.verifiedComparisonPlanSha256)
  const excluded = new Set(JSON.parse(prior).cases.map(item => item.check.path))
  const rank = (channel, ...values) => contentHash([registration.selectionSeed, channel, ...values].join('\0'))
  const paths = new Set(wptBrowsers.flatMap(browser => Object.keys(reports[browser]).filter(path => wptPath.safeParse(path).success)))
  const groups = new Map()
  for (const path of paths) {
    if (excluded.has(path)) continue
    const browserResults = Object.fromEntries(wptBrowsers.filter(browser => Object.hasOwn(reports[browser], path))
      .map(browser => [browser, reports[browser][path]]))
    const item = wptCase.parse({ path, browsers: browserResults })
    const verdict = wptVerdict(item)
    if (verdict.unavailable === wptBrowsers.length) continue
    const family = path.split('/')[2].toLowerCase()
    if (!groups.has(family)) groups.set(family, Object.fromEntries(outcomes.map(outcome => [outcome, []])))
    groups.get(family)[verdict.finding].push(item)
  }

  const families = [...groups.keys()].filter(family => outcomes.every(outcome => groups.get(family)[outcome].length >= 2))
    .sort((a, b) => compare(rank('family', a), rank('family', b)))
  assert.equal(families.length, registration.expectedFamilies)
  const targets = families.flatMap(family => outcomes.flatMap(outcome => {
    const coverage = Number.parseInt(rank('coverage', family, outcome).slice(0, 2), 16) % 2 ? ['partial', 'complete'] : ['complete', 'partial']
    const items = groups.get(family)[outcome].map(test => ({ test, rank: rank('target', test.path) })).sort((a, b) => compare(a.rank, b.rank)).slice(0, 2)
    return items.map(({ test, rank }, index) => ({ target: test, family, id: `${family}-${rank.slice(0, 12)}`, coverage: coverage[index] }))
  }))
  const targetPaths = new Set(targets.map(({ target }) => target.path))
  const calibrationFamilies = new Set(families.slice(0, registration.calibrationFamilies))
  const cohorts = { calibration: [], holdout: [] }
  for (const { target, family, id, coverage } of targets) {
    const neighbors = ['supports', 'contradicts'].map(outcome => {
      const eligible = groups.get(family)[outcome].filter(item => !targetPaths.has(item.path))
      assert.ok(eligible.length)
      return eligible.map(item => ({ item, rank: rank('neighbor', target.path, item.path) }))
        .sort((a, b) => compare(a.rank, b.rank))[0].item
    })
    cohorts[calibrationFamilies.has(family) ? 'calibration' : 'holdout'].push({ id, target, neighbors, coverage })
  }
  const route = { id: 'local', kind: 'compatible', endpoint: registration.route, timeoutMs: 120000, maxInputTokens: 8192,
    maxOutputTokens: 768, temperature: 0, thinking: 'disabled', structuredReports: 'json-schema', inputMicrosPerMillion: 0, outputMicrosPerMillion: 0 }
  const calls = targets.length * 5
  return handoffStudySchema.parse({ version: 1, model: { id: 'qwen3.8-27b', revision: registration.modelRevision }, route,
    budget: { inputTokens: calls * route.maxInputTokens, outputTokens: calls * route.maxOutputTokens, costMicros: 0, inferenceCalls: calls, toolCalls: 0 },
    analysisSeed: 20261204, confidenceResamples: 10000, concurrency: 2,
    corpus: { version: 2, revision: registration.sources[0].revision,
      runs: Object.fromEntries(registration.sources.map(source => [source.browser, source.runId])), ...cohorts },
  })
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.stdout.write(JSON.stringify(await makePublishedHandoffPlan(), null, 2) + '\n')
}
