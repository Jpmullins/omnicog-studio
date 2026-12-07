import { randomUUID } from 'node:crypto'
import { assistantWork, workSummary } from '../shared/assistant-work.js'
import type { AssistantWork, WorkExecution, WorkLaunch, WorkSummary } from '../shared/assistant-work.js'
import type { ConstructionReceipt } from '../shared/construction-receipt.js'
import { contentHash, hashJson } from "@omnicog/core/kernel/canonical"
import type { Store } from './store.js'

type BuildStarted = { buildId: string; initialRevision: number }
export type WorkArchitecture = {
  canBuild?(id: string): boolean
  build(input: { id: string; focusId?: string; scopeRoot?: string; providerId: string; instruction: string; requestId: string }): Promise<BuildStarted>
  construction(id: string, buildId: string): ConstructionReceipt | undefined
  controlConstruction(id: string, buildId: string, action: 'pause' | 'resume', requestId: string): Promise<BuildStarted | undefined>
  revision(id: string): number
  launch(id: string, definition: WorkLaunch, artifactText: string, requestId: string, revision: number, scopeRoot?: string): Promise<void>
  execution(id: string, definition: WorkLaunch, requestId: string): WorkExecution | undefined
  controlExecution(id: string, definition: WorkLaunch, requestId: string, action: 'pause' | 'resume' | 'cancel'): Promise<void>
}
const unfinished = "('creating','constructing','dispatching','executing','paused','blocked','interrupted')"
/** Application-owned two-stage execution. Models propose a plan, never its progress or completion. */
export class AssistantWorkQueue {
  private readonly locks = new Map<string, Promise<unknown>>()
  private closed = false
  private readonly timer: ReturnType<typeof setInterval>
  constructor(private readonly store: Store, private readonly architecture: WorkArchitecture) {
    store.db.exec(`CREATE TABLE IF NOT EXISTS assistant_work (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, data TEXT NOT NULL) STRICT;
      CREATE INDEX IF NOT EXISTS assistant_work_session ON assistant_work(session_id);
      CREATE INDEX IF NOT EXISTS assistant_work_state ON assistant_work(json_extract(data, '$.state'));`)
    for (const work of this.records("json_extract(data, '$.state') IN ('creating','constructing','dispatching','executing')")) {
      let execution: WorkExecution | undefined
      try { execution = this.executionFor(work) } catch (cause) { this.block(work, cause);continue }
      if (execution) { work.checkpoint = 'execution';work.execution = execution }
      if (work.buildId) work.construction = architecture.construction(work.societyId, work.buildId) ?? work.construction
      if (execution?.state === 'complete') { work.state = 'complete';work.execution = execution }
      else if (execution?.state === 'canceled') { work.state = 'canceled';work.execution = execution }
      else { work.state = 'interrupted';work.error = 'The app restarted. Continue this request explicitly when ready; no new execution has been started by recovery.' }
      this.save(work)
    }
    this.timer = setInterval(() => { void this.pump().catch(() => undefined) }, 1000);this.timer.unref()
  }
  private records(where: string, values: string[] = []): AssistantWork[] {
    return this.store.db.prepare('SELECT data FROM assistant_work WHERE ' + where + ' ORDER BY rowid DESC').all(...values).map(row => assistantWork.parse(JSON.parse(String(row.data))))
  }
  private read(id: string, sessionId?: string) {
    const row = this.store.db.prepare('SELECT data, session_id FROM assistant_work WHERE id = ?').get(id)
    if (!row || sessionId !== undefined && row.session_id !== sessionId) throw new Error('This request does not belong to this conversation.')
    return assistantWork.parse(JSON.parse(String(row.data)))
  }
  private save(work: AssistantWork) {
    work.updatedAt = new Date().toISOString();const value = assistantWork.parse(work)
    this.store.db.prepare('INSERT INTO assistant_work VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(work.id, work.sessionId, JSON.stringify(value));this.store.onChange?.()
  }
  constructionReference(sessionId: string, id: string): string | undefined {
    const row = this.store.db.prepare("SELECT json_extract(data, '$.buildId') AS id FROM assistant_work WHERE id = ? AND session_id = ?").get(id, sessionId)
    return row?.id ? String(row.id) : undefined
  }
  activeCount() { return Number(this.store.db.prepare("SELECT count(*) AS n FROM assistant_work WHERE json_extract(data, '$.state') IN ('creating','constructing','dispatching','executing')").get()!.n) }
  summaries(sessionId: string): WorkSummary[] {
    const rows = this.store.db.prepare("SELECT data FROM assistant_work WHERE session_id = ? AND (json_extract(data, '$.state') IN " + unfinished + " OR id IN (SELECT id FROM assistant_work WHERE session_id = ? ORDER BY rowid DESC LIMIT 20)) ORDER BY rowid DESC").all(sessionId, sessionId)
    return rows.map(row => workSummary(assistantWork.parse(JSON.parse(String(row.data)))))
  }
  private async locked<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const prior = this.locks.get(id), task = (prior ?? Promise.resolve()).catch(() => undefined).then(operation);this.locks.set(id, task)
    try { return await task } finally { if (this.locks.get(id) === task) this.locks.delete(id) }
  }
  async create(input: { title: string; id: string; sessionId: string; societyId: string; providerId: string; originalRequest?: string; instruction: string; focusId?: string; scopeRoot?: string; launch: WorkLaunch; artifactText: string }) {
    if (this.closed) throw new Error('The request runner is closed.')
    const sourceHash = contentHash(input.artifactText), intentHash = hashJson({ societyId: input.societyId, originalRequest: input.originalRequest ?? input.instruction, launch: input.launch, sourceHash, ...(input.scopeRoot && { scopeRoot: input.scopeRoot }) })
    const existing = this.store.db.prepare('SELECT 1 FROM assistant_work WHERE id = ?').get(input.id)
    if (existing) { const work = this.read(input.id, input.sessionId);if (work.intentHash !== intentHash) throw new Error('This request was already saved with different instructions or source.');return workSummary(work) }
    if (Number(this.store.db.prepare("SELECT count(*) AS n FROM assistant_work WHERE json_extract(data, '$.state') IN " + unfinished).get()!.n) >= 16) throw new Error('Finish or cancel an earlier saved request before adding another.')
    const work = assistantWork.parse({ ...input, originalRequest: input.originalRequest ?? input.instruction, intentHash, sourceHash, state: 'creating', checkpoint: 'build', buildRequestId: input.id, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
    this.save(work)
    await this.locked(work.id, async () => { await this.beginBuild(work) });return workSummary(this.read(work.id))
  }
  private canConfigure(work: AssistantWork) {
    if (this.architecture.canBuild && !this.architecture.canBuild(work.societyId)) return false
    return !this.store.db.prepare("SELECT 1 FROM assistant_work earlier JOIN assistant_work current ON earlier.rowid < current.rowid WHERE current.id = ? AND json_extract(earlier.data, '$.societyId') = ? AND json_extract(earlier.data, '$.state') IN ('creating','constructing','dispatching') LIMIT 1").get(work.id, work.societyId)
  }
  private async beginBuild(work: AssistantWork) {
    try {
      if (this.closed) { work.state = 'interrupted';this.save(work);return }
      const prefix = `Configure the requested ${work.launch.kind} on the exact place ID "${work.launch.target}". The app will execute it after construction using the user's pinned source. Do not launch agents from the builder.\n`
      if (prefix.length + work.instruction.length > 12000) throw new Error('This configuration request is too long to execute without truncating it. Shorten its configuration instructions or split the request.')
      if (!this.canConfigure(work)) { work.state = 'creating';work.error = undefined;this.save(work);return }
      const started = await this.architecture.build({ id: work.societyId, providerId: work.providerId, focusId: work.focusId, scopeRoot: work.scopeRoot, requestId: work.buildRequestId, instruction: (prefix + work.instruction) })
      work.buildId = started.buildId;work.initialRevision = started.initialRevision;work.construction = this.architecture.construction(work.societyId, work.buildId);work.state = 'constructing';work.checkpoint = 'build';work.error = undefined;this.save(work)
    } catch (cause) { this.block(work, cause) }
  }
  private block(work: AssistantWork, cause: unknown) {
    work.state = 'blocked';work.error = (cause instanceof Error ? cause.message : String(cause)).slice(0, 2000);this.save(work)
  }
  async pump() {
    if (this.closed) return
    for (const work of this.records("json_extract(data, '$.state') IN ('creating','constructing','dispatching','executing')").reverse()) {
      if (this.locks.has(work.id)) continue
      await this.locked(work.id, async () => { if (!this.closed) await this.advance(this.read(work.id)) }).catch(() => undefined)
    }
  }
  private executionFor(work: AssistantWork) {
    const receipt = this.architecture.execution(work.societyId, work.launch, work.id)
    if (!receipt) return undefined
    const checks = work.launch.kind === 'decision' && work.launch.csvTotal ? [{ id: 'assistant-csv-total', kind: 'csv-integer-total', ...work.launch.csvTotal }] : []
    const expected = hashJson({ kind: work.launch.kind, target: work.launch.target, revision: work.expectedRevision, sourceHash: work.sourceHash,
      ...(work.launch.kind === 'decision' && { objective: work.launch.objective, checks }) })
    if (work.expectedRevision === undefined || receipt.bindingHash !== expected || receipt.revision !== work.expectedRevision) throw new Error('That execution ID belongs to different captured rules, source or input checks. Inspect activity before starting a new request.')
    return receipt
  }
  private async advance(work: AssistantWork) {
    if (!['creating', 'constructing', 'dispatching', 'executing'].includes(work.state)) return
    const before = hashJson(workSummary(work))
    try {
      if (work.state === 'creating' && work.checkpoint === 'build') {
        if (!this.canConfigure(work)) return
        if (!work.buildId) await this.beginBuild(work)
        else {
          const started = await this.architecture.controlConstruction(work.societyId, work.buildId, 'resume', work.buildRequestId)
          if (!started) throw new Error('Construction could not be continued.')
          work.buildId = started.buildId;work.initialRevision = started.initialRevision;work.construction = this.architecture.construction(work.societyId, work.buildId);work.state = 'constructing';work.error = undefined;this.save(work)
        }
        return
      }
      if (work.checkpoint === 'build') {
        if (!work.buildId) throw new Error('The saved build reference is missing. Inspect construction before continuing.')
        const receipt = this.architecture.construction(work.societyId, work.buildId)
        if (!receipt || receipt.id !== work.buildId) throw new Error('This request’s saved construction record is unavailable.')
        work.construction = receipt
        if (receipt.state === 'running') { if (hashJson(workSummary(work)) !== hashJson(workSummary(this.read(work.id)))) this.save(work);return }
        if (receipt.state !== 'complete') throw new Error(receipt.error ?? 'Construction did not finish. Resolve the issue and continue this saved request when ready.')
        work.checkpoint = 'launch';work.expectedRevision = receipt.revision ?? work.initialRevision;work.state = 'dispatching';this.save(work)
      }
      if (work.checkpoint === 'launch' && this.executionFor(work)) { work.checkpoint = 'execution';work.state = 'executing';this.save(work) }
      if (work.checkpoint === 'launch') {
        if (work.expectedRevision === undefined) throw new Error('The construction revision is unavailable. Review the current configuration before continuing.')
        if (this.architecture.revision(work.societyId) !== work.expectedRevision) throw new Error('The configuration changed after this request was built. Review it, then continue with the current saved rules.')
        if (contentHash(work.artifactText) !== work.sourceHash) throw new Error('The saved source differs from its pin. Start a new request with the intended source.')
        work.state = 'dispatching';this.save(work)
        await this.architecture.launch(work.societyId, work.launch, work.artifactText, work.id, work.expectedRevision, work.scopeRoot)
        work.checkpoint = 'execution';work.state = 'executing';work.error = undefined;this.save(work)
      }
      if (work.checkpoint === 'execution') {
        const execution = this.executionFor(work)
        if (!execution) throw new Error('The saved execution is unavailable. Inspect activity before continuing.')
        work.execution = execution
        if (execution.state === 'complete') { work.state = 'complete';work.error = undefined }
        else if (execution.state === 'canceled') { work.state = 'canceled';work.error = undefined }
        else if (['paused', 'blocked', 'interrupted', 'failed', 'awaiting-adjudication'].includes(execution.state)) { work.state = 'blocked';work.error = execution.error ?? 'Execution needs attention. Its original rules, reports and source remain saved.' }
        if (hashJson(workSummary(work)) !== before) this.save(work)
      }
    } catch (cause) {
      // An acknowledgment can fail after admission. Observe the bound existing
      // run instead of issuing another launch or presenting a new-rule retry.
      if (work.checkpoint === 'launch') {
        try {
          const admitted = this.executionFor(work)
          if (admitted) {
            work.checkpoint = 'execution';work.execution = admitted;work.error = undefined
            work.state = admitted.state === 'complete' ? 'complete' : admitted.state === 'canceled' ? 'canceled' : ['running', 'queued', 'canceling'].includes(admitted.state) ? 'executing' : 'blocked'
            if (work.state === 'blocked') work.error = admitted.error ?? 'The admitted execution needs attention. Its captured rules and source remain saved.'
            this.save(work);return
          }
        } catch { /* A mismatched run must not be adopted. */ }
      }
      this.block(work, cause)
    }
  }
  async control(sessionId: string, id: string, action: 'pause' | 'resume' | 'cancel') {
    if (this.closed) throw new Error('The request runner is closed.')
    return this.locked(id, async () => {
      const work = this.read(id, sessionId)
      if (['complete', 'canceled'].includes(work.state)) throw new Error('This request has finished. Its results remain available.')
      const admitted = this.executionFor(work)
      if (admitted) { work.checkpoint = 'execution';work.execution = admitted }
      if (admitted && ['complete', 'canceled'].includes(admitted.state)) { work.state = admitted.state === 'complete' ? 'complete' : 'canceled';work.error = undefined;this.save(work);return workSummary(work) }
      if (action !== 'resume') {
        work.state = action === 'pause' ? 'paused' : 'canceled';this.save(work)
        try {
          if (work.checkpoint === 'execution') await this.architecture.controlExecution(work.societyId, work.launch, work.id, action)
          else if (work.buildId && this.architecture.construction(work.societyId, work.buildId)?.state === 'running') await this.architecture.controlConstruction(work.societyId, work.buildId, 'pause', randomUUID())
          if (work.buildId) work.construction = this.architecture.construction(work.societyId, work.buildId) ?? work.construction
          if (work.checkpoint === 'execution') work.execution = this.executionFor(work) ?? work.execution
          work.error = undefined;this.save(work)
        } catch (cause) {
          const final = this.executionFor(work)
          if (final && ['complete', 'canceled'].includes(final.state)) { work.state = final.state === 'complete' ? 'complete' : 'canceled';work.execution = final;work.error = undefined;this.save(work) }
          else this.block(work, cause)
        }
        return workSummary(work)
      }
      if (['constructing', 'dispatching', 'executing', 'creating'].includes(work.state)) throw new Error('This request is already active.')
      try {
        if (work.checkpoint === 'execution') {
          const execution = this.executionFor(work)
          if (execution?.state === 'complete') { work.state = 'complete';work.execution = execution;work.error = undefined;this.save(work);return workSummary(work) }
          if (!execution || !['running', 'queued', 'canceling'].includes(execution.state)) await this.architecture.controlExecution(work.societyId, work.launch, work.id, 'resume');work.state = 'executing';work.execution = this.executionFor(work) ?? work.execution;work.error = undefined;this.save(work)
        } else if (work.checkpoint === 'launch') {
          work.expectedRevision = this.architecture.revision(work.societyId);work.state = 'dispatching';work.error = undefined;this.save(work);await this.advance(work)
        } else if (work.buildId) {
          if (work.buildRequestId !== work.buildId) {
            const recovered = this.architecture.construction(work.societyId, work.buildRequestId)
            if (recovered) {
              work.buildId = recovered.id;work.initialRevision = recovered.initialRevision ?? work.initialRevision;work.state = 'constructing';work.error = undefined;this.save(work);await this.advance(work);return workSummary(this.read(id))
            }
          }
          const receipt = this.architecture.construction(work.societyId, work.buildId)
          if (receipt?.state === 'complete') { work.state = 'constructing';this.save(work);await this.advance(work) }
          else if (receipt?.state === 'running') { work.state = 'constructing';work.error = undefined;this.save(work) }
          else {
            if (work.buildRequestId === work.buildId) work.buildRequestId = randomUUID();this.save(work)
            if (!this.canConfigure(work)) { work.state = 'creating';work.error = undefined;this.save(work);return workSummary(work) }
            const started = await this.architecture.controlConstruction(work.societyId, work.buildId, 'resume', work.buildRequestId)
            if (!started) throw new Error('Construction could not be continued.')
            work.buildId = started.buildId;work.initialRevision = started.initialRevision;work.construction = this.architecture.construction(work.societyId, work.buildId);work.state = 'constructing';work.error = undefined;this.save(work)
          }
        } else await this.beginBuild(work)
      } catch (cause) { this.block(work, cause) }
      return workSummary(this.read(id))
    })
  }
  async close() { this.closed = true;clearInterval(this.timer);await Promise.allSettled([...this.locks.values()]) }
}
