import { createHash, createPublicKey, sign, verify } from 'node:crypto'
import type { KeyObject } from 'node:crypto'
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import { z } from 'zod'
import { canonicalJson, hashJson } from '../kernel/canonical.js'
import type { JournalSnapshot } from '../kernel/journal.js'
import { digest, identifier, timestamp } from '../kernel/spec.js'

const truthClass = z.enum(['clean', 'flawed'])
type TruthClass = z.infer<typeof truthClass>
const count = z.number().int().min(0).max(10_000)
const reference = z.strictObject({ count: count.min(2), errors: count }).refine(value => value.errors <= value.count)
const profileSchema = z.strictObject({
  id: identifier, organization: identifier, specHash: digest, routeHash: digest, reorganizationHash: digest.optional(),
  referenceHash: digest, reference: z.strictObject({ clean: reference, flawed: reference }),
  publicKey: z.string().max(2048).regex(/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----(?:\r?\n)?$/),
  windowSize: z.number().int().min(2).max(1000),
  alphaBasisPoints: z.number().int().min(1).max(1000), minimumIncreaseBasisPoints: z.number().int().min(1).max(10_000),
  onDrift: z.enum(['observe', 'pause']),
})
export const calibrationRegistrySchema = z.strictObject({
  version: z.literal(1), profiles: z.array(profileSchema).min(1).max(64),
}).superRefine(({ profiles }, context) => {
  if (new Set(profiles.map(profile => profile.id)).size !== profiles.length
    || new Set(profiles.map(profile => hashJson([profile.organization, profile.specHash, profile.routeHash, profile.reorganizationHash ?? null]))).size !== profiles.length) {
    context.addIssue({ code: 'custom', path: ['profiles'], message: 'Choose unique calibration profiles and a single policy per execution binding.' })
  }
})
export type CalibrationRegistry = z.infer<typeof calibrationRegistrySchema>
type Profile = z.infer<typeof profileSchema>
type RegisteredProfile = { policy: Profile; fingerprint: string; key: KeyObject }

const auditPayload = z.strictObject({
  version: z.literal(1), profile: digest, run: identifier, head: digest, artifactHash: digest,
  case: identifier, sourceHash: digest, truth: truthClass, issuedAt: timestamp,
})
export const calibrationAuditSchema = z.strictObject({ payload: auditPayload, signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/) })
type Audit = z.infer<typeof calibrationAuditSchema>

function signingBytes(payload: Audit['payload']) {
  return Buffer.from(canonicalJson({ kind: 'merocosm-calibration-audit', payload }))
}

export function signCalibrationAudit(input: unknown, key: KeyObject): Audit {
  if (key.type !== 'private' || key.asymmetricKeyType !== 'ed25519') throw new Error('Supply the independent private Ed25519 audit key.')
  const payload = auditPayload.parse(input)
  return { payload, signature: sign(null, signingBytes(payload), key).toString('base64url') }
}

function choose(n: number, k: number) {
  let value = 1n
  for (let i = 1; i <= Math.min(k, n - k); i++) value = (value * BigInt(n - i + 1)) / BigInt(i)
  return value
}

function asProbability(numerator: bigint, denominator: bigint) {
  const top = numerator.toString()
  const bottom = denominator.toString()
  const mantissa = (digits: string) => Number(digits[0] + '.' + digits.slice(1, 16))
  return (mantissa(top) / mantissa(bottom)) * 10 ** (top.length - bottom.length)
}

export function calibrationWindow(policy: Pick<Profile, 'reference' | 'windowSize' | 'alphaBasisPoints' | 'minimumIncreaseBasisPoints'>,
  truth: TruthClass, window: number, errors: number) {
  const prior = policy.reference[truth]
  const size = policy.windowSize
  if (!Number.isSafeInteger(window) || window < 1 || !Number.isSafeInteger(errors) || errors < 0 || errors > size) {
    throw new Error('Use a completed calibration window and its error count.')
  }
  const totalErrors = prior.errors + errors
  const limit = Math.min(size, totalErrors)
  const denominator = choose(prior.count + size, totalErrors)
  let term = choose(size, errors) * choose(prior.count, prior.errors)
  let tail = term
  for (let recent = errors; recent < limit; recent++) {
    term = (term * BigInt(size - recent) * BigInt(totalErrors - recent))
      / (BigInt(recent + 1) * BigInt(prior.count - totalErrors + recent + 1))
    tail += term
  }
  // Allocate half the lifetime error budget to each truth class and telescope over its looks.
  const spendingDenominator = 20_000n * BigInt(window) * (BigInt(window) + 1n)
  const increase = errors * prior.count - prior.errors * size
  const triggered = increase * 10_000 >= policy.minimumIncreaseBasisPoints * prior.count * size
    && tail * spendingDenominator <= denominator * BigInt(policy.alphaBasisPoints)
  return { truth, window, previous: prior, current: { count: size, errors }, increase: increase / (prior.count * size),
    pValue: asProbability(tail, denominator), alpha: policy.alphaBasisPoints / Number(spendingDenominator), triggered }
}

type Window = ReturnType<typeof calibrationWindow> & { auditHash: string }
type AuditRow = Record<string, SQLOutputValue> & { profile: string; truth: TruthClass; ordinal: number;
  receipt: string; error: number; result: string | null; triggered: number }

export class CalibrationStore {
  private readonly profiles: Map<string, RegisteredProfile>

  constructor(private readonly database: DatabaseSync, registry: CalibrationRegistry,
    private readonly write: <T>(operation: () => T) => T, signer?: KeyObject) {
    this.profiles = new Map(calibrationRegistrySchema.parse(registry).profiles.map((policy): [string, RegisteredProfile] => {
      const key = createPublicKey(policy.publicKey)
      if (key.asymmetricKeyType !== 'ed25519') throw new Error('Calibration profiles require an independent public Ed25519 key.')
      if (signer && key.equals(createPublicKey(signer))) throw new Error('Use distinct decision and calibration signing keys.')
      const { onDrift: _mode, publicKey: _pem, ...binding } = policy
      const publicKey = key.export({ format: 'der', type: 'spki' }).toString('base64')
      return [policy.id, { policy, key, fingerprint: hashJson({ ...binding, publicKey }) }]
    }))
    database.exec(`
      CREATE TABLE IF NOT EXISTS org_calibration_audits (
        profile TEXT NOT NULL,
        truth TEXT NOT NULL CHECK (truth IN ('clean','flawed')),
        ordinal INTEGER NOT NULL CHECK (ordinal > 0),
        run TEXT NOT NULL,
        artifact TEXT NOT NULL,
        study_case TEXT NOT NULL,
        receipt TEXT NOT NULL CHECK (json_valid(receipt)),
        error INTEGER NOT NULL CHECK (error IN (0,1)),
        result TEXT CHECK (result IS NULL OR json_valid(result)),
        triggered INTEGER NOT NULL CHECK (triggered IN (0,1)),
        PRIMARY KEY (profile, truth, ordinal),
        UNIQUE (profile, run),
        UNIQUE (profile, artifact),
        UNIQUE (profile, study_case)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS org_calibration_results ON org_calibration_audits (profile, truth, ordinal) WHERE result IS NOT NULL;
      CREATE INDEX IF NOT EXISTS org_calibration_alerts ON org_calibration_audits (profile, truth, ordinal) WHERE triggered = 1;
    `)
  }

  get(id: string) { return this.profiles.get(id) }

  match(organization: string, specHash: string, routeHash: string, reorganizationHash?: string) {
    for (const entry of this.profiles.values()) {
      const { policy } = entry
      if (policy.organization === organization && policy.specHash === specHash && policy.routeHash === routeHash
        && policy.reorganizationHash === reorganizationHash) return entry
    }
  }

  blocked(profile: RegisteredProfile) {
    return profile.policy.onDrift === 'pause' && !!this.database.prepare(
      'SELECT 1 FROM org_calibration_audits WHERE profile = ? AND triggered = 1 LIMIT 1').get(profile.fingerprint)
  }

  status(profile: RegisteredProfile) {
    const latest = this.database.prepare('SELECT result FROM org_calibration_audits WHERE profile = ? AND truth = ? AND result IS NOT NULL ORDER BY ordinal DESC LIMIT 1')
    const alarm = this.database.prepare('SELECT result FROM org_calibration_audits WHERE profile = ? AND truth = ? AND triggered = 1 ORDER BY ordinal LIMIT 1')
    const count = this.database.prepare('SELECT max(ordinal) AS n FROM org_calibration_audits WHERE profile = ? AND truth = ?')
    const groups = Object.fromEntries(truthClass.options.map(truth => {
      const recent = latest.get(profile.fingerprint, truth)?.result
      const triggered = alarm.get(profile.fingerprint, truth)?.result
      const received = Number(count.get(profile.fingerprint, truth)?.n ?? 0)
      return [truth, { received, pending: received % profile.policy.windowSize,
        latest: recent ? JSON.parse(String(recent)) as Window : null, firstAlert: triggered ? JSON.parse(String(triggered)) as Window : null }]
    }))
    const drifted = Object.values(groups).some(group => group.firstAlert !== null)
    return { profile: profile.policy.id, fingerprint: profile.fingerprint, referenceHash: profile.policy.referenceHash,
      windowSize: profile.policy.windowSize, onDrift: profile.policy.onDrift, groups,
      state: drifted ? 'drifted' : Object.values(groups).every(group => group.latest !== null) ? 'clear' : 'collecting',
      blocked: drifted && profile.policy.onDrift === 'pause' }
  }

  auditPage(profile: RegisteredProfile, truth: TruthClass, after: number, limit: number) {
    const rows = this.database.prepare(`SELECT ordinal, receipt, error, result FROM org_calibration_audits
      WHERE profile = ? AND truth = ? AND ordinal > ? ORDER BY ordinal LIMIT ?`).all(profile.fingerprint, truth, after, limit + 1)
    const audits = rows.slice(0, limit).map(row => ({ ordinal: Number(row.ordinal), audit: JSON.parse(String(row.receipt)) as Audit,
      error: Boolean(row.error), window: row.result === null ? null : JSON.parse(String(row.result)) as Window }))
    return { fingerprint: profile.fingerprint, truth, audits, next: rows.length > limit ? audits.at(-1)!.ordinal : null }
  }

  record(profile: RegisteredProfile, input: Audit, snapshot: JournalSnapshot, now: number) {
    const { payload } = input
    const signature = Buffer.from(input.signature, 'base64url')
    if (payload.profile !== profile.fingerprint || signature.toString('base64url') !== input.signature
      || !verify(null, signingBytes(payload), profile.key, signature)) throw new Error('The calibration audit signature or profile is invalid.')
    const encoded = canonicalJson(input)
    return this.write(() => {
      const existing = this.database.prepare('SELECT receipt, ordinal, error, result FROM org_calibration_audits WHERE profile = ? AND run = ?')
        .get(profile.fingerprint, payload.run)
      if (existing) {
        if (existing.receipt !== encoded) throw new Error('An immutable calibration audit already covers this run.')
        return { ordinal: Number(existing.ordinal), error: Boolean(existing.error), window: existing.result ? JSON.parse(String(existing.result)) as Window : null }
      }
      const { state, head } = snapshot
      if (state.status !== 'complete' || !state.decision || head.run !== payload.run || payload.head !== head.hash
        || state.spec.id !== profile.policy.organization || state.artifact.sha256 !== payload.artifactHash
        || payload.issuedAt < head.at || payload.issuedAt > now) throw new Error('The signed audit must match a completed decision, its exact head, and its pinned artifact.')
      const conflict = this.database.prepare('SELECT 1 FROM org_calibration_audits WHERE profile = ? AND (artifact = ? OR study_case = ?)')
        .get(profile.fingerprint, payload.artifactHash, payload.case)
      if (conflict) throw new Error('This artifact or independent evaluation case is already counted.')
      const error = payload.truth === 'clean' ? state.decision.verdict !== 'approved' : state.decision.verdict === 'approved'
      const latest = this.database.prepare('SELECT max(ordinal) AS n FROM org_calibration_audits WHERE profile = ? AND truth = ?')
        .get(profile.fingerprint, payload.truth)
      const ordinal = Number(latest?.n ?? 0) + 1
      const { windowSize } = profile.policy
      let window: Window | null = null
      if (ordinal % windowSize === 0) {
        const recent = this.database.prepare(`SELECT receipt, error FROM org_calibration_audits
          WHERE profile = ? AND truth = ? AND ordinal > ? ORDER BY ordinal`).all(profile.fingerprint, payload.truth, ordinal - windowSize)
        const errors = recent.reduce((total, row) => total + Number(row.error), Number(error))
        window = { ...calibrationWindow(profile.policy, payload.truth, ordinal / windowSize, errors),
          auditHash: hashJson([...recent.map(row => JSON.parse(String(row.receipt)) as Audit), input]) }
      }
      this.database.prepare('INSERT INTO org_calibration_audits VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(profile.fingerprint, payload.truth, ordinal, payload.run, payload.artifactHash, payload.case, encoded,
          Number(error), window === null ? null : canonicalJson(window), Number(window?.triggered ?? false))
      return { ordinal, error, window }
    })
  }
}

export function inspectCalibrationSnapshot(database: DatabaseSync) {
  const exists = database.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'org_calibration_audits' AND type = 'table'").get()
  if (!exists) return {}
  const rows = database.prepare('SELECT * FROM org_calibration_audits ORDER BY profile, truth, ordinal').iterate()
  const journalHead = database.prepare('SELECT 1 FROM org_events WHERE run_id = ? AND hash = ?')
  const hash = createHash('sha256')
  let audits = 0
  let cohort = ''
  let ordinal = 0
  let receipts: Audit[] = []
  let errors = 0
  for (const raw of rows) {
    const row = raw as AuditRow
    const audit = calibrationAuditSchema.parse(JSON.parse(row.receipt))
    const { payload } = audit
    if (payload.profile !== row.profile || payload.truth !== row.truth || payload.run !== row.run || payload.artifactHash !== row.artifact
      || payload.case !== row.study_case || !journalHead.get(payload.run, payload.head)) {
      throw new Error('The calibration audit index does not match its signed record and journal.')
    }
    const group = row.profile + '/' + row.truth
    if (cohort !== group) {
      cohort = group
      ordinal = 0
      receipts = []
      errors = 0
    }
    if (row.ordinal !== ++ordinal || receipts.length >= 1000) throw new Error('The calibration audit windows have gaps.')
    receipts.push(audit)
    errors += row.error
    if (row.result !== null) {
      const result = JSON.parse(row.result) as Window
      if (result.truth !== row.truth || result.window * result.current.count !== ordinal || result.current.count !== receipts.length
        || result.current.errors !== errors || result.auditHash !== hashJson(receipts) || result.triggered !== Boolean(row.triggered)) {
        throw new Error('The calibration window differs from its audit records.')
      }
      receipts = []
      errors = 0
    } else if (row.triggered) throw new Error('A calibration alarm has no completed window.')
    hash.update(canonicalJson(row) + '\n')
    audits++
  }
  return audits ? { calibration: { audits, sha256: hash.digest('hex') } } : {}
}
