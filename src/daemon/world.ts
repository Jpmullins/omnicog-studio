import { generatedDistrictObjects } from "@omnicog/worlds/shared/generated-design"
import type { GeneratedScene } from "@omnicog/worlds/shared/generated-scene"
import { hashJson } from "@omnicog/core/kernel/canonical"
import { ancestry, descendants, effectivePolicy, initialSociety, societySchema } from '../shared/society.js'
import type { Society } from '../shared/society.js'
import { verifiedDeliverable } from "@omnicog/core/shared/deliverable"
import { worldCommand, worldProject } from '../shared/world.js'
import { instantiateWorldScene } from '../shared/world-scene-file.js'
import { createAlderCanopy, createAlderRun, createArcadeDistrict, createEstuary, createForum, createLanternCourt, createLivingCampus, createMarketQuarter, createMeridianDeck, createOrchard, createPebbleCourt, createRainGarden, createSaltglassReach, createSurveyCampus, createSurveyRange, createSkyGarden, createTideFerry, createTrailhead, createTransitGarden, createWaterfront, createWindwardStation } from '../shared/survey-campus.js'
import type { WorldCommand, WorldProject, WorldResult, WorldRunScope, WorldSnapshot, WorldWikiPage, WikiEntity } from '../shared/world.js'
import type { Societies } from './society.js'
import type { Store } from './store.js'

type SceneReceipt = { worldId:string; name:string; objects:number; animated:number; artifacts:number }
function sceneReceipt(worldId:string,name:string,scene:GeneratedScene):SceneReceipt {
  return { worldId,name,objects:scene.objects.length,animated:scene.objects.filter(item=>item.design.joints?.length).length,
    artifacts:scene.objects.filter(item=>item.artifact).length }
}

/** Persistent world ownership around the existing institutional compiler/runtime.
 * This registry does not confer arbitrary agent tool or publication authority.
 */
export class Worlds {
  private wikiSource?: { hash: string; snapshot: { version: 1; graph: Society; projects: WorldProject[] } }
  validateEvolutionGraph?: (graph: Society) => void
  private readonly running = new Map<string, { hash: string; task: Promise<WorldResult> }>()
  constructor(private readonly store: Store, private readonly societies: Societies) {
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS world_projects (id TEXT PRIMARY KEY, world_id TEXT NOT NULL, root_id TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(world_id,root_id)) STRICT;
      CREATE TABLE IF NOT EXISTS world_runs (run_id TEXT PRIMARY KEY, world_id TEXT NOT NULL, project_id TEXT) STRICT;
      CREATE TABLE IF NOT EXISTS world_commands (id TEXT PRIMARY KEY, request_hash TEXT NOT NULL, data TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS world_events (world_id TEXT NOT NULL, sequence INTEGER NOT NULL, hash TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(world_id,sequence)) STRICT;
      CREATE TABLE IF NOT EXISTS world_wiki_jobs (target_hash TEXT PRIMARY KEY, world_id TEXT NOT NULL, revision INTEGER NOT NULL, snapshot TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','current')), UNIQUE(world_id,revision)) STRICT;
    `)
    if (!store.db.prepare('PRAGMA table_info(world_runs)').all().some(column => column.name === 'project_id')) {
      store.db.exec('ALTER TABLE world_runs ADD COLUMN project_id TEXT')
    }
    if (societies.onCommit) throw new Error('A world transaction owner is already installed.')
    // Adopt existing graphs without rewriting them or guessing project membership.
    store.db.exec('BEGIN IMMEDIATE')
    try {
      for (const row of store.db.prepare('SELECT data FROM societies').all()) {
        const graph = JSON.parse(String(row.data)) as Society
        if (!this.head(graph.id)) this.capture(graph, 'Existing world adopted without inferred projects.')
      }
      store.db.exec('COMMIT')
    } catch (cause) { store.db.exec('ROLLBACK');throw cause }
    societies.onCommit = (graph, summary) => this.capture(graph, summary)
  }

  projects(worldId: string): WorldProject[] {
    return this.store.db.prepare('SELECT data FROM world_projects WHERE world_id = ? ORDER BY rowid').all(worldId)
      .map(row => worldProject.parse(JSON.parse(String(row.data))))
  }

  project(id: string): WorldProject | undefined {
    const row = this.store.db.prepare('SELECT data FROM world_projects WHERE id = ?').get(id)
    return row && worldProject.parse(JSON.parse(String(row.data)))
  }

  async createAssistantProject(input: { id: string; title: string; worldId?: string }): Promise<WorldProject> {
    const existing = this.project(input.id)
    if (existing) {
      if (existing.title !== input.title || input.worldId && existing.worldId !== input.worldId) throw new Error('This project request already belongs to another space.')
      return existing
    }
    let worldId = input.worldId
    if (!worldId) {
      const hex = hashJson({ kind: 'assistant-project-world', id: input.id })
      const requestId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
      worldId = (await this.command({ type: 'createWorld', requestId, name: input.title + ' world' })).snapshot!.worldId
    }
    const graph = this.societies.read(worldId)
    return (await this.command({ type: 'createProject', requestId: input.id, worldId, revision: graph.revision, title: input.title, kind: 'team', access: 'isolated' })).project!
  }

  private head(worldId: string) {
    const row = this.store.db.prepare('SELECT hash, sequence FROM world_events WHERE world_id = ? ORDER BY sequence DESC LIMIT 1').get(worldId)
    return row && { hash: String(row.hash), sequence: Number(row.sequence) }
  }

  /** Append inside the transaction which commits the action's state. */
  journalActivity(worldId: string, activity: object) {
    const previous = this.head(worldId)
    if (!previous) throw new Error('This work does not belong to a saved world.')
    const sequence = previous.sequence + 1
    const event = { version: 1, worldId, sequence, previous: previous.hash,
      revision: this.societies.read(worldId).revision, type: 'runtime.activity',
      source: 'application', activity }
    const hash = hashJson(event)
    this.store.db.prepare('INSERT INTO world_events VALUES (?, ?, ?, ?)')
      .run(worldId, sequence, hash, JSON.stringify({ ...event, hash }))
    return { sequence, hash }
  }

  private capture(graph: Society, summary: string) {
    this.validateEvolutionGraph?.(graph)
    const projects = this.projects(graph.id)
    for (const project of projects) {
      const root = graph.nodes.find(node => node.id === project.rootId)
      if (!root || root.agent) throw new Error('A project root cannot be removed or replaced by an agent. Move or archive the project explicitly.')
      if (projects.some(other => other.id !== project.id && ancestry(graph, root.id).some(node => node.id === other.rootId))) {
        throw new Error('Project roots cannot overlap. Move a team within a project or use an explicit project transfer.')
      }
    }
    const snapshot = { version: 1, graph, projects }
    const targetHash = hashJson(snapshot)
    const previous = this.head(graph.id)
    const event = { version: 1, worldId: graph.id, sequence: (previous?.sequence ?? 0) + 1,
      previous: previous?.hash ?? null, revision: graph.revision, type: 'structure.changed',
      source: 'application', summary, snapshotHash: targetHash }
    const hash = hashJson(event)
    this.store.db.prepare('INSERT INTO world_events VALUES (?, ?, ?, ?)').run(graph.id, event.sequence, hash, JSON.stringify({ ...event, hash }))
    this.store.db.prepare('INSERT INTO world_wiki_jobs VALUES (?, ?, ?, ?, ?)').run(targetHash, graph.id, graph.revision, JSON.stringify(snapshot), 'pending')
  }

  read(worldId: string): WorldSnapshot {
    const graph = this.societies.read(worldId), head = this.head(worldId)
    const wiki = this.store.db.prepare('SELECT target_hash, state FROM world_wiki_jobs WHERE world_id = ? AND revision = ?').get(worldId, graph.revision)
    if (!head || !wiki) throw new Error('The world snapshot is unavailable. Reopen the world to reconcile its history.')
    return { worldId, revision: graph.revision, projects: this.projects(worldId), head: head.hash, sequence: head.sequence,
      wiki: { state: String(wiki.state) as 'pending' | 'current', targetHash: String(wiki.target_hash), revision: graph.revision } }
  }

  private readWiki(command: Extract<WorldCommand, { type: 'wiki' }>): WorldWikiPage {
    const { worldId, nodeId, targetHash, query = '', offset = 0 } = command
    const db = this.store.db
    const revisions = db.prepare(`SELECT wiki.revision, wiki.target_hash AS targetHash, json_extract(event.data, '$.summary') AS summary
      FROM world_wiki_jobs wiki LEFT JOIN world_events event ON event.world_id = wiki.world_id
        AND json_extract(event.data, '$.snapshotHash') = wiki.target_hash
      WHERE wiki.world_id = ? ORDER BY wiki.revision DESC LIMIT 30`).all(worldId) as WorldWikiPage['revisions']
    const latest = revisions[0]
    if (!latest) throw new Error('This world has no saved documentation snapshots.')
    const hash = targetHash ?? latest.targetHash
    if (this.wikiSource?.hash !== hash) {
      const row = db.prepare('SELECT snapshot FROM world_wiki_jobs WHERE world_id = ? AND target_hash = ?').get(worldId, hash)
      if (!row) throw new Error('This wiki revision does not belong to the world.')
      const snapshot = JSON.parse(String(row.snapshot)) as NonNullable<Worlds['wikiSource']>['snapshot']
      if (snapshot.graph.id !== worldId || hashJson(snapshot) !== hash) throw new Error('The wiki snapshot failed its integrity check.')
      this.wikiSource = { hash, snapshot }
    }
    const { graph, projects } = this.wikiSource.snapshot
    if (graph.id !== worldId) throw new Error('This wiki revision does not belong to the world.')
    const byId = new Map(graph.nodes.map(node => [node.id, node]))
    const node = nodeId ? byId.get(nodeId) : graph.nodes.find(item => !item.parentId)
    if (!node) throw new Error('That entity is not present in this revision.')
    const ref = ({ id, name, kind, purpose, agent }: Society['nodes'][number]): WikiEntity => ({ id, name, kind, purpose, ...(agent && { role: agent.role }) })
    const path = ancestry(graph, node.id)
    const budgetOwner = path.findLast(item => item.budget)!
    const members = descendants(graph, node.id)
    const targets = new Set([node.id, ...members.map(item => item.id)])
    const agents = members.filter(item => item.agent).length
    const project = projects.find(item => path.some(ancestor => ancestor.id === item.rootId))
    const matches = query ? graph.nodes.filter(item => [item.name, item.kind, item.purpose, item.id, item.agent?.role ?? ''].some(value => value.toLocaleLowerCase().includes(query.toLocaleLowerCase()))) :
      graph.nodes.filter(item => item.parentId === node.id)
    const ancestors = new Set(path.map(item => item.id))
    const relationships = graph.links.filter(link => link.from === node.id || link.to === node.id ||
      (link.kind === 'governs' && link.reach === 'subtree' && ancestors.has(link.to)))
      .map(link => ({ ...link, from: ref(byId.get(link.from)!), to: ref(byId.get(link.to)!) }))
    const row = db.prepare(`SELECT run_id FROM world_runs WHERE world_id = ?
      AND (? IS NULL OR project_id = ?) ORDER BY rowid DESC LIMIT 20`)
    const runs = hash === latest.targetHash && (!node.parentId || project?.rootId === node.id) ? row.all(worldId, project?.id ?? null, project?.id ?? null).flatMap(record => {
      const run = this.store.getRun(String(record.run_id))
      return run ? [{ id: run.id, title: run.definition.name, status: run.status, verified: !!verifiedDeliverable(run) }] : []
    }) : []
    const page: WorldWikiPage = { worldId, worldName: graph.name, revision: graph.revision,
      targetHash: hash, latest: hash === latest.targetHash, revisions, node, path: path.map(ref), project,
      memberCounts: { agents, places: members.length - agents },
      index: { entities: matches.slice(offset, offset + 40).map(ref), count: matches.length, offset, query },
      relationships, policy: effectivePolicy(graph, node.id),
      policySources: path.flatMap(item => item.policy && Object.keys(item.policy).length ? [{ node: ref(item), settings: item.policy }] : []),
      budget: { source: ref(budgetOwner), limits: budgetOwner.budget! },
      executions: this.societies.wikiExecutions(worldId, targets, graph.revision), runs }
    db.prepare("UPDATE world_wiki_jobs SET state = 'current' WHERE world_id = ? AND target_hash = ? AND state = 'pending'").run(worldId, hash)
    return page
  }

  /** Resolve project scope before normal kernel admission. Governing councils are
   * still compiled by Societies; view focus never grants another project's target.
   */
  resolveTarget(projectId: string, target?: string) {
    const row = this.store.db.prepare('SELECT data FROM world_projects WHERE id = ?').get(projectId)
    if (!row) throw new Error('Choose an existing world project.')
    const project = worldProject.parse(JSON.parse(String(row.data))), graph = this.societies.read(project.worldId)
    const selected = target ?? project.rootId
    if (!ancestry(graph, selected).some(node => node.id === project.rootId)) throw new Error('This target is outside the project. Request explicit world access before crossing project boundaries.')
    return { project, graph, target: selected }
  }

  assertProjectAction(projectId: string, worldId: string, action: import('../shared/assistant.js').AssistantAction) {
    const { project } = this.resolveTarget(projectId)
    if (project.worldId !== worldId) throw new Error('This project belongs to another world.')
    if (['editWorldRules', 'controlWorld', 'watchWorldSignal', 'openWorldView'].includes(action.type)) throw new Error('Change world-wide rules in a world conversation. This conversation belongs to a project.')
    if ('target' in action) this.resolveTarget(projectId, action.target)
    if (action.type === 'focusOrganization' || action.type === 'analyzeInstitution') this.resolveTarget(projectId, action.nodeId)
    if (action.type === 'controlOrganization') {
      if (this.societies.latestBuild(worldId)?.scopeRoot !== project.rootId) throw new Error('The active construction belongs to a different project or the whole world.')
    }
    const run = action.type === 'controlExecution' || action.type === 'rerunDecision' ? action.runId : undefined
    const program = action.type === 'controlWorkflow' || action.type === 'rerunWorkflow' ? action.programId : undefined
    if (run || program) {
      const row = run
        ? this.store.db.prepare('SELECT data FROM society_job_heads WHERE society_id = ? AND id = ?').get(worldId, run)
        : this.store.db.prepare('SELECT data FROM society_programs WHERE society_id = ? AND id = ?').get(worldId, program!)
      if (!row) throw new Error('This execution is not available in the project world.')
      this.resolveTarget(projectId, JSON.parse(String(row.data)).target)
    }
  }

  private result(snapshot?: WorldSnapshot, project?: WorldProject): WorldResult {
    return { worlds: this.store.db.prepare('SELECT id, data FROM societies ORDER BY rowid').all().map(row => {
      const graph = JSON.parse(String(row.data)) as Society
      return { id: graph.id, name: graph.name, revision: graph.revision }
    }), runLinks: this.store.db.prepare('SELECT run_id, world_id, project_id FROM world_runs').all()
      .map(row => ({ runId: String(row.run_id), worldId: String(row.world_id), ...(row.project_id && { projectId: String(row.project_id) }) })),
    ...(snapshot && { snapshot }), ...(project && { project }) }
  }

  validateRunScope(scope: WorldRunScope) {
    this.societies.read(scope.worldId)
    if (scope.projectId && this.project(scope.projectId)?.worldId !== scope.worldId) {
      throw new Error('The run must start in its project’s world.')
    }
  }

  async attachNewRun(runId: string, scope?: WorldRunScope) {
    const existing = this.store.db.prepare('SELECT world_id, project_id FROM world_runs WHERE run_id = ?').get(runId)
    if (existing) {
      if (scope && (existing.world_id !== scope.worldId || (existing.project_id ?? undefined) !== scope.projectId)) {
        throw new Error('This run already belongs to another scope.')
      }
      return String(existing.world_id)
    }
    const run = this.store.getRun(runId)
    if (!run || run.sample) throw new Error('A live saved run is required.')
    if (scope) this.validateRunScope(scope)
    const worldId = scope?.worldId ?? (await this.command({ type: 'createWorld', requestId: run.id, name: run.definition.name })).snapshot!.worldId
    const db = this.store.db
    db.exec('BEGIN IMMEDIATE')
    try {
      if (db.prepare('INSERT OR IGNORE INTO world_runs (run_id, world_id, project_id) VALUES (?, ?, ?)').run(runId, worldId, scope?.projectId ?? null).changes) {
        this.journalActivity(worldId, { type: 'run.attached', runId, title: run.definition.name, ...(scope?.projectId && { projectId: scope.projectId }) })
      } else {
        const attached = db.prepare('SELECT world_id, project_id FROM world_runs WHERE run_id = ?').get(runId)
        if (attached?.world_id !== worldId || (attached.project_id ?? undefined) !== scope?.projectId) {
          throw new Error('This run already belongs to another scope.')
        }
      }
      db.exec('COMMIT')
    } catch (cause) { db.exec('ROLLBACK'); throw cause }
    this.store.onChange?.()
    return worldId
  }

  async command(input: WorldCommand): Promise<WorldResult> {
    const command = worldCommand.parse(input)
    if (command.type === 'list') return this.result()
    if (command.type === 'read') return this.result(this.read(command.worldId))
    if (command.type === 'wiki') return { worlds: [], wiki: this.readWiki(command) }
    const hash = hashJson(command), existing = this.running.get(command.requestId)
    if (existing) {
      if (existing.hash !== hash) throw new Error('This world request ID already belongs to different work.')
      return existing.task
    }
    const task = this.perform(command)
    this.running.set(command.requestId, { hash, task })
    try { return await task }
    finally { if (this.running.get(command.requestId)?.task === task) this.running.delete(command.requestId) }
  }

  async createGeneratedScene(requestId:string,name:string,brief:string,plan:()=>Promise<GeneratedScene>,signal:AbortSignal):Promise<SceneReceipt> {
    signal.throwIfAborted()
    const row = this.store.db.prepare('SELECT data FROM world_commands WHERE id = ?').get(requestId)
    const saved = row && JSON.parse(String(row.data)) as {
      generated?:SceneReceipt; preparedScene?:{ name:string; designBrief?:string; scene:GeneratedScene }
    }
    if (saved?.generated) return saved.generated
    if (row && !saved?.preparedScene) throw new Error('This request already created a different world.')
    const prepared = saved?.preparedScene ?? { name,designBrief:brief,scene:await plan() }
    signal.throwIfAborted()
    const world = await this.command({ type:'createWorld',requestId,...prepared })
    return sceneReceipt(world.snapshot!.worldId,prepared.name,prepared.scene)
  }

  private async perform(command: Exclude<WorldCommand, { type: 'list' | 'read' | 'wiki' }>): Promise<WorldResult> {
    const requestHash = hashJson(command)
    const prior = this.store.db.prepare('SELECT request_hash, data FROM world_commands WHERE id = ?').get(command.requestId)
    if (prior) {
      if (prior.request_hash !== requestHash) throw new Error('This world request ID already belongs to different work.')
      const saved = JSON.parse(String(prior.data)) as { worldId: string; project?: WorldProject; executionId?: string; state?: string }
      if (saved.state !== 'pending') return { ...this.result(this.read(saved.worldId), saved.project), ...(saved.executionId && { executionId: saved.executionId }) }
    }
    if (command.type === 'launchDecision') {
      const { graph, project, target } = this.resolveTarget(command.projectId, command.target)
      this.store.db.prepare('INSERT OR IGNORE INTO world_commands VALUES (?, ?, ?)').run(command.requestId, requestHash,
        JSON.stringify({ worldId: graph.id, project, executionId: command.requestId, state: 'pending' }))
      await this.societies.command({ type: 'launch', id: graph.id, revision: command.revision, target, requestId: command.requestId,
        objective: command.objective, artifactText: command.artifactText, checks: command.checks, concurrency: 4 })
      this.store.db.prepare('UPDATE world_commands SET data = ? WHERE id = ?').run(
        JSON.stringify({ worldId: graph.id, project, executionId: command.requestId, state: 'complete' }), command.requestId)
      return { ...this.result(this.read(graph.id), project), executionId: command.requestId }
    }
    if (command.type === 'createWorld') {
      // The world ID is stable across a lost create acknowledgment. Its first
      // graph event and wiki target commit through the same transaction hook.
      const id = 'world-' + command.requestId
      const imported = command.blueprint && instantiateWorldScene(command.blueprint,command.name,id)
      const preparedScene = command.scene && { name:command.name,designBrief:command.designBrief,scene:command.scene }
      this.store.db.prepare('INSERT OR IGNORE INTO world_commands VALUES (?, ?, ?)').run(command.requestId, requestHash,
        JSON.stringify({ worldId:id,state:'pending',preparedScene }))
      const society = imported ?? (command.scene || command.template === 'generated-district' ? (() => {
        const world = initialSociety(command.name,id)
        const brief = command.designBrief ?? 'A celadon garden court'
        const scene = command.scene
        const site = { floor:0,items:[],generated:scene?.objects??generatedDistrictObjects(brief) }
        const motionLinks = scene?.motionLinks?.length ? scene.motionLinks : undefined
        const appearance = scene?.layout==='room' ? { layout:'room',roomStyle:scene.roomStyle,
          furnishings:[{floor:0,includePreset:scene.includePreset??false,items:[]}],roomSites:[site],roomMotionLinks:motionLinks,
        } : { layout:'district',landscape:scene?.landscape??'garden',weather:scene?.weather,lighting:scene?.lighting,sites:[site],motionLinks }
        const root = { ...world.nodes[0],purpose:brief,appearance }
        return societySchema.parse({ ...world,nodes:[root] })
      })() : command.template === 'living-campus' ? createLivingCampus(command.name, id)
        : command.template === 'survey-campus' ? createSurveyCampus(command.name, id)
        : command.template === 'survey-range' ? createSurveyRange(command.name, id)
        : command.template === 'arcade-district' ? createArcadeDistrict(command.name, id)
        : command.template === 'market-quarter' ? createMarketQuarter(command.name, id)
        : command.template === 'pebble-court' ? createPebbleCourt(command.name, id)
        : command.template === 'transit-garden' ? createTransitGarden(command.name, id)
        : command.template === 'sky-garden' ? createSkyGarden(command.name, id)
        : command.template === 'tide-ferry' ? createTideFerry(command.name, id)
        : command.template === 'waterfront' ? createWaterfront(command.name, id)
        : command.template === 'orchard' ? createOrchard(command.name, id)
        : command.template === 'forum' ? createForum(command.name, id)
        : command.template === 'estuary' ? createEstuary(command.name, id)
        : command.template === 'trailhead' ? createTrailhead(command.name, id)
        : command.template === 'rain-garden' ? createRainGarden(command.name, id)
        : command.template === 'lantern-court' ? createLanternCourt(command.name, id)
        : command.template === 'alder-run' ? createAlderRun(command.name, id)
        : command.template === 'alder-canopy' ? createAlderCanopy(command.name, id)
        : command.template === 'meridian-deck' ? createMeridianDeck(command.name, id)
        : command.template === 'saltglass-reach' ? createSaltglassReach(command.name, id)
        : command.template === 'windward-station' ? createWindwardStation(command.name, id) : initialSociety(command.name, id))
      await this.societies.command({ type: 'create', ifMissing: true, society })
      const graph = this.societies.read(id)
      if (graph.name !== command.name) throw new Error('This world request already names a different world.')
      const generated = command.scene && sceneReceipt(id,command.name,command.scene)
      this.store.db.prepare('UPDATE world_commands SET data = ? WHERE id = ?')
        .run(JSON.stringify({ worldId:id,state:'complete',generated }),command.requestId)
      return this.result(this.read(id))
    }
    const graph = this.societies.read(command.worldId)
    const project = worldProject.parse({ id: command.requestId, worldId: graph.id, rootId: 'project-' + command.requestId, title: command.title, access: command.access })
    const root = graph.nodes.find(node => !node.parentId)!
    this.societies.commitEdit(graph.id, command.revision, [{ type: 'putNode', node: {
      id: project.rootId, parentId: root.id, kind: command.kind, name: command.title, purpose: '',
    } }], 'Created project ' + command.title, () => {
      this.store.db.prepare('INSERT INTO world_projects VALUES (?, ?, ?, ?)').run(project.id, graph.id, project.rootId, JSON.stringify(project))
      this.store.db.prepare('INSERT INTO world_commands VALUES (?, ?, ?)').run(command.requestId, requestHash, JSON.stringify({ worldId: graph.id, project }))
    })
    return this.result(this.read(graph.id), project)
  }
}
