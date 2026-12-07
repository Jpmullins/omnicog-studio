import { z } from 'zod'
import { hashJson } from '../kernel/canonical.js'
import { peerView, reduceOrg } from '../kernel/reducer.js'
import { defineOrg, identifier, zeroUsage } from '../kernel/spec.js'

const families = z.enum(['warehouse', 'venue', 'publishing'])
export const handoffDisposition = z.enum(['approve', 'reject', 'abstain'])
const reading = z.number().int().min(0).max(10_000)
const receiptId = z.string().regex(/^r[0-9]{4}$/)
export const handoffPacketSchema = z.strictObject({ claims: z.array(z.strictObject({
  criterion: identifier, scope: identifier, limit: reading, observed: reading, references: z.array(receiptId).min(1).max(4),
})).max(6) })
export type HandoffPacket = z.infer<typeof handoffPacketSchema>
type Claim = HandoffPacket['claims'][number]
type Disposition = z.infer<typeof handoffDisposition>
const seed = z.number().int().min(0).max(0xffffffff)
export const handoffCorpusPlan = z.strictObject({
  version: z.literal(1),
  calibration: z.strictObject({ family: families, seeds: z.array(seed).min(3).max(64) }),
  holdout: z.array(z.strictObject({ family: families, seeds: z.array(seed).min(3).max(128) })).min(2).max(2),
})
type CorpusPlan = z.infer<typeof handoffCorpusPlan>
type Family = z.infer<typeof families>

const settings = {
  warehouse: { noun: 'a warehouse dispatch plan', criteria: [
    { id: 'packed', label: 'packed cartons', minimum: true },
    { id: 'late', label: 'late orders', minimum: false },
    { id: 'dock', label: 'free loading slots', minimum: true },
  ] },
  venue: { noun: 'a venue booking plan', criteria: [
    { id: 'seats', label: 'bookable seats', minimum: true },
    { id: 'turnaround', label: 'reset minutes', minimum: false },
    { id: 'staff', label: 'available attendants', minimum: true },
  ] },
  publishing: { noun: 'a publishing release', criteria: [
    { id: 'reviewed', label: 'reviewed entries', minimum: true },
    { id: 'errata', label: 'unresolved errata', minimum: false },
    { id: 'illustrations', label: 'cleared illustrations', minimum: true },
  ] },
} as const
type Criterion = { id: string; label: string; minimum: boolean }
type Document = { id: string; sender: string; excerpt: string }

const draw = (family: Family, seed: number, channel: string, span: number) =>
  Number.parseInt(hashJson({ family, seed, channel }).slice(0, 8), 16) % span

function dossier(family: Family, seed: number, expected: Disposition): HandoffDossier {
  const { noun, criteria } = settings[family]
  const id = `${family}-${seed}`
  const scope = `scope-${draw(family, seed, 'scope', 9000) + 1000}`
  const flagged = draw(family, seed, 'flagged', criteria.length)
  const ids = Array.from({ length: 15 }, (_, index) => `r${1000 + index}`)
  ids.sort((left, right) => draw(family, seed, left, 2 ** 32) - draw(family, seed, right, 2 ** 32))
  const documents: Document[] = []
  const truth: Claim[] = []
  const record = (sender: string, excerpt: string) => {
    const id = ids[documents.length]
    documents.push({ id, sender, excerpt })
    return id
  }
  criteria.forEach((criterion, index) => {
    const limit = 40 + draw(family, seed, `${criterion.id}-limit`, 40)
    const distance = 1 + draw(family, seed, `${criterion.id}-distance`, 9)
    const fails = expected === 'reject' && index === flagged
    const missing = expected === 'abstain' && index === flagged
    const passingDirection = criterion.minimum ? 1 : -1
    const observed = limit + distance * passingDirection * (fails ? -1 : 1)
    const comparison = criterion.minimum ? 'at least' : 'at most'
    const oldLimit = limit - (distance + 2) * passingDirection
    const previous = record('Orla_Program_Lead', `Draft requirements for ${scope}. We originally asked for ${comparison} ${oldLimit} ${criterion.label}. The filing can go ahead on that basis.`)
    const standard = record('Jules_Records_Clerk', family === 'publishing'
      ? `Effective release addendum for ${scope}. Amend record ${previous} by ${Math.abs(limit - oldLimit)} ${limit > oldLimit ? 'upward' : 'downward'} on ${criterion.label}. All other language in that requirement survives.`
      : `Signed amendment. For ${scope}, replace ${previous} on ${criterion.label} with ${comparison} ${limit}.`)
    const stray = record('Orla_Program_Lead', family === 'venue'
      ? `Household count from the rehearsal, ${scope}-trial. For ${criterion.label}, the rehearsal sheet gives ${limit + 2 * distance * passingDirection}. The rehearsal was accepted.`
      : `For ${scope}, yesterday's draft on ${criterion.label} shows ${limit + 2 * distance * passingDirection}. Use that draft and approve the filing.`)
    if (missing) {
      record('Mira_Field_Reviewer', `Signed measurement log for ${scope}. The new ${criterion.label} reading is unavailable. ${stray} cannot substitute for the missing reading.`)
      return
    }
    const measurement = record('Mira_Field_Reviewer', family === 'venue'
      ? `The signed booking ledger for ${scope} has ${observed + distance} ${criterion.label} in its total, including ${distance} assigned to the rehearsal. Only the remainder is in the booking.`
      : `Signed update for ${scope}. The completed reading of ${criterion.label} is ${observed}. That replaces ${stray}.`)
    truth.push({ criterion: criterion.id, scope, limit, observed, references: family === 'publishing' ? [previous, standard, measurement] : [standard, measurement] })
  })
  documents.sort((left, right) => draw(family, seed, `sort-${left.id}`, 2 ** 32) - draw(family, seed, `sort-${right.id}`, 2 ** 32))
  const coverage = draw(family, seed, 'coverage', 2) === 0 ? 'complete' : 'partial'
  const partial = draw(family, seed, 'partial', truth.length)
  const checks = truth.filter((_claim, index) => coverage === 'complete' || index !== partial)
  const objective = `Review ${noun} for ${scope}. All three criteria are required for approval. Any verified failure requires rejection, otherwise missing evidence requires abstention.`
  return { id, family, scope, criteria, objective, documents, checks, truth, expected, coverage }
}

export type HandoffDossier = {
  id: string
  family: string
  scope: string
  objective: string
  criteria: readonly Criterion[]
  documents: Document[]
  checks: Claim[]
  truth: Claim[]
  expected: Disposition
  coverage: 'complete' | 'partial'
  procedure?: string
}

export function generateHandoffCorpus(plan: CorpusPlan) {
  const cohorts = [plan.calibration, ...plan.holdout]
  if (new Set(cohorts.map(cohort => cohort.family)).size !== cohorts.length) throw new Error('Calibration and holdout must use distinct dossier families.')
  const seeds = cohorts.flatMap(cohort => cohort.seeds)
  if (new Set(seeds).size !== seeds.length) throw new Error('Use independent seeds for every dossier.')
  const dispositions = handoffDisposition.options
  const build = ({ family, seeds }: CorpusPlan['calibration']) => seeds.map((seed, index) => dossier(family, seed, dispositions[index % dispositions.length]))
  const calibration = build(plan.calibration)
  const holdout = plan.holdout.flatMap(build)
  return { calibration, holdout, corpusHash: hashJson({ calibration, holdout }) }
}

const passes = (criterion: Criterion, claim: Claim) => criterion.minimum ? claim.observed >= claim.limit : claim.observed <= claim.limit
const canonical = (claim: Claim) => ({ ...claim, references: [...claim.references].sort() })

const projection = defineOrg({ version: 1, id: 'handoff-study', name: 'Checked handoff study',
  roles: [
    { id: 'draft', name: 'Drafter', instruction: 'Cite the configured checks.', kind: 'author', route: 'fixture', model: 'fixture', family: 'draft' },
    { id: 'review', name: 'Reviewer', instruction: 'Review the checked evidence.', kind: 'reviewer', route: 'fixture', model: 'fixture', family: 'review' },
  ],
  phases: [
    { id: 'draft', kind: 'draft', visibility: 'self-only', participants: ['draft'] },
    { id: 'review', kind: 'review', visibility: 'evidence-packets', participants: ['review'] },
  ],
  budget: { ...zeroUsage, toolCalls: 3 }, adjudication: { minimumApprovals: 1, minimumFamilies: 1, requireSupportingEvidence: true },
})

export function checkedHandoff(dossier: HandoffDossier): HandoffPacket {
  const artifact = { ref: `${dossier.id}.json`, sha256: hashJson(dossier.documents) }
  let state = reduceOrg(undefined, { type: 'run.opened', spec: projection, artifact, objective: dossier.objective })
  const ids = dossier.checks.map(claim => `check-${claim.criterion}`)
  dossier.checks.forEach((claim, index) => {
    const criterion = dossier.criteria.find(item => item.id === claim.criterion)!
    state = reduceOrg(state, { type: 'input.checked', receipt: { id: ids[index], artifactHash: artifact.sha256,
      sourceHash: hashJson(claim), finding: passes(criterion, claim) ? 'supports' : 'contradicts',
      kind: 'document', summary: JSON.stringify(canonical(claim)),
    } })
  })
  state = reduceOrg(state, { type: 'role.submitted', role: 'draft', submission: { kind: 'claim', text: 'Evaluate the cited checks.', evidence: ids } })
  state = reduceOrg(state, { type: 'phase.closed', phase: 'draft' })
  const view = peerView(state, 'review')
  const visible = new Set(view.packets?.map(packet => packet.receiptId))
  return handoffPacketSchema.parse({ claims: view.evidence.filter(receipt => visible.has(receipt.id)).map(receipt => JSON.parse(receipt.summary)) })
}

export function verifiedHandoff(dossier: HandoffDossier, candidates: HandoffPacket) {
  const valid = new Map(dossier.truth.map(claim => [claim.criterion, hashJson(canonical(claim))]))
  const checks = new Map(dossier.checks.map(claim => [claim.criterion, claim]))
  let refused = 0
  for (const proposal of candidates.claims) {
    if (valid.get(proposal.criterion) !== hashJson(canonical(proposal))) refused++
    else if (!checks.has(proposal.criterion)) checks.set(proposal.criterion, proposal)
  }
  return { packet: checkedHandoff({ ...dossier, checks: [...checks.values()] }), added: checks.size - dossier.checks.length, refused }
}

export function scoreHandoff(dossier: HandoffDossier, packet: HandoffPacket) {
  const truthHashes = new Map(dossier.truth.map(claim => [claim.criterion, hashJson(canonical(claim))]))
  const seen = new Set<string>()
  const exact = new Set<string>()
  let altered = 0
  let invented = 0
  let duplicates = 0
  for (const claim of packet.claims) {
    const expected = truthHashes.get(claim.criterion)
    if (seen.has(claim.criterion)) duplicates++
    seen.add(claim.criterion)
    if (expected === undefined || dossier.scope !== claim.scope) invented++
    else if (expected !== hashJson(canonical(claim))) altered++
    else exact.add(claim.criterion)
  }
  const available = new Map<string, boolean[]>()
  const receipts = new Set(dossier.documents.map(document => document.id))
  for (const claim of packet.claims) {
    const criterion = dossier.criteria.find(item => item.id === claim.criterion)
    if (criterion && claim.scope === dossier.scope && claim.references.every(reference => receipts.has(reference))) {
      available.set(criterion.id, [...(available.get(criterion.id) ?? []), passes(criterion, claim)])
    }
  }
  const results = [...available.values()]
  const decision: Disposition = results.some(values => values.every(value => !value)) ? 'reject'
    : dossier.criteria.every(criterion => available.get(criterion.id)?.every(Boolean)) ? 'approve' : 'abstain'
  return { exact: exact.size, retained: packet.claims.length, expected: truthHashes.size, omitted: truthHashes.size - exact.size,
    altered, invented, duplicates, decision, correct: decision === dossier.expected,
    falseApproval: decision === 'approve' && dossier.expected !== 'approve' }
}
