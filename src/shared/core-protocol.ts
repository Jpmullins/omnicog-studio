import { repositoryProvenance } from './repository-evidence.js'
import { z } from 'zod'
import type { StateEvent } from './observation.js'
import { workspaceAppSchema, workspaceSchema } from './workspace.js'
import type { SavedWorkspace, Workspace } from './workspace.js'
import { mcpGrantSchema, mcpToolId } from './mcp-apps.js'
import type { McpGrant } from './mcp-apps.js'
import { codingIntentSchema, repositorySchema } from './coding.js'
import type { CodingActivity, CodingRepository, SelectedRepository, VerifiedCodingPatch } from './coding.js'
import type { McpSwarmDraft } from './mcp-swarm.js'
import { executionSchema, workerId } from './workers.js'
import type { ExecutorReceipt, RemoteExecution, WorkerConfig, WorkerStatus } from './workers.js'
import { swarmRoutingSchema, swarmTeamSizeSchema, swarmTopologySchema } from './topology.js'
import type { SwarmPlanningProgress, SwarmTopology } from './topology.js'
import { researchConfigSchema } from './research.js'
import type { ResearchRun } from './research.js'
import { csvInputSchema } from './dataset.js'
import type { DatasetRun } from './dataset.js'
import { assignmentModelsSchema, laneModelSchema, laneNameSchema, modelRouteSchema } from './assignment-models.js'
import type { AssignmentModels, LaneModel, ProviderReceipt } from './assignment-models.js'
import { swarmLaneLayout, swarmSetupName } from './swarm-setup.js'
import type { SwarmSetup } from './swarm-setup.js'

export const providerSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().trim().min(1).max(100),
  kind: z.enum(['compatible', 'openai', 'openai-plan', 'anthropic', 'gemini']),
  baseUrl: z.url({ protocol: /^https?$/ }),
  model: z.string().trim().min(1).max(200),
  thinking: z.literal('disabled').optional(),
  credentialRequired: z.literal(true).optional(),
  ssh: z.object({ host: z.string(), destinationPort: z.number().int().min(1).max(65535), path: z.string() }).optional(),
})

export const providerRouteSchema = providerSchema.pick({ kind: true, baseUrl: true, ssh: true }).extend({
  kind: providerSchema.shape.kind.exclude(['openai-plan']),
}).strict()
export const providerCatalogKeySchema = z.string().trim().max(8192).regex(/^[\x20-\x7e]*$/, 'Enter a valid API key.')
export type ProviderRoute = z.infer<typeof providerRouteSchema>
export type ProviderModel = { id: string; label?: string }
export type SshModelEndpoint = { name: string; destinationPort: number; ssh: { host: string; destinationPort: number; path: string }; models: ProviderModel[]; requiresKey: boolean }
const providerId = providerSchema.shape.id
export const savedProviderCommandSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('models'), id: providerId }),
  z.strictObject({ type: z.literal('add'), id: providerId, model: providerSchema.shape.model,
    name: providerSchema.shape.name.optional(), thinking: z.enum(['default', 'disabled']).optional() }),
  z.strictObject({ type: z.literal('reconnect'), id: providerId, key: providerCatalogKeySchema }),
])
export type SavedProviderCommand = z.infer<typeof savedProviderCommandSchema>
export type SavedProviderResult = { models?: ProviderModel[]; message?: string; providerId?: string }

export const workflowLimits = { tasks: 1024, dependencies: 64, concurrency: 64, bytes: 600_000 } as const

export const taskSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,49}$/),
  title: z.string().trim().min(1).max(120),
  agent: z.string().trim().min(1).max(80).optional(),
  lane: laneNameSchema.optional(),
  role: z.enum(['worker', 'verifier']),
  purpose: z.literal('deliverable').optional(),
  wordLimit: z.number().int().min(1).max(10_000).optional(),
  brief: z.string().trim().min(1).max(8000),
  dependsOn: z.array(z.string()).max(workflowLimits.dependencies),
  providerId: z.string().optional(),
  workerId: workerId.optional(),
  codingIntent: codingIntentSchema.optional(),
})

export const sourceTextLimit = 45_000
export const sourceCountLimit = 5
export const sourcesTextLimit = 70_000
const mcpSourceProvenance = z.strictObject({
  kind: z.literal('mcp'), server: z.string().min(1).max(120), tool: z.string().min(1).max(128), capturedAt: z.iso.datetime(),
})
export const sourceSchema = z.object({
  name: z.string().min(1).max(240),
  text: z.string().trim().min(1).max(sourceTextLimit),
  provenance: z.discriminatedUnion('kind', [
    repositoryProvenance,
    mcpSourceProvenance,
    z.strictObject({ kind: z.literal('github-issue'), url: z.url({ protocol: /^https$/, hostname: /^github\.com$/ }).max(1000), capturedAt: z.iso.datetime() }),
  ]).optional(),
})
export type SwarmSource = z.infer<typeof sourceSchema>
export type McpSwarmSource = SwarmSource & { provenance: z.infer<typeof mcpSourceProvenance> }
export const mcpReceiptSchema = z.strictObject({
  id: z.uuid(), task: taskSchema.shape.id, server: z.string().min(1).max(120),
  tool: z.string().min(1).max(128), title: z.string().min(1).max(120),
  requestedAt: z.number().int().min(0).max(8_640_000_000_000_000),
  status: z.enum(['pending', 'captured', 'declined', 'unavailable']),
  finishedAt: z.number().int().min(0).max(8_640_000_000_000_000).optional(), source: sourceSchema.optional(), detail: z.string().max(200).optional(),
}).refine(receipt => receipt.status === 'pending'
  ? receipt.finishedAt === undefined && receipt.source === undefined && receipt.detail === undefined
  : receipt.finishedAt !== undefined && receipt.finishedAt >= receipt.requestedAt && Boolean(receipt.source) === (receipt.status === 'captured'))
export type McpReceipt = z.infer<typeof mcpReceiptSchema>
export const sourcesSchema = z.array(sourceSchema).max(sourceCountLimit)
  .refine(sources => sources.reduce((size, source) => size + source.text.length, 0) <= sourcesTextLimit,
    'Attached sources must contain at most 70,000 characters total.')

export const definitionSchema = z.object({
  version: z.literal(1),
  name: z.string().trim().min(1).max(100),
  objective: z.string().trim().min(1).max(12000),
  concurrency: z.number().int().min(1).max(workflowLimits.concurrency),
  sources: sourcesSchema.optional(),
  tasks: z.array(taskSchema).min(1).max(workflowLimits.tasks),
}).superRefine((definition, context) => {
  const byId = new Map(definition.tasks.map(task => [task.id, task]))
  const issue = (message: string) => context.addIssue({ code: 'custom', message, path: ['tasks'] })
  if (byId.size !== definition.tasks.length) issue('Task IDs must be unique.')
  const depths = new Map<string, number>()
  const active = new Set<string>()
  function visit(id: string): number {
    const existing = depths.get(id)
    if (existing !== undefined) return existing
    const task = byId.get(id)
    if (!task) {
      issue('Unknown dependency ' + id + '.')
      return 0
    }
    if (active.has(id)) {
      issue('The workflow has a dependency cycle at ' + id + '.')
      return 0
    }
    active.add(id)
    const depth = Math.max(-1, ...task.dependsOn.map(visit)) + 1
    active.delete(id)
    depths.set(id, depth)
    return depth
  }
  for (const task of definition.tasks) visit(task.id)
  const dependencies = new Set(definition.tasks.flatMap(task => task.dependsOn))
  const terminal = definition.tasks.filter(task => !dependencies.has(task.id))
  if (terminal.some(task => task.role !== 'verifier') || terminal.length === 0) {
    issue('Every branch must end in a verifier task.')
  }
  if (definition.tasks.some(task => task.role === 'verifier' && task.dependsOn.length === 0)) {
    issue('A verifier needs at least one task to review.')
  }
  const deliverables = definition.tasks.filter(task => task.purpose === 'deliverable')
  if (deliverables.length > 1 || deliverables.some(task => task.role !== 'worker' || !task.dependsOn.length ||
    !terminal.some(review => review.role === 'verifier' && review.dependsOn.includes(task.id)))) {
    issue('A deliverable needs input reports and a terminal verifier that reviews it directly.')
  }
  if (definition.tasks.some(task => task.wordLimit !== undefined && task.purpose !== 'deliverable')) {
    issue('A word limit applies to the finished deliverable.')
  }
})

export type Provider = z.infer<typeof providerSchema> & { available?: boolean }
export type TaskDefinition = z.infer<typeof taskSchema>
export type Definition = z.infer<typeof definitionSchema>
export type TaskStatus = 'queued' | 'running' | 'waiting' | 'complete' | 'blocked' | 'interrupted' | 'retired'
export type RunStatus = 'running' | 'paused' | 'complete' | 'canceled'
export type Message = { id: number; at: string; from: string; to: string; text: string; submissionId?: string }
export type TaskAttempt = {
  status: TaskStatus
  attempt: number
  output?: string
  error?: string
  startedAt?: string
  endedAt?: string
  verified?: boolean
  executor?: ExecutorReceipt
  provider?: ProviderReceipt
  operatorEvidence?: number[]
  definition?: TaskDefinition
  definitionRevision?: number
}
export type TaskRun = TaskAttempt & {
  previousAttempts?: TaskAttempt[]
  guidance?: string
  inboxCursor?: number
  coding?: CodingActivity
  hubRequest?: number
  retryFromAttempt?: number
}
export type Run = {
  id: string
  definition: Definition
  revision: number
  status: RunStatus
  providerId?: string
  createdAt: string
  tasks: Record<string, TaskRun>
  messages: Message[]
  sample?: true
  mode?: 'swarm'
  pauseReason?: 'waiting' | 'user' | 'failed'
  activity?: StateEvent[]
  repository?: CodingRepository
  execution?: RemoteExecution
  topology?: SwarmTopology
  research?: ResearchRun
  dataset?: DatasetRun
  groupedPlan?: true
  assignmentModels?: AssignmentModels
  laneModels?: LaneModel[]
  revisedBriefs?: string[]
  mcpTool?: Omit<McpGrant['tool'], 'inputSchema' | 'description'>
  mcpReceipts?: Record<string, McpReceipt>
}

export function canPostGuidance(run: Run, recipient: string) {
  if (recipient === 'coordinator') return true
  if (!Object.hasOwn(run.tasks, recipient)) return false
  const state = run.tasks[recipient].status
  if (state === 'retired') return false
  return (state !== 'running' && state !== 'complete') || run.definition.tasks.some(task => task.id === recipient && task.role === 'worker')
}
export type Snapshot = { runs: Run[]; providers: Provider[]; templates: Definition[]; workspaces: SavedWorkspace[]; workers: WorkerStatus[]; swarmPlanning?: SwarmPlanningProgress[]; mcpDrafts?: McpSwarmDraft[]; swarmSetups?: SwarmSetup[] }

const plannedTaskEdit = z.strictObject({
  id: taskSchema.shape.id,
  title: taskSchema.shape.title.optional(),
  agent: taskSchema.shape.agent.nullable(),
  lane: taskSchema.shape.lane.nullable(),
  brief: taskSchema.shape.brief.optional(),
  providerId: z.string().min(1).max(100).optional(),
  workerId: taskSchema.shape.workerId,
})
export type PlannedTaskEdit = z.infer<typeof plannedTaskEdit>
export const swarmAmendment = z.strictObject({
  edits: z.array(z.strictObject({ taskId: taskSchema.shape.id, agent: taskSchema.shape.agent, title: taskSchema.shape.title.optional(), brief: taskSchema.shape.brief.optional(), dependsOn: taskSchema.shape.dependsOn.optional(), providerId: z.string().min(1).max(100).nullable().optional(), workerId: workerId.nullable().optional() }).refine(edit => Object.keys(edit).some(key => key !== 'taskId'), 'Specify a setting to change.')).max(workflowLimits.tasks).default([]),
  recruits: z.array(z.strictObject({ agent: z.string().trim().min(1).max(80), title: taskSchema.shape.title, brief: taskSchema.shape.brief, id: taskSchema.shape.id.optional(), dependsOn: taskSchema.shape.dependsOn.optional(), lane: laneNameSchema.optional(), providerId: z.string().min(1).max(100).optional() })).max(32).default([]),
}).refine(value => value.edits.length + value.recruits.length > 0, 'Specify an agent edit or a new member.')
export type SwarmAmendment = z.infer<typeof swarmAmendment>
export const assignmentRevisionFields = z.strictObject({
  title: taskSchema.shape.title.optional(),
  agent: taskSchema.shape.agent.nullable(),
  brief: taskSchema.shape.brief.optional(),
})
export type AssignmentRevision = z.infer<typeof assignmentRevisionFields>
export const assignmentRevisionRequestLimit = 2400
export type SwarmPlan = {
  id: string
  definition: Definition
  briefing: string
  providerId: string
  topology?: SwarmTopology
  execution?: RemoteExecution
  assignmentModels?: AssignmentModels
  fixedLanes?: true
  codingModel?: string
  mcpTool?: Run['mcpTool']
}

const mcpLaunch = { liveMcpTool: mcpToolId.optional(), mcpGrant: mcpGrantSchema.optional(), mcpDraftId: z.uuid().optional() }
export const commandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('start'), definition: definitionSchema, providerId: z.string(), execution: executionSchema.optional() }),
  z.object({ type: z.literal('launchSwarm'), objective: z.string().trim().min(1).max(12000), providerId: z.string(), repository: repositorySchema.optional(), sources: sourcesSchema.optional(), execution: executionSchema.optional(), assignmentModels: assignmentModelsSchema.optional(), topology: swarmTopologySchema.optional(), teamSize: swarmTeamSizeSchema.optional(), workerLanes: swarmLaneLayout.optional(), research: researchConfigSchema.optional(), researchGrant: z.uuid().optional(), reviewOnly: z.literal(true).optional(), planningId: z.uuid().optional(), ...mcpLaunch }),
  z.object({ type: z.literal('launchCsvSwarm'), objective: z.string().trim().min(1).max(12000), providerId: z.string(), file: csvInputSchema.optional(), sourceRunId: z.uuid().optional(), sources: sourcesSchema.optional(), execution: executionSchema.optional(), assignmentModels: assignmentModelsSchema.optional(), reviewOnly: z.literal(true).optional(), ...mcpLaunch })
    .refine(input => Boolean(input.file) !== Boolean(input.sourceRunId), 'Choose one CSV attachment.'),
  z.object({ type: z.literal('inspectSwarmRepository'), runId: z.uuid() }),
  z.strictObject({ type: z.literal('startReviewedSwarm'), planId: z.uuid(), assistantSessionId: z.uuid().optional(), edits: z.array(plannedTaskEdit).max(workflowLimits.tasks),
    laneModels: z.array(laneModelSchema).max(workflowLimits.tasks).optional() }),
  z.strictObject({ type: z.literal('suggestAssignmentRevision'), planId: z.uuid(), taskId: taskSchema.shape.id,
    request: z.string().trim().min(1).max(assignmentRevisionRequestLimit), current: assignmentRevisionFields }),
  z.strictObject({ type: z.literal('discardSwarmPlan'), planId: z.uuid() }),
  z.strictObject({ type: z.literal('dismissMcpDraft'), id: z.uuid() }),
  z.strictObject({ type: z.literal('cancelSwarmPlanning'), planningId: z.uuid() }),
  z.object({ type: z.literal('codingPatch'), runId: z.uuid(), taskId: z.string().max(50) }),
  z.strictObject({ type: z.literal('verifiedCodingPatch'), runId: z.uuid() }),
  z.object({ type: z.literal('swarmMessage'), runId: z.string(), recipient: z.string(), message: z.string().trim().min(1).max(8000), submissionId: z.uuid().optional() }),
  swarmAmendment.safeExtend({ type: z.literal('amendSwarm'), runId: z.string().min(1).max(100), revision: z.number().int().nonnegative() }),
  z.object({ type: z.literal('recruit'), runId: z.string(), name: z.string().trim().min(1).max(80), brief: z.string().trim().min(1).max(8000), lane: z.string().trim().min(1).max(80).optional(), codingIntent: codingIntentSchema.optional(), providerId: z.string().optional(), workerId: workerId.optional() }),
  z.object({ type: z.literal('swarmRouting'), runId: z.string(), routing: swarmRoutingSchema }),
  z.strictObject({ type: z.literal('swarmReviewer'), runId: z.uuid(), revision: z.int().positive(), reviewer: modelRouteSchema.optional() }),
  z.object({ type: z.literal('agentControl'), runId: z.string(), taskId: z.string(), action: z.enum(['model', 'retire', 'worker', 'configure']), providerId: z.string().optional(), workerId: workerId.optional(), agent: taskSchema.shape.agent, brief: taskSchema.shape.brief.optional(), revision: z.number().int().nonnegative().optional() }),
  z.object({ type: z.literal('removeWorker'), id: workerId }),
  z.object({ type: z.literal('plan'), objective: z.string().trim().min(1).max(12000), providerId: z.string() }),
  z.object({ type: z.literal('saveTemplate'), definition: definitionSchema }),
  z.strictObject({ type: z.literal('saveSwarmSetup'), runId: z.uuid(), name: swarmSetupName }),
  z.strictObject({ type: z.literal('renameSwarmSetup'), id: z.uuid(), name: swarmSetupName }),
  z.strictObject({ type: z.literal('removeSwarmSetup'), id: z.uuid() }),
  z.object({ type: z.literal('generateWorkspace'), providerId: z.string(), prompt: z.string().trim().min(1).max(4000), current: workspaceSchema.optional(), apps: z.array(workspaceAppSchema).max(60).optional() }),
  z.object({ type: z.literal('saveWorkspace'), id: z.uuid().optional(), workspace: workspaceSchema }),
  z.object({ type: z.literal('removeWorkspace'), id: z.uuid() }),
  z.object({ type: z.literal('revise'), runId: z.string(), revision: z.number().int().positive(), definition: definitionSchema }),
  z.object({ type: z.literal('retryTask'), runId: z.uuid(), taskId: taskSchema.shape.id }),
  z.object({ type: z.literal('steer'), runId: z.string(), taskId: z.string(), message: z.string().trim().min(1).max(8000) }),
  z.object({ type: z.literal('control'), runId: z.string(), action: z.enum(['pause', 'resume', 'cancel']) }),
  z.object({ type: z.literal('provider'), provider: providerSchema }),
  z.object({ type: z.literal('removeProvider'), id: z.string() }),
  z.object({ type: z.literal('testProvider'), id: z.string() }),
  z.object({ type: z.literal('discover') }),
  z.object({ type: z.literal('clearHistory') }),
])
export type Command = z.infer<typeof commandSchema>
export type Discovery = { name: string; baseUrl: string; models: string[]; server?: 'vllm'; requiresKey?: boolean }
export type Result = { runId?: string; worldId?: string; projectId?: string; definition?: Definition; swarmPlan?: SwarmPlan; assignmentRevision?: AssignmentRevision; discovered?: Discovery[]; message?: string; workspace?: Workspace; workspaceId?: string; patch?: string; verifiedPatch?: VerifiedCodingPatch; repository?: SelectedRepository }
