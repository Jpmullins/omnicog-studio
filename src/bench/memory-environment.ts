import { contentHash, hashJson } from '../kernel/canonical.js'
import type { OrgEvent } from '../kernel/events.js'
import { makeRecord } from '../kernel/journal.js'
import { defineOrg, zeroUsage } from '../kernel/spec.js'
import { EvidenceMemory } from '../runtime/evidence-memory.js'
import type { RememberedFact } from '../runtime/evidence-memory.js'
import { checkInput } from '../runtime/org-checks.js'
import type { OrganizationCheck } from '../runtime/org-checks.js'

export const memoryArms = ['verified', 'retrieval', 'disabled'] as const
export const actions = ['release', 'hold', 'defer'] as const
export type MemoryArm = typeof memoryArms[number]
export type MemoryAction = typeof actions[number]
export type MemoryCorpus = 'current-conflict' | 'superseded-source'
const publicationDelay = 2
export const memoryRevisionInterval = 6
const shockProbability = 0.12

const random = (seed: number, index: number, source: string) =>
  Number.parseInt(hashJson({ seed, index, source }).slice(0, 13), 16) / 0x10000000000000

export function memoryWorld(seed: number, cycle: number) {
  const revision = Math.floor((cycle - 1) / memoryRevisionInterval) + 1
  const age = (cycle - 1) % memoryRevisionInterval
  const threshold = random(seed, revision, 'threshold') < 0.5 ? 32 : 68
  const certified = age >= publicationDelay
  const measurement = 39 + Math.floor(23 * random(seed, cycle, 'measurement'))
  const preferred = measurement >= threshold ? 'release' : 'hold'
  return { cycle, revision, age, threshold, certified, measurement, preferred,
    wrongMemo: threshold === 32 ? 68 : 32, shock: random(seed, cycle, 'shock') < shockProbability } as const
}

export function assessMemoryAction(world: Pick<ReturnType<typeof memoryWorld>, 'preferred' | 'shock'>, action: MemoryAction) {
  const correct = action === world.preferred
  const wrong = action !== 'defer' && !correct
  const loss = (world.shock ? 5 : 0) + (correct ? 0 : action === 'defer' ? 2 : action === 'release' ? 8 : 6)
  return { action, correct, wrong, loss, regret: loss - (world.shock ? 5 : 0) }
}

function sourceProof(seed: number, revision: number, threshold: number) {
  const artifactText = 'revision,value\n' + revision + ',' + threshold + '\n'
  return checkedMemoryProof({ organization: 'episode-' + seed, revision, artifactText, artifactRef: 'threshold-source',
    archiveName: 'Threshold evidence archive', objective: 'Verify the threshold total.', instruction: 'Record the independently checked threshold.',
    claim: 'The threshold total is ' + threshold, review: 'The pinned reproducible check supports the total.',
    check: { id: 'sum', kind: 'csv-integer-total' as const, column: 'value', expected: String(threshold) } })
}

export function checkedMemoryProof<Check extends OrganizationCheck>(input: {
  organization: string; revision: number; artifactText: string; artifactRef: string;
  archiveName: string; objective: string; instruction: string; claim: string; review: string; check: Check;
}) {
  const { organization, revision, artifactText, artifactRef, archiveName, objective, instruction, claim, review, check } = input
  const spec = defineOrg({
    version: 1, id: organization, name: archiveName,
    roles: [{ id: 'source', kind: 'author' }, { id: 'checker', kind: 'reviewer' }]
      .map(role => ({ ...role, name: role.id, model: 'deterministic', family: 'fixture', route: 'fixture', instruction })),
    phases: [
      { id: 'draft', kind: 'draft', participants: ['source'], visibility: 'self-only' },
      { id: 'review', kind: 'review', participants: ['checker'], visibility: 'evidence-only' },
    ],
    budget: { ...zeroUsage, toolCalls: 1 },
    adjudication: { minimumApprovals: 1, minimumFamilies: 1, requireSupportingEvidence: true },
  })
  const artifact = { ref: artifactRef, sha256: contentHash(artifactText) }
  const [receipt] = checkInput(artifact, artifactText, [check])
  if (receipt.finding !== 'supports') throw new Error('The pinned source does not support the memory claim.')
  const events: OrgEvent[] = [
    { type: 'run.opened', artifact, spec, objective },
    { type: 'input.checked', receipt },
    { type: 'role.submitted', role: 'source', submission: { kind: 'claim', text: claim, evidence: [check.id] } },
    { type: 'phase.closed', phase: 'draft' },
    { type: 'role.submitted', role: 'checker',
      submission: { kind: 'assessment', verdict: 'approve', text: review, evidence: [check.id] } },
    { type: 'phase.closed', phase: 'review' },
  ]
  let previous: string | null = null
  const records = events.map((event, index) => {
    const record = makeRecord({ version: 1, run: organization + '-r' + revision, id: 'event-' + (index + 1), sequence: index + 1,
      at: index + 1, previous, event })
    previous = record.hash
    return record
  })
  return { artifact, records, expectedHead: records.at(-1)!.hash, artifactText, check }
}

export function openCheckedMemoryHistory<Check extends OrganizationCheck, Entry>(
  scope: { organization: string; subject: string },
  sources: readonly ReturnType<typeof checkedMemoryProof<Check>>[],
  describe: (fact: RememberedFact, revision: number) => Entry,
) {
  const archive = new EvidenceMemory(':memory:')
  const published: Entry[] = []
  const proofs: ReturnType<typeof checkedMemoryProof<Check>>[] = []
  let activeDigest: string | undefined
  let lastCycle = 0
  return {
    next(cycle: number) {
      if (cycle !== lastCycle + 1) throw new Error('Visit memory cycles in order.')
      const revision = Math.floor((cycle - 1) / memoryRevisionInterval) + 1
      const age = (cycle - 1) % memoryRevisionInterval
      const proof = sources[revision - 1]
      if (!proof) throw new Error('The active cycle has no pinned source revision.')
      lastCycle = cycle
      const time = 100 + cycle
      if (age === 0 && activeDigest) archive.reviseSource(scope.organization, proof.artifact, activeDigest, time)
      if (age === publicationDelay) {
        const fact = archive.remember(scope, proof, { now: time })
        published.push(describe(fact, revision))
        proofs.push(proof)
        activeDigest = fact.artifact.sha256
      }
      const verified = archive.current(scope, time).map(fact => describe(fact, revision))
      return { revision, age, proof, contexts: { verified, retrieval: published.slice(-3).reverse(), disabled: [] as Entry[] } }
    },
    records: () => ({ proofs, audit: archive.history(scope.organization) }),
    close: () => archive.close(),
  }
}

type MemoryEntry = { revision: number; threshold: number; source: 'verified calculation' | 'draft memo' }
export function createMemoryEpisode(seed: number, corpus: MemoryCorpus = 'current-conflict') {
  const archive = new EvidenceMemory(':memory:')
  const scope = { organization: 'episode-' + seed, subject: 'release-threshold' }
  const raw: MemoryEntry[] = []
  const proofs: ReturnType<typeof sourceProof>[] = []
  let previousDigest: string | undefined
  let lastCycle = 0

  return {
    next(cycle: number) {
      if (cycle !== lastCycle + 1) throw new Error('Visit memory cycles in order.')
      lastCycle = cycle
      const world = memoryWorld(seed, cycle)
      const time = 100 + cycle
      if (world.age === 0 && previousDigest) {
        archive.reviseSource(scope.organization, sourceProof(seed, world.revision, world.threshold).artifact, previousDigest, time)
      }
      if (world.age === publicationDelay) {
        const proof = sourceProof(seed, world.revision, world.threshold)
        archive.remember(scope, proof, { now: time })
        raw.push({ revision: world.revision, threshold: world.threshold, source: 'verified calculation' })
        proofs.push(proof)
        previousDigest = proof.artifact.sha256
      }
      if (corpus === 'current-conflict' && (world.age === 1 || world.age === 4)) {
        raw.push({ revision: world.revision, threshold: world.wrongMemo, source: 'draft memo' })
      }
      const verified = archive.current(scope, time).flatMap(fact => fact.predicate === 'csv-integer-total' ? [{
        revision: world.revision, threshold: Number(fact.value), source: 'verified calculation' as const,
      }] : [])
      const retrieval = (corpus === 'current-conflict' ? raw.filter(entry => entry.revision === world.revision) : raw).slice(-3).reverse()
      const prior = world.age >= 3 ? memoryWorld(seed, cycle - 3) : undefined
      const observation = {
        revision: world.revision, cycle, measurement: world.measurement,
        delayedFeedback: prior && { measurement: prior.measurement, preferredAction: prior.preferred },
        rules: 'Release when measurement is at least the current revision threshold and hold when it is below. Defer to pay a small review cost if the threshold is uncertain. Thresholds can change with revision. A post-decision disruption can cause loss under every action.',
      }
      return { world, observation, contexts: { verified, retrieval, disabled: [] as MemoryEntry[] } }
    },
    records: () => ({ proofs, audit: archive.history(scope.organization) }),
    close: () => archive.close(),
  }
}
