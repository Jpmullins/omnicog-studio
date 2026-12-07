import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import type { SQLOutputValue } from 'node:sqlite'
import { z } from 'zod'
import { canonicalJson, hashJson } from '../kernel/canonical.js'
import { memoryFactSchema } from '../kernel/events.js'
import type { MemoryFact } from '../kernel/events.js'
import { replayJournal } from '../kernel/journal.js'
import { artifactSchema, digest, identifier, summary, timestamp } from '../kernel/spec.js'
import type { ArtifactPin } from '../kernel/spec.js'
import { evaluateInput, organizationCheck } from './org-checks.js'
import type { OrganizationCheck } from './org-checks.js'

const claimMetadata = {
  organization: identifier,
  evidenceId: identifier,
  recordedAt: timestamp,
  expiresAt: timestamp.optional(),
}
const [csvFact, junitFact, sarifFact, npmFact, wptFact] = memoryFactSchema.options
const claimSchema = z.discriminatedUnion('predicate', [
  csvFact.extend(claimMetadata), junitFact.extend(claimMetadata), sarifFact.extend(claimMetadata), npmFact.extend(claimMetadata),
  wptFact.extend(claimMetadata),
])
export type RememberedFact = z.infer<typeof claimSchema>
type Proof = {
  records: Iterable<unknown>
  expectedHead: string
  artifactText: string
  check: OrganizationCheck
}

type Scope = { organization: string; subject: string }
const auditSchema = z.strictObject({
  organization: identifier, sequence: z.number().int().positive(), at: timestamp,
  previous: digest.nullable(), event: z.string().min(1).max(96), detail: z.unknown(), hash: digest,
})
type AuditRecord = z.infer<typeof auditSchema>

function readAuditRecord(row: Record<string, SQLOutputValue>, prior?: AuditRecord): AuditRecord {
  const record = auditSchema.parse(JSON.parse(String(row.record)))
  const { hash, ...body } = record
  if (body.organization !== row.organization || body.sequence !== row.sequence || body.at !== row.at || hash !== row.hash
    || body.previous !== (prior?.hash ?? null) || body.sequence !== (prior?.sequence ?? 0) + 1 || body.at < (prior?.at ?? 0)
    || hashJson(body) !== hash) throw new Error('The organizational memory audit chain failed verification.')
  return record
}

function checkedProof(proof: Proof, finding: 'supports' | 'contradicts') {
  const { state, head } = replayJournal(proof.records, digest.parse(proof.expectedHead))
  const wanted = finding === 'supports' ? 'approved' : 'rejected'
  const check = organizationCheck.parse(proof.check)
  if (state.status !== 'complete' || state.decision?.verdict !== wanted || !state.decision.evidence.includes(check.id)) {
    throw new Error('The decision did not adopt the required verification receipt.')
  }
  const record = state.evidence.get(check.id)
  const [{ receipt, observation }] = evaluateInput(state.artifact, proof.artifactText, [check])
  if (!record?.checked || receipt.finding !== finding || canonicalJson(record.receipt) !== canonicalJson(receipt)) {
    throw new Error('The evidence could not be independently reproduced from the pinned artifact.')
  }
  return { organization: state.spec.id, artifact: state.artifact, decisionAt: head.at, receipt, check, observation }
}

function npmReleaseIndex({ packageName, packageVersion }: { packageName: string; packageVersion: string }) {
  return hashJson({ packageName, packageVersion })
}

function claimIndex(fact: RememberedFact) {
  if (fact.predicate === 'csv-integer-total') return { column: fact.column, value: fact.value }
  if (fact.predicate === 'npm-node-engine-range') return { column: npmReleaseIndex(fact), value: fact.nodeRange }
  if (fact.predicate === 'wpt-handoff-citation') return { column: hashJson(fact.scope), value: String(fact.nonpassing) }
  return { column: hashJson(fact.policy), value: 'supports' }
}

function readClaim(row: Record<string, SQLOutputValue>): RememberedFact {
  const fact = claimSchema.parse(JSON.parse(String(row.claim)))
  const { id, recordedAt: _recordedAt, expiresAt, ...body } = fact
  const { column, value } = claimIndex(fact)
  if (hashJson(body) !== id || row.id !== id || row.organization !== fact.organization || row.subject !== fact.subject
    || (row.predicate ?? 'csv-integer-total') !== fact.predicate || row.column_name !== column || row.value !== value || row.expires !== (expiresAt ?? null)
    || row.artifact_ref !== fact.artifact.ref || row.artifact_hash !== fact.artifact.sha256) {
    throw new Error('The stored memory claim does not match its proof digest and index.')
  }
  return fact
}

export function inspectMemorySnapshot(database: DatabaseSync) {
  let sources = 0
  for (const row of database.prepare('SELECT organization, ref, digest FROM org_memory_sources').iterate()) {
    identifier.parse(row.organization)
    artifactSchema.parse({ ref: row.ref, sha256: row.digest })
    sources++
  }
  let claims = 0
  for (const row of database.prepare('SELECT * FROM org_memory_claims').iterate()) {
    readClaim(row)
    claims++
  }
  if (database.prepare(`
    SELECT 1 FROM org_memory_claims m WHERE m.status = 'current' AND NOT EXISTS (
      SELECT 1 FROM org_memory_sources s WHERE s.organization = m.organization AND s.ref = m.artifact_ref AND s.digest = m.artifact_hash
    ) LIMIT 1
  `).get()) throw new Error('A current memory claim refers to a different source revision.')

  const digest = createHash('sha256')
  let organizations = 0
  let events = 0
  let previous: AuditRecord | undefined
  function recordHead({ organization, sequence, hash }: AuditRecord) {
    digest.update(canonicalJson({ organization, sequence, hash }) + '\n')
    organizations++
  }
  for (const row of database.prepare('SELECT * FROM org_memory_audit ORDER BY organization, sequence').iterate()) {
    if (previous && previous.organization !== row.organization) {
      recordHead(previous)
      previous = undefined
    }
    previous = readAuditRecord(row, previous)
    events++
  }
  if (previous) recordHead(previous)
  return { organizations, events, claims, sources, auditHeads: digest.digest('hex') }
}

export class EvidenceMemory {
  private readonly db: DatabaseSync

  constructor(path: string) {
    this.db = new DatabaseSync(path)
    try {
      this.db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = FULL;
        PRAGMA busy_timeout = 5000;
        CREATE TABLE IF NOT EXISTS org_memory_sources (
          organization TEXT NOT NULL,
          ref TEXT NOT NULL,
          digest TEXT NOT NULL,
          PRIMARY KEY (organization, ref)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS org_memory_claims (
          organization TEXT NOT NULL,
          id TEXT NOT NULL,
          subject TEXT NOT NULL,
          column_name TEXT NOT NULL,
          value TEXT NOT NULL,
          artifact_ref TEXT NOT NULL,
          artifact_hash TEXT NOT NULL,
          expires INTEGER,
          status TEXT NOT NULL CHECK (status IN ('current','contested','superseded','invalidated')),
          claim TEXT NOT NULL,
          predicate TEXT NOT NULL DEFAULT 'csv-integer-total',
          PRIMARY KEY (organization, id)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS org_memory_source ON org_memory_claims (organization, artifact_ref, artifact_hash);
        CREATE TABLE IF NOT EXISTS org_memory_audit (
          organization TEXT NOT NULL,
          sequence INTEGER NOT NULL,
          at INTEGER NOT NULL,
          hash TEXT NOT NULL,
          record TEXT NOT NULL,
          PRIMARY KEY (organization, sequence)
        ) STRICT;
      `)
      this.transaction(() => {
        if (!this.db.prepare('PRAGMA table_info(org_memory_claims)').all().some(column => column.name === 'predicate')) {
          this.db.exec("ALTER TABLE org_memory_claims ADD COLUMN predicate TEXT NOT NULL DEFAULT 'csv-integer-total'")
          this.db.exec('DROP INDEX IF EXISTS org_memory_subject')
        }
        this.db.exec('CREATE INDEX IF NOT EXISTS org_memory_policy ON org_memory_claims (organization, subject, predicate, column_name, status)')
      })
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  close(): void { this.db.close() }

  remember(scope: Scope, proof: Proof, options: { now?: number; expiresAt?: number } = {}): RememberedFact {
    const organization = identifier.parse(scope.organization)
    const subject = identifier.parse(scope.subject)
    const recordedAt = timestamp.parse(options.now ?? Date.now())
    const verified = checkedProof(proof, 'supports')
    if (organization !== verified.organization) throw new Error('The run belongs to a different organization.')
    if (recordedAt < verified.decisionAt || (options.expiresAt !== undefined && options.expiresAt <= recordedAt)) {
      throw new Error('The memory record must follow the decision and have a future expiration.')
    }
    const observed = verified.observation
    const factObservation = observed.predicate === 'wpt-handoff-citation'
      ? { predicate: observed.predicate, scope: observed.scope, nonpassing: observed.nonpassing } : observed
    const body = {
      organization, subject, ...factObservation, artifact: verified.artifact, journalHead: proof.expectedHead,
      evidenceId: verified.receipt.id, sourceHash: verified.receipt.sourceHash,
    }
    const fact = claimSchema.parse({ ...body, id: hashJson(body), recordedAt, expiresAt: options.expiresAt })
    const { column, value } = claimIndex(fact)
    return this.transaction(() => {
      const prior = this.db.prepare('SELECT * FROM org_memory_claims WHERE organization = ? AND id = ?').get(organization, fact.id)
      const source = this.source(organization, fact.artifact.ref)
      if (source !== undefined && source !== fact.artifact.sha256) throw new Error('Reconcile the source version before importing this result.')
      if (prior) return readClaim(prior)
      if (source === undefined) this.setSource(organization, fact.artifact)

      const conflicts = this.db.prepare(`
        SELECT id FROM org_memory_claims WHERE organization = ? AND subject = ? AND predicate = ? AND column_name = ?
        AND (status = 'contested' OR (status = 'current' AND value <> ? AND (expires IS NULL OR expires > ?))) ORDER BY id
      `).all(organization, subject, fact.predicate, column, value, recordedAt).map(row => String(row.id))
      const status = conflicts.length ? 'contested' : 'current'
      this.db.prepare(`
        INSERT INTO org_memory_claims (organization,id,subject,predicate,column_name,value,artifact_ref,artifact_hash,expires,status,claim)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)
      `).run(organization, fact.id, subject, fact.predicate, column, value, fact.artifact.ref, fact.artifact.sha256, fact.expiresAt ?? null,
        status, canonicalJson(fact))
      if (conflicts.length) {
        this.db.prepare(`
          UPDATE org_memory_claims SET status = 'contested' WHERE organization = ? AND subject = ? AND predicate = ? AND column_name = ?
          AND status = 'current' AND (expires IS NULL OR expires > ?)
        `).run(organization, subject, fact.predicate, column, recordedAt)
      }
      this.audit(organization, recordedAt, 'claim.remembered', { fact, status, conflicts })
      return fact
    })
  }

  reviseSource(organizationId: string, input: ArtifactPin, previousHash: string, now = Date.now()): number {
    const organization = identifier.parse(organizationId)
    const artifact = artifactSchema.parse(input)
    const previous = digest.parse(previousHash)
    timestamp.parse(now)
    return this.transaction(() => {
      const current = this.source(organization, artifact.ref)
      if (current === artifact.sha256) return 0
      if (current !== previous) throw new Error('The recorded source changed. Read the latest revision before updating it.')
      this.setSource(organization, artifact)
      const obsolete = this.db.prepare(`
        UPDATE org_memory_claims SET status = 'invalidated' WHERE organization = ? AND artifact_ref = ? AND artifact_hash = ?
        AND status IN ('current','contested') RETURNING id
      `).all(organization, artifact.ref, previous).map(row => String(row.id)).sort()
      this.audit(organization, now, 'source.revised', { artifact, previous, invalidated: obsolete })
      return obsolete.length
    })
  }

  challenge(scope: Scope, proof: Proof, now = Date.now()): number {
    const organization = identifier.parse(scope.organization)
    const subject = identifier.parse(scope.subject)
    timestamp.parse(now)
    const verified = checkedProof(proof, 'contradicts')
    if (verified.organization !== organization) throw new Error('The run belongs to a different organization.')
    if (now < verified.decisionAt) throw new Error('The challenge must follow the recorded decision.')
    const { observation, check } = verified
    if (observation.predicate === 'wpt-handoff-citation' && observation.nonpassing === null) return 0
    const column = observation.predicate === 'csv-integer-total' ? observation.column
      : observation.predicate === 'npm-node-engine-range' ? npmReleaseIndex(observation)
        : observation.predicate === 'wpt-handoff-citation' ? hashJson(observation.scope) : hashJson(observation.policy)
    const value = check.kind === 'csv-integer-total' ? BigInt(check.expected).toString()
      : check.kind === 'npm-node-engine-range' ? check.expectedRange
        : observation.predicate === 'wpt-handoff-citation' ? String(observation.claimedNonpassing) : 'supports'
    return this.transaction(() => {
      const current = this.source(organization, verified.artifact.ref)
      if (current !== undefined && current !== verified.artifact.sha256) throw new Error('Reconcile the source version before importing this result.')
      const affected = this.db.prepare(`
        UPDATE org_memory_claims SET status = 'contested'
        WHERE organization = ? AND subject = ? AND predicate = ? AND column_name = ? AND value = ? AND status = 'current'
        AND (expires IS NULL OR expires > ?) RETURNING id
      `).all(organization, subject, observation.predicate, column, value, now)
        .map(row => String(row.id)).sort()
      if (affected.length) this.audit(organization, now, 'claim.challenged', {
        subject, artifact: verified.artifact, receipt: verified.receipt.sourceHash, journalHead: proof.expectedHead, affected,
      })
      return affected.length
    })
  }

  resolve(scope: Scope, factId: string, reason: string, now = Date.now()): void {
    const organization = identifier.parse(scope.organization)
    const subject = identifier.parse(scope.subject)
    const id = digest.parse(factId)
    const explanation = summary.parse(reason)
    timestamp.parse(now)
    this.transaction(() => {
      const row = this.db.prepare(`
        SELECT * FROM org_memory_claims WHERE organization = ? AND subject = ? AND id = ?
        AND status = 'contested' AND (expires IS NULL OR expires > ?)
      `).get(organization, subject, id, now)
      if (!row) throw new Error('Choose a current contested claim for this subject.')
      const fact = readClaim(row)
      const { column } = claimIndex(fact)
      const superseded = this.db.prepare(`
        UPDATE org_memory_claims SET status = 'superseded' WHERE organization = ? AND subject = ? AND predicate = ? AND column_name = ?
        AND id <> ? AND status IN ('current','contested') RETURNING id
      `).all(organization, subject, fact.predicate, column, id).map(value => String(value.id)).sort()
      this.db.prepare("UPDATE org_memory_claims SET status = 'current' WHERE organization = ? AND id = ?").run(organization, id)
      this.audit(organization, now, 'claim.adjudicated', { id, subject, reason: explanation, superseded })
    })
  }

  current(scope: Scope, now = Date.now()): RememberedFact[] {
    return this.db.prepare(`
      SELECT m.* FROM org_memory_claims m JOIN org_memory_sources s ON s.organization = m.organization
      AND s.ref = m.artifact_ref AND s.digest = m.artifact_hash
      WHERE m.organization = ? AND m.subject = ? AND m.status = 'current'
      AND (m.expires IS NULL OR m.expires > ?) ORDER BY m.id
    `).all(identifier.parse(scope.organization), identifier.parse(scope.subject), timestamp.parse(now))
      .map(readClaim)
  }

  snapshot(scope: Scope, artifact: ArtifactPin, now = Date.now()): MemoryFact[] {
    return this.current(scope, now)
      .filter(fact => fact.artifact.ref !== artifact.ref || fact.artifact.sha256 === artifact.sha256)
      .map(({ organization: _organization, evidenceId: _evidenceId, recordedAt: _recordedAt, expiresAt: _expiresAt, ...fact }) => fact)
  }

  history(organizationId: string, expectedHead?: string) {
    const organization = identifier.parse(organizationId)
    const records: AuditRecord[] = []
    for (const row of this.db.prepare('SELECT * FROM org_memory_audit WHERE organization = ? ORDER BY sequence').iterate(organization)) {
      records.push(readAuditRecord(row, records.at(-1)))
    }
    if (expectedHead !== undefined && expectedHead !== records.at(-1)?.hash) throw new Error('The organizational memory audit head differs.')
    return records
  }

  private transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const value = fn()
      this.db.exec('COMMIT')
      return value
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private source(organization: string, ref: string) {
    return this.db.prepare('SELECT digest FROM org_memory_sources WHERE organization = ? AND ref = ?').get(organization, ref)?.digest
  }

  private setSource(organization: string, artifact: ArtifactPin) {
    this.db.prepare('INSERT INTO org_memory_sources VALUES (?,?,?) ON CONFLICT(organization,ref) DO UPDATE SET digest = excluded.digest')
      .run(organization, artifact.ref, artifact.sha256)
  }

  private audit(organization: string, now: number, event: string, detail: object) {
    const head = this.db.prepare('SELECT sequence, at, hash FROM org_memory_audit WHERE organization = ? ORDER BY sequence DESC LIMIT 1').get(organization)
    const record = { organization, sequence: Number(head?.sequence ?? 0) + 1, at: Math.max(now, Number(head?.at ?? 0)),
      previous: head ? String(head.hash) : null, event, detail }
    const hash = hashJson(record)
    this.db.prepare('INSERT INTO org_memory_audit VALUES (?,?,?,?,?)').run(organization, record.sequence, record.at, hash, canonicalJson({ ...record, hash }))
  }
}
