import { repositoryEvidencePaths } from "@omnicog/core/shared/repository-evidence"
import type { WorkSummary } from './assistant-work.js'
import { constructionReceipt } from './construction-receipt.js'
import { institutionAnalysisReport } from './institution-report.js'
import { z } from 'zod'
import { repositorySchema } from "@omnicog/core/shared/coding"
import { identifier } from "@omnicog/core/kernel/spec"
import { taskSchema, sourcesSchema, swarmAmendment } from './protocol.js'
import { entityChanges } from './society.js'
import { worldEvolutionSettings } from "./world-evolution.js"
import { collectiveBuildRequest, collectiveId, collectiveProjectReference } from './collective-authoring.js'
import type { CollectiveAttempt, CollectiveAuthoringJob, CollectiveDeployment, CollectiveProject, CollectiveWorldComparison, CollectiveWorldDeployment } from './collective-authoring.js'

const id = z.uuid()
const text = z.string().trim().min(1).max(12_000)
export const assistantAction = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('readRepository'), paths: repositoryEvidencePaths, execution: z.discriminatedUnion('kind', [z.strictObject({ kind: z.literal('decision'), target: identifier, objective: text }), z.strictObject({ kind: z.literal('workflow'), target: identifier })]).optional() }),
  z.strictObject({ type: z.literal('amendSwarm'), runId: z.string().min(1).max(100), revision: z.number().int().nonnegative(), edits: swarmAmendment.shape.edits.unwrap(), recruits: swarmAmendment.shape.recruits.unwrap() }).refine(value => value.edits.length + value.recruits.length > 0, 'Specify an agent edit or a new member.'),
  z.strictObject({ type: z.literal('editSwarmAgent'), runId: z.string().min(1).max(100), taskId: taskSchema.shape.id, revision: z.number().int().nonnegative(), changes: z.strictObject({ agent: taskSchema.shape.agent, brief: taskSchema.shape.brief.optional(), providerId: z.string().min(1).max(100).nullable().optional(), workerId: z.string().min(1).max(100).nullable().optional() }).refine(value => Object.values(value).some(item => item !== undefined), 'Specify an agent setting to change.') }),
  z.strictObject({ type: z.literal('draftSwarm'), objective: text }),
  z.strictObject({
    type: z.literal('startProjectWork'), deliverable: z.literal('playable-browser'),
    world: z.string().trim().min(1).max(160),
    requester: z.string().trim().min(1).max(160),
    builder: z.string().trim().min(1).max(160),
    brief: z.string().trim().min(16).max(4000),
  }),
  z.strictObject({ type: z.literal('buildInstitution'), instruction: text, name: z.string().trim().min(1).max(160).optional(), societyId: z.string().max(96).optional() }),
  z.strictObject({ type: z.literal('generateWorld'), name: z.string().trim().min(1).max(160), brief: text }),
  z.strictObject({ type: z.literal('authorCollective'), title: z.string().trim().min(1).max(120), brief: text, previousId: id.nullish() }),
  z.strictObject({ type: z.literal('controlRequest'), requestId: id, action: z.enum(['pause', 'resume', 'cancel']) }),
  z.strictObject({ type: z.literal('analyzeInstitution'), nodeId: identifier }),
  z.strictObject({ type: z.literal('launchWorkflow'), target: identifier, sourceMessageId: id, sourceIndex: z.number().int().min(0).max(4).optional() }),
  z.strictObject({ type: z.literal('rerunWorkflow'), programId: id }),
  z.strictObject({ type: z.literal('rerunDecision'), runId: identifier }),
  z.strictObject({ type: z.literal('controlWorkflow'), programId: id, action: z.enum(['pause', 'resume', 'cancel']) }),
  z.strictObject({ type: z.literal('launchDecision'), target: identifier, objective: text, sourceMessageId: id, sourceIndex: z.number().int().min(0).max(4).optional(), csvTotal: z.strictObject({ column: z.string().trim().min(1).max(120), expected: z.string().max(40).regex(/^-?(0|[1-9][0-9]*)$/) }).optional() }),
  z.strictObject({ type: z.literal('controlExecution'), runId: identifier, action: z.enum(['pause', 'resume', 'cancel']) }),
  z.strictObject({ type: z.literal('controlOrganization'), action: z.enum(['stopBuild', 'resumeBuild']) }),
  z.strictObject({ type: z.literal('searchOrganization'), query: z.string().trim().min(1).max(200) }),
  z.strictObject({ type: z.literal('focusOrganization'), nodeId: identifier }),
  z.strictObject({ type: z.literal('openWorldView'), name: z.string().trim().min(1).max(160) }),
  z.strictObject({ type: z.literal('inspectEntity'), query: z.string().trim().min(1).max(200) }),
  z.strictObject({ type: z.literal('editEntity'), query: z.string().trim().min(1).max(200).optional(), changes: entityChanges }),
  z.strictObject({ type: z.literal('editWorldRules'), settings: worldEvolutionSettings }),
  z.strictObject({ type: z.literal('watchWorldSignal'), watch: z.strictObject({ name: z.string().trim().min(1).max(60), atOrBelow: z.number().finite() }).nullable() }),
  z.strictObject({ type: z.literal('controlWorld'), action: z.enum(['pause', 'resume', 'shortage', 'restoreSupply']), available: z.number().int().nonnegative().optional() }),
  z.strictObject({ type: z.literal('openRun'), runId: z.string().min(1).max(100) }),
  z.strictObject({ type: z.enum(['setup', 'files', 'repositories']) }),
])
export type AssistantAction = z.infer<typeof assistantAction>
export const assistantPreferences = z.strictObject({
  name: z.string().trim().min(1).max(60).default('Assistant'), providerId: z.string().max(100).optional(),
  startOnAssistant: z.boolean().optional(), instructions: z.string().trim().max(2000).default(''), memoryEnabled: z.boolean().default(true),
})
export type AssistantPreferences = z.infer<typeof assistantPreferences>
export const assistantOrganization = z.strictObject({ id: identifier, focusId: identifier.optional() })
export const assistantRepositoryRead = z.strictObject({ status: z.enum(['captured', 'failed']), paths: repositoryEvidencePaths, revision: repositorySchema.shape.revision.optional(), sourceIndex: z.number().int().min(0).max(4).optional(), sourceHash: z.string().regex(/^[a-f0-9]{64}$/).optional(), error: z.string().max(1200).optional() })
const executionProgress = z.strictObject({
  id: identifier, kind: z.enum(['decision', 'workflow']), state: z.string().max(80), revision: z.number().int().nonnegative().optional(),
  verdict: z.string().max(80).optional(), error: z.string().max(2000).optional(),
  decisions: z.array(z.strictObject({ step: identifier, status: z.string().max(80), verdict: z.string().max(80).optional() })).max(256).optional(),
})
export type ExecutionProgress = z.infer<typeof executionProgress>
export const assistantMessage = z.strictObject({ id, role: z.enum(['user', 'assistant']), text, at: z.string(), sources: sourcesSchema.optional(), collectiveFixtureInput: z.json().optional(), collectiveBuild: collectiveBuildRequest.optional(), collectiveAuthoringId: id.optional(), repositoryRead: assistantRepositoryRead.optional(), swarmChange: z.strictObject({ runId: z.string().max(100), status: z.enum(['updated', 'failed']), message: z.string().max(2000) }).optional(), actions: z.array(assistantAction).max(4).optional(), collective: collectiveProjectReference.optional(), organizationChange: z.strictObject({ id: identifier, status: z.enum(['building', 'failed', 'controlled', 'focused', 'searched', 'launched', 'analyzed', 'built', 'stopped', 'interrupted', 'needs-model']), workId: id.optional(), commissionId: id.optional(), commissionSequence: z.number().int().nonnegative().optional(), construction: constructionReceipt.optional(), execution: executionProgress.optional(), message: z.string().max(2000), analysis: institutionAnalysisReport.optional(), focusId: identifier.optional(), matches: z.array(z.strictObject({ id: identifier, name: z.string().max(160), path: z.string().max(6000) })).max(20).optional() }).optional() })
export const assistantSession = z.strictObject({ id, title: z.string().max(100), projectId: id.optional(), runId: z.string().max(100).optional(),
  organization: assistantOrganization.optional(), providerId: z.string().max(100).optional(), repository: repositorySchema.optional(), draft: z.string().max(12_000).optional(), draftSources: sourcesSchema.optional(), messages: z.array(assistantMessage).max(400), updatedAt: z.string() })
export type AssistantSession = z.infer<typeof assistantSession>
export type AssistantProject = { id: string; title: string; world?: { id: string; rootId: string } }
export type AssistantMemory = { id: string; projectId?: string; key: string; text: string; sourceSession: string; evidence: string }
export type AssistantSummary = Omit<AssistantSession, 'messages'> & { responding: boolean }
export type AssistantResult = { activeRequests?: number; work?: WorkSummary[]; collectives?: CollectiveAttempt[]; collectiveAuthoring?: CollectiveAuthoringJob[]; collectiveProject?: CollectiveProject; collectiveDeployment?: CollectiveDeployment; collectiveWorldDeployment?: CollectiveWorldDeployment; collectiveWorldComparison?: CollectiveWorldComparison; collectiveWorldComparisons?: CollectiveWorldComparison[]; sessions: AssistantSummary[]; projects: AssistantProject[]; memories: AssistantMemory[]; preferences?: AssistantPreferences; session?: AssistantSession; remembered?: AssistantMemory[] }
export const assistantCommand = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('list') }),
  z.strictObject({ type: z.literal('configure'), preferences: assistantPreferences }),
  z.strictObject({ type: z.literal('linkOrganization'), id, organization: assistantOrganization.nullable(), replace: z.literal(true).optional() }),
  z.strictObject({ type: z.literal('read'), id }),
  z.strictObject({ type: z.literal('controlWork'), id, workId: z.uuid(), action: z.enum(['pause', 'resume', 'cancel']) }),
  z.strictObject({ type: z.literal('readCollective'), id, projectId: id }),
  z.strictObject({ type: z.literal('controlCollectiveAuthoring'), id, jobId: id, action: z.enum(['continue', 'cancel']) }),
  z.strictObject({ type: z.literal('deployCollective'), id, projectId: id, deploymentId: collectiveId }),
  z.strictObject({ type: z.literal('deployCollectiveWorld'), id, projectId: id, world: collectiveId, worldId: collectiveId, deploymentId: collectiveId }),
  z.strictObject({ type: z.literal('compareCollectiveWorldBranches'), id, projectId: id, worldId: collectiveId, parent: collectiveId, branch: collectiveId }),
  z.strictObject({ type: z.literal('startCollective'), id, projectId: id, attemptId: id, mode: z.enum(['fixture', 'live']), providerId: z.string().min(1).max(100).optional(), input: z.json().optional() }),
  z.strictObject({ type: z.literal('controlCollective'), id, attemptId: id, action: z.enum(['continue', 'cancel']) }),
  z.strictObject({ type: z.literal('signalCollective'), id, attemptId: id, commandId: id, name: collectiveId, value: z.json() }),
  z.strictObject({ type: z.literal('saveDraft'), id, text: z.string().max(12_000), sources: sourcesSchema.optional() }),
  z.strictObject({ type: z.literal('create'), key: z.string().min(1).max(200).optional(), organization: assistantOrganization.optional(), projectId: id.optional(), runId: z.string().max(100).optional() }),
  z.strictObject({ type: z.literal('send'), id, requestId: z.uuid().optional(), organization: assistantOrganization.optional(), providerId: z.string().min(1).max(100), text, sources: sourcesSchema.optional(), repository: repositorySchema.optional(), collectiveFixtureInput: z.json().optional(), collectiveBuild: collectiveBuildRequest.optional() }),
  z.strictObject({ type: z.literal('retry'), id, providerId: z.string().min(1).max(100) }),
  z.strictObject({ type: z.literal('stop'), id }),
  z.strictObject({ type: z.literal('setRepository'), id, repository: repositorySchema.nullable() }),
  z.strictObject({ type: z.literal('linkRun'), id, runId: z.string().min(1).max(100).optional() }),
  z.strictObject({ type: z.literal('rename'), id, title: z.string().trim().min(1).max(100) }),
  z.strictObject({ type: z.literal('project'), title: z.string().trim().min(1).max(100), requestId: z.uuid().optional(), worldId: identifier.optional() }),
  z.strictObject({ type: z.literal('forgetMemory'), id }),
  z.strictObject({ type: z.literal('editMemory'), id, text: z.string().trim().min(1).max(400) }),
])
export type AssistantCommand = z.infer<typeof assistantCommand>
export const assistantReply = z.strictObject({ reply: text, actions: z.array(assistantAction).max(4).default([]),
  memories: z.array(z.strictObject({ key: z.string().regex(/^[a-z][a-z0-9-]{1,47}$/), text: z.string().trim().min(1).max(400),
    scope: z.enum(['personal', 'project']), evidence: z.string().min(3).max(400) })).max(3).default([]),
})

/** The model proposes changes; the selected identity/version remain application-owned. */
export function assistantOutputSchema(selected?: { id: string; revision: number }) {
  const schema = z.toJSONSchema(assistantReply, { target: 'draft-7', io: 'input', reused: 'ref' })
  schema.required = ['reply', 'actions', 'memories']
  function resolve(value: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
    const seen = new Set<string>()
    while (value && typeof value.$ref === 'string' && value.$ref.startsWith('#/') && !seen.has(value.$ref)) {
      seen.add(value.$ref); let target: unknown = schema
      for (const part of value.$ref.slice(2).split('/')) target = target && typeof target === 'object' ? (target as Record<string, unknown>)[part.replaceAll('~1', '/').replaceAll('~0', '~')] : undefined
      value = target && typeof target === 'object' ? target as Record<string, unknown> : undefined
    }
    return value
  }
  function bind(value: unknown) {
    if (!value || typeof value !== 'object') return
    if (Array.isArray(value)) { value.forEach(bind); return }
    const node = value as Record<string, unknown>; const properties = node.properties as Record<string, Record<string, unknown>> | undefined
    if (properties && resolve(properties.type)?.const === 'amendSwarm') {
      const array = resolve(properties.recruits); const member = resolve(array?.items as Record<string, unknown> | undefined)
      const fields = member?.properties as Record<string, unknown> | undefined
      if (member && fields) {
        member.properties = { id: fields.id, agent: fields.agent, title: fields.title, brief: fields.brief, dependsOn: fields.dependsOn, ...Object.fromEntries(Object.entries(fields).filter(([key]) => !['id', 'agent', 'title', 'brief', 'dependsOn'].includes(key))) }
        member.required = ['id', 'agent', 'title', 'brief', 'dependsOn']
      }
    }
    if (selected && properties && ['amendSwarm', 'editSwarmAgent'].includes(String(resolve(properties.type)?.const))) {
      properties.runId = { type: 'string', const: selected.id }
      properties.revision = { type: 'integer', const: selected.revision }
    }
    Object.values(node).forEach(bind)
  }
  bind(schema); return schema
}
