import { z } from 'zod'
import type { Observation, ObservedAgent } from './observation.js'

export const workspaceCatalog = 'urn:merocosm:a2ui:swarm:1'
export const workspaceSurface = 'swarm-workspace'

export const workspaceStates = ['running', 'waiting', 'queued', 'blocked', 'interrupted', 'offline', 'unknown', 'complete', 'retired'] as const
const livePaths = ['/swarm/title', '/swarm/status', '/counts/members', '/counts/working', '/counts/standingBy', '/counts/attention', '/counts/complete', '/counts/messages', '/counts/sources', '/counts/toolResults', '/counts/deliverables'] as const
const id = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'Use lowercase letters, digits and underscores in component IDs, starting with a letter.')
const label = z.string().trim().min(1).max(100)
const title = label.optional()
const appId = z.string().regex(/^[a-f0-9]{64}\/.{1,128}$/)
export const workspaceAppSchema = z.strictObject({ id: appId, title: z.string().min(1).max(120) })
const focus = z.enum(['all', 'selected']).optional()
const filter = {
  lane: label.optional(),
  state: z.enum([...workspaceStates, 'attention']).optional(),
  role: z.enum(['worker', 'verifier']).optional(),
  model: label.optional(),
}

const component = z.discriminatedUnion('component', [
  z.strictObject({ id, component: z.literal('Row'), children: z.array(id).min(1).max(4) }),
  z.strictObject({ id, component: z.literal('Column'), children: z.array(id).min(1).max(8) }),
  z.strictObject({ id, component: z.literal('Card'), title, child: id }),
  z.strictObject({ id, component: z.literal('Text'), text: z.union([z.string().max(280), z.strictObject({ '@path': z.enum(livePaths) })]), variant: z.enum(['heading', 'caption', 'body']).optional() }),
  z.strictObject({ id, component: z.literal('SwarmMap'), title, ...filter }),
  z.strictObject({ id, component: z.literal('MessageBoard'), title, focus, channel: label.optional() }),
  z.strictObject({ id, component: z.literal('ReplayTimeline'), title }),
  z.strictObject({ id, component: z.literal('GuidanceComposer'), title, recipient: z.enum(['coordinator', 'selected']).optional() }),
  z.strictObject({ id, component: z.literal('SourceEvidence'), title, focus }),
  z.strictObject({ id, component: z.literal('VerifiedDeliverable'), title }),
  z.strictObject({ id, component: z.literal('AgentRoster'), title, ...filter, groupBy: z.enum(['model', 'lane', 'state']).optional(), action: z.literal('changeModel').optional() }),
  z.strictObject({ id, component: z.literal('Metric'), title: label, value: z.strictObject({ '@path': z.enum(livePaths) }) }),
  z.strictObject({ id, component: z.literal('McpApp'), title, appId }),
])

const surface = z.literal(workspaceSurface)
const version = z.literal('1.0')
const messages = z.tuple([
  z.strictObject({ version, createSurface: z.strictObject({ surfaceId: surface, catalogId: z.literal(workspaceCatalog) }) }),
  z.strictObject({ version, updateComponents: z.strictObject({ surfaceId: surface, components: z.array(component).min(1).max(24) }) }),
]).superRefine(([, { updateComponents }], context) => {
  const components = updateComponents.components
  const byId = new Map(components.map(item => [item.id, item]))
  const seen = new Set<string>()
  const error = (message: string) => context.addIssue({ code: 'custom', message, path: [1, 'updateComponents', 'components'] })
  if (byId.size !== components.length) error('Component IDs must be unique.')
  if (!byId.has('root')) error('The surface needs a component with id root.')
  for (const name of ['SwarmMap', 'MessageBoard', 'ReplayTimeline', 'GuidanceComposer', 'SourceEvidence', 'VerifiedDeliverable'] as const) {
    if (components.filter(item => item.component === name).length > 1) error('Use at most one ' + name + ' per surface.')
  }
  function visit(componentId: string, depth: number) {
    if (depth > 6) return error('Keep the component tree within six levels.')
    const item = byId.get(componentId)
    if (!item) return error('Unknown component ' + componentId + '.')
    if (seen.has(componentId)) return error('Component ' + componentId + ' appears more than once in the tree.')
    seen.add(componentId)
    if ('children' in item) for (const child of item.children) visit(child, depth + 1)
    if ('child' in item) visit(item.child, depth + 1)
  }
  if (byId.has('root')) visit('root', 1)
  if (seen.size !== byId.size) error('Every component must be reachable from root.')
})

export const workspaceSchema = z.strictObject({ name: label, messages })
export type Workspace = z.infer<typeof workspaceSchema>
export type SavedWorkspace = { id: string; workspace: Workspace }
export type WorkspaceFilter = z.infer<z.ZodObject<typeof filter>>

export const workspaceNeedsAttention = (state: string) => state === 'blocked' || state === 'interrupted' || state === 'offline'
const normalize = (value?: string) => value?.trim().toLowerCase()
const number = new Intl.NumberFormat()

export function workspaceAgentMatches(agent: ObservedAgent, filter: WorkspaceFilter) {
  const role = agent.kind ?? (/review|verif|evaluat/i.test(agent.role ?? '') ? 'verifier' : agent.role ? 'worker' : undefined)
  return (!filter.lane || normalize(agent.group) === normalize(filter.lane)) &&
    (!filter.model || normalize(agent.model) === normalize(filter.model)) &&
    (!filter.role || role === filter.role) &&
    (!filter.state || (filter.state === 'attention' ? workspaceNeedsAttention(agent.state) : agent.state === filter.state))
}

export function workspaceLiveData(observation: Observation, status: string) {
  return {
    swarm: { title: observation.title, status },
    counts: {
      members: number.format(observation.agents.length),
      working: number.format(observation.agents.filter(agent => agent.state === 'running').length),
      standingBy: number.format(observation.agents.filter(agent => agent.state === 'queued' || agent.state === 'waiting').length),
      attention: number.format(observation.agents.filter(agent => workspaceNeedsAttention(agent.state)).length),
      complete: number.format(observation.agents.filter(agent => agent.state === 'complete').length),
      messages: number.format(observation.messages.length),
      sources: number.format(observation.research?.visits.filter(visit => visit.page).length ?? 0),
      toolResults: number.format(observation.mcpReceipts?.filter(receipt => receipt.status === 'captured').length ?? 0),
      deliverables: observation.deliverable ? '1' : '0',
    },
  }
}

const createSurface = { version: '1.0', createSurface: { surfaceId: workspaceSurface, catalogId: workspaceCatalog } } as const
export const exampleWorkspace: Workspace = {
  name: 'Swarm overview',
  messages: [createSurface, {
    version: '1.0', updateComponents: { surfaceId: workspaceSurface, components: [
      { id: 'root', component: 'Column', children: ['metrics', 'field', 'replay', 'reviewers'] },
      { id: 'metrics', component: 'Row', children: ['members', 'working', 'attention'] },
      { id: 'members', component: 'Metric', title: 'Members', value: { '@path': '/counts/members' } },
      { id: 'working', component: 'Metric', title: 'Working', value: { '@path': '/counts/working' } },
      { id: 'attention', component: 'Metric', title: 'Needs attention', value: { '@path': '/counts/attention' } },
      { id: 'field', component: 'Row', children: ['map', 'board'] },
      { id: 'map', component: 'SwarmMap' },
      { id: 'board', component: 'MessageBoard', focus: 'selected' },
      { id: 'replay', component: 'ReplayTimeline' },
      { id: 'reviewers', component: 'AgentRoster', title: 'Verification by model', role: 'verifier', groupBy: 'model' },
    ] },
  }],
}

export function workspacePrompt(request: string, current?: Workspace, apps: z.infer<typeof workspaceAppSchema>[] = []): string {
  return [
    'Design a live swarm observation workspace for the user. Return one JSON object with name and messages. Use this example for the exact A2UI 1.0 envelope and catalog:',
    JSON.stringify(exampleWorkspace),
    'Attach each component once to a tree rooted at root. Component IDs use lowercase letters, digits and underscores, starting with a letter. Use 1 to 24 components and at most 6 tree levels. Use at most one SwarmMap, MessageBoard, ReplayTimeline, GuidanceComposer, SourceEvidence, and VerifiedDeliverable.',
    'Catalog: Row (children: 1–4 ids), Column (children: 1–8 ids), Card (child: id, title optional), Text (text: string or @path object, variant optional: heading/caption/body), Metric (title and value: @path object).',
    'SwarmMap (title optional) and AgentRoster (title optional) accept optional lane, model, role (worker/verifier), and state (' + workspaceStates.join('/') + '/attention). Match lane, model and channel names case-insensitively. Attention includes blocked, interrupted and offline agents.',
    'AgentRoster accepts optional groupBy (model/lane/state) and action (changeModel). Include the action only when requested. It offers user-confirmed model changes for local active workers.',
    'MessageBoard accepts optional title, channel (name or ID), and focus (all/selected). Use selected to follow the agent clicked in the map or roster. Post timestamps jump to that moment in replay. Put SwarmMap and MessageBoard in the same Row when the user wants them side by side.',
    'ReplayTimeline accepts only an optional title. Include it when the user wants to see busy stretches of recorded activity, or scrub, play, or hold history. It shows message and state change density with markers for attention events and published results. Give it its own row when possible. The host keeps all panels at the selected time.',
    'GuidanceComposer accepts optional title and recipient (coordinator/selected). Include it when the user wants to send messages or guide the swarm from the view. Use selected if the user wants to select an agent in the map or roster first. The operator enters the message and manually sends it. The component cannot supply message text, send automatically, or send in replay.',
    'SourceEvidence shows recorded web reads and live MCP tool activity, and accepts optional title and focus (all/selected). Focus selected follows the agent selected in the map or roster. Use /counts/sources for successful page reads and /counts/toolResults for captured MCP results.',
    'VerifiedDeliverable accepts only an optional title. Use this panel when the user asks to show the finished document, approved report, checklist, or final artifact. The host fills it with the published result when verification finishes. Do not write the document into Text components. The /counts/deliverables metric is 0 before approval and 1 after publication.',
    'Supported @path bindings: ' + livePaths.join(', ') + '. The host supplies real-time data. Never invent counts, health or messages, or include URLs, commands, source code or actions outside the catalog.',
    ...(apps.length ? ['When requested, add an McpApp component with appId (pick an exact ID from the following catalog) and optional title. The user opens the app and enters any arguments.', JSON.stringify(apps)] : []),
    ...(current ? ['Current workspace to revise:', JSON.stringify(current)] : []),
    'Workspace request:', request,
  ].join('\n')
}
