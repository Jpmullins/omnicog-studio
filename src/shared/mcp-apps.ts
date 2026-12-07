import { z } from 'zod'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { McpSwarmSource } from './protocol.js'

export const mcpToolId = z.string().min(3).max(256)
export const linearMcpEndpoint = 'https://mcp.linear.app/mcp/readonly'
export const slackMcpEndpoint = 'https://mcp.slack.com/mcp'
export const slackCallbackPort = 53683
export const slackClientId = z.string().trim().regex(/^\d{1,32}\.\d{1,32}$/, 'Enter the Client ID shown in your Slack app’s settings.')
export const googleWorkspaceEndpoints = {
  Drive: 'https://drivemcp.googleapis.com/mcp/v1',
  Docs: 'https://docsmcp.googleapis.com/mcp/v1',
  Sheets: 'https://sheetsmcp.googleapis.com/mcp/v1',
} as const
export type GoogleWorkspaceService = keyof typeof googleWorkspaceEndpoints
export const googleWorkspaceClient = z.strictObject({
  id: z.string().trim().max(256).regex(/^[\w-]+\.apps\.googleusercontent\.com$/, 'Enter the Client ID for your Google desktop OAuth app.'),
  secret: z.string().trim().min(1).max(256).optional(),
})
const instance = z.uuid()
const args = z.record(z.string(), z.json()).refine(value => JSON.stringify(value).length <= 24_000, 'Tool arguments exceed 24 KB.')
export const swarmToolArguments = args.refine(value => JSON.stringify(value).length <= 2400, 'Swarm tool arguments exceed 2,400 characters.')
const serverId = z.string().regex(/^[a-f0-9]{64}$/)
const toolName = z.string().min(1).max(128)

export const mcpGrantSchema = z.strictObject({
  id: z.uuid(),
  tool: z.strictObject({
    id: mcpToolId, server: z.string().min(1).max(120), name: toolName, title: z.string().min(1).max(120),
    description: z.string().max(600).optional(), inputSchema: z.string().min(2).max(16000),
  }),
})
export type McpGrant = z.infer<typeof mcpGrantSchema>

export const appCommandSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('list') }),
  z.strictObject({ type: z.literal('connect'), url: z.url({ protocol: /^https?$/ }).max(2048), token: z.string().trim().max(8192).optional(), attempt: z.uuid().optional(), remember: z.boolean().optional(), serverId: serverId.optional() }),
  z.strictObject({ type: z.literal('connectLinear'), attempt: z.uuid().optional() }),
  z.strictObject({ type: z.literal('connectSlack'), clientId: slackClientId.optional(), attempt: z.uuid().optional() }),
  z.strictObject({ type: z.literal('connectGoogleWorkspace'), client: googleWorkspaceClient.optional(), attempt: z.uuid().optional() }),
  z.strictObject({ type: z.literal('reconnect'), serverId, attempt: z.uuid().optional() }),
  z.strictObject({ type: z.literal('cancelConnect'), attempt: z.uuid() }),
  z.strictObject({ type: z.literal('disconnect'), serverId }),
  z.strictObject({ type: z.literal('forget'), serverId }),
  z.strictObject({ type: z.literal('load'), appId: mcpToolId }),
  z.strictObject({ type: z.literal('start'), instance, args }),
  z.strictObject({ type: z.literal('tool'), instance, name: toolName, args }),
  z.strictObject({ type: z.literal('runTool'), serverId, name: toolName, args }),
  z.strictObject({ type: z.literal('close'), instance }),
])

export type AppCommand = z.infer<typeof appCommandSchema>
export type AppTool = { id: string; name: string; title: string; description?: string; input: { properties?: Record<string, unknown>; required?: string[] } }
export type AppServer = {
  id: string; name: string; endpoint: string; apps: AppTool[]
  tools?: AppTool[]
  status?: 'connecting' | 'connected' | 'disconnected'
  saved?: boolean
  connector?: 'slack' | 'google'
  services?: GoogleWorkspaceService[]
  needs?: 'endpoint' | 'token'
  notice?: string
}
export type AppView = { instance: string; proxyUrl: string; html: string }
export type McpCapture = { source: McpSwarmSource } | { problem: string }
export type AppResult = { servers?: AppServer[]; slackConfigured?: boolean; googleWorkspaceConfigured?: boolean;
  view?: AppView; tool?: CallToolResult; capture?: McpCapture }
export type AppArguments = z.infer<typeof args>
