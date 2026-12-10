import { randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { hashJson } from '../kernel/canonical.js'
import { OrgLedger } from '../runtime/org-ledger.js'
import { OrganizationLeases, orgExecutionLeaseMs, sqliteWrite } from '../runtime/org-lease.js'

const applicationId = 0x4f4d4342
const protocol = 1
type Call = { binding: string; owner: string; receipt: string | null; receipt_hash: string | null }
type CheckpointReceipts<Reservation, Receipt> = {
  label: 'memory' | 'benchmark'
  read(candidate: unknown): Receipt
  recover(reservation: Reservation): Receipt
}

function isEmptyRegularFile(path: string, label: string) {
  const file = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600)
  try {
    const stat = fstatSync(file)
    if (!stat.isFile()) throw new Error(`Use a regular SQLite file for the ${label} checkpoint.`)
    return stat.size === 0
  } finally { closeSync(file) }
}

export function inspectBenchmarkCheckpoint(path: string) {
  const database = new DatabaseSync(path, { readOnly: true })
  try {
    database.exec('PRAGMA busy_timeout = 5000; BEGIN')
    const id = database.prepare('PRAGMA application_id').get()?.application_id
    if (id !== applicationId) throw new Error('The file is not an Merocosm benchmark checkpoint.')
    const header = database.prepare('SELECT protocol, kind, plan_hash, budget_breach FROM memory_checkpoint').get()
    if (header?.protocol !== protocol) throw new Error('The checkpoint protocol is unsupported.')
    const calls = database.prepare('SELECT count(*) AS reserved, count(receipt) AS settled FROM memory_calls').get()!
    const hasJournals = database.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'org_events'").get()
    const journalCalls = hasJournals && database.prepare(`
      SELECT count(*) FILTER (WHERE json_extract(record, '$.event.type') = 'budget.reserved') AS reserved,
        count(*) FILTER (WHERE json_extract(record, '$.event.type') IN ('inference.completed', 'budget.settled')) AS settled
      FROM org_events`).get()
    const reserved = Number(calls.reserved) + Number(journalCalls?.reserved ?? 0)
    const settled = Number(calls.settled) + Number(journalCalls?.settled ?? 0)
    const hasLeases = database.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'org_executors'").get()
    const leaseActive = Boolean(hasLeases && database.prepare('SELECT 1 FROM org_executors WHERE expires_at > ? LIMIT 1').get(Date.now()))
    return { kind: header.kind, planHash: header.plan_hash, reserved, settled,
      unsettled: reserved - settled, leaseActive, budgetBreached: header.budget_breach === 1 }
  } finally { database.close() }
}

export class BenchmarkCheckpoint<Reservation, Receipt> {
  private readonly database: DatabaseSync
  private readonly leases: OrganizationLeases
  private readonly lease: { run: string; owner: string }
  private readonly stopped = new AbortController()
  private readonly heartbeat: NodeJS.Timeout
  readonly signal = this.stopped.signal

  constructor(private readonly path: string, private readonly kind: string, planHash: string, private readonly receipts: CheckpointReceipts<Reservation, Receipt>) {
    const { label } = receipts
    this.lease = { run: `${label}-checkpoint`, owner: randomUUID() }
    const empty = isEmptyRegularFile(path, label)
    this.database = new DatabaseSync(path)
    try {
      this.database.exec('PRAGMA busy_timeout = 5000')
      // Identify the file before changing its journal mode or schema.
      const attached = this.database.prepare('PRAGMA application_id').get()?.application_id
      if (!empty && attached !== applicationId) throw new Error(`The file is not an Merocosm ${label} checkpoint.`)
      this.database.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL')
      sqliteWrite(this.database, () => {
        const id = this.database.prepare('PRAGMA application_id').get()?.application_id
        if (id === 0 && empty) {
          if (this.database.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) throw new Error(`The file is not an empty ${label} checkpoint.`)
          // Keep the original table names and application ID for existing memory checkpoints.
          this.database.exec(`
            PRAGMA application_id = ${applicationId};
            CREATE TABLE memory_checkpoint (
              protocol INTEGER PRIMARY KEY, kind TEXT NOT NULL, plan_hash TEXT NOT NULL,
              budget_breach INTEGER NOT NULL DEFAULT 0 CHECK (budget_breach IN (0, 1))
            ) STRICT;
            CREATE TABLE memory_calls (
              slot TEXT PRIMARY KEY, binding TEXT NOT NULL, owner TEXT NOT NULL,
              receipt TEXT, receipt_hash TEXT,
              CHECK ((receipt IS NULL) = (receipt_hash IS NULL))
            ) STRICT;
          `)
          this.database.prepare('INSERT INTO memory_checkpoint (protocol, kind, plan_hash) VALUES (?, ?, ?)')
            .run(protocol, kind, planHash)
        } else if (id !== applicationId) throw new Error(`The file is not an Merocosm ${label} checkpoint.`)
        const header = this.database.prepare('SELECT protocol, kind, plan_hash FROM memory_checkpoint').get()
        if (header?.protocol !== protocol || header.kind !== kind || header.plan_hash !== planHash) {
          throw new Error(`The checkpoint belongs to a different ${label} plan or protocol.`)
        }
      })
      this.leases = new OrganizationLeases(this.database)
      sqliteWrite(this.database, () => {
        if (this.database.prepare('SELECT budget_breach FROM memory_checkpoint').get()?.budget_breach === 1) {
          throw new Error('The checkpoint records a budget breach and cannot resume.')
        }
        if (!this.leases.acquire(this.lease)) throw new Error(`Another executor owns this ${label} checkpoint.`)
      })
    } catch (error) {
      this.database.close()
      throw error
    }
    this.heartbeat = setInterval(() => {
      try { if (this.leases.renew(this.lease)) return }
      catch { /* Lease ownership could not be established. */ }
      this.stopped.abort(new Error(`The ${label} checkpoint lease expired.`))
      clearInterval(this.heartbeat)
    }, orgExecutionLeaseMs / 4)
    this.heartbeat.unref()
  }

  reserve(slot: string, reservation: Reservation): Receipt | undefined {
    return this.write(() => {
      const binding = hashJson(reservation)
      const previous = this.database.prepare('SELECT binding, owner, receipt, receipt_hash FROM memory_calls WHERE slot = ?').get(slot) as Call | undefined
      if (!previous) {
        this.database.prepare('INSERT INTO memory_calls (slot, binding, owner) VALUES (?, ?, ?)').run(slot, binding, this.lease.owner)
        return undefined
      }
      if (binding !== previous.binding) throw new Error(`A checkpoint request differs from the registered ${this.receipts.label} call.`)
      if (previous.receipt !== null) {
        const raw: unknown = JSON.parse(previous.receipt)
        if (hashJson(raw) !== previous.receipt_hash) throw new Error('A checkpoint receipt failed digest verification.')
        return this.receipts.read(raw)
      }
      if (previous.owner === this.lease.owner) throw new Error(`The ${this.receipts.label} call is already in flight.`)
      // A former owner might have dispatched the request. Retain the full charge and abstain.
      const recovered = this.receipts.recover(reservation)
      this.database.prepare('UPDATE memory_calls SET receipt = ?, receipt_hash = ? WHERE slot = ?')
        .run(JSON.stringify(recovered), hashJson(recovered), slot)
      return recovered
    })
  }

  settle(slot: string, receipt: Receipt, budgetBreach: boolean) {
    this.write(() => {
      const changed = this.database.prepare('UPDATE memory_calls SET receipt = ?, receipt_hash = ? WHERE slot = ? AND owner = ? AND receipt IS NULL')
        .run(JSON.stringify(receipt), hashJson(receipt), slot, this.lease.owner).changes
      if (changed !== 1) throw new Error('The checkpoint has no matching reservation.')
      if (budgetBreach) this.markBudgetBreach()
    })
  }

  openComparisonJournal() {
    if (this.kind !== 'compare') throw new Error('The checkpoint does not hold comparison journals.')
    // The exclusive study lease fences the previous runner before its subordinate leases are cleared.
    this.write(() => this.database.prepare("DELETE FROM org_executors WHERE run_id LIKE 'comparison-%'").run())
    return new OrgLedger(this.path, this.lease)
  }

  recordBudgetBreach() {
    this.write(() => this.markBudgetBreach())
  }

  private markBudgetBreach() {
    this.database.prepare('UPDATE memory_checkpoint SET budget_breach = 1').run()
  }

  assertSettled(expected: number) {
    this.write(() => {
      const row = this.database.prepare('SELECT count(*) AS reserved, count(receipt) AS settled FROM memory_calls').get()
      if (row?.reserved !== expected || row.settled !== expected) throw new Error('The replay did not account for every checkpoint reservation.')
    })
  }

  close() {
    clearInterval(this.heartbeat)
    try { this.leases.release(this.lease) }
    finally { this.database.close() }
  }

  private write<T>(operation: () => T): T {
    try {
      return sqliteWrite(this.database, () => {
        if (this.leases.owner(this.lease.run) !== this.lease.owner) throw new Error(`The ${this.receipts.label} checkpoint lease expired.`)
        return operation()
      })
    } catch (error) {
      this.stopped.abort(error)
      throw error
    }
  }
}
