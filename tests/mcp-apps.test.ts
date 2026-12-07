import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { McpApps } from '../src/desktop/mcp-apps.js'

test('MCP Apps discover tools, fetch HTML, and scope permission to the active app connection', async () => {
  const calls: string[] = []
  const approvals: string[] = []
  let allow = false
  let pauseResource: (() => Promise<void>) | undefined
  const host = new McpApps(async request => { approvals.push(request.name); return allow })
  const uri = 'ui://review-app/panel.html'
  const html = '<main>Review station</main>'
  const service = createServer(async (request, response) => {
    const server = new McpServer({ name: 'Review tools', version: '1.0.0' })
    for (const [name, visibility] of [['review', ['model', 'app']], ['refresh', ['app']], ['private', ['model']]] as const) {
      registerAppTool(server, name, { _meta: { ui: { resourceUri: uri, visibility: [...visibility] } }, inputSchema: {} }, async () => {
        calls.push(name)
        return { content: [{ type: 'text', text: name }] }
      })
    }
    server.registerTool('read_manifest', { title: 'Manifest', inputSchema: {} }, async () => {
      calls.push('read_manifest')
      return {
        structuredContent: { revision: 'mcp-71' },
        content: [
          { type: 'text', text: '{"revision":"mcp-71"}' },
          { type: 'text', text: 'Visible note', _meta: { hidden: 'BLOCK_METADATA' } },
          { type: 'text', text: 'BLOCK_USER_ONLY', annotations: { audience: ['user'] } },
        ],
        _meta: { hidden: 'BLOCK_RESULT_METADATA' },
      }
    })
    registerAppResource(server, 'review-panel', uri, { mimeType: RESOURCE_MIME_TYPE }, async () => {
      await pauseResource?.()
      return { contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: html }] }
    })
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    response.once('close', () => { void server.close() })
    await server.connect(transport)
    await transport.handleRequest(request, response)
  })
  await new Promise<void>(resolve => service.listen(0, '127.0.0.1', resolve))
  try {
    const address = service.address()
    assert.ok(address && typeof address !== 'string')
    const result = await host.command({ type: 'connect', url: 'http://127.0.0.1:' + address.port + '/mcp' })
    const [server] = result.servers!
    assert.equal(server.name, 'Review tools')
    assert.deepEqual(server.apps.map(app => app.name), ['review', 'private'])
    assert.deepEqual(server.tools?.map(tool => tool.name), ['read_manifest'])
    const view = (await host.command({ type: 'load', appId: server.apps[0].id })).view!
    assert.equal(view.html, html)
    assert.deepEqual(calls, [])
    const proxy = host.handleProxy(new Request(view.proxyUrl))
    assert.equal(proxy.status, 200)
    assert.match(proxy.headers.get('content-security-policy')!, /default-src 'none'/)
    assert.match(await proxy.text(), /setAttribute\('sandbox', 'allow-scripts'\)/)
    const start = () => host.command({ type: 'start', instance: view.instance, args: {} })
    const [opened, same] = await Promise.all([start(), start()])
    assert.deepEqual(calls, ['review'])
    assert.deepEqual(opened.capture, same.capture)
    assert.equal(opened.capture && 'source' in opened.capture ? opened.capture.source.text : undefined, 'review')
    const call = (name: string) => host.command({ type: 'tool', instance: view.instance, name, args: {} })
    await assert.rejects(call('private'), /not available/)
    await assert.rejects(call('unlisted'), /not available/)
    assert.deepEqual(approvals, [])
    await assert.rejects(call('refresh'), /declined/)
    assert.deepEqual(calls, ['review'])
    allow = true
    const refreshed = await call('refresh')
    assert.deepEqual(refreshed.tool?.content, [{ type: 'text', text: 'refresh' }])
    assert.equal(refreshed.capture, undefined)
    assert.deepEqual(calls, ['review', 'refresh'])
    const direct = { type: 'runTool' as const, serverId: server.id, name: 'read_manifest', args: {} }
    await assert.rejects(host.command({ ...direct, name: 'refresh' }), /not available/)
    allow = false
    await assert.rejects(host.command(direct), /declined/)
    assert.deepEqual(calls, ['review', 'refresh'])
    allow = true
    const captured = await host.command(direct)
    assert.equal(captured.tool, undefined)
    assert.ok(captured.capture && 'source' in captured.capture)
    assert.deepEqual(captured.capture.source.provenance?.tool, 'read_manifest')
    assert.equal(captured.capture.source.text, '{\n  "revision": "mcp-71"\n}\n\nVisible note')
    assert.deepEqual(calls, ['review', 'refresh', 'read_manifest'])
    let beginRead!: () => void
    let finishRead!: () => void
    const readStarted = new Promise<void>(resolve => { beginRead = resolve })
    const readCanFinish = new Promise<void>(resolve => { finishRead = resolve })
    pauseResource = () => { beginRead(); return readCanFinish }
    const discarded = assert.rejects(host.command({ type: 'load', appId: server.apps[0].id }), /app session changed/)
    await readStarted
    host.resetViewSessions()
    finishRead()
    await discarded
    await assert.rejects(call('refresh'), /session has closed/)
    assert.equal(host.handleProxy(new Request(view.proxyUrl)).status, 404)
    const afterReset = (await host.command(direct)).capture
    assert.ok(afterReset && 'source' in afterReset)
    assert.equal(afterReset.source.text, captured.capture.source.text)
    const reopened = (await host.command({ type: 'load', appId: server.apps[0].id })).view!
    assert.notEqual(reopened.instance, view.instance)
    assert.equal(host.handleProxy(new Request(reopened.proxyUrl)).status, 200)
    await host.command({ type: 'disconnect', serverId: server.id })
    await assert.rejects(call('refresh'), /session has closed/)
    assert.equal(host.handleProxy(new Request(reopened.proxyUrl)).status, 404)
  } finally {
    await host.close()
    service.closeAllConnections()
    await new Promise<void>(resolve => service.close(() => resolve()))
  }
})
