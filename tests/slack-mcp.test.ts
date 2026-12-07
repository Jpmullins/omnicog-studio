import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'
import { McpApps } from '../src/desktop/mcp-apps.js'
import { McpConnectionStore } from '../src/desktop/mcp-connections.js'
import { slackCallbackPort, slackMcpEndpoint } from "@omnicog/core/shared/mcp-apps"

test('Slack uses a registered public client, restores a rotated token, and captures approved MCP results', async t => {
  const clientId = '123456789.987654321'
  const callback = 'http://localhost:' + slackCallbackPort + '/auth/callback'
  const requested = ['channels:history', 'channels:read', 'groups:history', 'groups:read', 'search:read.public', 'search:read.private']
  const fixtureReference = randomUUID()
  let signingIn: URL | undefined
  let approvals = 0, calls = 0, refreshed = 0, exchanges = 0
  let access = randomUUID(), refresh = randomUUID()
  const originalAccess = access
  const originalRefresh = refresh
  let extraScope = false
  const service = createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + access) { res.writeHead(401).end(); return }
    const server = new McpServer({ name: 'Slack test resource', version: '1.0.0' })
    server.registerTool('slack_read_thread', { inputSchema: { channel: z.string() } }, async ({ channel }) => {
      calls++
      assert.equal(channel, 'C0000000000')
      return { content: [{ type: 'text', text: 'Fixture thread ' + fixtureReference }] }
    })
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    res.once('close', () => void server.close())
    await server.connect(transport)
    await transport.handleRequest(req, res)
  })
  await new Promise<void>(resolve => service.listen(0, '127.0.0.1', resolve))
  t.after(() => { service.closeAllConnections(); service.close() })
  const address = service.address()
  assert.ok(address && typeof address !== 'string')
  const saved = new Map<string, string>()
  const dir = await mkdtemp(join(tmpdir(), 'omnicog-slack-oauth-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const metadata = join(dir, 'profiles.json')
  const store = new McpConnectionStore(metadata, { available: () => true, get: async id => saved.get(id) ?? '',
    update: async (id, value) => { if (value) saved.set(id, value); else saved.delete(id); return true },
  })
  const realFetch = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input)
    if (url.href === slackMcpEndpoint) return realFetch('http://127.0.0.1:' + address.port + '/mcp', init)
    if (url.href !== 'https://slack.com/api/oauth.v2.user.access') return realFetch(input, init)
    assert.equal(init?.redirect, 'error')
    const body = init!.body as URLSearchParams
    assert.equal(body.get('client_id'), clientId)
    assert.equal(body.has('client_secret'), false)
    if (body.get('grant_type') === 'authorization_code') {
      exchanges++
      assert.equal(body.get('redirect_uri'), callback)
      assert.equal(body.get('code'), 'fixture-code')
      assert.equal(createHash('sha256').update(body.get('code_verifier')!).digest('base64url'), signingIn?.searchParams.get('code_challenge'))
    } else {
      assert.equal(body.get('grant_type'), 'refresh_token')
      assert.equal(body.get('refresh_token'), refresh)
      assert.equal(body.has('code_verifier'), false)
      refreshed++
      access = randomUUID()
      refresh = randomUUID()
    }
    return Response.json({ ok: true, token_type: 'user', access_token: access, refresh_token: refresh, expires_in: 3600,
      authed_user: { scope: [...requested, ...(extraScope ? ['chat:write'] : [])].join(',') },
    })
  })
  const approve = async () => { approvals++; return true }
  const browser = async (address: string) => {
    signingIn = new URL(address)
    assert.equal(signingIn.origin + signingIn.pathname, 'https://slack.com/oauth/v2_user/authorize')
    assert.equal(signingIn.searchParams.get('redirect_uri'), callback)
    assert.equal(signingIn.searchParams.get('client_id'), clientId)
    assert.deepEqual(signingIn.searchParams.get('scope')?.split(','), requested)
    assert.equal(signingIn.searchParams.get('code_challenge_method'), 'S256')
    const back = new URL(callback)
    back.searchParams.set('code', 'fixture-code')
    back.searchParams.set('state', 'wrong-state')
    assert.equal((await fetch(back)).status, 404)
    back.searchParams.set('state', signingIn.searchParams.get('state')!)
    assert.equal((await fetch(back)).status, 200)
  }
  const host = new McpApps(approve, browser, { store, changed: () => undefined })
  const restored = new McpApps(approve, async () => { assert.fail('Restore must reuse the approved Slack app.') }, { store, changed: () => undefined })
  t.after(async () => { await host.close(); await restored.close() })
  const [server] = (await host.command({ type: 'connectSlack', clientId })).servers!
  assert.equal(server.connector, 'slack')
  assert.equal(server.status, 'connected')
  assert.equal(exchanges, 1)
  await assert.rejects(fetch(callback))
  assert.equal(approvals, 0)
  assert.equal(calls, 0)
  const result = await host.command({ type: 'runTool', serverId: server.id, name: 'slack_read_thread', args: { channel: 'C0000000000' } })
  assert.equal(approvals, 1)
  assert.equal(calls, 1)
  assert.ok(result.capture && 'source' in result.capture && result.capture.source.text.includes(fixtureReference))
  const profiles = await readFile(metadata, 'utf8')
  for (const value of [originalAccess, originalRefresh]) assert.equal(profiles.includes(value), false)

  access = randomUUID()
  const grant = randomUUID()
  const run = randomUUID()
  const lease = host.leaseTool(server.id + '/slack_read_thread')
  const pulls = await Promise.all(['Agent one', 'Agent two'].map(agent => lease.invoke({
    type: 'swarm-mcp-call', id: randomUUID(), grant, run, task: randomUUID(),
    agent, title: 'Read the approved thread', args: { channel: 'C0000000000' },
  }, AbortSignal.timeout(4000))))
  assert.equal(refreshed, 1)
  assert.equal(approvals, 3)
  assert.equal(calls, 3)
  assert.ok(pulls.every(pull => pull.status === 'captured' && pull.source.text.includes(fixtureReference)))

  await host.close()
  access = randomUUID()
  await restored.restore()
  assert.equal((await restored.command({ type: 'list' })).servers![0].status, 'connected')
  assert.equal(refreshed, 2)
  assert.equal(exchanges, 1)
  assert.equal((await store.credential(server.id))!.slack?.refresh, refresh)
  await restored.command({ type: 'forget', serverId: server.id })
  assert.equal(await store.credential(server.id), undefined)

  extraScope = true
  const fresh = new McpApps(approve, browser, { store, changed: () => undefined })
  t.after(() => fresh.close())
  await assert.rejects(fresh.command({ type: 'connectSlack', clientId }), /outside the requested read-only channel scopes/)
  assert.equal((await fresh.command({ type: 'list' })).servers!.length, 0)
})
