import { dirname, resolve } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { parseRecord, readJournalLines, replayJournal } from '../kernel/journal.js'
import { digest, identifier } from '../kernel/spec.js'

const maxJournalBytes = 32 * 1024 * 1024
const maxPageBytes = 256 * 1024
const manifestSchema = z.strictObject({
  version: z.literal(1),
  runs: z.array(z.strictObject({ id: identifier, head: digest, archive: z.string().trim().min(1).max(4096) })).min(1).max(64),
})
const sequence = z.number().int().min(0).max(200_000)
type Reader = (path: string, limit: number) => Promise<string>
const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
const show = (value: object) => ({ structuredContent: { ...value }, content: [{ type: 'text' as const, text: JSON.stringify(value) }] })

export async function organizationMcpServer(manifestPath: string, read: Reader) {
  const manifest = manifestSchema.parse(JSON.parse(await read(manifestPath, 256 * 1024)))
  const grants = new Map(manifest.runs.map(({ id, head, archive }) => [id, { head, path: resolve(dirname(manifestPath), archive) }]))
  if (grants.size !== manifest.runs.length) throw new Error('The institution grant includes duplicate run IDs.')
  const server = new McpServer({ name: 'merocosm-institution', version: '0.1.0' })

  async function inspect(id: string, head: string) {
    const pin = grants.get(id)
    if (!pin || head !== pin.head) throw new Error('This run or journal head is outside the connection grant.')
    try {
      const records = [...readJournalLines(await read(pin.path, maxJournalBytes))].map(parseRecord)
      const snapshot = replayJournal(records, head)
      if (snapshot.head.run !== id || (snapshot.state.status !== 'complete' && snapshot.state.status !== 'canceled'
        && snapshot.state.status !== 'budget-breached')) throw new Error('The journal is not closed.')
      return { records, snapshot }
    } catch {
      throw new Error('The granted institution journal could not be verified.')
    }
  }

  server.registerTool('list_institutional_runs', {
    description: 'List the run IDs and journal heads explicitly shared on this connection.',
    inputSchema: {}, annotations: readOnly,
  }, async () => show({ runs: manifest.runs.map(({ id, head }) => ({ id, head })) }))
  server.registerTool('inspect_institutional_run', {
    description: 'Read the evidence decision, artifact digest, resource use, and record count from a shared closed journal.',
    inputSchema: { id: identifier, head: digest }, annotations: readOnly,
  }, async ({ id, head }) => {
    const { snapshot: { state }, records } = await inspect(id, head)
    return show({ id, head, name: state.spec.name, status: state.status, artifact: state.artifact, specHash: state.specHash,
      decision: state.decision, forkedFrom: state.forkedFrom, spent: state.spent, events: records.length })
  })
  server.registerTool('read_institutional_events', {
    description: 'Read a bounded page of audit events from a shared closed journal. Pass the returned next sequence to continue.',
    inputSchema: { id: identifier, head: digest, after: sequence.default(0), limit: z.number().int().min(1).max(16).default(8) },
    annotations: readOnly,
  }, async ({ id, head, after, limit }) => {
    const { records } = await inspect(id, head)
    if (after > records.length) throw new Error('The cursor falls outside the shared journal.')
    const events = []
    let bytes = 0
    for (const record of records.slice(after, after + limit)) {
      bytes += Buffer.byteLength(JSON.stringify(record)) + 1
      if (bytes > maxPageBytes) break
      events.push(record)
    }
    if (!events.length && after < records.length) throw new Error('The record exceeds the MCP page limit. Use the pinned archive.')
    const next = after + events.length
    return show({ id, head, events, next: next < records.length ? next : null })
  })
  return server
}

export async function runOrganizationMcp(path: string, read: Reader) {
  const server = await organizationMcpServer(path, read)
  const closeOnEnd = () => { void server.close() }
  server.server.onclose = () => process.stdin.off('end', closeOnEnd)
  process.stdin.once('end', closeOnEnd)
  try {
    await server.connect(new StdioServerTransport())
  } catch (error) {
    process.stdin.off('end', closeOnEnd)
    throw error
  }
}
