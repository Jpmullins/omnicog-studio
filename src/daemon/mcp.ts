import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { mcpDraftInput, mcpDraftStatusSchema, swarmAppData, swarmAppRefresh, swarmAppUri, swarmRunId } from "@omnicog/core/shared/mcp-swarm"
import type { McpDraftInput, McpDraftStatus, SwarmViewData, SwarmViewUpdate } from "@omnicog/core/shared/mcp-swarm"
import type { Result, Run, Snapshot } from '../shared/protocol.js'
import { verifiedDeliverable } from "@omnicog/core/shared/deliverable"
import { call } from './transport.js'

const list = (value?: string) => new Set(value?.split(',').map(item => item.trim()).filter(Boolean) ?? [])
let appHtml: Promise<string> | undefined

type DraftAccess = {
  submit: (draft: McpDraftInput) => McpDraftStatus | Promise<McpDraftStatus>
  status: (id: string) => McpDraftStatus | Promise<McpDraftStatus>
  runs: () => string[] | Promise<string[]>
  scope?: string
}

export function swarmMcpServer({ allowedRuns, allowedTemplates, providerId, workspace, sample = false, socketPath, scope, getRun, drafts }:
  { allowedRuns: Set<string>; allowedTemplates?: Set<string>; providerId?: string; workspace?: string; sample?: boolean;
    socketPath?: string; scope?: string; getRun?: (id: string) => Run | undefined; drafts?: DraftAccess }) {
  const started = new Set<string>()
  const server = new McpServer({ name: 'omnicog', version: '0.1.0' })
  const show = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] })
  const readable = (id: string) => (sample && id === 'sample') || allowedRuns.has(id) || started.has(id)
  const canRead = async (id: string) => readable(id) || Boolean(drafts && (await drafts.runs()).includes(id))
  const security = scope ? { securitySchemes: [{ type: 'oauth2', scopes: [scope] }] } : {}
  const summary = { id: swarmRunId, name: z.string(), status: z.enum(['running', 'paused', 'complete', 'canceled']) }

  async function view(id: string, previous?: string) {
    if (!await canRead(id)) throw new Error('This run is outside the connection grant.')
    const data = await call<SwarmViewData>('/mcp-observation', { id, workspaceId: workspace }, socketPath)
    const fingerprint = createHash('sha256').update(JSON.stringify(data)).digest('hex')
    const update: SwarmViewUpdate = { id, fingerprint, data: fingerprint === previous ? undefined : data }
    return {
      content: [{ type: 'text' as const, text: data.observation.title + ' · ' + data.status }],
      structuredContent: { id, name: data.observation.title, status: data.status },
      _meta: { [swarmAppData]: update },
    }
  }

  registerAppResource(server, 'Omnicog swarm viewer', swarmAppUri, {
    description: 'Interactive 3D observation and replay for a shared swarm.',
    _meta: { ui: { csp: {} } },
  }, async () => {
    appHtml ??= readFile(new URL('../../../dist/swarm.html', import.meta.url), 'utf8').catch(error => { appHtml = undefined; throw error })
    return { contents: [{ uri: swarmAppUri, mimeType: RESOURCE_MIME_TYPE, text: await appHtml }] }
  })
  registerAppTool(server, 'observe_swarm', {
    title: 'Observe swarm',
    description: 'Open the interactive map, message board, and replay for a shared run. Omit the ID to open the shared default run.',
    inputSchema: { id: swarmRunId.optional() }, outputSchema: summary,
    annotations: { readOnlyHint: true },
    _meta: { ...security, ui: { resourceUri: swarmAppUri } },
  }, async ({ id }) => view(id ?? (started.size === 1 ? [...started][0] : allowedRuns.size === 1 ? [...allowedRuns][0] : 'sample')))
  registerAppTool(server, swarmAppRefresh, {
    title: 'Refresh swarm view',
    description: 'Refresh the currently shared swarm view.',
    inputSchema: { id: swarmRunId, fingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional() }, outputSchema: summary,
    annotations: { readOnlyHint: true },
    _meta: { ...security, ui: { resourceUri: swarmAppUri, visibility: ['app'] } },
  }, async ({ id, fingerprint }) => view(id, fingerprint))

  if (drafts) {
    const draftSecurity = scope && drafts.scope ? { securitySchemes: [{ type: 'oauth2', scopes: [scope, drafts.scope] }] } : {}
    const draftResult = (result: McpDraftStatus) => ({ ...show(result), structuredContent: result })
    server.registerTool('draft_swarm', {
      title: 'Send a swarm draft to Omnicog',
      description: 'Propose a swarm objective for the operator to edit and review in Omnicog. The draft stays pending until the operator starts the reviewed plan. Use swarm_draft_status to follow the decision.',
      inputSchema: mcpDraftInput, outputSchema: mcpDraftStatusSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      _meta: draftSecurity,
    }, async input => draftResult(await drafts.submit(input)))
    server.registerTool('swarm_draft_status', {
      title: 'Check a swarm draft',
      description: 'Check a draft submitted through this connection. If the operator starts it, use the returned runId with observe_swarm.',
      inputSchema: { id: z.uuid() }, outputSchema: mcpDraftStatusSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: draftSecurity,
    }, async ({ id }) => draftResult(await drafts.status(id)))
  }

  if (allowedTemplates) server.registerTool('list_templates', {
    description: 'List Omnicog workflow templates approved for this MCP connection.',
    inputSchema: {},
  }, async () => {
    const { templates } = await call<Snapshot>('/snapshot', undefined, socketPath)
    return show(templates.filter(template => allowedTemplates.has(template.name)).map(template => ({
      name: template.name, tasks: template.tasks.map(task => task.title),
    })))
  })
  server.registerTool('list_runs', {
    description: 'List the sample and swarm runs shared with this connection.',
    inputSchema: {},
    annotations: { readOnlyHint: true },
    _meta: security,
  }, async () => {
    const sharedDraftRuns = new Set(await drafts?.runs() ?? [])
    const runs = getRun ? [...new Set([...allowedRuns, ...sharedDraftRuns])].flatMap(id => getRun(id) ?? [])
      : (await call<Snapshot>('/snapshot', undefined, socketPath)).runs
    return show(runs.filter(run => readable(run.id) || sharedDraftRuns.has(run.id)).map(run => ({
      id: run.id, name: run.definition.name, status: run.status, revision: run.revision,
    })))
  })
  server.registerTool('inspect_run', {
    description: 'Inspect task status and reports for a shared local swarm run.',
    inputSchema: { id: swarmRunId },
    annotations: { readOnlyHint: true },
    _meta: security,
  }, async ({ id }) => {
    if (!await canRead(id)) throw new Error('This run is outside the connection grant.')
    const run = getRun ? getRun(id) : (await call<Snapshot>('/snapshot', undefined, socketPath)).runs.find(item => item.id === id)
    if (!run) throw new Error('No such run.')
    return show({
      id, name: run.definition.name, status: run.status, revision: run.revision,
      deliverable: verifiedDeliverable(run),
      tasks: run.definition.tasks.map(task => ({
        id: task.id, title: task.title, status: run.tasks[task.id].status,
        report: run.tasks[task.id].output, error: run.tasks[task.id].error,
      })),
    })
  })
  if (providerId && allowedTemplates?.size) {
    server.registerTool('start_swarm', {
      description: 'Run an explicitly shared template using the provider approved for this connection. Running inference can consume quota.',
      inputSchema: { template: z.string(), objective: z.string().trim().min(1).max(12000) },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    }, async ({ template, objective }) => {
      if (!allowedTemplates.has(template)) throw new Error('The template is outside the connection grant.')
      const snapshot = await call<Snapshot>('/snapshot', undefined, socketPath)
      const definition = snapshot.templates.find(item => item.name === template)
      if (!definition) throw new Error('This template is unavailable.')
      if (snapshot.runs.some(run => run.status === 'running' && started.has(run.id))) {
        throw new Error('Wait for the swarm already running through this connection.')
      }
      const result = await call<Result>('/command', {
        type: 'start', providerId,
        definition: { ...definition, objective, sources: [], tasks: definition.tasks.map(task => ({ ...task, providerId: undefined })) },
      }, socketPath)
      if (result.runId) started.add(result.runId)
      return show(result)
    })
  }
  return server
}

export async function runMcp(onClose?: () => void) {
  const scope = z.uuid().optional().parse(process.env.OMNICOG_MCP_DRAFT_SCOPE || undefined)
  const server = swarmMcpServer({ sample: true, allowedRuns: list(process.env.OMNICOG_MCP_RUNS),
    allowedTemplates: list(process.env.OMNICOG_MCP_TEMPLATES), providerId: process.env.OMNICOG_MCP_PROVIDER,
    workspace: z.uuid().optional().parse(process.env.OMNICOG_MCP_VIEW || undefined), drafts: scope ? {
      submit: draft => call<McpDraftStatus>('/mcp-drafts', { type: 'submit', scope, draft }),
      status: id => call<McpDraftStatus>('/mcp-drafts', { type: 'status', scope, id }),
      runs: () => call<string[]>('/mcp-drafts', { type: 'runs', scope }),
    } : undefined })
  const closeOnEnd = () => { void server.close() }
  server.server.onclose = () => {
    process.stdin.off('end', closeOnEnd)
    onClose?.()
  }
  process.stdin.once('end', closeOnEnd)
  await server.connect(new StdioServerTransport())
}
