import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose'
import { ChatgptPlan } from '../src/desktop/chatgpt.js'
import { authorize } from '../src/desktop/oauth.js'
import { readPlanResponse } from "../src/daemon/providers.js"
import { serve } from '../src/daemon/server.js'
import { call } from '../src/daemon/transport.js'
import type { Provider, Snapshot } from '../src/shared/protocol.js'

test('OAuth rejects the wrong state and uses the exact loopback callback with PKCE', async () => {
  let challenge = ''
  let invalid = 0
  let verified = 0
  const controller = new AbortController()
  const result = await authorize(({ redirectUri, state, challenge: hash, nonce }) => {
    challenge = hash
    assert.match(redirectUri, /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/)
    const url = new URL('https://auth.openai.com/api/accounts/authorize')
    url.searchParams.set('redirect_uri', redirectUri)
    url.searchParams.set('state', state)
    url.searchParams.set('nonce', nonce)
    return url
  }, controller.signal, async value => {
    const params = new URL(value).searchParams
    const callback = params.get('redirect_uri')!
    invalid = (await fetch(callback + '?state=wrong&code=bogus')).status
    const accepted = new URL(callback)
    accepted.searchParams.set('state', params.get('state')!)
    accepted.searchParams.set('code', 'signed-in')
    verified = (await fetch(accepted)).status
  })
  assert.equal(invalid, 404)
  assert.equal(verified, 200)
  assert.equal(result.url.searchParams.get('code'), 'signed-in')
  assert.equal(createHash('sha256').update(result.verifier).digest('base64url'), challenge)
  await assert.rejects(fetch(result.redirectUri))
  const canceled = new AbortController()
  await assert.rejects(authorize(() => new URL('https://auth.openai.com/'), canceled.signal, async () => { canceled.abort() }), /Sign-in canceled/)
})

test('ChatGPT retains issued registrations, separates identity from plan consent, rotates credentials, and signs out the chosen account', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'merocosm-chatgpt-test-'))
  const { privateKey, publicKey } = await generateKeyPair('RS256')
  const verifyKey = createLocalJWKSet({ keys: [{ ...await exportJWK(publicKey), kid: 'test-key' }] })
  const grant = 'openid email profile resource.invoke offline_access chatgpt.tokens.use.direct'
  const saved = new Map<string, string>()
  const providers = new Map<string, Provider>()
  const actions: string[] = []
  const seen: { path: string; client?: string; credential?: string }[] = []
  let mode: 'identity' | 'authorized' | 'other-subject' | 'second-account' = 'identity'
  let authorization!: URL
  let refreshFailure = false
  const service = createServer(async (request, response) => {
    const body: Buffer[] = []
    for await (const chunk of request) body.push(chunk)
    const params = new URLSearchParams(Buffer.concat(body).toString())
    const path = request.url!
    seen.push({ path, client: params.get('client_id') ?? undefined, credential: request.headers.authorization })
    const json = (status: number, value: unknown) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
    if (path === '/api/accounts/oauth/token' && params.get('grant_type') === 'refresh_token') {
      assert.equal(params.get('resource'), 'https://api.openai.com/v1')
      assert.equal(params.has('scope'), false)
      assert.equal(params.get('refresh_token'), refreshFailure ? 'rotated-refresh' : 'renewable')
      if (refreshFailure) { json(400, { error: 'invalid_grant' }); return }
      json(200, { access_token: 'rotated-access', refresh_token: 'rotated-refresh', expires_in: 35 })
      return
    }
    if (path === '/api/accounts/oauth/token') {
      const client = mode === 'second-account' ? 'oaiapp_second' : 'oaiapp_first'
      assert.equal(params.get('client_id'), client)
      assert.equal(params.get('redirect_uri'), authorization.searchParams.get('redirect_uri'))
      assert.equal(params.get('resource'), 'https://api.openai.com/v1')
      assert.ok(params.get('code_verifier'))
      assert.equal(createHash('sha256').update(params.get('code_verifier')!).digest('base64url'), authorization.searchParams.get('code_challenge'))
      const identity = await new SignJWT({ nonce: authorization.searchParams.get('nonce'), email: 'person@example.test' })
        .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
        .setIssuer('https://auth.openai.com').setAudience(client).setExpirationTime('5m')
        .setSubject(mode === 'other-subject' || mode === 'second-account' ? 'second-identity' : 'first-identity').sign(privateKey)
      json(200, {
        id_token: identity, access_token: mode === 'identity' ? 'identity-only' : mode === 'second-account' ? 'second-access' : 'plan-access',
        refresh_token: mode === 'second-account' ? 'second-refresh' : 'renewable',
        scope: mode === 'identity' ? 'openid email profile' : grant,
        expires_in: mode === 'second-account' ? 3600 : 35,
      })
    } else if (path === '/v1/models') json(200, { models: [
      { slug: 'first-model', display_name: 'First model', visibility: 'list' },
      { slug: 'hidden-model', visibility: 'hidden' },
      { slug: 'second-model', display_name: 'Second model', visibility: 'list' },
    ] })
    else if (path === '/.well-known/openid-configuration') json(200, { revocation_endpoint: 'https://auth.openai.com/api/accounts/oauth/revoke' })
    else if (path === '/api/accounts/oauth/revoke') {
      assert.equal(params.get('token_type_hint'), 'refresh_token')
      assert.equal(params.get('token'), 'second-refresh')
      assert.equal(params.get('client_id'), 'oaiapp_second')
      response.writeHead(200).end()
    } else json(404, {})
  })
  await new Promise<void>(resolve => service.listen(0, '127.0.0.1', resolve))
  const address = service.address()
  assert.ok(address && typeof address !== 'string')
  const fixture = 'http://127.0.0.1:' + address.port
  const deps: ConstructorParameters<typeof ChatgptPlan>[1] = {
    vault: {
      get: async id => saved.get(id) ?? '',
      update: async (id, data) => { saved.set(id, data); return true },
    },
    authorize: (build, signal) => authorize(build, signal, async url => {
      authorization = new URL(url)
      assert.equal(authorization.origin, 'https://auth.openai.com')
      const params = authorization.searchParams
      const target = new URL(params.get('redirect_uri')!)
      target.searchParams.set('state', params.get('state')!)
      target.searchParams.set('code', 'example-code')
      if (mode === 'identity') target.searchParams.set('client_id', 'oaiapp_first')
      if (mode === 'second-account') target.searchParams.set('client_id', 'oaiapp_second')
      assert.equal((await fetch(target)).status, 200)
    }),
    request: (url, init) => fetch(fixture + new URL(String(url)).pathname, init),
    verifyKey,
    install: async (provider, credential) => {
      assert.ok(credential.expiresAt > Date.now())
      assert.notEqual(credential.key, 'identity-only')
      providers.set(provider.id, provider)
      actions.push('install ' + provider.model)
    },
    updateCredential: async (id, credential) => {
      assert.ok(providers.has(id))
      actions.push('credential ' + (credential?.key ?? 'cleared'))
    },
  }
  try {
    const manager = new ChatgptPlan(directory, deps)
    await manager.restore([])
    const consent = await manager.command({ type: 'start' })
    const first = consent.accounts[0].id
    assert.equal(consent.accounts[0].status, 'consent')
    const host = authorization.searchParams.get('ext_agent_host_id')
    const firstNonce = authorization.searchParams.get('nonce')
    assert.equal(authorization.searchParams.get('agent_name_hint'), 'Merocosm')
    assert.equal(actions.length, 0)
    assert.equal(seen.filter(call => call.path === '/v1/models').length, 0)
    await assert.rejects(manager.command({ type: 'models', id: first }), /Enable plan usage/)
    const registrations = JSON.parse(await readFile(join(directory, 'chatgpt-registrations.json'), 'utf8'))
    assert.deepEqual(registrations, [{ id: first, clientId: 'oaiapp_first' }])
    assert.equal(saved.get(first)?.includes('identity-only'), false)

    mode = 'authorized'
    const reconnect = await manager.command({ type: 'start', id: first })
    assert.equal(reconnect.accounts[0].status, 'ready')
    assert.equal(reconnect.accounts[0].model, 'first-model')
    assert.equal(authorization.searchParams.get('client_id'), 'oaiapp_first')
    assert.equal(authorization.searchParams.get('ext_agent_host_id'), host)
    assert.notEqual(authorization.searchParams.get('nonce'), firstNonce)
    assert.equal(authorization.searchParams.get('agent_name_hint'), null)
    assert.equal(authorization.searchParams.get('prompt'), 'consent')
    assert.ok(authorization.searchParams.has('id_token_hint'))

    const listed = await manager.command({ type: 'models', id: first })
    assert.deepEqual(listed.models?.map(model => model.id), ['first-model', 'second-model'])
    await assert.rejects(manager.command({ type: 'model', id: first, model: 'hidden-model' }), /Choose a model listed/)
    await manager.command({ type: 'model', id: first, model: 'second-model' })

    mode = 'other-subject'
    await assert.rejects(manager.command({ type: 'start', id: first }), /identity did not match/)
    assert.equal(providers.get(first)?.model, 'second-model')
    assert.equal(authorization.searchParams.get('prompt'), null)
    const pending = manager.refresh()
    assert.equal(manager.refresh(), pending)
    await pending
    assert.equal(providers.get(first)?.model, 'second-model')
    assert.ok((saved.get(first) ?? '').includes('rotated-refresh'))
    assert.ok(actions.includes('credential rotated-access'))
    assert.equal(actions.filter(action => action === 'credential rotated-access').length, 1)

    mode = 'second-account'
    const next = await manager.command({ type: 'start' })
    assert.equal(next.accounts.length, 2)
    assert.notEqual(next.accounts[0].label, next.accounts[1].label)
    assert.equal(authorization.searchParams.get('client_id'), 'dynamic_agent_client')
    assert.equal(authorization.searchParams.get('ext_agent_host_id'), host)
    assert.equal(authorization.searchParams.has('id_token_hint'), false)
    const second = next.accounts[1].id
    const signedOut = await manager.command({ type: 'signOut', id: second })
    assert.equal(signedOut.accounts[0].status, 'ready')
    assert.equal(signedOut.accounts[1].status, 'reconnect')
    assert.ok(seen.some(item => item.path === '/api/accounts/oauth/revoke' && item.client === 'oaiapp_second'))
    assert.equal(JSON.parse(saved.get(second)!).identity, undefined)

    const restored = new ChatgptPlan(directory, deps)
    await restored.restore([...providers.values()])
    const afterRestart = await restored.command({ type: 'list' })
    assert.equal(afterRestart.accounts[0].model, 'second-model')
    assert.equal(afterRestart.accounts[1].status, 'reconnect')
    refreshFailure = true
    await restored.refresh()
    const revoked = await restored.command({ type: 'list' })
    assert.equal(revoked.accounts[0].status, 'reconnect')
    assert.equal(JSON.parse(saved.get(first)!).refresh, undefined)
    assert.equal(registrations[0].clientId, 'oaiapp_first')
  } finally {
    service.closeAllConnections()
    await new Promise<void>(resolve => service.close(() => resolve()))
    await rm(directory, { recursive: true, force: true })
  }
})

test('The daemon expires ChatGPT credentials without deleting the selected provider and refresh cannot change its model', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'merocosm-plan-daemon-'))
  const daemon = await serve(directory)
  const rpc = <T,>(route: string, value?: unknown) => call<T>(route, value, daemon.socketPath)
  const provider: Provider = { id: 'plan', name: 'ChatGPT plan', kind: 'openai-plan', model: 'first-model', baseUrl: 'https://api.openai.com/v1' }
  const snapshot = async () => (await rpc<Snapshot>('/snapshot')).providers.find(candidate => candidate.id === provider.id)
  try {
    await assert.rejects(rpc('/connect', { provider, key: 'first-token', expiresAt: Date.now() - 10 }), /credential has expired/)
    await rpc('/connect', { provider, key: 'first-token', expiresAt: Date.now() + 5000 })
    assert.equal((await snapshot())?.available, true)
    await rpc('/command', { type: 'provider', provider: { ...provider, model: 'chosen-model' } })
    await rpc('/chatgpt-credential', { id: provider.id, credential: { key: 'updated-token', expiresAt: Date.now() + 100 } })
    assert.equal((await snapshot())?.model, 'chosen-model')
    await sleep(120)
    assert.equal((await snapshot())?.available, false)
    await assert.rejects(rpc('/command', { type: 'testProvider', id: provider.id }), /Reconnect this ChatGPT account/)
    await assert.rejects(rpc('/ag-ui-connection', { type: 'start', grant: { access: 'run', providerId: provider.id } }), /Choose a connected model/)
    await rpc('/chatgpt-credential', { id: provider.id, credential: { key: 'fresh-token', expiresAt: Date.now() + 5000 } })
    assert.equal((await snapshot())?.available, true)
    assert.equal((await snapshot())?.model, 'chosen-model')
    await rpc('/chatgpt-credential', { id: provider.id, credential: null })
    assert.equal((await snapshot())?.available, false)
  } finally {
    await daemon.engine.close()
    daemon.server.closeAllConnections()
    await new Promise<void>(resolve => daemon.server.close(() => resolve()))
    daemon.store.db.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('ChatGPT Responses require a completed SSE event and report the upstream error and request ID', async () => {
  const source = new TextEncoder().encode('event: progress\r\ndata: {"type":"response.output_text.delta",\r\ndata: "delta":"Ready"}\r\n\r\ndata: {"type":"response.completed"}\r\n\r\n')
  const chunks = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let start = 0; start < source.length; start += 9) controller.enqueue(source.slice(start, start + 9))
      controller.close()
    },
  })
  assert.equal(await readPlanResponse(new Response(chunks)), 'Ready')
  await assert.rejects(readPlanResponse(new Response('data: {"type":"response.output_text.delta","delta":"partial"}\n\n')), /ended without a completed response/)
  await assert.rejects(readPlanResponse(new Response(JSON.stringify({
    error: { code: 'subscription_sharing_usage_limit_exceeded' },
  }), { status: 429, headers: { 'x-request-id': 'req_account_limit' } })), /usage limit reached.*req_account_limit/)
  await assert.rejects(readPlanResponse(new Response('{"detail":"denied"}', { status: 403 })), /did not accept this account/)
})

test('A plan usage limit stops new inference on that provider until an explicit successful connection test', async context => {
  const directory = await mkdtemp(join(tmpdir(), 'merocosm-plan-limit-'))
  const daemon = await serve(directory)
  const rpc = (route: string, value?: unknown) => call(route, value, daemon.socketPath)
  const provider: Provider = { id: 'plan', name: 'ChatGPT plan', kind: 'openai-plan', model: 'account-model', baseUrl: 'https://api.openai.com/v1' }
  let calls = 0
  context.mock.method(globalThis, 'fetch', async (url: string, request: RequestInit) => {
    calls += 1
    assert.equal(url, 'https://api.openai.com/v1/responses')
    const payload = JSON.parse(String(request.body))
    assert.equal(payload.stream, true)
    assert.equal(payload.store, false)
    assert.equal(payload.model, provider.model)
    if (calls === 2) return new Response('data: {"type":"response.output_text.delta","delta":"ready"}\n\ndata: {"type":"response.completed"}\n\n')
    return new Response(JSON.stringify({ error: { code: 'subscription_sharing_usage_limit_exceeded' } }), { status: 429 })
  })
  try {
    await rpc('/connect', { provider, key: 'plan-token', expiresAt: Date.now() + 5000 })
    const probe = { type: 'testProvider', id: provider.id }
    const plan = { type: 'plan', providerId: provider.id, objective: 'Check the project records.' }
    await assert.rejects(rpc('/command', probe), /usage limit reached/)
    await assert.rejects(rpc('/command', plan), /usage limit reached/)
    assert.equal(calls, 1)
    await rpc('/command', probe)
    await assert.rejects(rpc('/command', plan), /usage limit reached/)
    assert.equal(calls, 3)
  } finally {
    await daemon.engine.close()
    daemon.server.closeAllConnections()
    await new Promise<void>(resolve => daemon.server.close(() => resolve()))
    daemon.store.db.close()
    await rm(directory, { recursive: true, force: true })
  }
})
