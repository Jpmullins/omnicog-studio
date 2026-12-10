import { z } from 'zod'
import type { Observation } from './observation.js'
import type { RunStatus } from './protocol.js'
import { swarmTeamSizeSchema, swarmTopologySchema } from './topology.js'
import type { Workspace } from './workspace.js'

export const swarmAppUri = 'ui://merocosm/swarm.html'
export const swarmAppRefresh = 'refresh_swarm_view'
export const swarmAppData = 'merocosm/swarm-view'
export const swarmRunId = z.union([z.uuid(), z.literal('sample')])
export const swarmViewGrant = z.strictObject({
  runId: swarmRunId.optional(),
  workspaceId: z.uuid().optional(),
  acceptDrafts: z.literal(true).optional(),
})
export type SwarmViewGrant = z.infer<typeof swarmViewGrant>

export const mcpDraftInput = z.strictObject({
  objective: z.string().trim().min(1).max(12000),
  topology: swarmTopologySchema.optional(),
  teamSize: swarmTeamSizeSchema.optional(),
})
export type McpDraftInput = z.infer<typeof mcpDraftInput>
export type McpDraftOrigin = 'plugin' | 'http'
export type McpSwarmDraft = McpDraftInput & { id: string; origin: McpDraftOrigin; createdAt: string }
export const mcpDraftStatusSchema = z.object({ id: z.uuid(), status: z.enum(['pending', 'dismissed', 'launched', 'removed']), runId: z.uuid().optional() })
export type McpDraftStatus = z.infer<typeof mcpDraftStatusSchema>
export const mcpDraftRequest = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('submit'), scope: z.uuid(), draft: mcpDraftInput }),
  z.strictObject({ type: z.literal('status'), scope: z.uuid(), id: z.uuid() }),
  z.strictObject({ type: z.literal('runs'), scope: z.uuid() }),
])

const httpsUrl = z.string().trim().max(512).pipe(z.url({ protocol: /^https$/ })).refine(value => {
  const url = new URL(value)
  return !url.username && !url.password && !url.href.includes('?') && !url.href.includes('#')
}, 'Use an HTTPS URL without credentials, a query, or a fragment.')

export const mcpShareScope = 'swarm:read'
export const mcpDraftScope = 'swarm:draft'
export const mcpShareOAuth = z.strictObject({
  resource: httpsUrl.refine(value => new URL(value).pathname === '/mcp', 'The public MCP endpoint must end in /mcp.').transform(value => new URL(value).href),
  issuer: httpsUrl,
  subject: z.string().trim().min(1).max(512),
  port: z.number().int().min(1024).max(65535),
})
export const mcpShareGrant = swarmViewGrant.extend({ runId: swarmRunId, oauth: mcpShareOAuth.optional() })
export const mcpShareCommand = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('start'), grant: mcpShareGrant }),
  z.strictObject({ type: z.literal('status') }),
  z.strictObject({ type: z.literal('stop') }),
])
export type McpShareCommand = z.infer<typeof mcpShareCommand>
export type McpShareGrant = z.infer<typeof mcpShareGrant>
export type McpShareConnection = {
  url: string; runId: string; workspaceId?: string; token?: string; resource?: string; acceptDrafts?: true
}

export type SwarmViewData = {
  observation: Observation
  status: RunStatus
  workspace?: Workspace
}

export type SwarmViewUpdate = {
  id: string
  fingerprint: string
  data?: SwarmViewData
}
