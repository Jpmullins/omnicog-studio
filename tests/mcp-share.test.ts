import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer as httpServer } from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { TestContext } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import type { JWTPayload } from 'jose'
import { serve } from '../src/daemon/server.js'
import { mcpDraftScope, mcpDraftStatusSchema, mcpShareScope, swarmAppData, swarmAppRefresh, swarmAppUri } from "@omnicog/core/shared/mcp-swarm"
import type { McpShareConnection, SwarmViewUpdate } from "@omnicog/core/shared/mcp-swarm"
import { sample } from '../src/shared/templates.js'
import { exampleWorkspace } from "@omnicog/core/shared/workspace"

async function createDaemon(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'omnicog-mcp-share-'))
  const daemon = await serve(directory)
  t.after(async () => {
    await daemon.mcpShare.close()
    await daemon.engine.close()
    await new Promise<void>(resolve => daemon.server.close(() => resolve()))
    daemon.store.db.close()
    await rm(directory, { recursive: true, force: true })
  })
  return daemon
}

function post(connection: McpShareConnection, token?: string, origin?: string) {
  return fetch(connection.url, { method: 'POST', headers: {
    accept: 'application/json, text/event-stream', 'content-type': 'application/json',
    ...(token && { authorization: 'Bearer ' + token }), ...(origin && { origin }),
  }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })
}

test('Loopback MCP shares expose only the selected run and can be revoked', async t => {
  const daemon = await createDaemon(t)
  const run = { ...structuredClone(sample), id: randomUUID(), sample: undefined }
  const other = { ...structuredClone(run), id: randomUUID(), definition: { ...run.definition, name: 'Private unshared run' } }
  daemon.store.saveRun(run)
  daemon.store.saveRun(other)
  const workspaceId = randomUUID()
  daemon.store.saveWorkspace(workspaceId, exampleWorkspace)
  const { connection } = await daemon.mcpShare.command({ type: 'start', grant: { runId: run.id, workspaceId } })
  assert.ok(connection?.token)
  assert.equal(new URL(connection.url).hostname, '127.0.0.1')
  assert.equal((await post(connection)).status, 401)
  assert.equal((await post(connection, connection.token, 'https://unexpected.example')).status, 403)
  const client = new Client({ name: 'mcp-share-test', version: '1.0.0' })
  t.after(() => client.close())
  await client.connect(new StreamableHTTPClientTransport(new URL(connection.url), {
    requestInit: { headers: { authorization: 'Bearer ' + connection.token } },
  }))
  assert.deepEqual((await client.listTools()).tools.map(tool => tool.name).sort(), ['inspect_run', 'list_runs', 'observe_swarm', swarmAppRefresh].sort())
  assert.ok((await client.listResources()).resources.some(resource => resource.uri === swarmAppUri))
  const listed = await client.callTool({ name: 'list_runs' })
  assert.match(JSON.stringify(listed), new RegExp(run.id))
  assert.doesNotMatch(JSON.stringify(listed), /Private unshared run|"id": "sample"/)
  const initial = await client.callTool({ name: 'observe_swarm', arguments: {} })
  const view = initial._meta?.[swarmAppData] as SwarmViewUpdate
  assert.equal(view.id, run.id)
  assert.equal(view.data?.workspace?.name, exampleWorkspace.name)
  assert.deepEqual(initial.structuredContent, { id: run.id, name: run.definition.name, status: run.status })
  run.messages.push({ id: 20, at: new Date().toISOString(), from: 'coordinator', to: 'you', text: 'Updated over HTTP' })
  daemon.store.saveRun(run)
  const refreshed = await client.callTool({ name: swarmAppRefresh, arguments: { id: run.id, fingerprint: view.fingerprint } })
  assert.equal((refreshed._meta?.[swarmAppData] as SwarmViewUpdate).data?.observation.messages.at(-1)?.text, 'Updated over HTTP')
  assert.doesNotMatch(JSON.stringify(refreshed.structuredContent), /Updated over HTTP/)
  for (const id of [other.id, 'sample']) {
    const denied = await client.callTool({ name: 'inspect_run', arguments: { id } })
    assert.equal(denied.isError, true)
    assert.equal(denied._meta?.[swarmAppData], undefined)
  }
  assert.deepEqual(await daemon.mcpShare.command({ type: 'stop' }), {})
  await assert.rejects(post(connection, connection.token))
  const restart = await daemon.mcpShare.command({ type: 'start', grant: { runId: 'sample' } })
  assert.notEqual(restart.connection?.token, connection.token)
  assert.equal((await post(restart.connection!, connection.token)).status, 401)
})

test('OAuth MCP sharing enforces issuer, audience, subject, token type, expiry and scope', async t => {
  const daemon = await createDaemon(t)
  const listener = createServer()
  await new Promise<void>(resolve => listener.listen(0, '127.0.0.1', resolve))
  const address = listener.address()
  assert.ok(address && typeof address !== 'string')
  await new Promise<void>(resolve => listener.close(() => resolve()))
  const oauth = { resource: 'https://swarm.example.test/mcp', issuer: 'https://identity.example.test/tenant', subject: 'owner-subject', port: address.port }
  const { privateKey, publicKey } = await generateKeyPair('ES256')
  const key = { ...await exportJWK(publicKey), alg: 'ES256', kid: 'issuer-key' }
  const fetchReal = fetch
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input)
    if (!url.startsWith('https://identity.example.test/')) return fetchReal(input, init)
    calls.push(url)
    if (url.endsWith('/.well-known/openid-configuration')) return Response.json({ issuer: oauth.issuer, jwks_uri: oauth.issuer + '/jwks' })
    if (url.endsWith('/jwks')) return Response.json({ keys: [key] })
    return new Response(null, { status: 404 })
  })
  const { connection } = await daemon.mcpShare.command({ type: 'start', grant: { runId: 'sample', oauth } })
  assert.equal(connection?.token, undefined)
  assert.equal(connection?.resource, oauth.resource)
  const metadata = await fetch(new URL('/.well-known/oauth-protected-resource/mcp', connection!.url))
  assert.deepEqual(await metadata.json(), { resource: oauth.resource, authorization_servers: [oauth.issuer], scopes_supported: [mcpShareScope], bearer_methods_supported: ['header'] })
  const unauthorized = await post(connection!)
  assert.equal(unauthorized.status, 401)
  assert.match(unauthorized.headers.get('www-authenticate') ?? '', /https:\/\/swarm.example.test\/\.well-known\/oauth-protected-resource\/mcp/)
  const base = { iss: oauth.issuer, sub: oauth.subject, aud: oauth.resource, scope: mcpShareScope, exp: Math.floor(Date.now() / 1000) + 300 }
  const sign = (claims: Partial<JWTPayload> = {}, typ = 'at+jwt') => new SignJWT({ ...base, ...claims })
    .setProtectedHeader({ typ, kid: key.kid, alg: 'ES256' }).sign(privateKey)
  for (const claims of [{ aud: 'https://other.example.test' }, { iss: 'https://other.example.test' }, { sub: 'another-user' },
    { scope: 'swarm:write' }, { exp: 1 }, { nbf: base.exp }]) {
    assert.equal((await post(connection!, await sign(claims))).status, 401)
  }
  assert.equal((await post(connection!, await sign({}, 'JWT'))).status, 401)
  const badSignature = await new SignJWT(base).setProtectedHeader({ typ: 'at+jwt', kid: key.kid, alg: 'ES256' }).sign((await generateKeyPair('ES256')).privateKey)
  assert.equal((await post(connection!, badSignature)).status, 401)
  const client = new Client({ name: 'oauth-share-test', version: '1.0.0' })
  t.after(() => client.close())
  await client.connect(new StreamableHTTPClientTransport(new URL(connection!.url), {
    requestInit: { headers: { authorization: 'Bearer ' + await sign() } },
  }))
  const tools = (await client.listTools()).tools
  assert.deepEqual(tools.find(tool => tool.name === 'observe_swarm')?._meta?.securitySchemes, [{ type: 'oauth2', scopes: [mcpShareScope] }])
  assert.deepEqual((await client.callTool({ name: 'observe_swarm' })).structuredContent, { id: 'sample', name: sample.definition.name, status: sample.status })
  assert.deepEqual(calls, ['https://identity.example.test/.well-known/oauth-authorization-server/tenant', oauth.issuer + '/.well-known/openid-configuration', oauth.issuer + '/jwks'])

  await client.close()
  await daemon.mcpShare.command({ type: 'stop' })
  await new Promise<void>(resolve => listener.listen(0, '127.0.0.1', resolve))
  const draftsAddress = listener.address()
  assert.ok(draftsAddress && typeof draftsAddress !== 'string')
  await new Promise<void>(resolve => listener.close(() => resolve()))
  const drafts = (await daemon.mcpShare.command({ type: 'start', grant: {
    runId: 'sample', oauth: { ...oauth, port: draftsAddress.port }, acceptDrafts: true,
  } })).connection!
  const discovery = await fetch(new URL('/.well-known/oauth-protected-resource/mcp', drafts.url))
  assert.deepEqual((await discovery.json()).scopes_supported, [mcpShareScope, mcpDraftScope])
  const readOnly = new Client({ name: 'oauth-read-only', version: '1.0.0' })
  t.after(() => readOnly.close())
  await readOnly.connect(new StreamableHTTPClientTransport(new URL(drafts.url), {
    requestInit: { headers: { authorization: 'Bearer ' + await sign() } },
  }))
  assert.ok(!(await readOnly.listTools()).tools.some(tool => tool.name === 'draft_swarm'))
  assert.equal((await readOnly.callTool({ name: 'draft_swarm', arguments: { objective: 'Unavailable through this grant' } })).isError, true)
  const writer = new Client({ name: 'oauth-drafts', version: '1.0.0' })
  t.after(() => writer.close())
  await writer.connect(new StreamableHTTPClientTransport(new URL(drafts.url), {
    requestInit: { headers: { authorization: 'Bearer ' + await sign({ scope: mcpShareScope + ' ' + mcpDraftScope }) } },
  }))
  const intake = (await writer.listTools()).tools.find(tool => tool.name === 'draft_swarm')
  assert.deepEqual(intake?._meta?.securitySchemes, [{ type: 'oauth2', scopes: [mcpShareScope, mcpDraftScope] }])
  const proposed = await writer.callTool({ name: 'draft_swarm', arguments: { objective: 'Available to review' } })
  assert.equal(mcpDraftStatusSchema.parse(proposed.structuredContent).status, 'pending')
  assert.equal(daemon.store.snapshot().mcpDrafts?.length, 1)
  assert.equal(daemon.store.listRuns().length, 0)
})

test('An MCP draft reaches the desktop, runs once after approval, and stays inside the originating share', async t => {
  const daemon = await createDaemon(t)
  const prompts: string[] = []
  const model = httpServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    const prompt = JSON.parse(Buffer.concat(chunks).toString()).messages[0].content as string
    prompts.push(prompt)
    const text = prompt.startsWith('Recruit a small swarm') ? { name: 'MCP-originated swarm', briefing: 'Read the record.',
      workers: [{ agent: 'Reader', title: 'Read the identifier', brief: 'Report CAL-7812.' }] }
      : prompt.includes('Your agent ID is verifier.') ? { passed: true, report: 'Verified CAL-7812.' }
      : { action: 'report', report: 'CAL-7812' }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(text) } }] }))
  })
  await new Promise<void>(resolve => model.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    model.closeAllConnections()
    await new Promise<void>(resolve => model.close(() => resolve()))
  })
  const address = model.address()
  assert.ok(address && typeof address !== 'string')
  daemon.store.saveProvider({ id: 'local', name: 'Local', model: 'local-fixture', kind: 'compatible', baseUrl: 'http://127.0.0.1:' + address.port + '/v1' })

  async function share() {
    const { connection } = await daemon.mcpShare.command({ type: 'start', grant: { runId: 'sample', acceptDrafts: true } })
    assert.ok(connection?.token)
    const client = new Client({ name: 'draft-client', version: '1.0.0' })
    t.after(() => client.close())
    await client.connect(new StreamableHTTPClientTransport(new URL(connection.url), {
      requestInit: { headers: { authorization: 'Bearer ' + connection.token } },
    }))
    return client
  }
  const client = await share()
  const request = { objective: 'Read CAL-7812.', topology: 'hub', teamSize: 1 } as const
  const proposal = await client.callTool({ name: 'draft_swarm', arguments: request })
  const { id } = mcpDraftStatusSchema.parse(proposal.structuredContent)
  assert.deepEqual(proposal.structuredContent, { id, status: 'pending' })
  const draft = daemon.store.snapshot().mcpDrafts?.[0]
  assert.deepEqual(draft, { ...request, id, origin: 'http', createdAt: draft?.createdAt })
  assert.equal(prompts.length, 0)
  assert.deepEqual(daemon.store.listRuns(), [])
  const command = { type: 'launchSwarm', ...request, providerId: 'local', mcpDraftId: id } as const
  await assert.rejects(daemon.engine.command(command), /Review the MCP draft/)
  const reviewed = (await daemon.engine.command({ ...command, reviewOnly: true })).swarmPlan!
  const duplicate = (await daemon.engine.command({ ...command, reviewOnly: true })).swarmPlan!
  assert.equal(daemon.store.listRuns().length, 0)
  assert.ok(prompts.every(prompt => prompt.startsWith('Recruit a small swarm')))
  const { runId } = await daemon.engine.command({ type: 'startReviewedSwarm', planId: reviewed.id, edits: [] })
  assert.ok(runId)
  await assert.rejects(daemon.engine.command({ type: 'startReviewedSwarm', planId: duplicate.id, edits: [] }), /no longer awaiting review/)
  assert.equal(daemon.store.listRuns().length, 1)
  assert.deepEqual((await client.callTool({ name: 'swarm_draft_status', arguments: { id } })).structuredContent, { id, status: 'launched', runId })
  assert.match(JSON.stringify(await client.callTool({ name: 'list_runs' })), new RegExp(runId))
  const observed = await client.callTool({ name: 'observe_swarm', arguments: { id: runId } })
  assert.equal((observed._meta?.[swarmAppData] as SwarmViewUpdate).id, runId)
  const another = await client.callTool({ name: 'draft_swarm', arguments: { objective: 'A second draft' } })
  const dismissed = mcpDraftStatusSchema.parse(another.structuredContent)
  await daemon.engine.command({ type: 'dismissMcpDraft', id: dismissed.id })
  const afterDismiss = await client.callTool({ name: 'swarm_draft_status', arguments: { id: dismissed.id } })
  assert.equal(mcpDraftStatusSchema.parse(afterDismiss.structuredContent).status, 'dismissed')
  assert.deepEqual(daemon.store.snapshot().mcpDrafts, [])
  await client.close()
  await daemon.mcpShare.command({ type: 'stop' })
  const otherShare = await share()
  assert.equal((await otherShare.callTool({ name: 'swarm_draft_status', arguments: { id } })).isError, true)
  assert.equal((await otherShare.callTool({ name: 'inspect_run', arguments: { id: runId } })).isError, true)
})
