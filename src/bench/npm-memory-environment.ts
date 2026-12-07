import semver from 'semver'
import { z } from 'zod'
import { contentHash } from '../kernel/canonical.js'
import { npmNodeRange, npmPackageName, npmPackageVersion } from '../kernel/events.js'
import { digest } from '../kernel/spec.js'
import { checkedMemoryProof, memoryRevisionInterval, openCheckedMemoryHistory } from './memory-environment.js'

const publishedManifest = z.strictObject({
  packageVersion: npmPackageVersion, publishedAt: z.iso.datetime(), expectedRange: npmNodeRange,
  text: z.string().min(1).max(512 * 1024), sourceSha256: digest,
})
export const npmMemoryHistory = z.strictObject({
  seed: z.number().int().min(0).max(0xffffffff), packageName: npmPackageName,
  repository: z.string().max(256).regex(/^[a-z0-9-]+\/[a-z0-9._-]+$/),
  releases: z.array(publishedManifest).min(1).max(Math.ceil(100 / memoryRevisionInterval)),
})
export type NpmMemoryHistory = z.infer<typeof npmMemoryHistory>
const runtimes = ['18.20.8', '18.20.8', '18.20.8', '20.19.0', '22.14.0', '16.20.2']
const rules = 'Decide whether the active package release declares support for the target Node.js version. Release when the target satisfies the active engines.node range and hold when it does not. Defer if the current declaration is uncertain. A range for another revision is historical. The current check becomes available two cycles after the active release changes.'

export function npmReleaseAction(runtime: string, range: string): 'release' | 'hold' {
  return semver.satisfies(runtime, range) ? 'release' : 'hold'
}

function verifiedRelease(history: NpmMemoryHistory, release: NpmMemoryHistory['releases'][number], revision: number) {
  if (contentHash(release.text) !== release.sourceSha256) throw new Error('The registry manifest does not match its pinned response digest.')
  const check = { id: 'engine-range', kind: 'npm-node-engine-range' as const, packageName: history.packageName,
    packageVersion: release.packageVersion, expectedRange: release.expectedRange }
  return checkedMemoryProof({ organization: 'npm-episode-' + history.seed, revision, artifactText: release.text, artifactRef: 'active-release',
    archiveName: 'Published npm release archive', objective: 'Verify the active release Node.js engine declaration.',
    instruction: 'Record the checked range for the pinned package release.', claim: 'The release declares Node.js range ' + release.expectedRange + '.',
    review: 'The pinned manifest supports this engine declaration.', check })
}

export function prepareNpmHistory(history: NpmMemoryHistory) {
  const versions = new Set(history.releases.map(release => release.packageVersion))
  if (versions.size !== history.releases.length || history.releases.some((release, index, rows) => index > 0 && release.publishedAt < rows[index - 1].publishedAt)) {
    throw new Error('Each npm history needs distinct releases ordered by publication time.')
  }
  return { ...history, proofs: history.releases.map((release, index) => verifiedRelease(history, release, index + 1)) }
}

export function createNpmMemoryEpisode(history: ReturnType<typeof prepareNpmHistory>) {
  const scope = { organization: 'npm-episode-' + history.seed, subject: 'declared-node-engines' }
  const source = openCheckedMemoryHistory(scope, history.proofs, (fact, revision) => {
    if (fact.predicate !== 'npm-node-engine-range') throw new Error('The source did not record a Node.js engine declaration.')
    return { revision, nodeRange: fact.nodeRange, source: 'checked manifest' as const }
  })
  return {
    ...source,
    next(cycle: number) {
      const { revision, age, proof, contexts } = source.next(cycle)
      const runtime = runtimes[age]
      const nodeRange = proof.check.expectedRange
      const preferred = npmReleaseAction(runtime, nodeRange)
      const observation = { revision, cycle, runtime, rules }
      const world = { cycle, revision, age, runtime, nodeRange, preferred, shock: false }
      return { world, observation, contexts }
    },
  }
}
