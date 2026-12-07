import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import express from 'express'
import { z } from 'zod'
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server'
import { getOAuthProtectedResourceMetadataUrl, createOAuthMetadata, mcpAuthRouter } from '@modelcontextprotocol/sdk/server/auth/router.js'
import { InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js'
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js'
import type { AuthorizationParams, OAuthServerProvider } from '@modelcontextprotocol/sdk/server/auth/provider.js'
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { McpApps } from '../src/desktop/mcp-apps.js'
import { McpConnectionStore } from '../src/desktop/mcp-connections.js'
import { linearMcpEndpoint } from "@omnicog/core/shared/mcp-apps"

async function oauthServer(linear = false) {
  const app = express()
  const http = createServer(app)
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve))
  const address = http.address()
  assert.ok(address && typeof address !== 'string')
  const local = new URL('http://127.0.0.1:' + address.port)
  const issuerUrl = linear ? new URL(linearMcpEndpoint).origin : local
  const issuerAddress = new URL(issuerUrl)
  const resourceServerUrl = new URL(linear ? linearMcpEndpoint : '/mcp', issuerUrl)
  const readScope = linear ? 'read' : 'apps:read'
  const clients = new Map<string, OAuthClientInformationFull>()
  const codes = new Map<string, { clientId: string; params: AuthorizationParams }>()
  const audit = { exchanges: 0, refreshes: 0, access: 0, registration: [] as OAuthClientInformationFull[] }
  let accessToken: string | undefined
  let refreshToken: string | undefined
  let owner: string | undefined
  let advertisedIssuer = issuerAddress.href
  function credentials(clientId: string) {
    owner = clientId
    accessToken = randomUUID()
    refreshToken = randomUUID()
    return { access_token: accessToken, refresh_token: refreshToken, token_type: 'Bearer', expires_in: 3600 }
  }
  const provider: OAuthServerProvider = {
    clientsStore: {
      getClient: id => clients.get(id),
      registerClient: registered => {
        const client = { ...registered, client_id: randomUUID() }
        clients.set(client.client_id, client)
        audit.registration.push(client)
        return client
      },
    },
    async authorize(client, params, response) {
      assert.equal(params.resource?.href, resourceServerUrl.href)
      assert.deepEqual(params.scopes, [readScope])
      const code = randomUUID()
      codes.set(code, { clientId: client.client_id, params })
      const callback = new URL(params.redirectUri)
      callback.search = new URLSearchParams({ code, state: params.state!, iss: issuerAddress.href }).toString()
      response.redirect(callback.href)
    },
    async challengeForAuthorizationCode(_client, code) { return codes.get(code)!.params.codeChallenge },
    async exchangeAuthorizationCode(client, code, _verifier, redirectUri, resource) {
      const entry = codes.get(code)!
      assert.equal(entry.clientId, client.client_id)
      assert.equal(entry.params.redirectUri, redirectUri)
      assert.equal(resource?.href, resourceServerUrl.href)
      codes.delete(code)
      audit.exchanges++
      return credentials(client.client_id)
    },
    async exchangeRefreshToken(client, token, _scopes, resource) {
      assert.equal(client.client_id, owner)
      assert.equal(token, refreshToken)
      assert.equal(resource?.href, resourceServerUrl.href)
      audit.refreshes++
      return credentials(client.client_id)
    },
    async verifyAccessToken(token) {
      if (!accessToken || token !== accessToken) throw new InvalidTokenError('Invalid access token')
      audit.access++
      return { token, clientId: owner!, resource: resourceServerUrl, scopes: [readScope], expiresAt: Math.floor(Date.now() / 1000) + 3600 }
    },
  }
  const options = { provider, issuerUrl: issuerAddress, resourceServerUrl, scopesSupported: [readScope] }
  app.get('/.well-known/oauth-authorization-server', (_req, response) => response.json({
    ...createOAuthMetadata(options), authorization_response_iss_parameter_supported: true,
  }))
  app.get('/.well-known/oauth-protected-resource' + resourceServerUrl.pathname, (_req, response) => response.json({
    resource: resourceServerUrl.href, authorization_servers: [advertisedIssuer], scopes_supported: [readScope],
  }))
  app.use(mcpAuthRouter(options))
  if (linear) app.use(resourceServerUrl.pathname, (request, response, next) => {
    if (request.headers.authorization) return next()
    response.set('WWW-Authenticate', 'Bearer resource_metadata="' + getOAuthProtectedResourceMetadataUrl(resourceServerUrl) + '", scope="read write"')
      .status(401).json({ error: 'invalid_token' })
  })
  app.use(resourceServerUrl.pathname, requireBearerAuth({ verifier: provider, expectedResource: resourceServerUrl,
    requiredScopes: [readScope], resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(resourceServerUrl) }))
  app.post(resourceServerUrl.pathname, express.json(), async (request, response) => {
    const server = new McpServer({ name: 'Protected review tools', version: '1.0.0' })
    const uri = 'ui://protected-review/main.html'
    registerAppResource(server, 'review', uri, { mimeType: RESOURCE_MIME_TYPE }, async () => ({
      contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: '<main>Protected review</main>' }],
    }))
    registerAppTool(server, 'review', { _meta: { ui: { resourceUri: uri } }, inputSchema: {} },
      async () => ({ content: [{ type: 'text', text: 'Verified session' }] }))
    if (linear) server.registerTool('get_issue', { title: 'Get issue', inputSchema: { id: z.string() } },
      async ({ id }) => ({ content: [{ type: 'text', text: 'Fixture issue ' + id }] }))
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    response.once('close', () => { void server.close() })
    await server.connect(transport)
    await transport.handleRequest(request, response, request.body)
  })
  return {
    url: resourceServerUrl.href, audit, local,
    delegateAuthorization(issuer: string) { advertisedIssuer = issuer },
    expire() { accessToken = undefined },
    async close() {
      http.closeAllConnections()
      await new Promise<void>(resolve => http.close(() => resolve()))
    },
  }
}

test('MCP Apps signs in with PKCE and a resource-bound token, then refreshes the protected connection', async () => {
  const service = await oauthServer()
  let opening: URL | undefined
  const host = new McpApps(async () => true, async address => {
    opening = new URL(address)
    assert.equal(opening.searchParams.get('code_challenge_method'), 'S256')
    assert.ok(opening.searchParams.get('code_challenge'))
    assert.equal(opening.searchParams.get('resource'), service.url)
    const response = await fetch(opening, { redirect: 'manual' })
    assert.equal(response.status, 302)
    const callback = new URL(response.headers.get('location')!)
    const valid = new URL(callback)
    callback.searchParams.set('state', 'wrong')
    assert.equal((await fetch(callback)).status, 404)
    assert.equal((await fetch(valid)).status, 200)
  })
  try {
    const { servers } = await host.command({ type: 'connect', url: service.url })
    const [server] = servers!
    assert.equal(server.name, 'Protected review tools')
    assert.equal(server.apps.length, 1)
    assert.equal(service.audit.registration[0].token_endpoint_auth_method, 'none')
    assert.equal(service.audit.exchanges, 1)
    assert.ok(service.audit.access > 0)
    assert.ok(!JSON.stringify(servers).includes('access_token'))
    await assert.rejects(fetch(opening!.searchParams.get('redirect_uri')!))
    service.expire()
    const [{ view }, second] = await Promise.all([
      host.command({ type: 'load', appId: server.apps[0].id }),
      host.command({ type: 'load', appId: server.apps[0].id }),
    ])
    assert.equal(view?.html, '<main>Protected review</main>')
    assert.equal(second.view?.html, view?.html)
    assert.equal(service.audit.refreshes, 1)
    const result = await host.command({ type: 'start', instance: view!.instance, args: {} })
    assert.deepEqual(result.tool?.content, [{ type: 'text', text: 'Verified session' }])
  } finally {
    await host.close()
    await service.close()
  }
})

test('The Linear shortcut uses the official read-only resource, omits write scope, and captures an approved tool result', async t => {
  const service = await oauthServer(true)
  const directory = await mkdtemp(join(tmpdir(), 'omnicog-linear-profile-'))
  const tokens = new Map<string, string>()
  const store = new McpConnectionStore(join(directory, 'connections.json'), {
    available: () => true, get: async id => tokens.get(id) ?? '',
    update: async (id, secret) => { if (secret) tokens.set(id, secret); else tokens.delete(id); return true },
  })
  const fetchOriginal = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (input: string | URL, init?: RequestInit) => {
    const url = new URL(input)
    return fetchOriginal(url.origin === new URL(linearMcpEndpoint).origin ? new URL(url.pathname + url.search, service.local) : input, init)
  })
  const challenge = await fetch(linearMcpEndpoint, { method: 'POST' })
  assert.match(challenge.headers.get('www-authenticate') ?? '', /scope="read write"/)
  await challenge.body?.cancel()
  let approvals = 0
  let opened = 0
  const host = new McpApps(async ({ args }) => {
    assert.deepEqual(args, { id: 'QA-17' })
    approvals++
    return true
  }, async address => {
    opened++
    const authorization = new URL(address)
    assert.equal(authorization.searchParams.get('scope'), 'read')
    assert.equal(authorization.searchParams.get('resource'), linearMcpEndpoint)
    assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256')
    const response = await fetch(authorization, { redirect: 'manual' })
    assert.equal(response.status, 302)
    assert.equal((await fetch(response.headers.get('location')!)).status, 200)
  }, { store, changed: () => undefined })
  try {
    const [server] = (await host.command({ type: 'connectLinear' })).servers!
    assert.equal(server.endpoint, linearMcpEndpoint)
    assert.equal(server.name, 'Linear')
    assert.equal(server.saved, true)
    assert.equal(service.audit.registration[0].scope, 'read')
    assert.equal(JSON.parse(tokens.get('mcp:' + server.id)!).oauth.tokens.scope, 'read')
    assert.equal(approvals, 0)
    const result = await host.command({ type: 'runTool', serverId: server.id, name: 'get_issue', args: { id: 'QA-17' } })
    assert.ok(result.capture && 'source' in result.capture && result.capture.source.text.includes('Fixture issue QA-17'))
    assert.equal(approvals, 1)
    await host.command({ type: 'disconnect', serverId: server.id })
    const [reconnected] = (await host.command({ type: 'connectLinear' })).servers!
    assert.equal(reconnected.id, server.id)
    assert.equal(reconnected.status, 'connected')
    assert.equal(opened, 1)
  } finally {
    await host.close()
    await service.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('MCP sign-in rejects a mismatched issuer and cancels an unfinished callback', async () => {
  const service = await oauthServer()
  const wrongIssuer = new McpApps(async () => true, async address => {
    const response = await fetch(address, { redirect: 'manual' })
    const callback = new URL(response.headers.get('location')!)
    callback.searchParams.set('iss', 'https://wrong.example')
    assert.equal((await fetch(callback)).status, 200)
  })
  let opened!: (url: string) => void
  const opening = new Promise<string>(resolve => { opened = resolve })
  const pending = new McpApps(async () => true, async url => { opened(url) })
  try {
    await assert.rejects(wrongIssuer.command({ type: 'connect', url: service.url }), /unexpected issuer/)
    assert.equal(service.audit.exchanges, 0)
    const attempt = randomUUID()
    const connecting = pending.command({ type: 'connect', url: service.url, attempt })
    const rejected = assert.rejects(connecting, /canceled/)
    const callback = new URL(await opening).searchParams.get('redirect_uri')!
    await pending.command({ type: 'cancelConnect', attempt })
    await rejected
    assert.deepEqual((await pending.command({ type: 'list' })).servers, [])
    await assert.rejects(fetch(callback))
    assert.equal(service.audit.exchanges, 0)
  } finally {
    await wrongIssuer.close()
    await pending.close()
    await service.close()
  }
})

test('Saved MCP panels restore with the same app ID and an expired token, and manual disconnect stops startup restore', async () => {
  const service = await oauthServer()
  const directory = await mkdtemp(join(tmpdir(), 'omnicog-mcp-profile-'))
  const metadata = join(directory, 'mcp-connections.json')
  const entries = new Map<string, string>()
  const vault = {
    available: () => true,
    get: async (id: string) => entries.get(id) ?? '',
    update: async (id: string, secret: string) => {
      if (secret) entries.set(id, secret)
      else entries.delete(id)
      return true
    },
  }
  const open = async (address: string) => {
    const result = await fetch(address, { redirect: 'manual' })
    assert.equal((await fetch(result.headers.get('location')!)).status, 200)
  }
  const withStore = (browser: (address: string) => Promise<void>) => new McpApps(async () => true, browser, {
    store: new McpConnectionStore(metadata, vault), changed: () => undefined,
  })
  let browserOpens = 0
  const noBrowser = async () => { browserOpens++ }
  const first = withStore(open)
  const afterRestart = withStore(noBrowser)
  const afterDisconnect = withStore(noBrowser)
  const afterIssuerChange = withStore(noBrowser)
  const otherIssuer = await oauthServer()
  const endpoint = service.url + '?profile=' + randomUUID()
  try {
    const server = (await first.command({ type: 'connect', url: endpoint, remember: true })).servers![0]
    assert.equal(server.saved, true)
    const appId = server.apps[0].id
    const before = JSON.parse(entries.get('mcp:' + server.id)!)
    const settings = await readFile(metadata, 'utf8')
    assert.ok(!settings.includes(new URL(endpoint).search.slice(1)))
    assert.ok(!settings.includes(before.oauth.tokens.access_token))
    assert.ok(!settings.includes(before.oauth.tokens.refresh_token))
    await first.close()

    service.expire()
    await afterRestart.restore()
    const restored = (await afterRestart.command({ type: 'list' })).servers![0]
    assert.equal(restored.apps[0].id, appId)
    assert.equal(service.audit.exchanges, 1)
    assert.equal(service.audit.refreshes, 1)
    assert.equal(browserOpens, 0)
    assert.notEqual(JSON.parse(entries.get('mcp:' + server.id)!).oauth.tokens.refresh_token, before.oauth.tokens.refresh_token)
    assert.equal((await afterRestart.command({ type: 'load', appId })).view?.html, '<main>Protected review</main>')
    assert.equal((await afterRestart.command({ type: 'disconnect', serverId: server.id })).servers![0].status, 'disconnected')
    await afterRestart.close()

    const accessCount = service.audit.access
    await afterDisconnect.restore()
    assert.equal(service.audit.access, accessCount)
    assert.equal((await afterDisconnect.command({ type: 'list' })).servers![0].status, 'disconnected')
    assert.equal((await afterDisconnect.command({ type: 'reconnect', serverId: server.id })).servers![0].apps[0].id, appId)
    await afterDisconnect.close()
    service.expire()
    service.delegateAuthorization(new URL('/', otherIssuer.url).href)
    await afterIssuerChange.restore()
    const changed = (await afterIssuerChange.command({ type: 'list' })).servers![0]
    assert.equal(changed.status, 'disconnected')
    assert.match(changed.notice!, /Sign in/)
    assert.equal(otherIssuer.audit.registration.length, 0)
    assert.equal(otherIssuer.audit.exchanges, 0)
    assert.equal(browserOpens, 0)
    assert.equal((await afterIssuerChange.command({ type: 'forget', serverId: server.id })).servers!.length, 0)
    assert.equal(entries.size, 0)
    assert.deepEqual(JSON.parse(await readFile(metadata, 'utf8')), [])
  } finally {
    await Promise.all([first.close(), afterRestart.close(), afterDisconnect.close(), afterIssuerChange.close()])
    await Promise.all([service.close(), otherIssuer.close()])
    await rm(directory, { recursive: true, force: true })
  }
})
