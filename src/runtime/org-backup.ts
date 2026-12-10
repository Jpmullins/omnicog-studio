import { createHash } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { chmod, copyFile, lstat, mkdir, mkdtemp, open, readFile, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { DatabaseSync, backup } from 'node:sqlite'
import { z } from 'zod'
import { canonicalJson, hashJson } from '../kernel/canonical.js'
import { digest } from '../kernel/spec.js'
import { inspectMemorySnapshot } from './evidence-memory.js'
import { inspectLedgerSnapshot } from './org-ledger.js'

const ledgerFile = 'ledger.sqlite'
const memoryFile = 'memory.sqlite'
const manifestFile = 'backup.json'
const count = z.number().int().nonnegative()
const file = z.strictObject({ bytes: count, sha256: digest })
const manifestSchema = z.strictObject({
  version: z.literal(1),
  ledger: file.extend({ runs: count, events: count, jobs: count, journalHeads: digest,
    calibration: z.strictObject({ audits: count, sha256: digest }).optional() }),
  memory: file.extend({ organizations: count, events: count, claims: count, sources: count, auditHeads: digest }).optional(),
})
type Manifest = z.infer<typeof manifestSchema>

async function regularFile(path: string) {
  const info = await lstat(path)
  if (!info.isFile()) throw new Error('Choose regular database and backup files.')
  return info
}

async function syncDirectory(path: string) {
  const directory = await open(path, 'r')
  try { await directory.sync() }
  finally { await directory.close() }
}

async function publishDirectory<T>(path: string, prepare: (staging: string) => Promise<T>): Promise<T> {
  const parent = dirname(path)
  const staging = await mkdtemp(join(parent, '.merocosm-backup-'))
  try {
    const result = await prepare(staging)
    await syncDirectory(staging)
    await mkdir(path, { mode: 0o700 })
    try { await rename(staging, path) }
    catch (error) {
      await rmdir(path).catch(() => undefined)
      throw error
    }
    await syncDirectory(parent)
    return result
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

async function inspectFile<T extends object>(path: string, inspect: (database: DatabaseSync) => T, expectedFile?: z.infer<typeof file>) {
  const info = await regularFile(path)
  const checksum = createHash('sha256')
  for await (const chunk of createReadStream(path)) checksum.update(chunk)
  const sha256 = checksum.digest('hex')
  if (expectedFile && (info.size !== expectedFile.bytes || sha256 !== expectedFile.sha256)) {
    throw new Error('A backup database differs from its verified manifest.')
  }
  const db = new DatabaseSync(path, { readOnly: true })
  let inventory: T
  try {
    for (const entry of db.prepare('PRAGMA integrity_check').iterate()) {
      if (entry.integrity_check !== 'ok') throw new Error('The SQLite snapshot failed its integrity check.')
    }
    inventory = inspect(db)
  } finally { db.close() }
  return { bytes: info.size, sha256, ...inventory }
}

async function snapshotFile(source: string, destination: string) {
  const absoluteSource = await realpath(source)
  await regularFile(absoluteSource)
  const empty = await open(destination, 'wx', 0o600)
  await empty.close()
  const input = new DatabaseSync(absoluteSource, { readOnly: true, timeout: 5000 })
  try { await backup(input, destination) }
  finally { input.close() }

  const copy = new DatabaseSync(destination)
  try { copy.exec('PRAGMA journal_mode = DELETE;') }
  finally { copy.close() }
}

function resultFor(path: string, manifest: Manifest) {
  return { path, manifestSha256: hashJson(manifest), ledger: join(path, ledgerFile),
    ...(manifest.memory && { memory: join(path, memoryFile) }), manifest }
}

export async function backupInstitution(ledger: string, path: string, memory?: string) {
  const manifest = await publishDirectory(path, async staging => {
    await snapshotFile(ledger, join(staging, ledgerFile))
    if (memory) await snapshotFile(memory, join(staging, memoryFile))
    const manifest = manifestSchema.parse({ version: 1,
      ledger: await inspectFile(join(staging, ledgerFile), inspectLedgerSnapshot),
      memory: memory ? await inspectFile(join(staging, memoryFile), inspectMemorySnapshot) : undefined,
    })
    await writeFile(join(staging, manifestFile), canonicalJson(manifest) + '\n', { flag: 'wx', mode: 0o600, flush: true })
    return manifest
  })
  return resultFor(path, manifest)
}

export async function restoreInstitution(backupPath: string, path: string, expectedManifestHash?: string) {
  const manifestPath = join(backupPath, manifestFile)
  if ((await regularFile(manifestPath)).size > 16_384) throw new Error('The backup manifest is too large.')
  const manifest = manifestSchema.parse(JSON.parse(await readFile(manifestPath, 'utf8')))
  if (expectedManifestHash !== undefined && digest.parse(expectedManifestHash) !== hashJson(manifest)) {
    throw new Error('The backup manifest does not match the supplied digest.')
  }

  await publishDirectory(path, async staging => {
    async function checkedCopy<T extends typeof manifest.ledger | NonNullable<typeof manifest.memory>>(name: string, expected: T,
      inspect: (database: DatabaseSync) => Omit<T, 'bytes' | 'sha256'>) {
      const source = join(backupPath, name)
      const target = join(staging, name)
      if ((await regularFile(source)).size !== expected.bytes) throw new Error('A backup database has a different size.')
      await copyFile(source, target, constants.COPYFILE_EXCL)
      const actual = await inspectFile(target, inspect, expected)
      if (hashJson(actual) !== hashJson(expected)) throw new Error('A backup database differs from its verified manifest.')
      await chmod(target, 0o600)
      const handle = await open(target, 'r+')
      try { await handle.sync() }
      finally { await handle.close() }
    }

    await checkedCopy(ledgerFile, manifest.ledger, inspectLedgerSnapshot)
    if (manifest.memory) await checkedCopy(memoryFile, manifest.memory, inspectMemorySnapshot)

    const restored = new DatabaseSync(join(staging, ledgerFile))
    try { restored.exec('DELETE FROM org_executors;') }
    finally { restored.close() }
  })
  return resultFor(path, manifest)
}
