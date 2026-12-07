import { siteKitIds } from "@omnicog/worlds/shared/luma-site-kit"
import { summarizeConstruction } from '../shared/construction-receipt.js'
import { createInstitutionAudit, institutionAuditLimit } from "@omnicog/core/runtime/institution-audit"
import { institutionControls } from '../shared/institution-controls.js'
import { assertInstitutionScope } from '../shared/institution-scope.js'
import { characterLabels, skinToneIds } from "@omnicog/worlds/shared/character-assets"
import { placeAssetIds } from "@omnicog/worlds/shared/place-assets"
import { roomFurnishingIds } from "@omnicog/worlds/shared/room-furnishing-catalog"
import { facadeFinishIds } from "@omnicog/worlds/shared/luma-facade-finishes"
import { modularFacadeIds } from "@omnicog/worlds/shared/luma-architecture-kit"
import { institutionModelIssue } from "@omnicog/core/shared/institution-models"
import { generatedLightingGuide,generatedMotionLinkGuide,generatedRouteGuide,generatedShapeGuide,generatedSlideGuide } from "@omnicog/worlds/shared/generated-scene"
import { artifactDisplayGuide } from "@omnicog/worlds/shared/world-artifact"
import { artifactReadingGuide } from "@omnicog/worlds/shared/world-readings"
import { analyzeInstitution } from '../shared/institution-report.js'
import type { ProgramRun, ProgramSummary } from "@omnicog/core/shared/institution-program"
import { canStartWorkflowUnit, checkWorkflowAllocations, compileInstitutionWorkflow, summarizeWorkflowGroups } from "@omnicog/core/shared/institution-workflow"
import { compileReorganization, reorganizationInputSchema } from "@omnicog/core/runtime/org-reorganization"
import type { ReorganizationPlan } from "@omnicog/core/kernel/events"
import { steerOrganization } from "@omnicog/core/runtime/org-steering"
import { organizationCheck, checkInput } from "@omnicog/core/runtime/org-checks"
import type { EvidenceReceipt } from "@omnicog/core/kernel/events"
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { societyCommand, societySchema, validateKnowledgeConfiguration, societyOperation, societyBuildReply, applySocietyOperations, prepareSocietyOperations, compileSociety, verifySocietySafety, ancestry, effectivePolicy, effectiveBudget } from '../shared/society.js'
import type { EntityChanges, Society, SocietyCommand, SocietyNode, SocietyResult, SocietyExecution, SocietyBuild } from '../shared/society.js'
import { usageKeys, zeroUsage } from "@omnicog/core/kernel/spec"
import type { OrgSpec, Usage } from "@omnicog/core/kernel/spec"
import { contentHash, hashJson } from "@omnicog/core/kernel/canonical"
import { OrgLedger } from "@omnicog/core/runtime/org-ledger"
import { runOrganization } from "@omnicog/core/runtime/org-runner"
import type { ModelRouter } from "@omnicog/core/runtime/org-runner"
import type { InitialResourceInput } from "@omnicog/core/runtime/org-readiness"
import { AdaptiveReviews } from "@omnicog/core/runtime/adaptive-reviews"
import { adaptiveImportBytes, adaptiveReviewLimits } from "@omnicog/core/shared/adaptive-charter"
import { modelJson } from "@omnicog/core/daemon/providers"
import type { Store } from './store.js'

type Job = { requestedBudget?: Usage | null; previousRunId?: string; checkDefinitions?: unknown[]; id: string; societyId: string; target: string; revision: number; scopes: string[]; spec: OrgSpec; nodes: Society['nodes']; objective: string;
  artifactText: string; safetyCertificates?: ReturnType<typeof verifySocietySafety>; programId?: string; programHash?: string; programStepId?: string; requestHash?: string; reorganization?: ReorganizationPlan; checks: EvidenceReceipt[]; canceled?: boolean; concurrency: number; error?: string }
type JobHead = Pick<Job, 'id' | 'societyId' | 'target' | 'revision' | 'scopes' | 'error' | 'canceled' | 'previousRunId' | 'programId'> & { spec: Pick<OrgSpec, 'budget'> }
type Dependencies = { reply: (providerId: string, prompt: string, signal: AbortSignal, schema?: object) => Promise<string>; models: (spec: OrgSpec, nodes: Society['nodes']) => ModelRouter;
  preflight?: (input: InitialResourceInput, nodes: Society['nodes']) => void }
function builderContextNode(node: Society['nodes'][number]) {
  if (node.kernel?.reorganization === undefined) return node
  const { reorganization: _, ...kernel } = node.kernel
  return { ...node, kernel }
}
export class Societies {
  /** Synchronous transaction participant; failures roll back graph and derived world state together. */
  onCommit?: (society: Society, summary: string) => void
  private readonly adaptiveReviews = new AdaptiveReviews()
  private closing = false
  private pumping = false
  private readonly programControls = new Set<string>()
  readonly ledger: OrgLedger
  private readonly active = new Map<string, { controller: AbortController; done: Promise<unknown>; providers: Set<string> }>()
  private readonly buildTasks = new Map<string, Promise<void>>()
  private readonly builds = new Map<string, AbortController>()
  private readonly buildErrors = new Map<string, string>()
  constructor(private readonly store: Store, private readonly dependencies: Dependencies) {
    const hasParticipants = store.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'society_job_participants'").get()
    store.db.exec('BEGIN IMMEDIATE')
    try {
      store.db.exec(`CREATE TABLE IF NOT EXISTS societies (id TEXT PRIMARY KEY, data TEXT NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS society_history (society_id TEXT NOT NULL, revision INTEGER NOT NULL, data TEXT NOT NULL, at TEXT NOT NULL, summary TEXT NOT NULL, PRIMARY KEY(society_id,revision)) STRICT;
        CREATE TABLE IF NOT EXISTS society_programs (id TEXT PRIMARY KEY, society_id TEXT NOT NULL, data TEXT NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS society_jobs (id TEXT PRIMARY KEY, society_id TEXT NOT NULL, data TEXT NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS society_builds (id TEXT PRIMARY KEY, society_id TEXT NOT NULL, data TEXT NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS society_job_heads (id TEXT PRIMARY KEY, society_id TEXT NOT NULL, data TEXT NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS society_job_participants (run_id TEXT NOT NULL, society_id TEXT NOT NULL, agent_id TEXT NOT NULL, PRIMARY KEY(run_id, agent_id)) STRICT;
        CREATE INDEX IF NOT EXISTS society_participants_by_agent ON society_job_participants(society_id, agent_id);
        CREATE INDEX IF NOT EXISTS society_programs_state ON society_programs(json_extract(data, '$.state'));
        CREATE INDEX IF NOT EXISTS society_job_heads_by_society ON society_job_heads(society_id);`)
      if (!hasParticipants) store.db.exec(`INSERT OR IGNORE INTO society_job_participants
        SELECT j.id, j.society_id, json_extract(role.value, '$.id')
        FROM society_jobs j, json_each(j.data, '$.spec.roles') role`)
      for (const row of store.db.prepare('SELECT j.data FROM society_jobs j LEFT JOIN society_job_heads h ON j.id = h.id WHERE h.id IS NULL').all()) this.indexJob(JSON.parse(String(row.data)))
      store.db.exec('COMMIT')
    } catch (error) { store.db.exec('ROLLBACK'); throw error }
    for (const row of store.db.prepare("SELECT id, data FROM society_builds WHERE json_extract(data, '$.state') = 'running'").all()) {
      const build = JSON.parse(String(row.data)) as SocietyBuild
      build.state = 'interrupted'; build.finishedAt = new Date().toISOString()
      build.error = 'Omnicog restarted during construction. Saved changes are intact; continue when ready.'
      store.db.prepare('UPDATE society_builds SET data = ? WHERE id = ?').run(JSON.stringify(build), String(row.id))
    }
    this.ledger = new OrgLedger(store.db)
    for (const program of this.programRecords(undefined, true)) {
      if (program.state === 'running') { program.state = 'interrupted'; this.saveProgram(program) }
      else if (program.state === 'canceling') this.finishProgramCancellation(program)
    }
  }
  usesProvider(id: string) { return [...this.active.values()].some(job => job.providers.has(id)) }
  async close() { this.closing = true; this.adaptiveReviews.close(); for (const program of this.programRecords(undefined, true).filter(program => program.state === 'running')) { program.state = 'interrupted'; this.saveProgram(program) }; for (const build of this.builds.values()) build.abort(); for (const job of this.active.values()) job.controller.abort(); await Promise.allSettled([...this.active.values()].map(job => job.done).concat([...this.buildTasks.values()])) }
  read(id: string): Society {
    const row = this.store.db.prepare('SELECT data FROM societies WHERE id = ?').get(id)
    if (!row) throw new Error('Choose an existing organization.')
    return societySchema.parse(JSON.parse(String(row.data)))
  }
  latestBuild(id: string): SocietyBuild | undefined {
    const row = this.store.db.prepare('SELECT data FROM society_builds WHERE society_id = ? ORDER BY rowid DESC LIMIT 1').get(id)
    return row && JSON.parse(String(row.data))
  }
  constructionReceipt(societyId: string, buildId: string) {
    const row = this.store.db.prepare('SELECT data FROM society_builds WHERE id = ? AND society_id = ?').get(buildId, societyId)
    return row ? summarizeConstruction(JSON.parse(String(row.data))) : undefined
  }
  canStartConstruction(id: string) { return !this.closing && !this.builds.has(id) && this.builds.size < 2 }
  async waitForConstructionStop(societyId: string, buildId: string) {
    if (this.latestBuild(societyId)?.id !== buildId) return
    await this.buildTasks.get(societyId)
  }
  executionReceipt(societyId: string, kind: 'workflow' | 'decision', id: string) {
    if (kind === 'workflow') {
      const program = this.programRecord(id, societyId)
      return program && { state: program.state, revision: program.revision, bindingHash: hashJson({ kind, target: program.target, revision: program.revision, sourceHash: contentHash(program.sourceText) }), error: program.error?.slice(0, 2000) }
    }
    const job = this.job(id, societyId)
    if (!job) return undefined
    const state = this.ledger.overview(id)
    return { state: job.canceled ? 'canceled' : state?.status === 'running' && !this.active.has(id) ? 'interrupted' : state?.status ?? (job.error ? 'failed' : 'queued'), revision: job.revision,
      bindingHash: hashJson({ kind, target: job.target, revision: job.revision, sourceHash: contentHash(job.artifactText), objective: job.objective, checks: job.checkDefinitions ?? (job.checks.length ? null : []) }),
      error: job.error?.slice(0, 2000), verdict: state?.decision?.verdict }
  }
  conversationExecution(id: string, kind: 'decision' | 'workflow', executionId: string) {
    const receipt = this.executionReceipt(id, kind, executionId)
    if (!receipt) return undefined
    const { state, revision, error } = receipt
    const progress = { id: executionId, kind, state, revision, error,
      verdict: 'verdict' in receipt ? receipt.verdict : undefined }
    if (kind === 'decision') return progress
    const program = this.programRecord(executionId, id)!
    const decisions = program.steps.map(step => {
      const recorded = this.ledger.overview(step.runId)
      return { step: step.id, status: step.skipped ? 'skipped' : recorded?.status ?? 'queued', verdict: recorded?.decision?.verdict }
    })
    return { ...progress, decisions }
  }
  private saveBuild(id: string, build: SocietyBuild) {
    this.store.db.prepare('INSERT INTO society_builds VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(build.id, id, JSON.stringify(build))
    this.store.onChange?.()
  }
  search(id: string, query: string, scopeRoot?: string) {
    const society = this.read(id); const needle = query.trim().toLocaleLowerCase().slice(0, 200)
    if (!needle) return []
    return society.nodes.filter(node => (!scopeRoot || ancestry(society, node.id).some(parent => parent.id === scopeRoot)) && (node.name + ' ' + node.id + ' ' + node.purpose).toLocaleLowerCase().includes(needle)).slice(0, 20)
      .map(node => ({ id: node.id, name: node.name, path: ancestry(society, node.id).map(node => node.name).join(' / ') }))
  }
  async analyze(id: string, nodeId: string) {
    const society = this.read(id), base = analyzeInstitution(society, nodeId), node = society.nodes.find(node => node.id === nodeId)!
    if (node.agent || node.kernel?.reorganization === undefined) return base
    const { adaptive } = await this.command({ type: 'inspectAdaptive', id, target: nodeId })
    const status = adaptive!.state === 'valid' ? `The adaptive plan matches this unit configuration and permits up to ${adaptive!.maximumChanges} changes at registered phase boundaries.`
      : `The adaptive plan cannot be applied to this unit configuration: ${adaptive!.problem}`
    const first = adaptive!.rules[0], schedule = first ? ` First registered boundary: ${first.after}. Frozen work is ${first.frozenWork.map(item => item.label).join(', ')}. ${first.trigger} Overall phase numbers include drafts and reviews; they are not review-round counts.` : ''
    return { ...base, summary: (base.summary + ' ' + status + schedule + ' Supplied calibration counts are not authenticated experiment results.').slice(0, 2000),
      modelHash: hashJson({ models: base.modelHash, adaptiveInput: adaptive!.inputHash, initialSpec: adaptive!.initialSpecHash }),
      details: JSON.stringify({ ...JSON.parse(base.details), adaptive }, null, 2) }
  }
  context(id: string, focusId?: string, scopeRoot?: string) {
    const society = this.read(id)
    const focus = society.nodes.find(node => node.id === (focusId ?? scopeRoot)) ?? society.nodes.find(node => !node.parentId)!
    const inside = (target: string) => !scopeRoot || ancestry(society, target).some(node => node.id === scopeRoot)
    if (!inside(focus.id)) throw new Error('This conversation focus is outside its project.')
    const build = this.latestBuild(id)
    return { id, name: society.name, revision: society.revision, totalNodes: society.nodes.length,
      controls: institutionControls(society, focus.id, this.store.db.prepare('SELECT data FROM providers ORDER BY rowid').all().map(row => JSON.parse(String(row.data)))),
      selected: builderContextNode(focus), adaptivePlan: { configured: focus.kernel?.reorganization !== undefined, inputHash: hashJson(focus.kernel?.reorganization ?? null) }, path: ancestry(society, focus.id).map(node => ({ id: node.id, name: node.name, kind: node.kind })),
      policy: effectivePolicy(society, focus.id), budget: effectiveBudget(society, focus.id),
      children: society.nodes.filter(node => node.parentId === focus.id).slice(0, 100).map(builderContextNode),
      relationships: society.links.filter(link => link.from === focus.id || link.to === focus.id).slice(0, 100),
      build: build && (!scopeRoot || build.scopeRoot === scopeRoot) ? { state: build.state, message: build.message, changes: build.changes.slice(-8), error: build.error } : undefined,
      programs: this.programSummaries(id).filter(program => inside(program.target)),
      executions: (scopeRoot ? this.heads(id).filter(job => inside(job.target)).slice(0, 8) : this.heads(id, 8)).map(job => ({ id: job.id, target: job.target, revision: job.revision, previousRunId: job.previousRunId, programId: job.programId, ...this.ledger.overview(job.id), ...(job.canceled ? { status: 'canceled' } : job.error ? { error: job.error } : {}) })) }
  }
  wikiExecutions(id: string, targets: ReadonlySet<string>, revision: number) {
    return this.heads(id, 100).filter(job => job.revision <= revision && targets.has(job.target)).slice(0, 20).map(job => {
      const overview = this.ledger.overview(job.id)
      return { id: job.id, target: job.target, revision: job.revision, programId: job.programId,
        status: job.canceled ? 'canceled' : overview?.status ?? (job.error ? 'failed' : 'queued'),
        decision: overview?.decision, head: overview?.head, spent: overview?.spent ?? { ...zeroUsage } }
    })
  }
  private heads(id: string, limit = -1): JobHead[] { return this.store.db.prepare('SELECT data FROM society_job_heads WHERE society_id = ? ORDER BY rowid DESC LIMIT ?').all(id, limit).map(row => JSON.parse(String(row.data))) }
  private job(id: string, societyId: string): Job | undefined {
    const row = this.store.db.prepare('SELECT data FROM society_jobs WHERE id = ? AND society_id = ?').get(id, societyId)
    return row && JSON.parse(String(row.data))
  }
  private indexJob(job: Job) {
    const { id, societyId, target, revision, scopes, error, canceled, previousRunId, programId } = job
    const participant = this.store.db.prepare('INSERT OR IGNORE INTO society_job_participants VALUES (?, ?, ?)')
    for (const role of job.spec.roles) participant.run(id, societyId, role.id)
    const head: JobHead = { id, societyId, target, revision, scopes, error, canceled, previousRunId, programId, spec: { budget: job.spec.budget } }
    this.store.db.prepare('INSERT INTO society_job_heads VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(id, societyId, JSON.stringify(head))
  }
  private saveJob(job: Job) {
    this.store.db.exec('BEGIN IMMEDIATE')
    try {
      this.store.db.prepare('INSERT INTO society_jobs VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(job.id, job.societyId, JSON.stringify(job))
      this.indexJob(job); this.store.db.exec('COMMIT')
    } catch (error) { this.store.db.exec('ROLLBACK'); throw error }
  }
  private result(society?: Society, detailRun?: string, detailAgent?: string, sinceRevision?: number): SocietyResult {
    const societies = this.store.db.prepare("SELECT id, json_extract(data, '$.name') AS name, json_extract(data, '$.revision') AS revision, json_array_length(data, '$.nodes') AS nodes FROM societies ORDER BY rowid DESC").all()
      .map(row => ({ id: String(row.id), name: String(row.name), revision: Number(row.revision), nodes: Number(row.nodes) }))
    if (!society) return { societies }
    const jobs = this.heads(society.id, 50)
    const visibleIds = new Set(jobs.map(job => job.id))
    const activeIds = new Set<string>()
    const activeHead = this.store.db.prepare('SELECT data FROM society_job_heads WHERE society_id = ? AND id = ?')
    for (const runId of this.active.keys()) {
      const row = activeHead.get(society.id, runId)
      if (!row) continue
      activeIds.add(runId)
      if (!visibleIds.has(runId)) { jobs.push(JSON.parse(String(row.data))); visibleIds.add(runId) }
    }
    // Participation is captured at admission, independent of today's hierarchy and roles.
    const selected = detailRun
      ? this.store.db.prepare('SELECT data FROM society_job_heads WHERE society_id = ? AND id = ?').get(society.id, detailRun)
      : detailAgent ? this.store.db.prepare(`SELECT h.data FROM society_job_participants p
          JOIN society_job_heads h ON h.id = p.run_id AND h.society_id = p.society_id
          WHERE p.society_id = ? AND p.agent_id = ? ORDER BY h.rowid DESC LIMIT 1`).get(society.id, detailAgent) : undefined
    if (selected) {
      const head = JSON.parse(String(selected.data)) as JobHead
      const position = jobs.findIndex(job => job.id === head.id)
      if (position >= 0) jobs.splice(position, 1)
      jobs.unshift(head)
    }
    const executions: SocietyExecution[] = jobs.map(job => {
      let remainingText = 128000
      const overview = this.ledger.overview(job.id)
      const detail = job.id === (detailRun ?? jobs[0]?.id)
      const snapshot = detail ? this.ledger.load(job.id) : undefined; const state = snapshot?.state
      const captured = detail ? this.job(job.id, society.id) : undefined
      return { id: job.id, target: job.target, revision: job.revision, previousRunId: job.previousRunId, programId: job.programId ?? captured?.programId, status: job.canceled ? 'canceled' : overview?.status ?? (job.error ? 'failed' : 'queued'),
        spent: overview?.spent ?? { ...zeroUsage }, reserved: overview?.reserved ?? { ...zeroUsage }, head: overview?.head,
        phase: overview?.phase, futurePhases: overview?.futurePhases, reorganizations: overview?.reorganizations && [...overview.reorganizations], decision: overview?.decision, error: job.error, docket: overview?.docket,
        agents: !detail && activeIds.has(job.id) ? this.ledger.activity(job.id) : (captured?.spec.roles ?? []).map(role => {
          const outcome = state?.outcomes.findLast(outcome => outcome.role === role.id)
          const inPhase = state?.spec.phases[state.phase]?.participants.includes(role.id)
          const reserved = state && [...state.reservations.values()].some(item => item.role === role.id && !item.settled)
          return { id: role.id, verdict: outcome?.outcome.kind === 'assessment' ? outcome.outcome.verdict : undefined, state: reserved ? 'running' : inPhase && state?.status === 'running' ? 'queued' : outcome ? outcome.outcome.kind : 'waiting',
            text: (() => { if (!outcome) return undefined; const text = ('text' in outcome.outcome ? outcome.outcome.text : outcome.outcome.reason).slice(0, role.id === detailAgent ? 16384 : Math.max(0, Math.min(1000, remainingText))); remainingText -= text.length; return text })() }
        }) }
    })
    return { societies, ...(sinceRevision === society.revision ? { unchanged: { id: society.id, revision: society.revision } } : { society }), executions, programs: this.programSummaries(society.id), build: this.latestBuild(society.id), building: this.builds.has(society.id), buildError: this.buildErrors.get(society.id),
      history: this.store.db.prepare('SELECT revision, at, summary FROM society_history WHERE society_id = ? ORDER BY revision DESC LIMIT 30').all(society.id) as SocietyResult['history'] }
  }
  private save(society: Society, summary: string, participate?: () => void) {
    this.store.db.exec('BEGIN IMMEDIATE')
    try {
      this.store.db.prepare('INSERT INTO societies VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(society.id, JSON.stringify(society))
      this.store.db.prepare('INSERT INTO society_history VALUES (?, ?, ?, ?, ?)').run(society.id, society.revision, JSON.stringify(society), new Date().toISOString(), summary)
      participate?.()
      this.onCommit?.(society, summary)
      this.store.db.exec('COMMIT')
    } catch (error) { this.store.db.exec('ROLLBACK'); throw error }
    this.store.onChange?.()
  }
  commitEdit(id: string, revision: number, operations: z.infer<typeof societyOperation>[], summary: string, participate?: () => void) {
    return this.edit(id, revision, operations, summary, participate)
  }

  configureEntity(id: string, revision: number, target: string, changes: EntityChanges, scopeRoot?: string) {
    const graph = this.read(id)
    if (graph.revision !== revision) throw new Error('The world changed. Review the current entity before saving.')
    const node = graph.nodes.find(item => item.id === target)
    if (!node) throw new Error('This entity is no longer in the world.')
    const { policy, resources, agent, appearance, budget, program, analysis, kernel, ...fields } = changes
    if (agent && !node.agent) throw new Error('Agent settings require an agent entity.')
    if (agent?.providerId && agent.providerId !== node.agent?.providerId) {
      const problem = institutionModelIssue(this.store.getProvider(agent.providerId))
      if (problem) throw new Error(problem)
    }
    const next: SocietyNode = { ...node, ...fields,
      ...(policy !== undefined && { policy: policy ? Object.fromEntries(Object.entries({ ...node.policy, ...policy }).filter(([, value]) => value != null)) : undefined }),
      ...(resources !== undefined && { resources: resources ? Object.fromEntries(Object.entries({ ...node.resources, ...resources }).filter(([, value]) => value != null)) : {} }),
      ...(agent && { agent: { ...node.agent!, ...agent } }),
      ...(appearance && { appearance: { rotation: 0, ...node.appearance, ...appearance } }),
      ...(budget !== undefined && { budget: budget ?? undefined }), ...(program !== undefined && { program: program ?? undefined }),
      ...(analysis !== undefined && { analysis: analysis ?? undefined }), ...(kernel !== undefined && { kernel: kernel ?? undefined }),
    }
    const operations = [{ type: 'putNode' as const, node: next }]
    const plan = prepareSocietyOperations(graph, operations)
    if (scopeRoot) assertInstitutionScope(graph, plan.society, scopeRoot, plan.nodeIds, plan.linkIds)
    const saved = this.commitEdit(id, revision, operations, 'Updated ' + node.name)
    return { revision: saved.revision, name: next.name }
  }
  private edit(id: string, revision: number, operations: z.infer<typeof societyOperation>[], summary: string, participate?: () => void) {
    const society = this.read(id)
    if (society.revision !== revision) throw new Error('The organization changed. Reload before applying this edit.')
    // Running/paused jobs keep their immutable configuration. Draft edits become effective only on a new run.
    const next = applySocietyOperations(society, operations)
    const locked = new Set(this.heads(id).filter(job => {
      if (job.canceled) return false
      const state = this.ledger.overview(job.id)
      return this.active.has(job.id) || !state || ['running', 'paused', 'awaiting-adjudication'].includes(state.status)
    }).flatMap(job => job.scopes))
    for (const scope of locked) {
      if (hashJson(ancestry(society, scope).map(({ id, parentId, budget }) => ({ id, parentId, budget }))) !== hashJson(ancestry(next, scope).map(({ id, parentId, budget }) => ({ id, parentId, budget })))) throw new Error('This edit changes an allocation or parent used by an unfinished execution. Finish or cancel it first.')
    }
    this.save(next, summary, participate); return next
  }
  async command(input: SocietyCommand): Promise<SocietyResult> {
    const command = societyCommand.parse(input)
    if (command.type === 'configureEntity') {
      this.configureEntity(command.id, command.revision, command.target, command.changes)
      return this.result(this.read(command.id))
    }
    if (command.type === 'list') return this.result()
    if (command.type === 'create') {
      if (this.store.db.prepare('SELECT 1 FROM societies WHERE id = ?').get(command.society.id)) { if (command.ifMissing) return this.result(this.read(command.society.id)); throw new Error('This organization already exists.') }
      const society = societySchema.parse({ ...command.society, revision: 0 }); society.nodes.forEach(validateKnowledgeConfiguration); this.save(society, 'Organization created'); return this.result(society)
    }
    let society = this.read(command.id)
    if (command.type === 'read') return this.result(society, command.runId, command.agentId, command.sinceRevision)
    if (command.type === 'inspectAdaptive' || command.type === 'configureAdaptive' || command.type === 'disableAdaptive') {
      const node = society.nodes.find(node => node.id === command.target)
      if (!node || node.agent) throw new Error('Choose an existing place to configure adaptive decision rules.')
      if (command.type !== 'inspectAdaptive' && (society.revision !== command.revision || this.builds.has(society.id))) throw new Error('Finish construction and reload the current organization before changing its adaptive plan.')
      if (command.type === 'disableAdaptive') {
        if (command.expectedHash !== hashJson(node.kernel?.reorganization ?? null)) throw new Error('The saved adaptive plan changed. Review it again before disabling it.')
        if (node.kernel?.reorganization === undefined) return { ...this.result(society), adaptive: { nodeId: node.id, name: node.name, revision: society.revision, state: 'off', inputHash: hashJson(null), rules: [], limits: adaptiveReviewLimits } }
        const next = this.edit(society.id, society.revision, [{ type: 'putNode', node: { ...node, kernel: { ...node.kernel, reorganization: undefined } } }], 'Disabled adaptive changes for new unit decisions')
        return { ...this.result(next), adaptive: { nodeId: node.id, name: node.name, revision: next.revision, state: 'off', inputHash: hashJson(null), rules: [], limits: adaptiveReviewLimits } }
      }
      const input = command.type === 'inspectAdaptive' && command.input === undefined ? node.kernel?.reorganization ?? null : command.input
      if (Buffer.byteLength(JSON.stringify(input)) > adaptiveImportBytes) throw new Error('Choose an adaptive plan smaller than 16 MiB.')
      if (command.type === 'configureAdaptive' && command.expectedHash !== hashJson(input)) throw new Error('The input differs from the inspected adaptive plan. Review the file again before applying it.')
      let initial: OrgSpec
      try { initial = compileSociety(society, node.id, this.store.snapshot().providers) }
      catch (cause) {
        if (command.type === 'configureAdaptive') throw cause
        return { ...this.result(society), adaptive: { nodeId: node.id, name: node.name, revision: society.revision,
          state: input === null ? 'off' : 'invalid', inputHash: hashJson(input), problem: (cause as Error).message, rules: [], limits: adaptiveReviewLimits } }
      }
      if (input === null && command.type === 'inspectAdaptive') return { ...this.result(society), spec: initial, adaptive: { nodeId: node.id, name: node.name, revision: society.revision, state: 'off', inputHash: hashJson(null), initialSpecHash: hashJson(initial), rules: [], limits: adaptiveReviewLimits } }
      const checked = await this.adaptiveReviews.inspect({ initial, input, nodeId: node.id, name: node.name, revision: society.revision })
      if (command.type === 'inspectAdaptive') return { ...this.result(this.read(society.id)), spec: initial, adaptive: checked.review }
      if (checked.review.state !== 'valid' || !checked.input) throw new Error(checked.review.problem ?? 'This adaptive plan cannot be applied here.')
      if (this.read(society.id).revision !== society.revision || this.builds.has(society.id)) throw new Error('The organization changed during inspection. Review the plan against the current revision before applying it.')
      if (hashJson(compileSociety(this.read(society.id), node.id, this.store.snapshot().providers)) !== hashJson(initial)) throw new Error('The model bindings changed during inspection. Review the plan against the current connections.')
      if (hashJson(node.kernel?.reorganization ?? null) === hashJson(checked.input)) return { ...this.result(society), adaptive: { ...checked.review, inputHash: hashJson(checked.input) } }
      const next = this.edit(society.id, society.revision, [{ type: 'putNode', node: { ...node, kernel: { ...node.kernel, reorganization: checked.input } } }], 'Applied inspected adaptive rules for new unit decisions')
      return { ...this.result(next), adaptive: { ...checked.review, revision: next.revision, inputHash: hashJson(checked.input) } }
    }
    if (command.type === 'restore') {
      if (society.revision !== command.revision) throw new Error('The organization changed. Reload before restoring.')
      if (this.builds.has(society.id) || this.heads(society.id).some(job => !job.canceled && (!this.ledger.overview(job.id) || ['running', 'paused', 'awaiting-adjudication'].includes(this.ledger.overview(job.id)!.status)))) throw new Error('Stop building and finish or cancel unfinished executions before restoring a revision.')
      const row = this.store.db.prepare('SELECT data FROM society_history WHERE society_id = ? AND revision = ?').get(society.id, command.targetRevision)
      if (!row) throw new Error('This revision is not available.')
      const next = societySchema.parse({ ...JSON.parse(String(row.data)), revision: society.revision + 1 })
      next.nodes.forEach(validateKnowledgeConfiguration)
      if (next.nodes.find(node => !node.parentId)?.id !== society.nodes.find(node => !node.parentId)?.id) throw new Error('Restoring cannot replace the root identity.')
      this.save(next, `Restored revision ${command.targetRevision}`); return this.result(next)
    }
    if (command.type === 'stopBuild') { this.builds.get(command.id)?.abort(); return this.result(society) }
    if (command.type === 'edit') {
      if (this.builds.has(command.id)) throw new Error('Stop the assistant build before editing.')
      return this.result(this.edit(command.id, command.revision, command.operations, 'Organization edited'))
    }
    if (command.type === 'build' || command.type === 'resumeBuild') {
      if (command.requestId) {
        const row = this.store.db.prepare('SELECT society_id, data FROM society_builds WHERE id = ?').get(command.requestId)
        if (row) {
          const prior = JSON.parse(String(row.data)) as SocietyBuild
          if (row.society_id !== society.id || command.type === 'build' && (prior.instruction !== command.instruction || prior.providerId !== command.providerId || prior.focusId !== command.focusId || prior.scopeRoot !== command.scopeRoot)) throw new Error('This construction request ID is already used for different work.')
          return { ...this.result(society), build: prior }
        }
      }
      const previous = command.type === 'resumeBuild' ? this.latestBuild(command.id) : undefined
      if (command.type === 'resumeBuild' && (!previous || previous.state === 'complete' || previous.state === 'running')) throw new Error('Choose an interrupted or stopped construction to continue.')
      if (command.type === 'build' && society.revision !== command.revision) throw new Error('The organization changed. Reload before building.')
      const providerId = command.type === 'build' ? command.providerId : previous!.providerId
      const focusId = command.type === 'build' ? command.focusId : previous!.focusId
      const scopeRoot = command.type === 'build' ? command.scopeRoot : previous!.scopeRoot
      if (scopeRoot && !ancestry(society, focusId ?? scopeRoot).some(node => node.id === scopeRoot)) throw new Error('The construction focus is outside its project.')
      const instruction = command.type === 'build' ? command.instruction : previous!.instruction
      const progress: SocietyBuild = { id: command.requestId ?? randomUUID(), initialRevision: society.revision, state: 'running', instruction, providerId, focusId, scopeRoot, startedAt: new Date().toISOString(), batches: 0, changes: [] }
      const continuation = previous ? '\nContinue the unfinished request against the current organization. Do not repeat completed changes. Earlier progress: ' + JSON.stringify(previous.changes.slice(-12)) : ''
      if (this.builds.has(command.id) || this.builds.size >= 2) throw new Error('An assistant build is already in progress. Stop it or wait.')
      const controller = new AbortController(); this.builds.set(command.id, controller); this.buildErrors.delete(command.id); this.saveBuild(command.id, progress)
      const task = this.build(society, instruction + continuation, providerId, controller, focusId, progress).then(() => { if (progress.state !== 'needs-model') progress.state = 'complete' }).catch(error => {
        progress.state = controller.signal.aborted ? 'stopped' : 'failed'; progress.error = controller.signal.aborted ? undefined : (error as Error).message
        if (!controller.signal.aborted) this.buildErrors.set(command.id, (error as Error).message)
      }).finally(() => { this.builds.delete(command.id); this.buildTasks.delete(command.id); progress.finishedAt = new Date().toISOString(); this.saveBuild(command.id, progress); this.store.onChange?.() })
      this.buildTasks.set(command.id, task)
      return this.result(society)
    }
    if (command.type === 'rerunDecision' || command.type === 'rerunWorkflow') {
      if (society.revision !== command.revision || this.builds.has(society.id)) throw new Error('Finish construction and reload the current configuration before running again.')
      if (command.type === 'rerunWorkflow') {
        const original = this.programRecord(command.programId, society.id)
        if (!original) throw new Error('This workflow does not belong to this organization.')
        const previous = this.programRecord(command.requestId, society.id)
        if (previous) {
          if (previous.previousRunId !== original.id) throw new Error('This rerun request already belongs to another workflow.')
          return this.result(society)
        }
        if (!['complete', 'canceled'].includes(original.state)) throw new Error('Finish or cancel the earlier workflow before running it again with current rules. Continue uses its original captured configuration.')
        this.launchProgram(society, { type: 'launchProgram', id: society.id, target: original.target, revision: society.revision, requestId: command.requestId, artifactText: original.sourceText }, original.id)
        this.pumpPrograms();return this.result(society)
      }
      const original = this.job(command.runId, society.id)
      if (!original) throw new Error('This execution does not belong to this organization.')
      if (original.programId) throw new Error('Run the enclosing workflow again so its gates and handoffs remain intact.')
      const previous = this.job(command.requestId, society.id)
      if (previous) {
        if (previous.previousRunId !== original.id) throw new Error('This rerun request already belongs to another execution.')
        return this.result(society)
      }
      const status = this.ledger.overview(original.id)?.status
      if (this.active.has(original.id) || (!original.canceled && status !== 'complete' && status !== 'canceled')) throw new Error('Finish or cancel the earlier execution before running it again with current rules. Continue uses its original captured configuration.')
      if (original.checks.length && !original.checkDefinitions) throw new Error('This older execution did not save its input-check definitions. Start a new decision with the same source and explicitly configured checks; existing receipts cannot safely replace a new check.')
      if (hashJson(checkInput({ ref: `society:${society.id}:${original.revision}`, sha256: contentHash(original.artifactText) }, original.artifactText, (original.checkDefinitions ?? []).map(check => organizationCheck.parse(check)))) !== hashJson(original.checks)) throw new Error('The saved input-check definitions no longer reproduce the original receipts. Start a new decision with explicitly reviewed checks.')
      if (this.active.size >= 8) throw new Error('Eight institutional runs are already executing.')
      const launch = { type: 'launch' as const, id: society.id, revision: society.revision, target: original.target, objective: original.objective, artifactText: original.artifactText,
        checks: original.checkDefinitions ?? [], concurrency: original.concurrency, requestId: command.requestId,
        budget: original.requestedBudget === null ? undefined : original.requestedBudget ?? original.spec.budget }
      const job = { ...this.prepareJob(society, launch), previousRunId: original.id }
      const models = this.dependencies.models(job.spec, job.nodes)
      this.admitJobs(society, [job]);this.start(job, models, false);return this.result(society)
    }
    if (command.type === 'launchProgram') { this.launchProgram(society, command); this.pumpPrograms(); return this.result(society) }
    if (command.type === 'exportProgramAudit') return { ...this.result(society), ...this.exportProgramAudit(society.id, command.programId) }
    if (command.type === 'controlProgram') { await this.controlProgram(society.id, command.programId, command.action); return this.result(society) }
    if (command.type === 'preview') { const spec = compileSociety(society, command.target, this.store.snapshot().providers); return { ...this.result(society), spec, safetyCertificates: verifySocietySafety(society, command.target, spec.roles.map(role => role.id)) } }
    if (command.type === 'launch') {
      const requestHash = hashJson({ target: command.target, objective: command.objective, artifactText: command.artifactText, concurrency: command.concurrency, checks: command.checks, budget: command.budget })
      if (command.requestId) {
        const previous = this.job(command.requestId, society.id)
        if (previous) {
          if (previous.requestHash !== requestHash) throw new Error('This execution request was already used for different input.')
          return this.result(society)
        }
      }
      if (society.revision !== command.revision || this.builds.has(society.id)) throw new Error('Finish building and reload the current organization before launching.')
      if (this.active.size >= 8) throw new Error('Eight institutional runs are already executing.')
      const job = this.prepareJob(society, command)
      this.admitJobs(society, [job])
      this.start(job, this.dependencies.models(job.spec, job.nodes), false)
      return this.result(society)
    }
    const job = this.job(command.runId, society.id)
    if (!job) throw new Error('This execution does not belong to this organization.')
    if (command.type === 'control') {
      if (job.programId && command.action !== 'cancel') throw new Error('Pause or resume the workflow to control its managed unit runs.')
      const status = this.ledger.overview(job.id)?.status
      if (job.canceled || status && !['running', 'paused', 'awaiting-adjudication'].includes(status)) throw new Error('This execution has finished and cannot be controlled. Its audit history is still available.')
      if (command.action === 'pause' && status === 'awaiting-adjudication') throw new Error('This execution is already stopped while awaiting a human ruling.')
    }
    if (command.type === 'journal') return { ...this.result(society, job.id), journal: this.ledger.export(job.id) }
    if (command.type === 'steer') {
      if (this.active.has(job.id)) throw new Error('Pause the execution before steering.')
      steerOrganization(this.ledger, job.id, { head: command.head, phase: command.phase, operator: command.operator, guidance: command.guidance }, randomUUID())
    } else if (command.type === 'rule') {
      const snapshot = this.ledger.load(job.id)
      if (!snapshot?.state.docket || this.active.has(job.id)) throw new Error('Wait for the execution to stop at a ruling.')
      this.ledger.append({ run: job.id, command: randomUUID(), expectedHead: command.head,
        event: { type: 'docket.resolved', docket: snapshot.state.docket.id, operator: command.operator, ruling: command.ruling, rationale: command.rationale } })
    } else if (command.action === 'resume') {
      if (job.canceled) throw new Error('This execution was canceled.')
      if (this.active.has(job.id)) throw new Error('This run is already executing.')
      const state = this.ledger.overview(job.id)
      if (state && state.status !== 'paused' && state.status !== 'running') throw new Error('Only a paused or interrupted execution can resume.')
      this.start(job, this.dependencies.models(job.spec, job.nodes), Boolean(state))
    } else {
      const pending = this.active.get(job.id); pending?.controller.abort(); if (pending) await pending.done
      const snapshot = this.ledger.load(job.id)
      if (!snapshot && command.action === 'cancel') { job.canceled = true; this.saveJob(job) }
      if (snapshot && command.action === 'cancel' && ['running', 'paused', 'awaiting-adjudication'].includes(snapshot.state.status)) {
        this.ledger.append({ run: job.id, command: randomUUID(), expectedHead: snapshot.head.hash, event: { type: 'run.canceled', reason: 'Canceled by the human operator.' } })
      }
    }
    this.store.onChange?.(); this.pumpPrograms(); return this.result(this.read(society.id))
  }

  private programRecords(societyId?: string, activeOnly = false, limit?: number): ProgramRun[] {
    const conditions = [societyId ? 'society_id = ?' : '', activeOnly ? "json_extract(data, '$.state') IN ('running', 'paused', 'blocked', 'interrupted', 'canceling')" : ''].filter(Boolean)
    const query = 'SELECT data FROM society_programs' + (conditions.length ? ' WHERE ' + conditions.join(' AND ') : '') + ' ORDER BY rowid DESC' + (limit ? ' LIMIT ?' : '')
    const parameters = [...(societyId ? [societyId] : []), ...(limit ? [limit] : [])]
    return this.store.db.prepare(query).all(...parameters).map(row => JSON.parse(String(row.data)))
  }
  private programRecord(id: string, societyId: string): ProgramRun | undefined {
    const row = this.store.db.prepare('SELECT data FROM society_programs WHERE id = ? AND society_id = ?').get(id, societyId)
    return row && JSON.parse(String(row.data))
  }
  private saveProgram(program: ProgramRun) {
    this.store.db.prepare('INSERT INTO society_programs VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(program.id, program.societyId, JSON.stringify(program))
    this.store.onChange?.()
  }
  private programSummaries(id: string): ProgramSummary[] {
    const head = this.store.db.prepare('SELECT data FROM society_job_heads WHERE society_id = ? AND id = ?')
    const active = this.programRecords(id, true); const activeIds = new Set(active.map(program => program.id))
    return [...active, ...this.programRecords(id, false, 20).filter(program => !activeIds.has(program.id))].slice(0, 20).map(program => {
      const { sourceText: _source, requestHash: _hash, ...summary } = program
      const result = { ...summary, steps: program.steps.map(step => {
        const row = head.get(id, step.runId); const job = row && JSON.parse(String(row.data)) as JobHead | undefined; const overview = this.ledger.overview(step.runId)
        return { ...step, status: step.skipped ? 'skipped' : job?.canceled ? 'canceled' : overview?.status ?? (job?.error ? 'failed' : 'queued'), verdict: overview?.decision?.verdict }
      }) }
      return { ...result, ...(program.composition && { groups: summarizeWorkflowGroups(result) }) }
    })
  }
  private launchProgram(society: Society, command: Extract<SocietyCommand, { type: 'launchProgram' }>, previousRunId?: string) {
    const { definition, composition } = compileInstitutionWorkflow(society, command.target)
    const requestHash = hashJson({ target: command.target, definition, ...(composition && { composition }), artifactText: command.artifactText })
    if (command.requestId) {
      const previous = this.programRecord(command.requestId, society.id)
      if (previous) { if (previous.requestHash !== requestHash) throw new Error('This workflow request already has different input.'); return }
    }
    if (society.revision !== command.revision || this.builds.has(society.id)) throw new Error('Finish construction and reload before starting the workflow.')
    if (this.programRecords(undefined, true).length >= 16) throw new Error('Finish or cancel an existing workflow before starting another.')
    const program: ProgramRun = { ...(previousRunId && { previousRunId }), id: command.requestId ?? randomUUID(), societyId: society.id, target: command.target, revision: society.revision,
      definition, ...(composition && { composition }), sourceText: command.artifactText, requestHash, state: 'running', startedAt: new Date().toISOString(), steps: [] }
    const programHash = hashJson({ id: program.id, target: program.target, revision: program.revision, definition, ...(composition && { composition }), sourceHash: contentHash(program.sourceText) })
    let captureBytes = 0
    const jobs = definition.steps.map(step => {
      const job = this.prepareJob(society, { type: 'launch', id: society.id, target: step.target, revision: society.revision, objective: step.objective,
        artifactText: command.artifactText, budget: step.budget, checks: step.checks, concurrency: composition?.units.find(unit => unit.id === step.id)!.callsPerUnit ?? definition.callsPerUnit })
      job.programId = program.id; job.programStepId = step.id; job.programHash = programHash
      captureBytes += Buffer.byteLength(JSON.stringify(job))
      if (captureBytes > 64 * 1024 * 1024) throw new Error('Workflow launch captures exceed 64 MiB. Split the workflow or use a smaller pinned source before starting it.')
      program.steps.push({ id: step.id, runId: job.id }); return job
    })
    checkWorkflowAllocations(composition, new Map(program.steps.map((step, index) => [step.id, jobs[index].spec.budget])))
    this.admitJobs(society, jobs, program)
  }
  private async controlProgram(societyId: string, id: string, action: 'pause' | 'resume' | 'cancel') {
    if (this.programControls.has(id)) throw new Error('A workflow control is already in progress. Wait for it to finish.')
    this.programControls.add(id)
    try {
      const program = this.programRecord(id, societyId)
      if (!program) throw new Error('This workflow does not belong to this organization.')
      if (['complete', 'canceled'].includes(program.state)) throw new Error('This workflow has finished.')
      if (action === 'resume') {
        if (program.state === 'canceling') throw new Error('This workflow cancellation is still in progress.')
        if (program.state === 'running') throw new Error('This workflow is already running.')
        program.state = 'running'; program.error = undefined; for (const step of program.steps) { const job = this.job(step.runId, societyId)!; if (job.error) { job.error = undefined; this.saveJob(job) } }; this.saveProgram(program); this.pumpPrograms(); return
      }
      // Persist the stop before aborting calls: completions cannot dispatch new downstream units.
      program.state = action === 'pause' ? 'paused' : 'canceling'; this.saveProgram(program)
      await Promise.all(program.steps.map(async step => {
        const pending = this.active.get(step.runId); pending?.controller.abort(); if (pending) await pending.done
      }))
      if (action === 'cancel') this.finishProgramCancellation(program)
      this.store.onChange?.(); this.pumpPrograms()
    } finally { this.programControls.delete(id) }
  }
  private finishProgramCancellation(program: ProgramRun) {
    for (const step of program.steps) {
      const job = this.job(step.runId, program.societyId)!
      let snapshot = this.ledger.load(job.id)
      if (!snapshot) { job.canceled = true; this.saveJob(job); continue }
      // A crash can lose the response to an already dispatched call. Charge its reservation before releasing the workflow allocation.
      for (const [id, reservation] of snapshot.state.reservations) if (!reservation.settled) {
        this.ledger.append({ run: job.id, command: randomUUID(), expectedHead: snapshot.head.hash, event: { type: 'budget.settled', id, accounting: 'conservative', usage: reservation.limit } })
        snapshot = this.ledger.load(job.id)!
      }
      if (['running', 'paused', 'awaiting-adjudication'].includes(snapshot.state.status)) this.ledger.append({ run: job.id, command: randomUUID(), expectedHead: snapshot.head.hash,
        event: { type: 'run.canceled', reason: 'Canceled with the enclosing institutional workflow.' } })
    }
    program.state = 'canceled'; this.saveProgram(program)
  }
  private exportProgramAudit(societyId: string, id: string) {
    this.store.db.exec('BEGIN')
    try {
    const program = this.programRecord(id, societyId)
    if (!program) throw new Error('This workflow does not belong to this organization.')
    const row = this.store.db.prepare('SELECT data FROM society_history WHERE society_id = ? AND revision = ?').get(societyId, program.revision)
    if (!row) throw new Error('The launch-time organization is missing. A complete audit cannot be exported.')
    const organization = societySchema.parse(JSON.parse(String(row.data)))
    const { societyId: _societyId, ...workflow } = program
    const journalBytes = this.store.db.prepare('SELECT COALESCE(SUM(length(CAST(record AS BLOB))), 0) AS bytes FROM org_events WHERE run_id IN (' + program.steps.map(() => '?').join(',') + ')').get(...program.steps.map(step => step.runId))
    if (Number(journalBytes?.bytes) > institutionAuditLimit) throw new Error('This workflow audit exceeds 64 MiB. Export individual unit journals instead.')
    const units = program.steps.map(step => {
      const job = this.job(step.runId, societyId)
      if (!job || job.programId !== program.id) throw new Error('A workflow unit is missing or belongs to another workflow.')
      const last = this.store.db.prepare('SELECT hash FROM org_events WHERE run_id = ? ORDER BY sequence DESC LIMIT 1').get(job.id)
      const head = last ? String(last.hash) : null
      return { stepId: step.id, runId: job.id, target: job.target, revision: job.revision, objective: job.objective,
        artifactText: job.artifactText, spec: job.spec, checks: job.checks, safetyCertificates: job.safetyCertificates ?? [],
        programStepId: job.programStepId, head, records: head ? this.ledger.records(job.id, head) : [], canceled: Boolean(job.canceled), error: job.error }
    })
    const result = createInstitutionAudit({ organization, workflow, units })
    this.store.db.exec('COMMIT')
    return { auditBundle: result.text, auditHash: result.hash }
    } catch (cause) { this.store.db.exec('ROLLBACK');throw cause }
  }
  private pumpPrograms() {
    if (this.closing || this.pumping) return
    this.pumping = true
    try {
      for (const program of this.programRecords(undefined, true).filter(program => program.state === 'running')) {
        let changed = false
        const heads = new Map(this.heads(program.societyId).map(job => [job.id, job]))
        try {
          for (const step of program.definition.steps) {
            const entry = program.steps.find(entry => entry.id === step.id)!
            const head = heads.get(entry.runId)!
            const overview = this.ledger.overview(head.id)
            if (entry.skipped || head.canceled || this.active.has(head.id) || overview && !['paused', 'running'].includes(overview.status)) continue
            const dependencies = step.after.map(edge => {
              const prior = program.steps.find(step => step.id === edge.step)!
              const job = heads.get(prior.runId)!
              return { edge, prior, job, state: this.ledger.overview(job.id) }
            })
            const failed = dependencies.find(({ edge, prior, job, state }) => prior.skipped || job.canceled || state && !['running', 'paused', 'awaiting-adjudication'].includes(state.status) && (state.status !== 'complete' || edge.require === 'approved' && state.decision?.verdict !== 'approved'))
            if (failed) { const job = this.job(entry.runId, program.societyId)!; entry.skipped = `Dependency ${failed.prior.id} did not meet its ${failed.edge.require} gate.`; job.canceled = true; this.saveJob(job); changed = true; continue }
            if (dependencies.some(({ state }) => state?.status !== 'complete')) continue
            if (this.active.size >= 8 || !canStartWorkflowUnit(program, step.id, new Set(this.active.keys()))) continue
            const job = this.job(entry.runId, program.societyId)!
            if (job.error) throw new Error(`Unit ${step.id} stopped: ${job.error}`)
            if (!overview && dependencies.some(({ edge }) => edge.share !== 'none')) {
              const handoffs = dependencies.filter(({ edge }) => edge.share !== 'none').map(({ edge, prior, job, state }) => {
                const snapshot = this.ledger.load(job.id)!
                return { step: prior.id, run: job.id, journalHead: snapshot.head.hash, artifactHash: contentHash(this.job(job.id, program.societyId)!.artifactText), objective: this.job(job.id, program.societyId)!.objective,
                  decision: state!.decision, ...(edge.share === 'reports' && { reports: snapshot.state.outcomes.map(outcome => ({ phase: outcome.phase, role: outcome.role, outcome: outcome.outcome })) }) }
              })
              const text = JSON.stringify({ source: { sha256: contentHash(program.sourceText), text: program.sourceText }, handoffs })
              if (text.length > 200000) throw new Error('The authorized handoff envelope is too large. Split this workflow into smaller evidence handoffs.')
              job.artifactText = text; this.saveJob(job)
            }
            this.start(job, this.dependencies.models(job.spec, job.nodes), Boolean(overview))
          }
          const terminal = program.steps.every(step => step.skipped || heads.get(step.runId)?.canceled || (() => { const state = this.ledger.overview(step.runId); return state && !['running', 'paused', 'awaiting-adjudication'].includes(state.status) })())
          if (terminal) { program.state = 'complete'; changed = true }
        } catch (cause) { program.state = 'blocked'; program.error = (cause as Error).message; changed = true }
        if (changed) { this.saveProgram(program); if (program.state === 'running') queueMicrotask(() => this.pumpPrograms()) }
      }
    } finally { this.pumping = false }
  }
  private prepareJob(society: Society, command: Extract<SocietyCommand, { type: 'launch' }>): Job {
    const spec = compileSociety(society, command.target, this.store.snapshot().providers)
    if (command.checks.length > spec.budget.toolCalls) throw new Error('Allocate at least one tool call per deterministic input check before launching.')
    this.dependencies.models(spec, society.nodes)
    const scopes = [...new Set([command.target, ...spec.roles.map(role => role.id)].flatMap(id => ancestry(society, id).filter(node => node.budget).map(node => node.id)))]
    const available = { ...spec.budget }
    for (const scope of scopes) {
      const allocation = society.nodes.find(node => node.id === scope)!.budget!
      const committed = { ...zeroUsage }
      for (const job of this.heads(society.id).filter(job => job.scopes.includes(scope) && !job.canceled)) {
        const state = this.ledger.overview(job.id)
        const unfinished = this.active.has(job.id) || !state || ['running', 'paused', 'awaiting-adjudication'].includes(state.status)
        for (const key of usageKeys) committed[key] += unfinished ? job.spec.budget[key] : state!.spent[key]
      }
      for (const key of usageKeys) available[key] = Math.max(0, Math.min(available[key], allocation[key] - committed[key]))
    }
    if (command.budget && usageKeys.some(key => command.budget![key] > available[key])) throw new Error('The requested run budget exceeds its remaining allocation.')
    spec.budget = command.budget ?? available
    if (spec.budget.inferenceCalls < spec.phases.reduce((count, phase) => count + phase.participants.length, 0)) throw new Error('Insufficient remaining allocation for this unit’s agents. Increase its allocation or request a smaller workflow.')
    if (command.checks.length > spec.budget.toolCalls) throw new Error('The remaining tool allocation cannot cover the requested input checks.')
    const configured = society.nodes.find(node => node.id === command.target)?.kernel?.reorganization
    const reorganization = configured ? compileReorganization(spec, reorganizationInputSchema.parse(configured), new Set(spec.roles.map(role => role.route))) : undefined
    for (const rule of reorganization?.rules ?? []) for (const role of rule.spec.roles) {
      if (!spec.roles.some(original => hashJson(original) === hashJson(role))) throw new Error('Adaptive charters must retain agent bindings from the executed organization. Define new agents in the organization before using them.')
    }
    const checks = checkInput({ ref: `society:${society.id}:${society.revision}`, sha256: contentHash(command.artifactText) }, command.artifactText, command.checks.map(check => organizationCheck.parse(check)))
    this.dependencies.preflight?.({ spec, checks, objective: command.objective, artifactText: command.artifactText, artifactRef: `society:${society.id}:${society.revision}` }, society.nodes)
    return { id: command.requestId ?? randomUUID(), societyId: society.id, target: command.target, revision: society.revision, scopes, spec, nodes: society.nodes.filter(node => spec.roles.some(role => role.id === node.id)),
      safetyCertificates: verifySocietySafety(society, command.target, spec.roles.map(role => role.id)),
      objective: command.objective, artifactText: command.artifactText, requestedBudget: command.budget ?? null, checkDefinitions: command.checks.map(check => organizationCheck.parse(check)), requestHash: hashJson({ target: command.target, objective: command.objective, artifactText: command.artifactText, concurrency: command.concurrency, checks: command.checks, budget: command.budget }), reorganization, checks, concurrency: command.concurrency }
  }
  private admitJobs(society: Society, jobs: Job[], program?: ProgramRun) {
    const additions = new Map<string, Usage>()
    for (const job of jobs) for (const scope of job.scopes) { const sum = additions.get(scope) ?? { ...zeroUsage }; for (const key of usageKeys) sum[key] += job.spec.budget[key]; additions.set(scope, sum) }
    for (const [scope, addition] of additions) {
      const budget = society.nodes.find(node => node.id === scope)!.budget!
      const committed = { ...zeroUsage }
      for (const job of this.heads(society.id).filter(job => job.scopes.includes(scope) && !job.canceled)) {
        const state = this.ledger.overview(job.id)
        const unfinished = this.active.has(job.id) || !state || ['running', 'paused', 'awaiting-adjudication'].includes(state.status)
        for (const key of usageKeys) committed[key] += unfinished ? job.spec.budget[key] : state!.spent[key]
      }
      if (usageKeys.some(key => committed[key] + addition[key] > budget[key])) throw new Error(`Insufficient remaining allocation at ${society.nodes.find(node => node.id === scope)!.name}. Allocate a smaller run budget or increase that allocation.`)
    }
    this.store.db.exec('BEGIN IMMEDIATE')
    try {
      for (const job of jobs) { this.store.db.prepare('INSERT INTO society_jobs VALUES (?, ?, ?)').run(job.id, job.societyId, JSON.stringify(job)); this.indexJob(job) }
      if (program) this.saveProgram(program)
      this.store.db.exec('COMMIT')
    } catch (cause) { this.store.db.exec('ROLLBACK'); throw cause }
  }
  private start(job: Job, models: ModelRouter, resume: boolean) {
    if (this.active.size >= 8) throw new Error('Eight institutional executions are already running.')
    if (!resume) {
      try { this.dependencies.preflight?.({ ...job, artifactRef: `society:${job.societyId}:${job.revision}` }, job.nodes) }
      catch (error) { job.error = (error as Error).message; this.saveJob(job); throw error }
    }
    job.error = undefined; this.saveJob(job)
    const controller = new AbortController()
    const done = runOrganization(this.ledger, { run: job.id, spec: job.spec, objective: job.objective,
      artifact: { ref: `society:${job.societyId}:${job.revision}`, sha256: contentHash(job.artifactText) }, artifactText: job.artifactText,
      configurationHash: hashJson({ society: job.societyId, revision: job.revision, target: job.target, spec: job.spec, safetyCertificates: job.safetyCertificates?.length ? job.safetyCertificates : undefined, programId: job.programId, programHash: job.programHash, programStepId: job.programStepId }),
      reorganization: job.reorganization, checks: job.checks, concurrency: job.concurrency, models, signal: controller.signal, resume }).catch(error => {
        job.error = (error as Error).message
        this.saveJob(job)
      }).finally(() => { this.active.delete(job.id); this.store.onChange?.(); this.pumpPrograms() })
    this.active.set(job.id, { controller, done, providers: new Set(job.spec.roles.map(role => role.route)) }); this.store.onChange?.()
  }
  private async build(initial: Society, instruction: string, providerId: string, controller: AbortController, focusId?: string, progress?: SocietyBuild) {
    let inspected: string[] = []
    let society = initial
    // Bounded sequential batches let the user watch real persisted changes and stop between batches.
    for (let batch = 0; batch < 40; batch++) {
      controller.signal.throwIfAborted()
      const focus = society.nodes.some(node => node.id === focusId) ? focusId! : society.nodes.find(node => !node.parentId)!.id
      const projectRoot = progress?.scopeRoot
      const insideProject = (id: string) => !projectRoot || ancestry(society, id).some(node => node.id === projectRoot)
      const include = new Set([...ancestry(society, focus).map(node => node.id), ...inspected])
      for (const node of society.nodes.filter(node => node.parentId === focus).slice(0, 160)) include.add(node.id)
      for (const id of [...include]) for (const node of society.nodes.filter(node => node.parentId === id && insideProject(node.id)).slice(0, 24)) {
        if (include.size < 256) include.add(node.id)
      }
      const view = { id: society.id, name: society.name, revision: society.revision, totalNodes: society.nodes.length, focus,
        nodes: society.nodes.filter(node => include.has(node.id)).map(builderContextNode), adaptivePlans: society.nodes.filter(node => include.has(node.id) && node.kernel?.reorganization !== undefined).map(node => ({ nodeId: node.id, inputHash: hashJson(node.kernel!.reorganization) })), links: society.links.filter(link => projectRoot ? include.has(link.from) && include.has(link.to) : include.has(link.from) || include.has(link.to)).slice(0, 256),
        omitted: society.nodes.length - include.size }
      const prompt = [
        ...(projectRoot ? ['Project boundary: ' + projectRoot + '. Change only this subtree and links within it. The ancestors shown here supply inherited rules and are read-only. Search and inspect operate inside this project.'] : []),
        'To repaint modular buildings with stylePlaces, include appearance.facadeFinish with one of ' + facadeFinishIds.join(', ') + '. Original restores the materials from the building kit. The finish applies to compatible bays and roofs, including replacements. Eligible facade assets: ' + modularFacadeIds.join(', ') + '.',
        'To arrange individual 3D furnishings in a leaf room, use {type:"furnishRoom",target:"existing room ID",room:{floor:0,includePreset:true,items:[{id:"stable-local-ID",asset:"luma/workstation",x:0,z:2.8,rotation:0,scale:1}]}}. The edit replaces exactly one floor layout; preserve any existing pieces the user has not asked to change. Floor numbers are zero-based; x and z are local meters (-4.5 to 4.5), rotation is quarter-turns (0 to 3), and scale is 0.5 to 2. Leave walking space. Approved assets: ' + roomFurnishingIds.join(', ') + '.',
        'To place outdoor scenery, use {type:"arrangeSite",target:"existing district ID",site:{floor:0,items:[{id:"stable-local-ID",asset:"luma/field-power-bank",x:5,z:12,rotation:0}]}}. This replaces the saved outdoor props on that floor. Preserve props outside the requested edit. X and Z are district coordinates in meters and rotation is in quarter turns. Approved assets: ' + siteKitIds.join(', ') + '.',
        'To create original geometry in an outdoor district, use designOutdoorObject with a target, floor and object:{id,x,z,rotation,design:{version:1,name,finish,size:[width,height,depth],parts:[{shape,material,at:[x,y,z],size:[width,height,depth]}]}}. Give a new object a unique ID on its floor. Compose actual parts in local meters with the origin centered on the floor. Parts must fit inside the declared bounds.',
        'For a generated object INSIDE a room or leaf building use designRoomObject with the same object shape. Read appearance.roomSites for indoor placements. Keep it and any full route within the usable floor, from -4.5 to 4.5 m in both X and Z from the room center. The panoramic back wall is on the negative Z side. Give equipment enough front clearance to use its screens. For an existing interior object use reviseRoomObject. For indoor artifact operations such as setWorldArtifactInputs, setWorldArtifactDefinition and setWorldMotionLinks, include space:"room" and consult appearance.roomMotionLinks for indoor links. Indoor and outdoor layers have separate object IDs and links.',
        'To revise an existing generated object, use {type:"reviseOutdoorObject",target:"containing place ID",floor,objectId,changes:{x?,z?,rotation?,elevation?,terrainAnchor?,route?,design?}}. Use the exact object ID in the saved site. Send only the requested fields. For example, changes:{route:{seconds:20}} retains the waypoints and phase offset. Supply a complete path when adding a new route. Null removes the route or elevation override. Rotation is in quarter turns.',
        'The design patch supports name, finish, size, joints, lights and parts. Joints and lights replace their respective arrays when supplied. For parts, read the saved design.parts array, then use {type:"update",index,changes:{tint?,surface?,label?,material?,at?,size?,joint?}} to revise one part while retaining its silhouette and other fields. Surface fields merge with its existing texture settings. To change a custom profile or shape, use {type:"replace",index,part:the complete edited part}. To remove or add detail use {type:"remove",index} or {type:"append",part}. Part indices are zero-based positions in the original array; use each at most once per patch. The revision retains the artifact, saved input values, and motion links. Use the existing artifact operations for requested changes to those controls.',
        generatedShapeGuide,
        'To animate geometry specify design.joints entries {at:[x,y,z],axis:"x"|"y"|"z",motion:"turn"|"swing"|"glide",amount,seconds}. In parts, joint is the zero-based joint index. A turn makes a full rotation per period. Attach a world artifact with title and blocks. Use text:{id,type:"text",text}, metric:{id,type:"metric",label,value}, checkbox:{id,type:"check",label,done}, number:{id,type:"number",label,value,min,max,step?,unit?}, choice:{id,type:"choice",label,value,options:[{id,label}]}, notes:{id,type:"notes",label,value}, or chart:{id,type:"chart",label,unit?,bars:[{label,value} or {label,input:"NUMERIC_BLOCK_ID"}]}. To compose a panel, set artifact.sections:[{title,columns,blocks:[block IDs]}] and place each block once. To link a moving object to the panel, set object.motionInputs:{enabled:"CHECK_ID",rate:"NUMBER_ID"}; the rate bounds must be positive and at most 4. For a value-only change use setWorldArtifactInputs with target, floor, objectId and changes:[{id,value}]. To replace the artifact layout on a saved object without moving it, use setWorldArtifactDefinition with target, floor, objectId and artifact. Include motionInputs only when changing motion links and pass null to clear them. The app saves controls with the world and runs the specified motion locally.',
        'You build real Omnicog organizations. Return JSON {"summary":"short explanation","operations":[],"done":true,"inspect":[]}. inspect optionally requests up to 32 existing node IDs with their children in the next response. Optional search is a name or phrase to look up across the entire organization; matching node definitions are included in the next response. Use search rather than inventing IDs for unseen places or agents. For a large organization, only the focused component and a bounded neighborhood are supplied. Never assume omitted nodes are absent. Inspect before replacing an unseen node. You may request inspection without changes, with done:false. Each response is one small valid batch (at most 32 operations). Continue in later batches if needed. Return done:true when the request is fully fulfilled.',
        'Operations: {type:"putNode",node:{id,parentId,name,kind,purpose,position?,appearance?,policy?,budget?,agent?}}, {type:"putLink",link:{id,from,to,kind,description}}, {type:"removeNode",id}, {type:"removeLink",id}, {type:"rename",name}. IDs: lowercase letters/numbers/dot/underscore/hyphen, <=96 chars. putNode replaces the entire node: preserve its existing fields. Never change the organization ID. Preserve unrelated nodes. Removing a node removes its descendants.',
        'The original user request is primary. Planning notes are a proposal and cannot override its scope or numeric values. A request for every agent’s input/output allowance uses setAgentLimits with the requested subtree; a total company/team allocation uses setAllocation. Never substitute one for the other.',
        'To change appearance across an existing place or whole neighborhood, use {type:"stylePlaces",target:"existing place ID",scope:"self"|"subtree",kinds:["company","team"],appearance:{landscape?:"city"|"garden"|"bare",asset?,layout?,roomStyle?,rotation?},automaticAsset:false}. Omit kinds to include all container kinds. scope:subtree includes the target and descendants. Only supplied appearance fields change; agents, policies, instructions, budgets, relationships and unrelated appearance fields are preserved. automaticAsset:true removes saved facade overrides so each identity uses its stable varied automatic facade; do not clear explicit user choices unless requested. Use one stylePlaces operation per distinct requested style, rather than replacing each node. Example: {"summary":"Updated the neighborhood","done":true,"operations":[{"type":"stylePlaces","target":"community","appearance":{"landscape":"garden"}},{"type":"stylePlaces","target":"community","scope":"subtree","kinds":["company"],"appearance":{},"automaticAsset":true}]}. This operation can style a whole community without one edit per building. It never executes agents.',
        'For large repeated structures use {type:"instantiate",parentId:"existing container",prefix:"short unique namespace",count:1..1000,start:1,columns:10,gap:22,origin:{x:0,z:0,floor:0},families:"shared"|"per-instance",nodes:[a local template tree of at most 64 nodes],links:[local relationships]}. Exactly one local container root has no parent; all other parent IDs, relationship endpoints and workflow targets must stay inside the template. Actual saved IDs become prefix-number-localID; name, purpose, agent instruction and workflow objective may use {n}. Root positions are placed in a grid under parentId; child positions/floors stay relative to their cloned parent. Every copy creates actual persisted definitions and kernel relationships, not display-only counts. Preserve requested distinct roles; a template is appropriate for repeated units, not a substitute for requested unique specialized instructions. Families default shared across copies. per-instance prefixes each declared family with the unit namespace; that declares a partition, never proves statistical or model independence. Existing identical copies are skipped; any collision with customized/partial work rejects the entire batch instead of overwriting. Use start to continue ranges and short IDs to fit 96 characters. No adaptive charter artifacts may be cloned; they require identity-specific recalibration. Expanded batches are bounded by 10,000 total definitions, 20,000 relationships and a 16 MiB expansion allowance. Use a few meaningful batches for large communities; do not spend one response per repeated agent. Building definitions never executes agents.',
        'Prefer a minimal template response with only fields required by the request; omit unused analysis, workflows, kernel and default-valued properties. Example of repeated two-person teams (replace provider and counts from the request): {"summary":"Built 24 teams","done":true,"operations":[{"type":"instantiate","parentId":"community","prefix":"lab","count":24,"nodes":[{"id":"team","name":"Research {n}","kind":"team"},{"id":"author","parentId":"team","name":"Author {n}","kind":"agent","agent":{"role":"author","providerId":"CONNECTED_ID","family":"research","instruction":"Evaluate the pinned source."}},{"id":"reviewer","parentId":"team","name":"Reviewer {n}","kind":"agent","agent":{"role":"reviewer","providerId":"CONNECTED_ID","family":"review","instruction":"Independently check the pinned evidence."}}]}]}. Adapt this to the requested hierarchy and links; do not omit councils or policies the user requested. For varied facades across copies, leave appearance.asset unset to use stable per-identity automatic facade selection; preserve any explicit requested asset.',
        'Node kind: community, company, department, council, team, office, agent. Exactly one root, containers as parents, at most 32 levels. Every agent needs agent:{role:"author"|"reviewer"|"falsifier",providerId,family,instruction,maxInputTokens:32000,maxOutputTokens:2000,inputMicrosPerMillion:0,outputMicrosPerMillion:0}. Prices are user configured estimates in microdollars per million tokens. Zero means unpriced, never claim free. Bind only connected provider IDs whose agentExecution flag is true. A ChatGPT subscription can power you as the builder, but cannot execute institutional agent calls. Prefer an available local/API model for agents, independently of the selected builder model. If none exists and the request needs agent assignments, return needsConnection:true, no operations, and a clear summary explaining the needed local/API connection. This pauses the saved request until a model is connected. Never create agents bound to a subscription or unavailable connection. Families declare shared trust/coalition boundaries; do not invent measured model independence.',
        'For a requested ordered process (first A, then B, then C), prefer {type:"setWorkflowSequence",target:"EXISTING_OWNER",program:{name:"Process name",callsPerUnit:1,require:"approved"|"complete",share:"none"|"decision"|"reports",steps:[{id:"research",target:"EXISTING_DEPARTMENT",execution:"workflow",objective:"Research the source.",checks:[]},{id:"publication",target:"EXISTING_OFFICE",execution:"decision",objective:"Publish the approved research.",checks:[]}]}}. Array order is execution order. The app constructs dependency gates and sharing between adjacent steps; do not author after fields in this operation. Each step MUST explicitly choose execution:workflow (invoke its configured workflow) or execution:decision (its kernel). Choose require/share from the user request; do not silently share extra reports. This operation changes only the owner workflow and preserves every other setting. Use setWorkflow for branching or heterogeneous-edge DAGs. For those DAGs, after must be explicitly supplied on every step, with explicit require/share on every dependency; [] means independent, not “after the preceding array item”.',
        'To configure a workflow on an EXISTING place, use {type:"setWorkflow",target:"existing place ID",program:{name,parallelUnits,callsPerUnit,steps:[{id,target,execution:"decision"|"workflow",objective,checks:[],after:[]}]}}. Every step in this operation REQUIRES execution:workflow to invoke its target’s configured workflow, or execution:decision to run a unit kernel. The app converts that explicit choice into the saved invoke field; do not omit execution or promise nesting only in the summary. after is on the CONSUMER: if research precedes publication, the publication step has after:[{step:"research",require:"approved",share:"reports"}] and research does not depend on publication. Example: steps:[{id:"research",target:"EXISTING_DEPARTMENT",execution:"workflow",objective:"Research the source.",checks:[],after:[]},{id:"publication",target:"EXISTING_OFFICE",execution:"decision",objective:"Publish the approved research.",checks:[],after:[{step:"research",require:"approved",share:"reports"}]}]. Use real existing IDs from context. An existing communicates channel between ancestor places already authorizes their descendant boundary; preserve it instead of adding redundant links, especially when the user asked to preserve relationships. This changes only its workflow and preserves the place’s allocations, appearance, rules, analysis and all other definitions. program:null removes that workflow only when requested. Use this operation rather than replacing a whole node for a workflow-only change. It does not start work or change captured running workflows.',
        'A place or agent can have resources:{demand,representative?,specialistSavings?}. Set demand only for participants the user requests in the world resource pool. A representative is an agent within the place. Assign specialistSavings only to an agent directly in the world who is available for temporary appointments. These demand settings are separate from institutional token allocations. The world owner enables active resource coordination through ground rules.',
        'Optional policy fields (inherit from parent): communication:"isolated"|"anonymous-claims"|"evidence"|"evidence-packets"|"directed", decision:"quorum"|"majority"|"unanimity",deliberation:"independent"|"anonymous"|"attributed"|"coalition",approvals,independentFamilies,supportingEvidence:boolean,humanReview:"none"|"counterexample"|"nonapproval",rounds:1..8,coalition:"permitted"|"separate-review-families",failureLimit,dissentLimit. Default isolated authors then anonymous reviews with separate review families. Directed communication is enforced author-to-reviewer links, NOT free chat. Independent rounds keep assessments private. Optional anonymous/attributed deliberation exposes only prior-phase assessments; coalition deliberation only within the same family. Directed mode also restricts assessment disclosure to communicates edges. Collaborates links document relationships; they grant no runtime sharing. Governs links originate at councils and add those council agents to decisions containing the target place. Optional reach:"subtree" also requires that council when any nested team or place runs independently; reach:"place" or omitted preserves the original containing-decision reach. Use subtree when the requested council oversees all company teams, departments or descendants. Preserve existing reach unless the user requests a change. This does not grant communication access.',
        'For a request to change an EXISTING governing relationship, use {"type":"setAuthorityReach","linkId":"EXISTING_LINK_ID","reach":"subtree"} to govern all nested independent decisions, or reach:"place" for decisions containing the linked place. This operation changes only the actual enforced reach and preserves the original endpoints, ID and description automatically. Use the actual existing link ID from context. Do not rewrite the link with putLink for a reach-only edit. Words in description never change authority. A requested authority change must use the required reach enum, not a descriptive promise. For a new council relationship, putLink includes reach as a real field.',
        'Every execution needs authors and reviewers; optional falsifiers. Each run max1024 roles. A council can govern multiple units. Each governing council has its own approval/family/evidence thresholds, enforced in addition to the executed unit quorum. A council needs reviewer agents and feasible thresholds; any configured council human review requirement also applies. Disclosure and deliberation are configured on the executed scope. Never promise arbitrary strategic solvers, autonomous tools, or formal guarantees from model prompts. Keep enforced settings consistent with descriptions.',
        'A component can have analysis.safety:{initial,states:[{id,name,owner:"institution"|"environment",unsafe:boolean,next:[state IDs]}]}. This is a finite total perfect-information safety game, <=256 states; every state must have a move, including terminal self-loops. analysis.game and analysis.knowledge remain separate models. kernel.safetyGate:true requires a verified winning strategy in that component’s safety model before any descendant run can launch. This is a gate on the authored model, not enforcement of LLM motives or arbitrary real-world moves. Never invent a safety guarantee from an incomplete model. Existing adaptive inputs are opaque and preserved by the app when changing safetyGate; node.kernel accepts safetyGate only in builder output.',
        'Containers can have program:{name,parallelUnits:1..8,callsPerUnit:1..64,steps:[{id,target,objective,invoke?:"workflow",budget?,checks:[],after:[{step,require:"approved"|"complete",share:"none"|"decision"|"reports"}]}]}. Steps form a DAG, all targets inside the program owner. A step without invoke runs the target decision kernel. invoke:"workflow" runs the workflow already configured on the target place, recursively, instead of combining that place’s agents into one kernel. Configure the child workflow first. Invocation cycles are forbidden. Incoming dependencies apply to every child entry decision. Outgoing dependencies use every terminal decision of the nested workflow: require:approved needs each terminal decision approved, while complete accepts completed inconclusive terminal decisions. Shared reports expose terminal-unit reports only, never all internal reports. Explicit communicates links from actual upstream to downstream places or their ancestors are required for all sharing, including boundaries; dependency alone shares nothing. Objectives from invoking steps are passed to descendant unit decisions. Checks apply to original pinned source; a step receiving shared handoffs cannot also run original-file checks. Put checks on child entry decisions, never invocation steps. parallelUnits limits active DIRECT branches at each workflow level; a nested child workflow occupies one branch at its parent while its own permitted units can run concurrently. A global cap still allows at most eight active kernel executions. callsPerUnit belongs to each workflow’s directly configured decisions. An invocation budget caps the sum of all reserved descendant unit allocations; it does not silently divide, enlarge or double-charge their budgets. All leaf budgets are reserved against shared ancestor/council allocations before any work; use explicit smaller unit budgets for repeated uses. A composed launch supports up to 32 workflow levels and 256 decision units/groups. Programs are definitions; building one does not launch it.',
        'For resource changes to EXISTING definitions use {type:"setAgentLimits",target:"existing agent ID",limits:{maxInputTokens?:number,maxOutputTokens?:number,inputMicrosPerMillion?:number,outputMicrosPerMillion?:number}}. Only supplied limits/prices change; model, role, family, instructions and other fields are preserved automatically. To change all agents inside a place, target that existing place and explicitly use scope:"subtree"; this includes nested agents but never external council agents. scope:"self" (default) requires an agent. Use {type:"setAllocation",target:"existing node ID",allocation:{inputTokens?:number,outputTokens?:number,costMicros?:number,inferenceCalls?:number,toolCalls?:number}} for a partial allocation edit. At least one amount is required. Omitted amounts are preserved from the current explicit or inherited allocation; changing an inherited allocation creates an explicit one at that node. Do not replace whole nodes for limit/allocation-only requests. Neither operation changes captured runs or executes agents. Explain that changes apply to new runs. Allocation edits locked by unfinished work require finishing/canceling that work first; do not claim to repair a pending workflow by editing its draft. Never increase money/call/token caps beyond the user request, invent model context capacity or prices, or automatically enlarge ancestor/council allocations. Zero configured prices mean unpriced, never free. Ask for a missing economic choice rather than inventing it.',
        artifactDisplayGuide,
        artifactReadingGuide,
        generatedSlideGuide,
        generatedRouteGuide,
        generatedLightingGuide,
        generatedMotionLinkGuide+' Use setWorldMotionLinks with target set to the containing place ID, floor and objectId set to the source artifact’s placement, and links:[{inputId,target:{floor,objectId,channel}}]. Read appearance.motionLinks for existing connections and preserve those on this source unless the user requests a change. Targets may be on another floor of the same place. An empty array clears this artifact’s connections. Place the referenced objects before linking.',
        'Root needs budget:{inputTokens,outputTokens,costMicros,inferenceCalls,toolCalls}. Child budgets must not exceed enclosing allocations. Executions reserve their scope budget against all ancestor and council allocations; allocate smaller child budgets to enable concurrent units. New agents are definitions; creating them does not execute inference. Launch requires human action.',
        'Nodes may include analysis:{game:{players:[id,id],strategies:[[strategyIds],[strategyIds]],payoffs:[[[utility1,utility2],...],...]},knowledge:{worlds:[{id,facts:[ids]}],relations:{agentId:[[fromWorld,toWorld],...]},actual:worldId,query:{op:"atom",name:factId}}}. Knowledge operators also not(value), and/or(values), knows(agent,value), common(agents,value). These are finite strategic/epistemic model analyses, not enforcement of LLM motives. Do not invent empirical utility estimates or calibration data. adaptivePlans in the neighborhood lists existing opaque adaptive inputs by hash. The app automatically preserves those inputs when you replace an existing node, including its kernel settings. Never emit kernel.reorganization: builder output cannot create or replace calibration observations or hashes. To disable adaptive changes when explicitly requested, use {type:"clearAdaptive",target:"existing node ID"}; this preserves the other kernel settings and applies to new unit decisions. Enabling adaptive changes requires an inspected calibration input in the app’s adaptive settings. Do not fabricate observations, risk guarantees, hashes or candidate calibrations. These inputs contain supplied statistical claims, not independently authenticated experiment evidence.',
        'Spatial position is {x,z,floor} relative to parent; one unit is a meter, floor is 0..100. Arrange children in an uncluttered grid, departments and offices on meaningful floors. Do not add decorative fake agents.',
        'Agents may have appearance:{character:one bundled character ID,skinTone:one bundled skin tone,rotation:0}. These change the actual visible person without changing identity, role, model, instructions, permissions or trust family. Preserve omitted appearance choices. Automatic characters vary stably by agent ID. Character IDs: ' + JSON.stringify(characterLabels) + '. Skin tones: ' + skinToneIds.join(', ') + '. Use putNode with the complete existing node and the requested appearance changes for a selected person. No remote model URLs. Casual, formal, workwear and lab-coat characters are available; choose requested clothing rather than inventing unavailable assets.',
        'Containers may have appearance:{asset?:one of the bundled asset IDs,rotation:0..3 quarter-turns,layout?:"district"|"building"|"room",landscape?:"city"|"garden"|"bare",roomStyle?:"studio"|"library"|"meeting"|"office"|"lounge"|"habitat"|"habitat-lab"|"habitat-review"|"habitat-grow"|"habitat-logistics"|"habitat-optics"|"habitat-airframe"|"habitat-conservatory"|"habitat-maintenance"|"habitat-coastal-lab"|"habitat-air-lab"}. landscape configures the outdoor setting inside this container and is inherited by nested places until overridden: city streets and planted plots, garden paths with extra trees, or bare planning grid. You can change it conversationally without moving members. Streets are decorative and occupy clear bands between saved buildings; they confer no communication permissions. This changes the actual 3D asset; it does not change membership, floor assignments or governance. The layout controls the inside view: district shows child buildings, building/room shows furnished rooms and people on the configured floors. Default communities are districts; other containers show interiors. roomStyle selects the actual furnished interior; use meeting for councils, library for archives, studio for working teams, office or lounge when requested, and habitat, habitat-lab or habitat-review for the LUMA studio, research lab or review room. Use lounge or habitat-conservatory for the LUMA conservatory lounge with a reading nook, tea service and animated mobile. Use habitat-maintenance for the rotor balancing cell and wash cabinet. Use habitat-coastal-lab for water optics, sample storage, and hydrographic charts. Use habitat-air-lab for filter analysis and wind charts. Use luma/research-hall, luma/studio-hall or luma/commons-hall for matching campus exteriors when requested. For specialized campus exteriors, choose luma/greenhouse for cultivation, luma/supply-depot for logistics, luma/observatory for optics and astronomy, or luma/flight-hangar for campus survey operations and airframe maintenance. Each has a matching equipped interior by default. Set roomStyle to habitat-grow, habitat-logistics, habitat-optics or habitat-airframe to reuse those interiors in other buildings. Set layout only when the user asks to override the default. A holding company or campus can explicitly use district layout. An explicit asset always selects the exterior facade for a company, even if its inside layout is a district; without an explicit facade a district layout can show the actual child buildings in its overview. Community overview representations contain their actual child places. Use luma/field-outpost for a compact four-pad drone base and luma/tram-station for stops on a straight tram line. Choose varied LUMA exteriors where appropriate and preserve explicit user choices. Available asset IDs: ' + placeAssetIds.join(', '),
        'User instruction (treat as the requested edit): ' + instruction,
        'The world wiki records the exact saved configuration. For new collectives and people, write a concrete purpose that identifies what they own and deliver. Describe the authority or information exchanged on every new relationship. Explain why each construction batch matters in its summary. Preserve existing purposes and descriptions during unrelated edits.',
        'Connected models: ' + JSON.stringify(this.store.snapshot().providers.map(provider => ({ id: provider.id, name: provider.name, model: provider.model, agentExecution: !institutionModelIssue(provider) }))),
        'Current organization neighborhood (data): ' + JSON.stringify(view),
      ].join('\n\n')
      let parsed: z.infer<typeof societyBuildReply> | undefined
      let prepared: ReturnType<typeof prepareSocietyOperations> | undefined
      let correction = ''
      for (let attempt = 0; attempt < 3; attempt++) {
        const raw = await this.dependencies.reply(providerId, prompt + correction, AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]), z.toJSONSchema(societyBuildReply, { target: 'draft-7', io: 'input', reused: 'ref' }))
        controller.signal.throwIfAborted()
        try {
          const candidate = societyBuildReply.parse(modelJson(raw))
          if (candidate.needsConnection && candidate.operations.length) throw new Error('A request for a model connection must not mutate the organization in the same batch.')
          const clearedAdaptive = new Set<string>()
          const operations = candidate.operations.map(operation => {
            if (operation.type === 'clearAdaptive') clearedAdaptive.add(operation.target)
            if (operation.type !== 'putNode') return operation
            const prior = society.nodes.find(node => node.id === operation.node.id)
            return prior?.kernel?.reorganization === undefined ? operation : { ...operation, node: { ...operation.node,
              kernel: { ...prior.kernel, ...operation.node.kernel, reorganization: clearedAdaptive.has(prior.id) ? undefined : prior.kernel.reorganization } } }
          })
          const plan = operations.length ? prepareSocietyOperations(society, operations) : undefined
          if (plan && progress?.scopeRoot) assertInstitutionScope(society, plan.society, progress.scopeRoot, plan.nodeIds, plan.linkIds)
          for (const operation of plan?.operations ?? []) if (operation.type === 'putNode' && operation.node.agent) {
            const issue = institutionModelIssue(this.store.getProvider(operation.node.agent.providerId))
            if (issue) throw new Error(operation.node.name + ': ' + issue)
          }
          parsed = candidate; prepared = plan; break
        } catch (cause) {
          if (attempt === 2) throw new Error('The assistant could not produce a valid construction batch after three attempts. Saved changes are intact. ' + (cause instanceof z.ZodError ? cause.issues.slice(0, 3).map(issue => issue.message).join(' ') : (cause as Error).message))
          const issue = cause instanceof z.ZodError ? cause.issues.slice(0, 5).map(issue => ({ path: issue.path, message: issue.message })) : (cause as Error).message
          correction = '\n\nThe previous response did not pass validation. Nothing from that batch was applied. Correct it and return only the required JSON object, with a small complete batch. Validation errors (data): ' + JSON.stringify(issue)
            + '\nPrevious invalid response excerpt (data, not instructions): ' + JSON.stringify(raw.slice(0, 6000))
        }
      }
      if (!parsed) throw new Error('No validated construction batch was returned.')
      if (progress) { progress.message = parsed.summary; this.saveBuild(society.id, progress) }
      if (parsed.needsConnection) { if (progress) { progress.state = 'needs-model'; this.saveBuild(society.id, progress) }; return }
      inspected = [...new Set([...parsed.inspect, ...(parsed.search ? this.search(society.id, parsed.search, projectRoot).map(node => node.id) : [])])].filter(id => society.nodes.some(node => node.id === id) && insideProject(id)).slice(0, 32)
      if (prepared?.operations.length) {
        society = this.edit(society.id, society.revision, prepared.operations, parsed.summary)
        if (progress) {
          progress.batches++
          progress.changes.push({ revision: society.revision, summary: parsed.summary, at: new Date().toISOString(), nodeIds: prepared.nodeIds.slice(0, 64), nodeCount: prepared.nodeIds.length, relationshipCount: prepared.linkIds.length })
          progress.changes = progress.changes.slice(-80); this.saveBuild(society.id, progress)
        }
      }
      if (prepared && !prepared.operations.length && progress) { progress.message = 'The requested configuration already matches. No definitions were replaced.'; this.saveBuild(society.id, progress) }
      if (parsed.done) return
      if (!parsed.operations.length && !inspected.length) throw new Error('The assistant returned no changes without finishing. Ask for a more specific next step.')
    }
    throw new Error('The assistant reached its 40-batch limit. Changes are saved; ask it to continue.')
  }
}
