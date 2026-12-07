import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import test from 'node:test'
import { McpApps } from '../src/desktop/mcp-apps.js'
import { McpConnectionStore } from '../src/desktop/mcp-connections.js'
import { googleWorkspaceEndpoints } from "@omnicog/core/shared/mcp-apps"
import type { GoogleWorkspaceService } from "@omnicog/core/shared/mcp-apps"

const protocol = '2026-07-28'
const scope = 'https://www.googleapis.com/auth/drive.readonly'
const toolNames = { Drive: 'search_files', Docs: 'read_doc', Sheets: 'get_values' }
const client = { id: 'omnicog-qa.apps.googleusercontent.com', secret: 'fixture-local-secret' }
const actionChoices = ['ALLOW_ONCE', 'ALLOW_OWNER_ALWAYS', 'DENY_ONCE']
const choiceLabels = ['Allow once', 'Always allow this owner', 'Do not allow']

test('one Google grant connects Drive, Docs, and Sheets, including stateless approval and shared reconnect', async t => {
  const reference = randomUUID()
  const approvals: string[] = []
  const executed: GoogleWorkspaceService[] = []
  const serviceMethods: [GoogleWorkspaceService, string][] = []
  const pending = new Map<string, unknown>()
  const decisions: (string | undefined)[] = ['ALLOW_ONCE', 'DENY_ONCE', undefined]
  let access = randomUUID(), refresh = randomUUID(), authorization: URL | undefined
  let consent = 0, exchanges = 0, refreshes = 0, sheetEnabled = true
  const service = createServer(async (request, reply) => {
    const name = request.url?.slice(1) as GoogleWorkspaceService
    if (request.headers.authorization !== 'Bearer ' + access) { reply.writeHead(401).end(); return }
    if (name === 'Sheets' && !sheetEnabled) { reply.writeHead(403).end(); return }
    if (request.method !== 'POST') { reply.writeHead(405).end(); return }
    const message = JSON.parse(await text(request))
    const parameters = message.params ?? {}
    const send = (result: unknown) => {
      const envelope = JSON.stringify({ jsonrpc: '2.0', id: message.id, result })
      const sse = name === 'Docs' && message.method === 'tools/call'
      reply.writeHead(200, { 'content-type': sse ? 'text/event-stream' : 'application/json' })
      reply.end(sse ? 'event: message\ndata: ' + envelope + '\n\n' : envelope)
    }
    serviceMethods.push([name, message.method])
    assert.equal(request.headers['mcp-protocol-version'], protocol)
    assert.equal(request.headers['mcp-method'], message.method)
    if (message.method === 'server/discover') {
      send({ supportedVersions: [protocol], capabilities: { tools: {} },
        _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'Google ' + name + ' fixture', version: '1.0.0' } } })
      return
    }
    assert.equal(parameters._meta['io.modelcontextprotocol/protocolVersion'], protocol)
    assert.equal(parameters._meta['io.modelcontextprotocol/clientInfo'].name, 'Omnicog')
    assert.deepEqual(parameters._meta['io.modelcontextprotocol/clientCapabilities'].elicitation, { form: {} })
    if (message.method === 'tools/list') {
      send({ resultType: 'complete', ttlMs: 60000, cacheScope: 'private', tools: [toolNames[name], 'trash_file', 'update_values'].map(name => ({
        name, inputSchema: { type: 'object', required: ['target'], properties: { target: { type: 'string' } } },
      })) })
      return
    }
    assert.equal(message.method, 'tools/call')
    assert.equal(parameters.name, toolNames[name])
    const args = { target: 'private QA record' }
    assert.deepEqual(parameters.arguments, args)
    if (name === 'Docs') {
      if (parameters.requestState === undefined) {
        const opaque = randomUUID() + '\n' + randomUUID()
        pending.set(opaque, parameters.arguments)
        send({ resultType: 'input_required', requestState: opaque, inputRequests: {
          approval_choice: { method: 'elicitation/create', params: { mode: 'form', message: 'Review the **fixture document**.',
            requestedSchema: { type: 'object', properties: { approval_choice: {
              type: 'string', title: 'Allow access to this document?', enum: actionChoices, enumNames: choiceLabels,
            } }, required: ['approval_choice'] },
          } },
        } })
        return
      }
      assert.deepEqual(pending.get(parameters.requestState), parameters.arguments)
      assert.ok(pending.delete(parameters.requestState))
      const choice = parameters.inputResponses.approval_choice
      if (choice.action === 'cancel' || choice.content?.approval_choice === 'DENY_ONCE') {
        send({ resultType: 'complete', isError: true, content: [{ type: 'text', text: 'Google access declined.' }] })
        return
      }
      assert.deepEqual(choice, { action: 'accept', content: { approval_choice: 'ALLOW_ONCE' } })
    }
    executed.push(name)
    send({ resultType: 'complete', content: [{ type: 'text', text: name + ' fixture result ' + reference }] })
  })
  await new Promise<void>(resolve => service.listen(0, '127.0.0.1', resolve))
  t.after(() => { service.closeAllConnections(); service.close() })
  const address = service.address()
  assert.ok(address && typeof address !== 'string')
  const realFetch = globalThis.fetch
  const routes = new Map<string, string>(Object.entries(googleWorkspaceEndpoints).map(([name, url]) => [url, name]))
  t.mock.method(globalThis, 'fetch', async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input)
    const route = routes.get(url.href)
    if (route) {
      assert.equal(init?.redirect, 'error')
      return realFetch('http://127.0.0.1:' + address.port + '/' + route, init)
    }
    if (url.href !== 'https://oauth2.googleapis.com/token') return realFetch(input, init)
    const form = init?.body as URLSearchParams
    assert.equal(form.get('client_id'), client.id)
    assert.equal(form.get('client_secret'), client.secret)
    if (form.get('grant_type') === 'refresh_token') {
      assert.equal(form.get('refresh_token'), refresh)
      refreshes++
      refresh = randomUUID()
      access = randomUUID()
    } else {
      exchanges++
      assert.equal(form.get('grant_type'), 'authorization_code')
      assert.equal(form.get('code'), 'approved-fixture-code')
      assert.equal(form.get('redirect_uri'), authorization?.searchParams.get('redirect_uri'))
      assert.equal(createHash('sha256').update(form.get('code_verifier')!).digest('base64url'), authorization?.searchParams.get('code_challenge'))
    }
    return Response.json({ access_token: access, refresh_token: refresh, expires_in: 3600, token_type: 'Bearer', scope })
  })
  const dir = await mkdtemp(join(tmpdir(), 'omnicog-google-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const metadata = join(dir, 'mcp-profiles.json')
  const secrets = new Map<string, string>()
  const store = new McpConnectionStore(metadata, { available: () => true, get: async id => secrets.get(id) ?? '',
    update: async (id, secret) => { if (secret) secrets.set(id, secret); else secrets.delete(id); return true },
  })
  const options = { store, changed: () => undefined }
  const browser = async (url: string) => {
    consent++
    authorization = new URL(url)
    assert.equal(authorization.origin + authorization.pathname, 'https://accounts.google.com/o/oauth2/v2/auth')
    assert.equal(authorization.searchParams.get('scope'), scope)
    assert.equal(authorization.searchParams.get('access_type'), 'offline')
    assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256')
    assert.equal(authorization.searchParams.has('client_secret'), false)
    const cb = new URL(authorization.searchParams.get('redirect_uri')!)
    cb.search = new URLSearchParams({ code: 'approved-fixture-code', state: 'wrong-state', iss: 'https://accounts.google.com' }).toString()
    assert.equal((await fetch(cb)).status, 404)
    cb.searchParams.set('state', authorization.searchParams.get('state')!)
    assert.equal((await fetch(cb)).status, 200)
  }
  const host = new McpApps(async request => { approvals.push(request.url); return true }, browser, options, async approval => {
    assert.equal(approval.service, 'Docs')
    assert.equal(approval.question, 'Allow access to this document?')
    assert.deepEqual(approval.choices.map(choice => choice.id), actionChoices)
    assert.deepEqual(approval.choices.map(choice => choice.label), choiceLabels)
    return decisions.shift()
  })
  const reopened = new McpApps(async () => true, browser, options)
  t.after(async () => { await host.close(); await reopened.close() })
  const [server] = (await host.command({ type: 'connectGoogleWorkspace', client })).servers!
  assert.equal(server.connector, 'google')
  assert.deepEqual(server.services, ['Drive', 'Docs', 'Sheets'])
  assert.deepEqual(server.tools?.map(tool => tool.name), ['drive.search_files', 'docs.read_doc', 'sheets.get_values'])
  assert.equal(exchanges, 1)
  assert.equal(consent, 1)
  assert.deepEqual(executed, [])
  const read = (name: string) => host.command({ type: 'runTool', serverId: server.id, name, args: { target: 'private QA record' } })
  await assert.rejects(read('drive.trash_file'), /not available/)
  for (const name of ['drive.search_files', 'docs.read_doc', 'sheets.get_values']) {
    const { capture } = await read(name)
    assert.ok(capture && 'source' in capture && capture.source.text.includes(reference))
  }
  assert.deepEqual(approvals, Object.values(googleWorkspaceEndpoints))
  assert.deepEqual(executed, ['Drive', 'Docs', 'Sheets'])
  for (const _decision of [0, 1]) {
    const { capture } = await read('docs.read_doc')
    assert.deepEqual(capture, { problem: 'Google access declined.' })
  }
  assert.deepEqual(executed, ['Drive', 'Docs', 'Sheets'])
  assert.equal(pending.size, 0)
  assert.equal(decisions.length, 0)
  const profile = await readFile(metadata, 'utf8')
  for (const credential of [access, refresh, client.secret]) assert.equal(profile.includes(credential), false)
  await host.close()

  access = randomUUID()
  sheetEnabled = false
  await reopened.restore()
  const [partial] = (await reopened.command({ type: 'list' })).servers!
  assert.equal(partial.id, server.id)
  assert.equal(partial.status, 'connected')
  assert.deepEqual(partial.services, ['Drive', 'Docs'])
  assert.match(partial.notice ?? '', /Unavailable: Sheets/)
  assert.equal(consent, 1)
  assert.equal(refreshes, 1)
  assert.equal((await store.credential(server.id))?.google?.refresh, refresh)
  assert.equal(serviceMethods.some(([, method]) => method === 'initialize'), false)
  sheetEnabled = true
  await reopened.command({ type: 'disconnect', serverId: server.id })
  const [ready] = (await reopened.command({ type: 'reconnect', serverId: server.id })).servers!
  assert.deepEqual(ready.services, ['Drive', 'Docs', 'Sheets'])
  assert.equal(consent, 1)
  await reopened.command({ type: 'forget', serverId: server.id })
  assert.equal(await store.credential(server.id), undefined)
})
