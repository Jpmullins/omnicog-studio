import { captureRepositoryEvidence } from './repository-evidence.js'
import { societyWorkArchitecture } from './society-work.js'
import { AssistantWorkQueue } from './assistant-work.js'
import { editSwarmAgent } from './assistant-swarm.js'
import { Societies } from './society.js'
import { checkInitialResources } from "@omnicog/core/runtime/org-readiness"
import { adaptiveImportBytes } from "@omnicog/core/shared/adaptive-charter"
import { societyCommand, initialSociety } from '../shared/society.js'
import { createServer } from 'node:http'
import type { IncomingMessage } from 'node:http'
import { chmodSync, existsSync, lstatSync, mkdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { commandSchema, providerCatalogKeySchema, providerRouteSchema, providerSchema, workflowLimits } from '../shared/protocol.js'
import { Engine } from './engine.js'
import { PersonalAssistant } from './assistant.js'
import { CollectiveAuthoring } from './collective-authoring.js'
import { CollectiveRuntime } from "@omnicog/core/sdk/collective"
import { assistantCommand } from '../shared/assistant.js'
import { worldCommand } from '../shared/world.js'
import { worldSceneFileByteLimit } from '../shared/world-scene-file.js'
import { Worlds } from './world.js'
import { planGeneratedScene } from './generate-scene.js'
import { WorldWork } from './world-work.js'
import { desktopGameVerifier } from './game-browser-ipc.js'
import { worldWorkCommand } from '../shared/world-work.js'
import { worldEvolutionCommand } from "../shared/world-evolution.js"
import { WorldEvolution } from './world-evolution.js'
import type { GameVerifier } from '../shared/world-work.js'
import { Store } from './store.js'
import { call, dataDirectory } from './transport.js'
import { checkProviderAccess, listProviderModels, providerUrl, validateKey } from "@omnicog/core/daemon/providers"
import { CodingRuntime } from './coding.js'
import { AgUiBridge } from './ag-ui.js'
import { agUiCommandSchema } from '../shared/ag-ui.js'
import { workerId, workerSchema } from "@omnicog/core/shared/workers"
import type { ResearchReader } from "@omnicog/core/shared/research"
import { desktopSwarmMcp } from './swarm-mcp-ipc.js'
import type { SwarmMcpReader } from '../shared/swarm-mcp.js'
import { desktopResearch } from './research-ipc.js'
import { observeRun } from "@omnicog/core/shared/observation"
import { assignmentProvider } from "@omnicog/core/shared/assignment-models"
import { mcpDraftRequest, mcpShareCommand } from "@omnicog/core/shared/mcp-swarm"
import type { SwarmViewData } from "@omnicog/core/shared/mcp-swarm"
import { McpShare } from './mcp-share.js'
import type { Workspace } from "@omnicog/core/shared/workspace"

async function read(request: IncomingMessage, maximum: number = workflowLimits.bytes): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > maximum) throw new Error('Request too large.')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString())
}

export async function serve(directory: string, research?: ResearchReader, mcp?: SwarmMcpReader, gameVerifier?: GameVerifier) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const socketPath = join(directory, 'omnicog.sock')
  if (existsSync(socketPath)) {
    if (!lstatSync(socketPath).isSocket()) throw new Error('The daemon socket path is occupied.')
    const running = await call('/health', undefined, socketPath).then(() => true, failure => {
      if (failure.code !== 'ECONNREFUSED' && failure.code !== 'ENOENT') throw failure
      return false
    })
    if (running) throw new Error('Omnicog is already running.')
    if (existsSync(socketPath)) unlinkSync(socketPath)
  }
  const store = new Store(join(directory, 'state.sqlite'))
  const coding = new CodingRuntime(directory)
  const engine = new Engine(store, coding, research, mcp)
  const societies = new Societies(store, { reply: (id, prompt, signal, schema) => engine.assistantReply(id, prompt, signal, schema), models: (spec, nodes) => engine.institutionModels(spec, nodes),
    preflight: (input, nodes) => checkInitialResources(input, engine.institutionModels(input.spec, nodes)) })
  const worlds = new Worlds(store, societies)
  const evolution = new WorldEvolution(store, worlds, societies,
    (provider, prompt, schema, signal) => engine.worldDecisionReply(provider, prompt, schema, signal))
  const worldWork = new WorldWork(store, worlds, societies, directory,
    (provider, prompt, schema, signal) => engine.worldWorkReply(provider, prompt, schema, signal), gameVerifier)
  const work = new AssistantWorkQueue(store, societyWorkArchitecture(societies))
  const runtimeToken = process.env.OMNICOG_RUNTIME_TOKEN
  const runtimeUrl = process.env.OMNICOG_RUNTIME_URL ?? 'http://127.0.0.1:7648'
  const collectives = runtimeToken && new CollectiveAuthoring(store, new CollectiveRuntime(runtimeUrl, runtimeToken),
    token => new CollectiveRuntime(runtimeUrl, token), runtimeToken,
    (id, prompt, signal, schema) => engine.assistantReply(id, prompt, signal, schema))
  const assistant = new PersonalAssistant(store, (providerId, prompt, signal, schema) => engine.assistantReply(providerId, prompt, signal, schema), {
    project: id => worlds.project(id),
    createProject: input => worlds.createAssistantProject(input),
    ...(gameVerifier && { startProjectWork: async ({ builder, ...input }: { id: string; providerId: string; world: string; requester: string; builder: string; brief: string }) => {
      const result = await worldWork.command({ type: 'start', studio: builder, ...input })
      if (!result.commission) throw new Error('The project work request did not start.')
      return { id: result.commission.id, worldId: result.commission.worldId, sequence: result.events?.at(-1)?.sequence ?? 0 }
    } }),
    projectAction: (projectId, worldId, action) => worlds.assertProjectAction(projectId, worldId, action),
    projectTarget: (projectId, worldId, target) => { const resolved = worlds.resolveTarget(projectId, target); if (resolved.graph.id !== worldId) throw new Error('This project belongs to another world.') },
    readRepository: captureRepositoryEvidence,
    amendSwarm: async action => (await engine.command(action)).message ?? 'Roster saved. The swarm remains paused.',
    editSwarmAgent: action => editSwarmAgent(store, engine, action),
    open: async ({ id, name, existing }) => { const graph = existing ? societies.read(id) : (await societies.command({ type: 'create', ifMissing: true, society: initialSociety(name, id) })).society!; return { id: graph.id, focusId: graph.nodes.find(node => !node.parentId)!.id } },
    generateWorld: ({ requestId,name,brief,request,providerId,signal })=>worlds.createGeneratedScene(
      requestId,name,brief.slice(0,360).trim(),
      ()=>planGeneratedScene(name,request,brief,(prompt,schema)=>engine.assistantReply(providerId,prompt,signal,schema),signal),signal,
    ),
    context: (id, focus, scopeRoot) => ({ ...societies.context(id, focus, scopeRoot),
      ...(!scopeRoot && { liveWorld: evolution.context(id) }) }),
    configureEntity: (id, revision, target, changes, scopeRoot) => societies.configureEntity(id, revision, target, changes, scopeRoot),
    evolve: input => evolution.command(input),
    analyze: (id, nodeId) => societies.analyze(id, nodeId),
    search: (id, query, scopeRoot) => societies.search(id, query, scopeRoot),
    launchProgram: async ({ id, target, artifactText, requestId }) => { await societies.command({ type: 'launchProgram', id, target, artifactText, requestId, revision: societies.read(id).revision }); return requestId },
    rerun: async (id, kind, previousId, requestId) => {
      await societies.command(kind === 'decision' ? { type: 'rerunDecision', id, runId: previousId, requestId, revision: societies.read(id).revision } : { type: 'rerunWorkflow', id, programId: previousId, requestId, revision: societies.read(id).revision })
      return requestId
    },
    controlProgram: async (id, programId, action) => { await societies.command({ type: 'controlProgram', id, programId, action }) },
    launch: async ({ id, target, objective, artifactText, requestId, csvTotal }) => {
      await societies.command({ type: 'launch', id, revision: societies.read(id).revision, target, objective, artifactText, requestId, checks: csvTotal ? [{ id: 'assistant-csv-total', kind: 'csv-integer-total', ...csvTotal }] : [], concurrency: 4 })
      return requestId
    },
    controlExecution: async (id, runId, action) => { await societies.command({ type: 'control', id, runId, action }) },
    control: async (id, action) => { const result = await societies.command({ type: action, id });return action === 'resumeBuild' && result.build ? { buildId: result.build.id } : undefined },
    execution: (id, kind, executionId) => societies.conversationExecution(id, kind, executionId),
    construction: (id, buildId) => societies.constructionReceipt(id, buildId),
    build: async ({ id, focusId, scopeRoot, providerId, instruction }) => {
      const society = societies.read(id)
      const result = await societies.command({ type: 'build', id, revision: society.revision, focusId, scopeRoot, providerId, instruction: instruction.slice(0, 12000) });return result.build ? { buildId: result.build.id } : undefined
    },
  }, work, collectives || undefined)
  const agUi = new AgUiBridge(engine, store)
  const mcpShare = new McpShare(store, socketPath)
  const server = createServer(async (request, response) => {
    const result = (status: number, body: unknown) => {
      if (response.destroyed) return
      response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      response.end(JSON.stringify(body))
    }
    try {
      if (request.method === 'GET' && request.url === '/health') return result(200, { ready: true })
      if (request.method === 'GET' && request.url === '/snapshot') {
        const snapshot = store.snapshot()
        const providers = snapshot.providers.map(provider => {
          const available = engine.providerAvailable(provider)
          return provider.kind === 'openai-plan' || !available ? { ...provider, available } : provider
        })
        return result(200, { ...snapshot, providers, workers: engine.workers.snapshot(), swarmPlanning: engine.planningSnapshot() })
      }
      if (request.method === 'POST' && request.url === '/mcp-observation') {
        const { id, workspaceId } = z.strictObject({ id: z.union([z.uuid(), z.literal('sample')]), workspaceId: z.uuid().optional() }).parse(await read(request))
        const run = store.getRun(id)
        if (!run) return result(404, { error: 'This swarm is no longer available.' })
        const models = new Map<string, string>()
        for (const key of new Set([run.providerId, ...run.definition.tasks.map(task => assignmentProvider(run, task))])) {
          const model = key && store.getProvider(key)?.model
          if (key && model) models.set(key, model)
        }
        const workspace = workspaceId ? store.getWorkspace(workspaceId) : undefined
        if (workspace) {
          const components = workspace.messages[1].updateComponents.components
          workspace.messages[1].updateComponents.components = components.map((component): Workspace['messages'][1]['updateComponents']['components'][number] => {
            if (component.component === 'McpApp') {
              return { id: component.id, component: 'Text', text: 'Open ' + (component.title ?? 'this MCP App') + ' in Omnicog.' }
            }
            if (component.component === 'AgentRoster') return { ...component, action: undefined }
            return component
          })
        }
        const data: SwarmViewData = { observation: observeRun(run, models), status: run.status, workspace }
        return result(200, data)
      }
      if (request.method === 'POST' && request.url === '/society-adaptive') {
        const command = societyCommand.parse(await read(request, adaptiveImportBytes + 2048))
        if (!['inspectAdaptive', 'configureAdaptive', 'disableAdaptive'].includes(command.type)) throw new Error('This endpoint accepts adaptive inspection and configuration only.')
        return result(200, await societies.command(command))
      }
      if (request.method === 'POST' && request.url === '/society') return result(200, await societies.command(societyCommand.parse(await read(request))))
      if (request.method === 'POST' && request.url === '/world') {
        const command = worldCommand.parse(await read(request,worldSceneFileByteLimit+workflowLimits.bytes))
        const response = await worlds.command(command)
        const wiki = response.wiki
        if (wiki?.latest && (!wiki.node.parentId || wiki.project?.rootId === wiki.node.id)) {
          const saved = await worldWork.command({ type: 'list', worldId: wiki.worldId })
          wiki.commissions = saved.commissions?.filter(item => !wiki.project || item.from.id === wiki.project.id || item.to.id === wiki.project.id)
            .map(({ id, from, to, title, deliveredCommit, status, checks, runId }) => ({ id, from, to, title, deliveredCommit, status, checks, runId }))
        }
        return result(200, response)
      }
      if (request.method === 'POST' && request.url === '/world-evolution') return result(200, await evolution.command(worldEvolutionCommand.parse(await read(request))))
      if (request.method === 'POST' && request.url === '/world-work') return result(200, await worldWork.command(worldWorkCommand.parse(await read(request))))
      if (request.method === 'POST' && request.url === '/assistant') return result(200, await assistant.command(assistantCommand.parse(await read(request))))
      if (request.method === 'POST' && request.url === '/command') {
        const command = commandSchema.parse(await read(request))
        if (command.type === 'removeProvider' && societies.usesProvider(command.id)) throw new Error('Pause the institutional executions using this model before disconnecting it.')
        const scope = command.type === 'startReviewedSwarm' && command.assistantSessionId ? assistant.runScope(command.assistantSessionId) : undefined
        if (scope) worlds.validateRunScope(scope)
        const execute = async (signal?: AbortSignal) => {
          const output = await engine.command(command, signal)
          if (output.runId && ['start', 'launchSwarm', 'launchCsvSwarm', 'startReviewedSwarm'].includes(command.type)) {
            try { return { ...output, worldId: await worlds.attachNewRun(output.runId, scope), ...(scope?.projectId && { projectId: scope.projectId }) } }
            catch {
              // The run was already admitted. Keep its identity so retry cannot launch a second run.
              return { ...output, message: 'The run started and is available under Previous work. Its world link could not be saved.' }
            }
          }
          return output
        }
        const cancellable = command.type === 'suggestAssignmentRevision' || (command.type === 'launchSwarm' && command.planningId)
        if (!cancellable) return result(200, await execute())
        const caller = new AbortController()
        const disconnect = () => {
          if (!response.writableFinished) caller.abort(new Error('The planning request disconnected.'))
        }
        response.once('close', disconnect)
        if (response.destroyed) disconnect()
        return result(200, await execute(caller.signal))
      }
      if (request.method === 'POST' && request.url === '/ag-ui-connection') {
        return result(200, await agUi.command(agUiCommandSchema.parse(await read(request))))
      }
      if (request.method === 'POST' && request.url === '/mcp-share') {
        return result(200, await mcpShare.command(mcpShareCommand.parse(await read(request))))
      }
      if (request.method === 'POST' && request.url === '/mcp-drafts') {
        const input = mcpDraftRequest.parse(await read(request))
        if (input.type === 'submit') return result(200, store.submitMcpDraft(input.scope, 'plugin', input.draft))
        if (input.type === 'status') return result(200, store.mcpDraftStatus(input.scope, input.id))
        return result(200, store.mcpDraftRuns(input.scope))
      }
      if (request.method === 'POST' && request.url === '/workers/connect') {
        const input = z.strictObject({ worker: workerSchema, token: z.string().min(24).max(256), forwardedUrl: z.string().max(2048).optional() }).parse(await read(request))
        await engine.workers.connect(input.worker, input.token, input.worker.ssh ? input.forwardedUrl : undefined)
        engine.refreshWorkers()
        return result(200, { message: 'Worker connected.' })
      }
      if (request.method === 'POST' && request.url === '/workers/disconnected') {
        const { id } = z.strictObject({ id: workerId }).parse(await read(request))
        engine.workers.disconnected(id)
        engine.refreshWorkers()
        return result(200, {})
      }
      if (request.method === 'POST' && request.url === '/inspect-repository') {
        const { directory } = z.object({ directory: z.string().min(1).max(4096) }).parse(await read(request))
        return result(200, await coding.inspect(directory))
      }
      if (request.method === 'POST' && request.url === '/provider-models') {
        const { provider, key } = z.strictObject({ provider: providerRouteSchema.omit({ ssh: true }), key: providerCatalogKeySchema }).parse(await read(request))
        return result(200, await listProviderModels(provider, key, AbortSignal.timeout(20_000)))
      }
      if (request.method === 'POST' && request.url === '/provider-check') {
        const { provider, key } = z.strictObject({ provider: providerSchema.omit({ ssh: true }).strict(), key: providerCatalogKeySchema }).parse(await read(request))
        await checkProviderAccess(provider, key)
        return result(200, { message: 'The model responded successfully.' })
      }
      if (request.method === 'POST' && request.url === '/provider-profile') {
        const { id } = z.strictObject({ id: providerSchema.shape.id }).parse(await read(request))
        const provider = store.getProvider(id)
        if (!provider) throw new Error('The provider connection is no longer available.')
        return result(200, provider)
      }
      if (request.method === 'POST' && request.url === '/connect') {
        const { provider, key, expiresAt } = z.object({
          provider: providerSchema, key: z.string().max(24_000), expiresAt: z.number().finite().optional(),
        }).parse(await read(request))
        providerUrl(provider)
        validateKey(provider, key)
        if (provider.kind !== 'compatible' && !key) throw new Error('Enter an API key for this provider.')
        if (provider.kind === 'openai-plan' && (expiresAt === undefined || expiresAt <= Date.now())) throw new Error('The ChatGPT credential has expired.')
        store.saveProvider({ ...provider, credentialRequired: provider.kind === 'compatible' && key ? true : undefined })
        engine.setKey(provider.id, key, provider.kind === 'openai-plan' ? expiresAt : undefined)
        return result(200, {})
      }
      if (request.method === 'POST' && request.url === '/chatgpt-credential') {
        const { id, credential } = z.strictObject({
          id: z.string().min(1).max(100),
          credential: z.strictObject({ key: z.string().min(1).max(24_000), expiresAt: z.number().finite() }).nullable(),
        }).parse(await read(request))
        engine.setPlanCredential(id, credential)
        return result(200, {})
      }
      if (request.method === 'POST' && request.url === '/drop-tunnel') {
        const { id } = z.object({ id: z.string() }).parse(await read(request))
        engine.dropTunnel(id)
        return result(200, {})
      }
      return result(404, { error: 'Unknown Omnicog endpoint.' })
    } catch (cause) {
      const error = cause instanceof z.ZodError ? cause.issues.map(issue => issue.message).join(' ')
        : cause instanceof Error ? cause.message : 'The operation failed.'
      return result(400, { error })
    }
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(socketPath, () => {
      chmodSync(socketPath, 0o600)
      resolve()
    })
  })
  server.once('close', () => { void assistant.close(); void work.close(); void worldWork.close(); void evolution.close() })
  return { server, store, socketPath, engine, agUi, mcpShare, assistant, societies, worlds, work, worldWork, evolution }
}

if (process.argv[1] && process.argv[1].endsWith('/server.js')) {
  process.umask(0o077)
  const running = await serve(dataDirectory(), desktopResearch(), desktopSwarmMcp(), desktopGameVerifier())
  let update: ReturnType<typeof setTimeout> | undefined
  running.store.onChange = () => {
    if (update) return
    update = setTimeout(() => {
      update = undefined
      if (process.connected) process.send?.({ type: 'state-changed' }, () => undefined)
    }, 40)
  }
  let closing = false
  const close = async () => {
    if (closing) return
    closing = true
    await Promise.all([running.assistant.close(), running.work.close(), running.worldWork.close(), running.evolution.close()])
    running.server.close()
    running.server.closeAllConnections()
    await Promise.all([running.societies.close(), running.agUi.close(), running.mcpShare.close(), running.engine.close()])
    process.exit(0)
  }
  process.on('SIGTERM', () => { void close() })
  process.on('disconnect', () => { void close() })
  if (process.connected) process.send?.({ type: 'runtime-ready' }, () => undefined)
}
