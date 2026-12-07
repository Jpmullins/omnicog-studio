import { hashJson } from '../kernel/canonical.js'
import { forkOriginSchema } from '../kernel/events.js'
import { makeRecord, replayJournal } from '../kernel/journal.js'
import type { JournalRecord } from '../kernel/journal.js'
import { verifyFutureSpecification } from '../kernel/reorganization.js'
import { digest, identifier, orgSpecSchema, usageKeys } from '../kernel/spec.js'
import type { OrgSpec } from '../kernel/spec.js'

export function createOrganizationFork(parent: readonly JournalRecord[], options: {
  parentHead: string
  child: string
  spec: OrgSpec
  configurationHash?: string
  rationale: string
}): JournalRecord[] {
  const head = digest.parse(options.parentHead)
  const index = parent.findIndex(record => record.hash === head)
  if (index < 0) throw new Error('The expected parent head is absent from the supplied archive.')
  const prefix = parent.slice(0, index + 1)
  const { state, head: cutoff } = replayJournal(prefix, head)
  if (cutoff.event.type !== 'phase.closed' || state.status !== 'running') throw new Error('Fork from a phase boundary before final adjudication.')
  const child = identifier.parse(options.child)
  if (child === cutoff.run) throw new Error('Choose a different child run ID.')
  const spec = orgSpecSchema.parse(options.spec)
  verifyFutureSpecification(state.spec, spec, state.phase)
  if (usageKeys.some(unit => state.spent[unit] > spec.budget[unit])) throw new Error('The fork budget must cover inherited spend.')
  const first = prefix[0].event
  const hasChangingHistory = first.type === 'run.opened' && Boolean(first.reorganization || first.forkMode
    || prefix.some(record => record.event.type === 'run.steered' || record.event.type === 'viability.paused'))
  const forkedFrom = forkOriginSchema.parse({ run: cutoff.run, head: cutoff.hash, sequence: cutoff.sequence, rationale: options.rationale })
  let previous: string | null = null
  const records = prefix.map(record => {
    const event = record.event.type === 'run.opened'
      ? { ...record.event, spec: hasChangingHistory ? record.event.spec : spec, forkedFrom,
        configurationHash: options.configurationHash, compilation: undefined,
        forkMode: hasChangingHistory ? 'reconfigure-at-cutoff' as const : undefined } : record.event
    const next = makeRecord({ version: 1, run: child, id: record.id, sequence: record.sequence, at: record.at, previous, event })
    previous = next.hash
    return next
  })
  if (hasChangingHistory) records.push(makeRecord({
    version: 1, run: child, id: 'fork-spec-' + hashJson({ child, forkedFrom, spec }), sequence: cutoff.sequence + 1,
    at: cutoff.at, previous, event: { type: 'fork.configured', spec },
  }))
  const fork = replayJournal(records)
  if (fork.state.status !== 'running' || fork.state.phase !== state.phase || hashJson(fork.state.spent) !== hashJson(state.spent)) {
    throw new Error('The fork did not preserve the parent checkpoint.')
  }
  return records
}

export function verifyOrganizationFork(parent: readonly JournalRecord[], fork: readonly JournalRecord[], expectedHead: string) {
  const replay = replayJournal(fork, expectedHead)
  const origin = replay.state.forkedFrom
  if (!origin) throw new Error('This journal has no declared fork origin.')
  const expected = createOrganizationFork(parent, { parentHead: origin.head, child: replay.head.run, spec: replay.state.spec,
    configurationHash: replay.state.configurationHash, rationale: origin.rationale })
  if (expected.some((record, index) => record.hash !== fork[index]?.hash)) {
    throw new Error('The inherited fork prefix differs from the pinned parent.')
  }
  return replay
}
