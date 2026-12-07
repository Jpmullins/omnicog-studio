import { createPublicKey, sign, verify } from 'node:crypto'
import type { KeyObject } from 'node:crypto'
import { z } from 'zod'
import { canonicalJson, contentHash } from '../kernel/canonical.js'
import { decisionReasonSchema, degradedQuorumSchema } from '../kernel/events.js'
import { replayJournal } from '../kernel/journal.js'
import { artifactSchema, digest, identifier, timestamp } from '../kernel/spec.js'

const receipt = z.strictObject({
  id: identifier,
  sourceHash: digest,
  finding: z.enum(['supports', 'contradicts', 'inconclusive']),
})
const usage = z.strictObject({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  costMicros: z.number().int().nonnegative(),
  inferenceCalls: z.number().int().nonnegative(),
  toolCalls: z.number().int().nonnegative(),
})
const payload = z.strictObject({
  version: z.literal(1),
  run: identifier,
  organization: identifier,
  journalHead: digest,
  artifact: artifactSchema,
  specHash: digest,
  configurationHash: digest.optional(),
  decision: z.strictObject({
    verdict: z.enum(['approved', 'rejected', 'inconclusive']),
    reason: decisionReasonSchema,
    approvals: z.number().int().nonnegative(),
    families: z.number().int().nonnegative(),
    degradedQuorum: degradedQuorumSchema.optional(),
  }),
  evidence: z.array(receipt).max(102_400),
  spend: usage,
  issuedAt: timestamp,
  expiresAt: timestamp,
  issuer: digest,
})
const certificateSchema = z.strictObject({
  payload,
  signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
})
export type OrganizationCertificate = z.infer<typeof certificateSchema>

function issuerId(key: KeyObject) {
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Organization certificates require an Ed25519 key.')
  const pub = key.type === 'private' ? createPublicKey(key) : key
  return contentHash(pub.export({ format: 'der', type: 'spki' }))
}

export function issueOrganizationCertificate(records: Iterable<unknown>, options: {
  key: KeyObject
  expectedHead: string
  issuedAt: number
  expiresAt: number
}): OrganizationCertificate {
  if (options.key.type !== 'private') throw new Error('Issuance requires the private signing key.')
  const { head, state } = replayJournal(records, options.expectedHead)
  if (!state.decision || state.status !== 'complete') throw new Error('Complete adjudication before issuing a certificate.')
  if (options.issuedAt < head.at || options.expiresAt <= options.issuedAt) throw new Error('The certificate validity period must follow the recorded decision.')
  const { evidence, ...decision } = state.decision
  const body = payload.parse({
    version: 1, run: head.run, organization: state.spec.id, journalHead: head.hash,
    artifact: state.artifact, specHash: state.specHash, configurationHash: state.configurationHash,
    decision, evidence: evidence.map(id => {
      const entry = state.evidence.get(id)?.receipt
      if (!entry) throw new Error('An adjudication receipt could not be found.')
      return { id, sourceHash: entry.sourceHash, finding: entry.finding }
    }),
    spend: state.spent, issuedAt: options.issuedAt, expiresAt: options.expiresAt, issuer: issuerId(options.key),
  })
  const signature = sign(null, Buffer.from(canonicalJson(body)), options.key).toString('base64url')
  return { payload: body, signature }
}

export function verifyOrganizationCertificate(input: unknown, options: {
  key: KeyObject
  now: number
  artifactHash?: string
  expectedHead?: string
}) {
  if (options.key.type !== 'public') throw new Error('Supply the trusted public signing key.')
  const certificate = certificateSchema.parse(input)
  if (canonicalJson(input) !== canonicalJson(certificate)) throw new Error('The certificate encoding differs from its signed form.')
  if (issuerId(options.key) !== certificate.payload.issuer) throw new Error('The certificate issuer is unrecognized.')
  const signature = Buffer.from(certificate.signature, 'base64url')
  if (signature.toString('base64url') !== certificate.signature
    || !verify(null, Buffer.from(canonicalJson(certificate.payload)), options.key, signature)) {
    throw new Error('The certificate signature failed verification.')
  }
  const now = timestamp.parse(options.now)
  if (now < certificate.payload.issuedAt || now >= certificate.payload.expiresAt) throw new Error('The certificate is outside its validity period.')
  if (options.expectedHead !== undefined && options.expectedHead !== certificate.payload.journalHead) {
    throw new Error('The certificate refers to a different journal.')
  }
  if (options.artifactHash !== undefined && options.artifactHash !== certificate.payload.artifact.sha256) {
    throw new Error('The certificate refers to a different artifact version.')
  }
  return certificate.payload
}
