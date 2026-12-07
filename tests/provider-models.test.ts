import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { globalAgent } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { listProviderModels } from "@omnicog/core/daemon/providers"
import { serve } from '../src/daemon/server.js'
import { call } from '../src/daemon/transport.js'
import { providerCatalogKeySchema, providerRouteSchema, savedProviderCommandSchema } from '../src/shared/protocol.js'
import type { Provider, Snapshot } from '../src/shared/protocol.js'

test('Provider catalogs use the selected protocol, follow cursors, and keep credentials out of URLs', async context => {
  const calls: { url: URL; headers: Headers; redirect?: RequestRedirect }[] = []
  context.mock.method(globalThis, 'fetch', async (input: string | URL, options?: RequestInit) => {
    const url = new URL(input)
    calls.push({ url, headers: new Headers(options?.headers), redirect: options?.redirect })
    switch (url.hostname) {
      case 'api.openai.com':
        return Response.json({ data: [{ id: 'openai-fixture' }, { id: 'openai-fixture' }, { id: '' }] })
      case 'api.anthropic.com':
        return url.searchParams.get('after_id') === 'first/fixture+cursor'
          ? Response.json({ data: [{ id: 'claude-beta', display_name: 'Beta' }, { id: 'claude-retired', lifecycle: 'retired' }], has_more: false })
          : Response.json({ data: [{ id: 'claude-alpha', display_name: 'Alpha' }], has_more: true, last_id: 'first/fixture+cursor' })
      case 'generativelanguage.googleapis.com':
        return url.searchParams.get('pageToken') === 'gemini+page='
          ? Response.json({ models: [{ name: 'models/gemini-vision', supportedGenerationMethods: ['generateContent'] }] })
          : Response.json({ models: [
            { name: 'models/gemini-text', displayName: 'Text', supportedGenerationMethods: ['generateContent', 'countTokens'] },
            { name: 'models/gemini-embedding', supportedGenerationMethods: ['embedContent'] },
          ], nextPageToken: 'gemini+page=' })
      case '127.0.0.1':
        return Response.json({ data: [{ id: 'local-fixture' }] })
      default:
        throw new Error('Unexpected catalog host ' + url.hostname)
    }
  })
  const signal = AbortSignal.timeout(5000)
  await assert.rejects(listProviderModels({ kind: 'compatible', baseUrl: 'http://endpoint.example/v1' }, 'key', signal), /Use HTTPS or an SSH-forwarded/)
  await assert.rejects(listProviderModels({ kind: 'openai', baseUrl: 'https://unrelated.example' }, '', signal), /Enter an API key/)
  assert.equal(calls.length, 0)
  assert.equal(providerRouteSchema.safeParse({ kind: 'openai-plan', baseUrl: 'https://api.openai.com/v1' }).success, false)
  assert.equal(providerCatalogKeySchema.safeParse('key\r\nX-Test: value').success, false)

  assert.deepEqual(await listProviderModels({ kind: 'openai', baseUrl: 'https://unrelated.example' }, 'openai-key', signal), [{ id: 'openai-fixture', label: undefined }])
  assert.deepEqual(await listProviderModels({ kind: 'anthropic', baseUrl: 'https://unrelated.example' }, 'anthropic-key', signal), [
    { id: 'claude-alpha', label: 'Alpha' }, { id: 'claude-beta', label: 'Beta' },
  ])
  assert.deepEqual(await listProviderModels({ kind: 'gemini', baseUrl: 'https://unrelated.example' }, 'gemini-key', signal), [
    { id: 'gemini-text', label: 'Text' }, { id: 'gemini-vision', label: undefined },
  ])
  assert.deepEqual(await listProviderModels({ kind: 'compatible', baseUrl: 'http://127.0.0.1:8123/custom/v1/' }, 'local-key', signal), [{ id: 'local-fixture', label: undefined }])
  assert.equal(calls[0].url.href, 'https://api.openai.com/v1/models')
  assert.equal(calls[0].headers.get('authorization'), 'Bearer openai-key')
  assert.equal(calls[2].url.searchParams.get('after_id'), 'first/fixture+cursor')
  assert.equal(calls[2].headers.get('x-api-key'), 'anthropic-key')
  assert.equal(calls[2].headers.get('anthropic-version'), '2023-06-01')
  assert.equal(calls[4].headers.get('x-goog-api-key'), 'gemini-key')
  assert.equal(calls[4].url.searchParams.get('pageSize'), calls[3].url.searchParams.get('pageSize'))
  assert.equal(calls[5].url.href, 'http://127.0.0.1:8123/custom/v1/models')
  assert.equal(calls[5].headers.get('authorization'), 'Bearer local-key')
  assert.ok(calls.every(call => call.redirect === 'error' && !call.url.href.includes('-key')))
})

test('A repeated provider cursor fails the lookup without requesting the same page again', async context => {
  let requests = 0
  context.mock.method(globalThis, 'fetch', async () => {
    requests++
    return Response.json({ data: [{ id: 'fixture' }], has_more: true, last_id: 'same-page' })
  })
  await assert.rejects(listProviderModels({ kind: 'anthropic', baseUrl: 'https://api.anthropic.com/v1' }, 'fixture-key', AbortSignal.timeout(5000)), /repeated a model catalog page/)
  assert.equal(requests, 2)
})

test('A saved compatible connection with a lost session key asks for reconnect without changing its identity', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'omnicog-provider-credential-'))
  const provider: Provider = { id: 'saved', kind: 'compatible', name: 'Saved connection', model: 'fixture', baseUrl: 'http://127.0.0.1:8123/v1' }
  const start = async () => serve(directory)
  const stop = async (running: Awaited<ReturnType<typeof start>>) => {
    await running.engine.close()
    running.server.closeAllConnections()
    await new Promise<void>(resolve => running.server.close(() => resolve()))
    running.store.db.close()
  }
  let running = await start()
  try {
    const connect = () => call('/connect', { provider, key: 'session-only-fixture' }, running.socketPath)
    const snapshot = () => call<Snapshot>('/snapshot', undefined, running.socketPath)
    const profile = () => call<Provider>('/provider-profile', { id: provider.id }, running.socketPath)
    assert.equal(savedProviderCommandSchema.safeParse({ type: 'add', id: provider.id, model: 'other', baseUrl: 'https://different.example' }).success, false)
    await connect()
    assert.deepEqual(await profile(), { ...provider, credentialRequired: true })
    await call('/command', { type: 'provider', provider }, running.socketPath)
    assert.equal((await profile()).credentialRequired, true)
    await stop(running)
    globalAgent.destroy()
    running = await start()
    assert.deepEqual((await snapshot()).providers, [{ ...provider, credentialRequired: true, available: false }])
    await assert.rejects(call('/command', { type: 'testProvider', id: provider.id }, running.socketPath), /Reconnect this provider with its API key/)
    await connect()
    assert.deepEqual((await snapshot()).providers, [{ ...provider, credentialRequired: true }])
  } finally {
    await stop(running)
    await rm(directory, { recursive: true, force: true })
  }
})

test('Model discovery distinguishes a rejected key from denied model access without exposing credentials', async context => {
  let status = 401
  context.mock.method(globalThis, 'fetch', async () => Response.json({ error: { message: 'secret-key-must-not-appear' } }, { status }))
  const route = { kind: 'compatible' as const, baseUrl: 'http://127.0.0.1:4000/v1' }
  await assert.rejects(listProviderModels(route, 'key-fixture', AbortSignal.timeout(5000)), error => {
    assert.match((error as Error).message, /complete key.*prefix/)
    assert.ok(!(error as Error).message.includes('secret-key-must-not-appear'))
    return true
  })
  status = 403
  await assert.rejects(listProviderModels(route, 'key-fixture', AbortSignal.timeout(5000)), /denied access.*403/)
})
