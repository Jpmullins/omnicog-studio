import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import type { McpDraftInput, McpDraftOrigin, McpDraftStatus, McpSwarmDraft } from "@omnicog/core/shared/mcp-swarm"
import type { Definition, Provider, Run, RunStatus, Snapshot } from '../shared/protocol.js'
import { sample, starterTemplates } from '../shared/templates.js'
import type { SwarmSetup } from "@omnicog/core/shared/swarm-setup"
import type { Workspace } from "@omnicog/core/shared/workspace"
import type { WorkerProfile } from "@omnicog/core/shared/workers"

export class Store {
  readonly db: DatabaseSync
  onChange?: () => void
  private readonly runListeners = new Map<string, Set<(run: Run | undefined) => void>>()

  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS runs_status ON runs(json_extract(data, '$.status'));
      CREATE TABLE IF NOT EXISTS providers(id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS templates(name TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS swarm_setups(id TEXT PRIMARY KEY, name TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS workspaces(id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS workers(id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS mcp_drafts(id TEXT PRIMARY KEY, scope TEXT NOT NULL, data TEXT NOT NULL, dismissed INTEGER NOT NULL DEFAULT 0, run_id TEXT UNIQUE);
    `)
  }

  getRun(id: string): Run | undefined {
    if (id === sample.id) return structuredClone(sample)
    const row = this.db.prepare('SELECT data FROM runs WHERE id = ?').get(id)
    return row ? JSON.parse(String(row.data)) : undefined
  }

  saveRun(run: Run, draftId?: string): void {
    const previous = this.getRun(run.id)
    const now = Date.now()
    const events = run.activity ?? previous?.activity ?? []
    for (const [agent, task] of Object.entries(run.tasks)) {
      const prior = previous?.tasks[agent]
      if (prior?.status !== task.status || prior?.executor?.instanceId !== task.executor?.instanceId ||
        prior?.provider?.id !== task.provider?.id || prior?.provider?.model !== task.provider?.model) {
        const worker = task.executor ? { name: task.executor.name, model: task.executor.model } : undefined
        events.push({ agent, at: now, state: task.status, worker, model: task.provider?.model })
      }
    }
    run.activity = events
    const save = () => this.db.prepare('INSERT INTO runs VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data')
      .run(run.id, JSON.stringify(run))
    if (draftId) {
      this.db.exec('BEGIN IMMEDIATE')
      try {
        const claimed = this.db.prepare('UPDATE mcp_drafts SET run_id = ? WHERE id = ? AND dismissed = 0 AND run_id IS NULL').run(run.id, draftId)
        if (!claimed.changes) throw new Error('This MCP draft is no longer awaiting review.')
        save()
        this.db.exec('COMMIT')
      } catch (error) {
        this.db.exec('ROLLBACK')
        throw error
      }
    } else save()
    this.onChange?.()
    for (const listener of this.runListeners.get(run.id) ?? []) listener(run)
  }

  submitMcpDraft(scope: string, origin: McpDraftOrigin, input: McpDraftInput): McpDraftStatus {
    const draft: McpSwarmDraft = { ...input, id: randomUUID(), origin, createdAt: new Date().toISOString() }
    const result = this.db.prepare(`INSERT INTO mcp_drafts (id, scope, data) SELECT ?, ?, ?
      WHERE (SELECT count(*) FROM mcp_drafts WHERE dismissed = 0 AND run_id IS NULL) < 32`).run(draft.id, scope, JSON.stringify(draft))
    if (!result.changes) throw new Error('Review or dismiss an existing MCP draft before submitting another.')
    this.onChange?.()
    return { id: draft.id, status: 'pending' }
  }

  hasPendingMcpDraft(id: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM mcp_drafts WHERE id = ? AND dismissed = 0 AND run_id IS NULL').get(id))
  }

  dismissMcpDraft(id: string): void {
    const result = this.db.prepare('UPDATE mcp_drafts SET dismissed = 1 WHERE id = ? AND dismissed = 0 AND run_id IS NULL').run(id)
    if (!result.changes) throw new Error('This MCP draft is no longer awaiting review.')
    this.onChange?.()
  }

  mcpDraftStatus(scope: string, id: string): McpDraftStatus {
    const row = this.db.prepare(`SELECT d.dismissed, d.run_id, r.id AS shared_run
      FROM mcp_drafts d LEFT JOIN runs r ON r.id = d.run_id WHERE d.id = ? AND d.scope = ?`).get(id, scope)
    if (!row) throw new Error('This draft is outside the connection grant.')
    if (row.shared_run) return { id, status: 'launched', runId: String(row.shared_run) }
    return { id, status: row.run_id ? 'removed' : row.dismissed ? 'dismissed' : 'pending' }
  }

  mcpDraftRuns(scope: string): string[] {
    return this.db.prepare('SELECT r.id FROM mcp_drafts d JOIN runs r ON r.id = d.run_id WHERE d.scope = ? ORDER BY d.rowid DESC')
      .all(scope).map(row => String(row.id))
  }

  watchRun(id: string, listener: (run: Run | undefined) => void) {
    const listeners = this.runListeners.get(id) ?? new Set()
    listeners.add(listener)
    this.runListeners.set(id, listeners)
    return () => {
      listeners.delete(listener)
      if (!listeners.size) this.runListeners.delete(id)
    }
  }

  listRuns(status?: RunStatus): Run[] {
    const rows = status === undefined
      ? this.db.prepare('SELECT data FROM runs ORDER BY rowid DESC').all()
      : this.db.prepare("SELECT data FROM runs WHERE json_extract(data, '$.status') = ? ORDER BY rowid DESC").all(status)
    return rows.map(row => JSON.parse(String(row.data)) as Run)
  }

  interruptedRuns(): Run[] {
    const rows = this.db.prepare(`SELECT data FROM runs WHERE json_extract(data, '$.status') = 'running'
      OR EXISTS (SELECT 1 FROM json_each(data, '$.mcpReceipts') WHERE json_extract(value, '$.status') = 'pending')`).all()
    return rows.map(row => JSON.parse(String(row.data)) as Run)
  }

  clearHistory(): void {
    this.db.exec('DELETE FROM runs')
    this.onChange?.()
    for (const [id, listeners] of this.runListeners) if (id !== sample.id) {
      for (const listener of listeners) listener(undefined)
    }
  }

  saveProvider(provider: Provider): void {
    this.db.prepare('INSERT INTO providers VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data')
      .run(provider.id, JSON.stringify(provider))
    this.onChange?.()
  }

  deleteProvider(id: string): void {
    this.db.prepare('DELETE FROM providers WHERE id = ?').run(id)
    this.onChange?.()
  }

  getProvider(id: string): Provider | undefined {
    const row = this.db.prepare('SELECT data FROM providers WHERE id = ?').get(id)
    return row ? JSON.parse(String(row.data)) : undefined
  }

  listWorkers(): WorkerProfile[] {
    return this.db.prepare('SELECT data FROM workers ORDER BY rowid').all().map(row => JSON.parse(String(row.data)) as WorkerProfile)
  }

  saveWorker(worker: WorkerProfile): void {
    this.db.prepare('INSERT INTO workers VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(worker.id, JSON.stringify(worker))
    this.onChange?.()
  }

  deleteWorker(id: string): void {
    this.db.prepare('DELETE FROM workers WHERE id = ?').run(id)
    this.onChange?.()
  }

  saveTemplate(template: Definition): void {
    this.db.prepare('INSERT INTO templates VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET data=excluded.data')
      .run(template.name, JSON.stringify(template))
    this.onChange?.()
  }

  getWorkspace(id: string): Workspace | undefined {
    const row = this.db.prepare('SELECT data FROM workspaces WHERE id = ?').get(id)
    return row && JSON.parse(String(row.data)) as Workspace
  }

  saveWorkspace(id: string, workspace: Workspace): void {
    this.db.prepare('INSERT INTO workspaces VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data')
      .run(id, JSON.stringify(workspace))
    this.onChange?.()
  }

  removeWorkspace(id: string): void {
    this.db.prepare('DELETE FROM workspaces WHERE id = ?').run(id)
    this.onChange?.()
  }

  saveSwarmSetup(setup: SwarmSetup): void {
    this.db.prepare('INSERT INTO swarm_setups(id, name, data) VALUES (?, ?, ?)').run(setup.id, setup.name, JSON.stringify(setup.settings))
    this.onChange?.()
  }

  renameSwarmSetup(id: string, name: string): void {
    const result = this.db.prepare('UPDATE swarm_setups SET name = ? WHERE id = ?').run(name, id)
    if (!result.changes) throw new Error('This team setup is no longer available.')
    this.onChange?.()
  }

  removeSwarmSetup(id: string): void {
    this.db.prepare('DELETE FROM swarm_setups WHERE id = ?').run(id)
    this.onChange?.()
  }

  snapshot(): Snapshot {
    const templates = new Map(starterTemplates.map(template => [template.name, template]))
    for (const row of this.db.prepare('SELECT data FROM templates ORDER BY name').all()) {
      const template = JSON.parse(String(row.data)) as Definition
      templates.set(template.name, template)
    }
    return {
      runs: [...this.listRuns(), structuredClone(sample)],
      providers: this.db.prepare('SELECT data FROM providers ORDER BY rowid').all()
        .map(row => JSON.parse(String(row.data)) as Provider),
      templates: [...templates.values()],
      swarmSetups: this.db.prepare('SELECT id, name, data FROM swarm_setups ORDER BY rowid DESC').all()
        .map(row => ({ id: String(row.id), name: String(row.name), settings: JSON.parse(String(row.data)) as SwarmSetup['settings'] })),
      workers: this.listWorkers().map(worker => ({ ...worker, online: false, active: 0 })),
      workspaces: this.db.prepare('SELECT id, data FROM workspaces ORDER BY rowid DESC').all()
        .map(row => ({ id: String(row.id), workspace: JSON.parse(String(row.data)) as Workspace })),
      mcpDrafts: this.db.prepare('SELECT data FROM mcp_drafts WHERE dismissed = 0 AND run_id IS NULL ORDER BY rowid DESC').all()
        .map(row => JSON.parse(String(row.data)) as McpSwarmDraft),
    }
  }
}
