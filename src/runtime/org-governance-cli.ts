import { createPrivateKey, createPublicKey } from 'node:crypto'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { parseRecord, readJournalLines } from '../kernel/journal.js'
import { digest, identifier } from '../kernel/spec.js'
import { EvidenceMemory } from './evidence-memory.js'
import { issueOrganizationCertificate, verifyOrganizationCertificate } from './org-certificate.js'
import { csvTotalCheck, organizationCheck } from './org-checks.js'

type Files = {
  read: (path: string, limit: number) => Promise<string>
  write: (path: string, contents: string) => Promise<void>
}
const archiveBytes = 128 * 1024 * 1024
const inputBytes = 4 * 1024 * 1024

function required(value: string | undefined, option: string) {
  if (!value) throw new Error('Supply --' + option + '.')
  return value
}

export async function certificateCommand(command: 'certify' | 'verify-certificate', args: string[], files: Files) {
  if (command === 'verify-certificate') {
    const { values } = parseArgs({ args, options: {
      certificate: { type: 'string' }, 'public-key': { type: 'string' }, head: { type: 'string' }, 'artifact-sha256': { type: 'string' },
    } })
    const key = createPublicKey(await files.read(required(values['public-key'], 'public-key'), 128 * 1024))
    const body: unknown = JSON.parse(await files.read(required(values.certificate, 'certificate'), inputBytes))
    const verified = verifyOrganizationCertificate(body, { key, now: Date.now(),
      expectedHead: values.head, artifactHash: values['artifact-sha256'] })
    console.log(JSON.stringify(verified))
    return
  }
  const { values } = parseArgs({ args, options: {
    archive: { type: 'string' }, head: { type: 'string' }, 'private-key': { type: 'string' },
    certificate: { type: 'string' }, 'valid-hours': { type: 'string' },
  } })
  const source = resolve(required(values.archive, 'archive'))
  const signingKey = resolve(required(values['private-key'], 'private-key'))
  const output = resolve(required(values.certificate, 'certificate'))
  if (output === source || output === signingKey) throw new Error('Choose an output path different from the journal and key.')
  const hours = Number(values['valid-hours'] ?? 24)
  if (!Number.isInteger(hours) || hours < 1 || hours > 8760) throw new Error('Choose a validity duration from 1 to 8,760 hours.')
  const key = createPrivateKey(await files.read(signingKey, 128 * 1024))
  const records = readJournalLines(await files.read(source, archiveBytes))
  const issuedAt = Date.now()
  const certificate = issueOrganizationCertificate(records, { key, issuedAt, expiresAt: issuedAt + hours * 3_600_000,
    expectedHead: digest.parse(required(values.head, 'head')) })
  await files.write(output, JSON.stringify(certificate, null, 2) + '\n')
  console.log(JSON.stringify({ certificate: output, head: certificate.payload.journalHead, issuer: certificate.payload.issuer }))
}

export async function memoryCommand(args: string[], files: Files) {
  const [operation, ...flags] = args
  if (!['list', 'remember', 'challenge', 'revise-source', 'resolve', 'history'].includes(operation)) {
    throw new Error('Choose memory list, remember, challenge, revise-source, resolve, or history.')
  }
  const proof = operation === 'remember' || operation === 'challenge'
  const { values } = parseArgs({ args: flags, options: {
    database: { type: 'string' }, organization: { type: 'string' }, subject: { type: 'string' },
    archive: { type: 'string' }, head: { type: 'string' }, artifact: { type: 'string' }, check: { type: 'string' },
    'check-file': { type: 'string' },
    column: { type: 'string' }, expected: { type: 'string' }, 'expires-in-hours': { type: 'string' },
    ref: { type: 'string' }, previous: { type: 'string' }, sha256: { type: 'string' },
    claim: { type: 'string' }, reason: { type: 'string' },
  } })
  const allowed: Record<string, string[]> = {
    list: ['subject'],
    history: ['head'],
    remember: ['subject', 'archive', 'head', 'artifact', 'check', 'column', 'expected', 'check-file', 'expires-in-hours'],
    challenge: ['subject', 'archive', 'head', 'artifact', 'check', 'column', 'expected', 'check-file'],
    'revise-source': ['ref', 'previous', 'sha256'],
    resolve: ['subject', 'claim', 'reason'],
  }
  const extra = Object.keys(values).find(option => !['database', 'organization', ...allowed[operation]].includes(option))
  if (extra) throw new Error('The ' + operation + ' operation does not accept --' + extra + '.')
  const path = resolve(required(values.database, 'database'))
  if (proof && [values.artifact, values.archive, values['check-file']].some(value => value && resolve(value) === path)) {
    throw new Error('Use a memory database separate from the proof files.')
  }
  const organization = identifier.parse(required(values.organization, 'organization'))
  const scope = { organization, subject: values.subject ?? '' }
  if (operation !== 'history' && operation !== 'revise-source') identifier.parse(scope.subject)
  const memory = new EvidenceMemory(path)
  try {
    if (operation === 'list') console.log(JSON.stringify(memory.current(scope), null, 2))
    else if (operation === 'history') console.log(JSON.stringify(memory.history(organization, values.head), null, 2))
    else if (operation === 'revise-source') {
      const affected = memory.reviseSource(organization, { ref: required(values.ref, 'ref'), sha256: digest.parse(required(values.sha256, 'sha256')) },
        digest.parse(required(values.previous, 'previous')))
      console.log(JSON.stringify({ invalidated: affected }))
    } else if (operation === 'resolve') {
      const claim = digest.parse(required(values.claim, 'claim'))
      memory.resolve(scope, claim, required(values.reason, 'reason'))
      console.log(JSON.stringify({ resolved: claim }))
    } else {
      const checkFile = values['check-file'] === undefined ? undefined : resolve(values['check-file'])
      if (checkFile !== undefined && (values.check !== undefined || values.column !== undefined || values.expected !== undefined)) {
        throw new Error('Supply either --check-file or the CSV proof flags.')
      }
      const check = checkFile !== undefined ? organizationCheck.parse(JSON.parse(await files.read(checkFile, inputBytes))) : csvTotalCheck.parse({
        id: required(values.check, 'check'), kind: 'csv-integer-total',
        column: required(values.column, 'column'), expected: required(values.expected, 'expected'),
      })
      const archive = resolve(required(values.archive, 'archive'))
      const artifact = resolve(required(values.artifact, 'artifact'))
      const expectedHead = digest.parse(required(values.head, 'head'))
      const records = [...readJournalLines(await files.read(archive, archiveBytes))].map(parseRecord)
      const artifactText = await files.read(artifact, inputBytes)
      const source = { expectedHead, records, artifactText, check }
      if (operation === 'challenge') {
        console.log(JSON.stringify({ contested: memory.challenge(scope, source) }))
      } else {
        const now = Date.now()
        const hours = values['expires-in-hours'] === undefined ? undefined : Number(values['expires-in-hours'])
        if (hours !== undefined && (!Number.isSafeInteger(hours) || hours < 1 || hours > 8760)) {
          throw new Error('Choose an expiration from 1 to 8,760 hours.')
        }
        console.log(JSON.stringify(memory.remember(scope, source, { now, expiresAt: hours === undefined ? undefined : now + hours * 3_600_000 })))
      }
    }
  } finally {
    memory.close()
  }
}
