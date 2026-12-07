import { z } from 'zod'
import { canonicalJson, hashJson } from './canonical.js'
import { orgEventSchema } from './events.js'
import { reduceOrg } from './reducer.js'
import type { OrgState } from './reducer.js'
import { digest, identifier, timestamp } from './spec.js'

const recordSchema = z.strictObject({
  version: z.literal(1),
  run: identifier,
  id: identifier,
  sequence: z.number().int().positive(),
  at: timestamp,
  previous: digest.nullable(),
  event: orgEventSchema,
  hash: digest,
})
export type JournalRecord = z.infer<typeof recordSchema>
export type JournalSnapshot = { head: JournalRecord; state: OrgState }

export function makeRecord(record: Omit<JournalRecord, 'hash'>): JournalRecord {
  return { ...record, hash: hashJson(record) }
}

export function parseRecord(input: unknown): JournalRecord {
  const record = recordSchema.parse(input)
  if (canonicalJson(input) !== canonicalJson(record)) throw new Error('The journal contains a noncanonical record.')
  return record
}

export function applyRecord(snapshot: JournalSnapshot | undefined, record: JournalRecord): JournalSnapshot {
  const { hash, ...payload } = record
  if (hashJson(payload) !== hash) throw new Error('The journal record hash does not match.')
  const head = snapshot?.head
  if (record.sequence !== (head?.sequence ?? 0) + 1 || record.previous !== (head?.hash ?? null)
    || (head && (record.run !== head.run || record.at < head.at))) {
    throw new Error('The journal chain contains a gap, discontinuity, or reordered record.')
  }
  if (record.event.type === 'run.opened' && record.event.forkedFrom?.run === record.run) throw new Error('A journal cannot name itself as its parent.')
  const forkCutoff = snapshot?.state.forkMode && snapshot.state.forkedFrom?.sequence
  if (record.event.type === 'fork.configured' && (!forkCutoff || record.sequence > forkCutoff + 1 || head?.event.type !== 'phase.closed')) {
    throw new Error('A fork configuration must follow a captured phase closure.')
  }
  if (forkCutoff && record.sequence === forkCutoff + 1 && record.event.type !== 'fork.configured') {
    throw new Error('Record the fork configuration before continuing from its captured head.')
  }
  return { head: record, state: reduceOrg(snapshot?.state, record.event) }
}

export function replayJournal(records: Iterable<unknown>, expectedHead?: string,
  onRecord?: (previous: JournalSnapshot | undefined, current: JournalSnapshot) => void): JournalSnapshot {
  let snapshot: JournalSnapshot | undefined
  const commands = new Set<string>()
  for (const input of records) {
    const record = parseRecord(input)
    if (commands.has(record.id)) throw new Error('The journal contains a duplicate command ID.')
    commands.add(record.id)
    const current = applyRecord(snapshot, record)
    onRecord?.(snapshot, current)
    snapshot = current
  }
  if (!snapshot) throw new Error('The journal is empty.')
  if (expectedHead !== undefined && snapshot.head.hash !== expectedHead) throw new Error('The journal does not end at the expected record.')
  return snapshot
}

export function* readJournalLines(input: string): Generator<unknown> {
  const lines = input.split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  for (const line of lines) {
    if (!line.trim()) throw new Error('The journal contains an empty record.')
    yield JSON.parse(line) as unknown
  }
}
