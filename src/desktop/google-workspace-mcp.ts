import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import type { Tool } from '@modelcontextprotocol/client'
import { z } from 'zod'
import type { AppArguments, GoogleWorkspaceService } from "@omnicog/core/shared/mcp-apps"
import { googleWorkspaceEndpoints } from "@omnicog/core/shared/mcp-apps"
import type { GoogleWorkspaceOAuth } from './google-workspace-oauth.js'

const protocolVersion = '2026-07-28'
const timeout = 25_000
const readTools: Record<GoogleWorkspaceService, ReadonlySet<string>> = {
  Drive: new Set(['download_file_content', 'get_file_metadata', 'get_file_permissions', 'get_shared_drive_metadata',
    'list_file_revisions', 'list_recent_files', 'list_shared_drives', 'read_file_content', 'search_files']),
  Docs: new Set(['read_doc']),
  Sheets: new Set(['get_spreadsheet', 'get_values']),
}
const labels = z.string().min(1).max(180)
const fields = z.object({
  title: z.string().max(600).optional(), enum: z.array(labels).max(8).optional(), enumNames: z.array(labels).max(8).optional(),
  oneOf: z.array(z.object({ const: labels, title: labels })).max(8).optional(),
})
export type WorkspaceApproval = {
  service: GoogleWorkspaceService; message: string; question?: string; choices: { id: string; label: string }[]; signal: AbortSignal
}
export type ReviewWorkspace = (approval: WorkspaceApproval) => Promise<string | undefined>

function approvalChoices(field: z.infer<typeof fields>) {
  return field.enum?.map((id, index) => ({ id, label: field.enumNames?.[index] ?? id }))
    ?? field.oneOf?.map(item => ({ id: item.const, label: item.title })) ?? []
}

export async function openGoogleWorkspaceService(service: GoogleWorkspaceService, authorization: GoogleWorkspaceOAuth,
  review: ReviewWorkspace, signal: AbortSignal) {
  const url = new URL(googleWorkspaceEndpoints[service])
  const client = new Client({ name: 'Omnicog', version: '0.1.0' }, {
    capabilities: { elicitation: { form: {} } }, versionNegotiation: { mode: { pin: protocolVersion } },
    inputRequired: { maxRounds: 3 }, listMaxPages: 20,
  })
  client.setRequestHandler('elicitation/create', async ({ params }, context) => {
    const requestSignal = AbortSignal.any([signal, context.mcpReq.signal])
    if (params.mode === 'url' || requestSignal.aborted) return { action: 'cancel' }
    const schema = params.requestedSchema
    const field = fields.safeParse(schema.properties.approval_choice)
    if (!field.success || Object.keys(schema.properties).length !== 1) return { action: 'cancel' }
    const choices = approvalChoices(field.data)
    if (!choices.length) return { action: 'cancel' }
    const selected = await review({ service, choices, question: field.data.title, message: params.message.slice(0, 6000), signal: requestSignal })
    if (requestSignal.aborted || !selected || !choices.some(choice => choice.id === selected)) return { action: 'cancel' }
    return { action: 'accept', content: { approval_choice: selected } }
  })
  try {
    await client.connect(new StreamableHTTPClientTransport(url, {
      fetch: authorization.fetch, requestInit: { redirect: 'error', signal }, protocolVersion,
    }), { signal, timeout })
    const listed = await client.listTools(undefined, { signal, timeout })
    const tools = listed.tools.filter(tool => readTools[service].has(tool.name) && !tool.annotations?.destructiveHint)
    if (!tools.length) throw new Error('Google ' + service + ' did not publish any read tools.')
    return {
      service, tools,
      call: (tool: Tool, args: AppArguments, signal: AbortSignal) => client.callTool({ name: tool.name, arguments: args },
        { toolDefinition: tool, signal, timeout }),
      close: () => client.close(),
    }
  } catch (cause) {
    await client.close().catch(() => undefined)
    throw cause
  }
}

export type GoogleWorkspaceConnection = Awaited<ReturnType<typeof openGoogleWorkspaceService>>
