import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { checkProviderAccess } from "@omnicog/core/daemon/providers"
import { serve } from '../src/daemon/server.js'
import { call } from '../src/daemon/transport.js'
import type { Provider, Snapshot } from '../src/shared/protocol.js'

const provider: Provider = { id: 'readiness-fixture', name: 'Readiness', kind: 'compatible', baseUrl: 'http://127.0.0.1:8123/v1', model: 'selected-model', thinking: 'disabled' }

test('First-connection checks use the selected model and thinking mode with a bounded ordinary response', async context => {
  context.mock.method(globalThis, 'fetch', async (input: string, options: RequestInit) => {
    assert.equal(input, provider.baseUrl + '/chat/completions')
    assert.equal(new Headers(options.headers).get('authorization'), 'Bearer fixture-only')
    const body = JSON.parse(options.body as string)
    assert.equal(body.model, provider.model)
    assert.equal(body.max_tokens, 512)
    assert.deepEqual(body.chat_template_kwargs, { enable_thinking: false })
    assert.equal(body.structured_outputs, undefined)
    assert.equal(options.redirect, 'error')
    assert.ok(options.signal)
    return Response.json({ choices: [{ message: { content: 'ready' } }] })
  })
  await checkProviderAccess(provider, 'fixture-only')
})

test('First-connection failures explain model access, empty answers and slow loading without exposing server diagnostics', async context => {
  let status = 403
  context.mock.method(globalThis, 'fetch', async () => status === 200
    ? Response.json({ choices: [{ message: { content: '' } }] })
    : Response.json({ error: 'private-server-diagnostic' }, { status }))
  await assert.rejects(checkProviderAccess(provider, ''), /denied access.*403/)
  status = 404
  await assert.rejects(checkProviderAccess(provider, ''), /Choose a model served by this endpoint/)
  status = 200
  await assert.rejects(checkProviderAccess(provider, ''), /Direct responses/)
  context.mock.method(globalThis, 'fetch', async () => { throw new DOMException('private-server-diagnostic', 'TimeoutError') })
  await assert.rejects(checkProviderAccess(provider, ''), /still loading/)
})

test('Readiness checks never save a profile, replace a saved provider or make a credential available', async context => {
  const directory = await mkdtemp(join(tmpdir(), 'omnicog-readiness-'))
  const running = await serve(directory)
  let allowed = false
  context.mock.method(globalThis, 'fetch', async () => allowed
    ? Response.json({ choices: [{ message: { content: 'ready' } }] })
    : Response.json({}, { status: 403 }))
  try {
    running.store.saveProvider(provider)
    const original = await call<Snapshot>('/snapshot', undefined, running.socketPath)
    const candidate = { ...provider, model: 'new-model' }
    await assert.rejects(call('/provider-check', { provider: candidate, key: 'fixture-only' }, running.socketPath), /denied access/)
    assert.deepEqual(await call('/snapshot', undefined, running.socketPath), original)
    allowed = true
    await call('/provider-check', { provider: candidate, key: 'fixture-only' }, running.socketPath)
    assert.deepEqual(await call('/snapshot', undefined, running.socketPath), original)
    assert.equal(running.engine.providerKey(provider.id), undefined)
    await assert.rejects(call('/provider-check', { provider: { ...provider, ssh: { host: 'unresolved', destinationPort: 8000, path: '/v1' } }, key: '' }, running.socketPath))
  } finally {
    await running.engine.close()
    running.server.closeAllConnections()
    await new Promise<void>(resolve => running.server.close(() => resolve()))
    running.store.db.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('Readiness output limits use each API protocol without requesting constrained JSON', async context => {
  let kind: Provider['kind'] = 'openai'
  context.mock.method(globalThis, 'fetch', async (_input: string, options: RequestInit) => {
    const body = JSON.parse(options.body as string)
    if (kind === 'openai') {
      assert.equal(body.max_completion_tokens, 512)
      assert.equal(body.max_tokens, undefined)
      return Response.json({ choices: [{ message: { content: 'ready' } }] })
    }
    if (kind === 'anthropic') {
      assert.equal(body.max_tokens, 512)
      return Response.json({ content: [{ text: 'ready' }] })
    }
    assert.deepEqual(body.generationConfig, { maxOutputTokens: 512 })
    return Response.json({ candidates: [{ content: { parts: [{ text: 'ready' }] } }] })
  })
  for (kind of ['openai', 'anthropic', 'gemini'] as const) await checkProviderAccess({ ...provider, kind }, 'fixture-only')
})
