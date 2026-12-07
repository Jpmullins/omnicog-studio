import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { serve } from '../src/daemon/server.js'
import { swarmAppData, swarmAppRefresh, swarmAppUri } from "@omnicog/core/shared/mcp-swarm"
import type { SwarmViewUpdate } from "@omnicog/core/shared/mcp-swarm"
import { sample } from '../src/shared/templates.js'
import { exampleWorkspace } from "@omnicog/core/shared/workspace"

test('Closing MCP stdin releases the host process', async () => {
  const entry = new URL('../src/daemon/mcp.js', import.meta.url)
  const server = spawn(process.execPath, ['--input-type=module', '--eval', `
    import { runMcp } from ${JSON.stringify(entry.href)}
    const host = setInterval(() => {}, 1000)
    await runMcp(() => clearInterval(host))
  `], { stdio: ['pipe', 'ignore', 'inherit'], timeout: 5000 })
  const closed = once(server, 'close')
  server.stdin.end()
  assert.deepEqual(await closed, [0, null])
})

test('The MCP App refreshes a shared run without disclosing another run or putting board data in model content', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'omnicog-mcp-observation-'))
  const daemon = await serve(directory)
  const client = new Client({ name: 'swarm-view-test', version: '1.0.0' }, {
    capabilities: { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } },
  })
  try {
    const run = structuredClone(sample)
    delete run.sample
    run.id = randomUUID()
    daemon.store.saveRun(run)
    const otherId = randomUUID()
    daemon.store.saveRun({ ...run, id: otherId })
    const workspaceId = randomUUID()
    daemon.store.saveWorkspace(workspaceId, exampleWorkspace)

    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [fileURLToPath(new URL('../src/daemon/cli.js', import.meta.url)), 'mcp'],
      env: { OMNICOG_DATA_DIR: directory, OMNICOG_MCP_RUNS: run.id, OMNICOG_MCP_VIEW: workspaceId },
    }))
    const tools = (await client.listTools()).tools
    assert.equal(tools.find(tool => tool.name === 'observe_swarm')?._meta?.['ui/resourceUri'], swarmAppUri)
    assert.deepEqual(tools.find(tool => tool.name === swarmAppRefresh)?._meta?.ui, { resourceUri: swarmAppUri, visibility: ['app'] })
    assert.ok(!tools.some(tool => tool.name === 'start_swarm'))
    assert.ok((await client.listResources()).resources.some(resource => resource.uri === swarmAppUri))

    const initial = await client.callTool({ name: 'observe_swarm', arguments: {} })
    const opened = initial._meta?.[swarmAppData] as SwarmViewUpdate
    assert.equal(opened.id, run.id)
    assert.equal(opened.data?.workspace?.name, exampleWorkspace.name)
    assert.equal(opened.data?.observation.messages.length, run.messages.length)
    assert.deepEqual(initial.structuredContent, { id: run.id, name: run.definition.name, status: run.status })
    assert.doesNotMatch(JSON.stringify(initial.content), /Compare Ollama and LM Studio for an offline development workflow/)

    const refresh = () => client.callTool({ name: swarmAppRefresh, arguments: { id: run.id, fingerprint: opened.fingerprint } })
    assert.equal(((await refresh())._meta?.[swarmAppData] as SwarmViewUpdate).data, undefined)
    run.messages.push({ id: 8, at: new Date().toISOString(), from: 'coordinator', to: 'you', text: 'New shared board post.' })
    daemon.store.saveRun(run)
    const updated = (await refresh())._meta?.[swarmAppData] as SwarmViewUpdate
    assert.notEqual(updated.fingerprint, opened.fingerprint)
    assert.equal(updated.data?.observation.messages.at(-1)?.text, 'New shared board post.')

    const document = 'The approved internal release checklist.'
    run.definition.tasks.find(task => task.id === 'writer')!.purpose = 'deliverable'
    run.tasks.writer.output = document
    const at = new Date().toISOString()
    run.messages.push({ id: 9, at, from: 'coordinator', to: 'you', text: document + '\n\nVerification\nReviewed.' })
    daemon.store.saveRun(run)
    const published = await refresh()
    const publishedView = published._meta?.[swarmAppData] as SwarmViewUpdate
    assert.deepEqual(publishedView.data?.observation.deliverable, {
      taskId: 'writer', title: 'Compile the report', text: document, publishedAt: Date.parse(at),
    })
    assert.ok(!JSON.stringify(published.content).includes(document))
    assert.ok(!JSON.stringify(published.structuredContent).includes(document))

    const denied = await client.callTool({ name: swarmAppRefresh, arguments: { id: otherId } })
    assert.equal(denied.isError, true)
    assert.equal(denied._meta?.[swarmAppData], undefined)
  } finally {
    await client.close()
    await daemon.engine.close()
    await new Promise<void>(resolve => daemon.server.close(() => resolve()))
    daemon.store.db.close()
    await rm(directory, { recursive: true, force: true })
  }
})
