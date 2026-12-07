import type { DatabaseSync } from 'node:sqlite'
import { identifier } from '../kernel/spec.js'

export type OrganizationLease = { run: string; owner: string }
export const orgExecutionLeaseMs = 30_000

export function sqliteWrite<T>(database: DatabaseSync, operation: () => T): T {
  database.exec('BEGIN IMMEDIATE')
  try {
    const result = operation()
    database.exec('COMMIT')
    return result
  } catch (error) {
    database.exec('ROLLBACK')
    throw error
  }
}

export class OrganizationLeases {
  constructor(private readonly database: DatabaseSync) {
    database.exec(`CREATE TABLE IF NOT EXISTS org_executors (
      run_id TEXT PRIMARY KEY,
      owner TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    ) STRICT`)
  }

  acquire({ run, owner }: OrganizationLease): boolean {
    const now = Date.now()
    return this.database.prepare(`
      INSERT INTO org_executors VALUES (?, ?, ?) ON CONFLICT(run_id) DO UPDATE SET
        owner = excluded.owner, expires_at = excluded.expires_at WHERE org_executors.expires_at <= ?
    `).run(identifier.parse(run), identifier.parse(owner), now + orgExecutionLeaseMs, now).changes === 1
  }

  renew({ run, owner }: OrganizationLease): boolean {
    const now = Date.now()
    return this.database.prepare('UPDATE org_executors SET expires_at = ? WHERE run_id = ? AND owner = ? AND expires_at > ?')
      .run(now + orgExecutionLeaseMs, run, owner, now).changes === 1
  }

  release({ run, owner }: OrganizationLease): void {
    this.database.prepare('DELETE FROM org_executors WHERE run_id = ? AND owner = ?').run(run, owner)
  }

  owner(run: string): string | undefined {
    const row = this.database.prepare('SELECT owner FROM org_executors WHERE run_id = ? AND expires_at > ?').get(run, Date.now())
    return typeof row?.owner === 'string' ? row.owner : undefined
  }
}
