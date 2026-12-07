import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { contentHash, hashJson } from '../../../build/src/kernel/canonical.js'
import { windLabelAction } from '../../../build/src/bench/ibtracs-memory-environment.js'
import { memoryArms } from '../../../build/src/bench/memory-environment.js'
import { memoryInstitutionSize } from '../../../build/src/bench/memory-runner.js'
import { memorySentinelBasins, memorySentinelCutoff, memorySentinelHours, memorySentinelSchema } from '../../../build/src/bench/memory-sentinel.js'
import { selectWindHistories, windSourceTracks } from '../ibtracs-memory-history/corpus.mjs'

const sourceArchive = new URL('../ibtracs-memory-history/corpus.json.gz', import.meta.url)
const registrationFile = new URL('registration.json', import.meta.url)
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0
const stratum = ({ basin, direction }) => basin + '/' + direction
const groupNames = memorySentinelBasins.flatMap(basin => ['hold', 'release'].map(direction => stratum({ basin, direction })))

export function selectWindSentinels(corpus, { seed, pairsPerBasin }, additionalExclusions = []) {
  const long = selectWindHistories(corpus)
  const excluded = new Set([...long.calibration.map(history => history.storm),
    ...long.holdout.map(history => history.storm), ...additionalExclusions])
  const candidates = new Map(groupNames.map(name => [name, []]))
  const rankBy = purpose => {
    const rank = ({ storm, observations }) => hashJson([purpose, seed, storm, observations[1].observedUtc])
    return (a, b) => compare(rank(a), rank(b)) || compare(a.storm, b.storm) || compare(a.observations[1].observedUtc, b.observations[1].observedUtc)
  }
  const byTransition = rankBy('choose-one-crossing-per-storm')
  const bySelection = rankBy('sample-storms-within-stratum')
  for (const [storm, rows] of windSourceTracks(corpus)) {
    if (excluded.has(storm)) continue
    const crossings = []
    for (let index = 1; index < rows.length; index++) {
      const prior = rows[index - 1]
      const current = rows[index]
      if (prior.basin !== current.basin || prior.season !== current.season
        || Date.parse(current.observedUtc) - Date.parse(prior.observedUtc) !== memorySentinelHours * 3_600_000) continue
      const direction = windLabelAction(current.windKnots, memorySentinelCutoff)
      if (direction === windLabelAction(prior.windKnots, memorySentinelCutoff)) continue
      crossings.push({ storm, basin: current.basin, season: current.season, direction,
        observations: [prior, current].map(({ observedUtc, windKnots }) => ({ observedUtc, windKnots })) })
    }
    const candidate = crossings.sort(byTransition)[0]
    if (candidate) candidates.get(stratum(candidate))?.push(candidate)
  }
  const groupCounts = Object.fromEntries([...candidates].map(([name, rows]) => [name, rows.length]))
  const selected = [...candidates.values()].flatMap(rows => {
    assert.ok(rows.length >= pairsPerBasin, 'Insufficient crossing storms in a registered stratum.')
    return rows.sort(bySelection).slice(0, pairsPerBasin)
  }).sort(rankBy('order-study-cases'))
  const histories = selected.map(({ storm, basin, season, observations }, index) => ({ seed: index + 1, storm, basin, season, observations }))
  return { groupCounts, histories }
}

export function makeMemorySentinelPlans(corpus, registration, excluded = []) {
  const { histories } = selectWindSentinels(corpus, registration, excluded)
  const plans = registration.models.map(({ id, model, modelRevision, route, experimentConcurrency, choiceDecoding = 'constrained' }) => {
    const inferenceCalls = histories.length * memoryArms.length * memoryInstitutionSize
    const plan = memorySentinelSchema.parse({ version: 1, model, modelRevision, route, experimentConcurrency,
      choiceDecoding, ibtracsHistories: histories, ...registration.criteria,
      totalBudget: { inputTokens: inferenceCalls * route.maxInputTokens, outputTokens: inferenceCalls * route.maxOutputTokens,
        costMicros: 0, inferenceCalls, toolCalls: 0 },
    })
    return [id, plan]
  })
  return Object.fromEntries(plans)
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [operation, output, ...extra] = process.argv.slice(2)
  if (operation !== 'prepare' || !output || extra.length) throw new Error('Supply prepare <output-directory>.')
  const archive = await readFile(sourceArchive)
  const registration = JSON.parse(await readFile(registrationFile, 'utf8'))
  assert.equal(contentHash(archive), registration.corpusSha256)
  const plans = makeMemorySentinelPlans(JSON.parse(gunzipSync(archive)), registration)
  assert.deepEqual(Object.keys(plans), Object.keys(registration.plans))
  for (const [id, plan] of Object.entries(plans)) {
    assert.equal(hashJson(plan), registration.plans[id])
    const manifest = { version: 1, stages: [{ id: 'wind-sentinel-' + id, kind: 'memory-sentinel',
      input: id + '-input.json', report: id + '-run.json' }] }
    for (const [file, value] of [[id + '-input.json', plan], [id + '-manifest.json', manifest]]) {
      await writeFile(join(output, file), JSON.stringify(value, null, 2) + '\n', { flag: 'wx' })
    }
  }
}
