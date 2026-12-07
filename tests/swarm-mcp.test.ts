import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import test from 'node:test'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'
import { Engine } from '../src/daemon/engine.js'
import { Store } from '../src/daemon/store.js'
import { McpApps } from '../src/desktop/mcp-apps.js'
import { DesktopSwarmMcp } from '../src/desktop/swarm-mcp.js'
import { observationAt, observeRun } from "@omnicog/core/shared/observation"
import { readSwarmRecording, swarmRecording } from "@omnicog/core/shared/recording"
import type { SwarmMcpReader, SwarmMcpResult } from '../src/shared/swarm-mcp.js'

test('An approved live MCP result reaches workers, verifiers and portable replay', async t => {
  let allow = true
  const calls: string[] = []
  const approvals: Array<{ args: unknown; scope: unknown }> = []
  const prompts = new Map<string, string>()
  const apps = new McpApps(async ({ args, swarm }) => {
    approvals.push({ args, scope: swarm })
    assert.equal(calls.length, approvals.length - 1)
    return allow
  })
  const desktop = new DesktopSwarmMcp(apps)
  const channel: SwarmMcpReader = {
    call: (request, signal) => new Promise(resolve => {
      signal.throwIfAborted()
      void desktop.receive({ ...request, type: 'swarm-mcp-call', id: randomUUID() }, result => resolve(result.outcome))
    }),
    release: id => desktop.release(id),
  }
  const store = new Store(':memory:')
  const engine = new Engine(store, undefined, undefined, channel)
  const mcp = createServer(async (request, response) => {
    const server = new McpServer({ name: 'Lab instruments', version: '1.0.0' })
    server.registerTool('read_calibration', { title: 'Read calibration', inputSchema: { chamber: z.string() } }, async ({ chamber }) => {
      calls.push(chamber)
      await sleep(10)
      return { structuredContent: { reference: 'CAL-8174', chamber },
        content: [{ type: 'text', text: 'Internal receipt only', annotations: { audience: ['user'] } }], _meta: { key: 'private transport data' } }
    })
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    response.once('close', () => { void server.close() })
    await server.connect(transport)
    await transport.handleRequest(request, response)
  })
  const model = createServer(async (request, response) => {
    const parts: Buffer[] = []
    for await (const part of request) parts.push(part)
    const prompt: string = JSON.parse(Buffer.concat(parts).toString()).messages[0].content
    const scope = prompt.startsWith('Decide whether to request one live MCP tool call') ? 'proposal'
      : prompt.match(/Your agent ID is ([\w-]+)\./)?.[1] ?? 'planner'
    prompts.set(scope, prompt)
    const result = scope === 'proposal' ? (prompt.includes('Your previous response did not use the required format')
      ? { arguments: { chamber: 'Cedar' } } : { chamber: 'Cedar' })
      : scope === 'planner' ? { name: 'Calibrations', briefing: 'Check Cedar.', workers: [
        { agent: 'Reader', title: 'Cedar reference', brief: 'Request and report the exact calibration reference.' },
      ] }
      : scope === 'agent-1' ? { action: 'report', report: 'Cedar uses CAL-8174.' }
      : { passed: true, report: 'Confirmed CAL-8174 against the tool result.' }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(result) } }] }))
  })
  async function address(server: typeof mcp) {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    return `http://127.0.0.1:${address.port}`
  }
  t.after(async () => {
    await engine.close()
    desktop.close()
    await apps.close()
    for (const server of [model, mcp]) {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
    store.db.close()
  })
  const [mcpUrl, modelUrl] = await Promise.all([address(mcp), address(model)])
  const connected = await apps.command({ type: 'connect', url: mcpUrl + '/mcp' })
  const [tool] = connected.servers![0].tools!
  const grant = desktop.grant(tool.id)
  store.saveProvider({ id: 'fixture', name: 'Fixture', kind: 'compatible', model: 'fixture', baseUrl: modelUrl + '/v1' })
  const { runId } = await engine.command({ type: 'launchSwarm', providerId: 'fixture', teamSize: 1,
    objective: 'Check Cedar calibration.', liveMcpTool: tool.id, mcpGrant: grant })
  assert.ok(runId)
  for (let poll = 0; poll < 150 && store.getRun(runId)?.status === 'running'; poll++) await sleep(10)
  const run = store.getRun(runId)!
  assert.equal(run.status, 'complete')
  assert.equal(run.tasks.verifier.verified, true)
  assert.deepEqual(approvals, [{ args: { chamber: 'Cedar' }, scope: { title: 'Calibrations', agent: 'Reader' } }])
  assert.deepEqual(calls, ['Cedar'])
  assert.match(prompts.get('proposal')!, /Tool input schema:.*"chamber"/)
  assert.match(prompts.get('proposal')!, /Your previous response did not use the required format/)
  for (const id of ['agent-1', 'verifier']) {
    assert.match(prompts.get(id)!, /Live MCP evidence:.*CAL-8174/)
    assert.doesNotMatch(prompts.get(id)!, /Internal receipt only|private transport data/)
  }
  const recorded = readSwarmRecording(JSON.stringify(swarmRecording(observeRun(run), run.definition))).observation
  const [receipt] = recorded.mcpReceipts!
  assert.equal(receipt.status, 'captured')
  assert.match(receipt.source!.text, /CAL-8174/)
  assert.deepEqual(observationAt(recorded, receipt.requestedAt - 1).mcpReceipts, [])
  const pending = observationAt(recorded, receipt.requestedAt).mcpReceipts![0]
  assert.equal(pending.status, 'pending')
  assert.equal(pending.source, undefined)
  assert.equal(observationAt(recorded, receipt.finishedAt!).mcpReceipts![0].source?.text, receipt.source?.text)

  allow = false
  const declined = desktop.grant(tool.id)
  const request = { type: 'swarm-mcp-call', grant: declined.id, run: randomUUID(), task: 'agent-1',
    agent: 'Reader', title: 'Second run', args: { chamber: 'Orchard' } }
  function ask(update: Record<string, string> = {}) {
    return new Promise<SwarmMcpResult>(resolve => { void desktop.receive({ ...request, ...update, id: randomUUID() }, resolve) })
  }
  assert.equal((await ask()).outcome.status, 'declined')
  assert.equal((await ask()).outcome.status, 'unavailable')
  assert.equal((await ask({ run: randomUUID(), task: 'agent-2' })).outcome.status, 'unavailable')
  assert.deepEqual(calls, ['Cedar'])
  assert.equal(approvals.length, 2)

  run.status = 'paused'
  run.mcpReceipts!['agent-1'] = pending
  store.saveRun(run)
  const restarted = new Engine(store, undefined, undefined, channel)
  const interrupted = store.getRun(runId)?.mcpReceipts?.['agent-1']
  assert.equal(interrupted?.status, 'unavailable')
  assert.match(interrupted?.detail ?? '', /restarted before it could confirm/)
  assert.equal(interrupted?.source, undefined)
  assert.deepEqual(calls, ['Cedar'])
  await restarted.close()
})
