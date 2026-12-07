import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { AppServer, AppTool, McpCapture } from "@omnicog/core/shared/mcp-apps"
import { sourceTextLimit } from '../shared/protocol.js'

export function captureMcpResult(result: CallToolResult, server: AppServer, tool: AppTool): McpCapture {
  if (result.isError) return { problem: 'The MCP tool returned an error.' }
  const compact = JSON.stringify(result.structuredContent)
  const structured = JSON.stringify(result.structuredContent, null, 2)
  const textBlocks = (result.content ?? []).flatMap(block => block.type === 'text'
    && (!block.annotations?.audience || block.annotations.audience.includes('assistant'))
    && block.text.trim() !== compact && block.text.trim() !== structured ? [block.text] : [])
  const text = [...(structured ? [structured] : []), ...textBlocks].join('\n\n').trim()
  if (!text) return { problem: 'This tool returned no text or structured evidence to attach.' }
  if (text.length > sourceTextLimit) return { problem: 'This result exceeds the swarm source limit. Request a smaller result.' }
  return { source: {
    name: (server.name + ' · ' + tool.title).slice(0, 240), text,
    provenance: { kind: 'mcp', server: server.name, tool: tool.name, capturedAt: new Date().toISOString() },
  } }
}
