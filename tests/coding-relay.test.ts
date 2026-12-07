import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import test from 'node:test'
import { serveCodingRelay } from '../src/daemon/coding-container.js'
import { completeCodexResponses } from '../src/daemon/codex-responses.js'
import { normalizeCodingReport } from '../src/daemon/coding.js'
import { openCodeConfig, openCodeEventReader } from '../src/daemon/opencode-coding.js'
import type { RuntimeEvent, RuntimeResult } from '../src/daemon/coding-process.js'
import { contentHash } from "@omnicog/core/kernel/canonical"
import { createRelayMeter } from "@omnicog/core/runtime/relay-meter"
import type { CodingInference } from "@omnicog/core/shared/coding"

test('Coding relays scope requests to one authenticated model and preserve streamed data', async () => {
  const received: { path?: string; auth?: string; body: Record<string, unknown> }[] = []
  const metered: CodingInference[] = []
  const upstream = createServer(async (incoming, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of incoming) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    received.push({ path: incoming.url, auth: incoming.headers.authorization, body })
    if (body.redirect) {
      response.writeHead(307, { location: '/outside' }).end()
      return
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    if (incoming.url?.includes('/messages')) {
      response.write('data: {"type":"message_start","message":{"id":"fixture-model","usage":{"input_tokens":12,"cache_read_input_tokens":3}}}\n\n')
      response.write('data: {"type":"message_delta","usage":{"output_tokens":6}}\n\n')
    }
    response.end('event: message_stop\ndata: {"type":"message_stop"}\n\n')
  })
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve))
  const address = upstream.address()
  assert.ok(address && typeof address !== 'string')
  const directory = await mkdtemp(join(tmpdir(), 'omnicog-relay-test-'))
  const claudeSocket = join(directory, 'messages.sock')
  const codexSocket = join(directory, 'responses.sock')
  const openCodeSocket = join(directory, 'completions.sock')
  const controller = new AbortController()
  const key = 'fixture-key-held-by-the-daemon'
  const endpoint = {
    key,
    provider: { id: 'local', name: 'Fixture', kind: 'compatible' as const, baseUrl: `http://127.0.0.1:${address.port}/gateway/v1`, model: 'known-model', thinking: 'disabled' as const },
  }
  const stop = await serveCodingRelay(claudeSocket, 'claude', endpoint, 'known-model', controller.signal, receipt => metered.push(receipt))
  const stopCodex = await serveCodingRelay(codexSocket, 'codex', endpoint, 'known-model', controller.signal)
  const stopOpenCode = await serveCodingRelay(openCodeSocket, 'opencode', endpoint, 'known-model', controller.signal)

  function relay(path: string, body: object, socketPath = claudeSocket) {
    return new Promise<{ status: number; contentType?: string; body: string }>((resolve, reject) => {
      const outgoing = request({ socketPath, path, method: 'POST', headers: { authorization: 'Bearer container-placeholder' } }, response => {
        let data = ''
        response.setEncoding('utf8')
        response.on('data', chunk => { data += chunk })
        response.once('end', () => resolve({ status: response.statusCode ?? 0, contentType: response.headers['content-type'], body: data }))
      })
      outgoing.once('error', reject)
      outgoing.end(JSON.stringify(body))
    })
  }

  try {
    assert.equal((await relay('/v1/files', { model: 'known-model' })).status, 404)
    assert.equal((await relay('/v1/messages', { model: 'other-model' })).status, 403)
    assert.equal(received.length, 0)
    const response = await relay('/v1/messages?beta=true', { model: 'known-model', thinking: { type: 'enabled' } })
    assert.equal(response.status, 200)
    assert.equal(response.contentType, 'text/event-stream')
    assert.match(response.body, /event: message_stop/)
    assert.equal(metered.length, 1)
    assert.equal(metered[0].responseHash, contentHash(response.body))
    assert.equal(metered[0].providerRequestId, 'fixture-model')
    assert.deepEqual(metered[0].usage, { inputTokens: 15, outputTokens: 6, cachedTokens: 3, reasoningTokens: undefined })
    assert.deepEqual(received[0], {
      path: '/gateway/v1/messages?beta=true', auth: 'Bearer ' + key,
      body: { model: 'known-model', thinking: { type: 'disabled' }, chat_template_kwargs: { enable_thinking: false } },
    })
    assert.equal((await relay('/v1/messages', { model: 'known-model', redirect: true })).status, 502)
    assert.equal(received.length, 2)
    assert.equal((await relay('/v1/messages', { model: 'known-model' }, codexSocket)).status, 404)
    const call = { type: 'function_call', call_id: 'command-1', name: 'exec_command', arguments: '{"cmd":"cat notes.txt"}' }
    const output = { type: 'function_call_output', call_id: 'command-1', output: 'Notes' }
    assert.equal((await relay('/v1/responses', { model: 'known-model', input: [
      { type: 'message', role: 'developer', content: 'Work in the assigned checkout.' },
      { type: 'reasoning', content: [{ type: 'reasoning_text', text: 'Internal reasoning' }] },
      call, output,
    ] }, codexSocket)).status, 200)
    assert.deepEqual(received[2].body, {
      model: 'known-model', store: false, chat_template_kwargs: { enable_thinking: false },
      input: [{ type: 'message', role: 'system', content: [{ type: 'input_text', text: 'Work in the assigned checkout.' }] }, call, output],
    })
    assert.equal((await relay('/v1/responses', { model: 'known-model' }, openCodeSocket)).status, 404)
    assert.equal((await relay('/v1/chat/completions', { model: 'other-model' }, openCodeSocket)).status, 403)
    assert.equal((await relay('/v1/chat/completions', { model: 'known-model', stream: true }, openCodeSocket)).status, 200)
    assert.deepEqual(received[3], {
      path: '/gateway/v1/chat/completions', auth: 'Bearer ' + key,
      body: { model: 'known-model', stream: true, chat_template_kwargs: { enable_thinking: false } },
    })
  } finally {
    controller.abort()
    await Promise.all([stop(), stopCodex(), stopOpenCode()])
    upstream.closeAllConnections()
    await new Promise<void>(resolve => upstream.close(() => resolve()))
    await rm(directory, { recursive: true, force: true })
  }
})

test('The coding relay meter forwards responses intact and reads final usage after a long stream', async () => {
  const content = 'data: {"segment":"' + 'é'.repeat(500_000) + '"}\r\n\r\n'
  const final = 'data: {"response":\r\ndata: {"id":"exact","usage":{"input_tokens":20,"output_tokens":13,"output_tokens_details":{"reasoning_tokens":5}}}}\r\n\r\n'
  const bytes = Buffer.from(content.repeat(6) + final)
  const received: Buffer[] = []
  const records: CodingInference[] = []
  const meter = createRelayMeter({ protocol: 'responses', contentType: 'text/event-stream', model: 'fixture', requestHash: 'a'.repeat(64),
    started: performance.now(), record: receipt => records.push(receipt) })
  function* chunks() {
    for (let offset = 0; offset < bytes.length; offset += 8191) yield bytes.subarray(offset, offset + 8191)
  }
  await pipeline(Readable.from(chunks()), meter, new Writable({ write(chunk, _encoding, next) { received.push(chunk); next() } }))
  assert.deepEqual(Buffer.concat(received), bytes)
  assert.equal(records.length, 1)
  assert.equal(records[0].streamComplete, true)
  assert.equal(records[0].providerRequestId, 'exact')
  assert.deepEqual(records[0].usage, { inputTokens: 20, outputTokens: 13, cachedTokens: undefined, reasoningTokens: 5 })
})

test('Compatible Codex streams deliver an assistant report when it appears only in the terminal output', async () => {
  const report = '{"action":"report","report":"Updated the résumé.","messages":[]}'
  const item = { id: 'message-1', role: 'assistant', type: 'message', status: 'completed', content: [{ type: 'output_text', text: report }] }
  const event = (type: string, details: object) => 'event: ' + type + '\r\ndata: ' + JSON.stringify({ type, ...details }) + '\r\n\r\n'
  const done = event('response.output_item.done', { sequence_number: 4, output_index: 0, item })
  const terminal = (output: object[]) => event('response.completed', { sequence_number: 5, response: { status: 'completed', output } })
  const terminalMessage = terminal([item])
  const reasoning = event('response.output_item.done', { sequence_number: 4, output_index: 0, item: { ...item, type: 'reasoning' } })

  async function repair(source: string) {
    const data = Buffer.from(source)
    async function* chunks() {
      for (let i = 0; i < data.length; i += 3) yield data.subarray(i, i + 3)
    }
    let response = ''
    for await (const block of completeCodexResponses(chunks())) response += block
    return response
  }

  const fixed = await repair(reasoning + terminalMessage)
  const payloads = fixed.split(/\r?\n/).filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)))
  assert.deepEqual(payloads.map(update => update.type), ['response.output_item.done', 'response.output_item.added', 'response.output_item.done', 'response.completed'])
  assert.deepEqual(payloads.map(update => update.sequence_number), [4, 5, 6, 7])
  assert.deepEqual(payloads[2].item, item)
  assert.equal(await repair(done + terminalMessage), done + terminalMessage)
  const observedWithDifferentId = event('response.output_item.done', { sequence_number: 4, output_index: 0, item: { ...item, id: 'message-2' } })
  assert.equal(await repair(observedWithDifferentId + terminalMessage), observedWithDifferentId + terminalMessage)
  const toolOutput = terminal([item, { type: 'function_call', name: 'exec_command' }])
  assert.equal(await repair(toolOutput), toolOutput)
  const failed = event('response.failed', { sequence_number: 5, response: { status: 'failed', output: [item] } })
  assert.equal(await repair(failed), failed)
})

test('OpenCode command receipts require recorded exits and only a terminal stop accepts the final report', () => {
  const events: RuntimeEvent[] = []
  const read = openCodeEventReader(item => events.push(item))
  const result: RuntimeResult = { answer: '', commands: 0, complete: false }
  const command = (id: string, exit?: number) => ({ type: 'tool_use', part: {
    id, tool: 'shell', state: { status: 'completed', input: { command: 'node --test verify.mjs' }, metadata: { metadata: { exit } } },
  } })
  read({ type: 'text', part: { id: 'before-tool', text: 'Running the checks.' } }, result)
  read(command('failed', 1), result)
  read(command('missing-exit'), result)
  read({ type: 'step_finish', part: { id: 'step-1', reason: 'tool-calls' } }, result)
  assert.equal(result.commands, 0)
  assert.equal(result.complete, false)
  read(command('successful', 0), result)
  read(command('successful', 0), result)
  assert.equal(result.commands, 1)
  read({ type: 'step_start' }, result)
  const text = '{"passed":true,"report":"node --test verify.mjs exited 0."}'
  read({ type: 'text', part: { id: 'report', text } }, result)
  assert.equal(result.complete, false)
  read({ type: 'step_finish', part: { id: 'step-2', reason: 'stop' } }, result)
  assert.equal(result.complete, true)
  assert.equal(result.answer, text)
  assert.deepEqual(events.map(item => item.exitCode), [1, undefined, 0])
})

test('OpenCode configuration binds the selected model and prevents a verifier from using edit tools', () => {
  const config = openCodeConfig('gemini', 'models/gemini', false)
  assert.equal(config.model, 'omnicog/assigned')
  assert.equal(config.providers.omnicog.models.assigned.modelID, 'gemini')
  assert.equal(config.providers.omnicog.settings.baseURL, 'http://127.0.0.1:8765/v1beta')
  assert.ok(config.policies.some(rule => rule.action === 'tool.use' && rule.resource === 'edit:*' && rule.effect === 'deny'))
  assert.ok(!config.permissions.some(rule => rule.action === 'edit' && rule.effect === 'allow'))
})

test('OpenCode routes each cloud protocol through the daemon with the account credential', async context => {
  const directory = await mkdtemp(join(tmpdir(), 'omnicog-opencode-protocols-'))
  const controller = new AbortController()
  const calls: { url: string; headers: Headers; data: Record<string, unknown> }[] = []
  const providers = [
    { kind: 'openai-plan', model: 'account-model', baseUrl: 'https://api.openai.com/v1', path: '/v1/responses', origin: 'https://api.openai.com', header: 'authorization', value: 'Bearer held-by-daemon' },
    { kind: 'anthropic', model: 'account-model', baseUrl: 'https://api.anthropic.com/v1', path: '/v1/messages', origin: 'https://api.anthropic.com', header: 'x-api-key', value: 'held-by-daemon' },
    { kind: 'gemini', model: 'models/account-model', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', path: '/v1beta/models/account-model:streamGenerateContent', origin: 'https://generativelanguage.googleapis.com', header: 'x-goog-api-key', value: 'held-by-daemon' },
  ] as const
  context.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, headers: new Headers(init.headers), data: JSON.parse(String(init.body)) })
    return new Response('data: {"ok":true}\n\n', { headers: { 'content-type': 'text/event-stream' } })
  })
  const stops: (() => Promise<void>)[] = []
  function relay(socketPath: string, path: string, data: Record<string, unknown>) {
    return new Promise<number>((resolve, reject) => {
      const http = request({
        socketPath, path, method: 'POST', headers: { authorization: 'untrusted', 'x-api-key': 'untrusted', 'x-goog-api-key': 'untrusted' },
      }, response => { response.resume(); response.once('end', () => resolve(response.statusCode ?? 0)) })
      http.once('error', reject)
      http.end(JSON.stringify(data))
    })
  }
  try {
    for (const { kind, model, baseUrl, path, origin, header, value } of providers) {
      const socket = join(directory, kind + '.sock')
      stops.push(await serveCodingRelay(socket, 'opencode', {
        provider: { kind, model, baseUrl, id: kind, name: kind }, key: 'held-by-daemon',
      }, model, controller.signal))
      const previous = calls.length
      const data = kind === 'gemini' ? { contents: [{ parts: [{ text: 'Test' }] }] } : { model, stream: true, store: true }
      assert.equal(await relay(socket, '/v1/files', data), 404)
      assert.equal(await relay(socket, path, { ...data, model: 'other-model' }), 403)
      assert.equal(calls.length, previous)
      assert.equal(await relay(socket, path + '?key=untrusted', data), 200)
      const latest = calls.at(-1)!
      assert.equal(latest.url, origin + path + (kind === 'gemini' ? '?alt=sse' : ''))
      assert.equal(latest.headers.get(header), value)
      assert.ok([...latest.headers.values()].every(field => field !== 'untrusted'))
      if (kind === 'openai-plan') assert.equal(latest.data.store, false)
    }
  } finally {
    controller.abort()
    await Promise.all(stops.map(stop => stop()))
    await rm(directory, { recursive: true, force: true })
  }
})

test('Coding report recovery preserves valid JSON and supplies Git changes and command exits when formatting prose', async () => {
  const requests: { messages: { role: string; content: string }[] }[] = []
  const upstream = createServer(async (incoming, response) => {
    assert.equal(incoming.url, '/v1/chat/completions')
    const chunks: Buffer[] = []
    for await (const chunk of incoming) chunks.push(chunk)
    const requestBody = JSON.parse(Buffer.concat(chunks).toString()) as typeof requests[number]
    requests.push(requestBody)
    const worker = requestBody.messages[0].content.includes('Set action to report')
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      choices: [{ message: { content: worker ? '{"action":"report","report":"Updated src/tags.mjs and ran the check.","messages":[]}'
        : '{"passed":false,"report":"The repository check failed."}' } }],
    }))
  })
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve))
  const address = upstream.address()
  assert.ok(address && typeof address !== 'string')
  const endpoint = { provider: { id: 'fixture', name: 'Fixture', kind: 'compatible' as const, model: 'coder', baseUrl: `http://127.0.0.1:${address.port}/v1` } }
  try {
    const signal = AbortSignal.timeout(5000)
    const structured = '{"passed":true,"report":"Checks passed."}'
    const emptyCheckout = { commands: [], changedPaths: [], readOnly: true }
    assert.equal(await normalizeCodingReport(structured, true, endpoint, 'coder', emptyCheckout, signal), structured)
    assert.equal(requests.length, 0)
    const answer = await normalizeCodingReport('**Verification**\nThe repository check failed.', true, endpoint, 'coder', {
      ...emptyCheckout, commands: [{ kind: 'command', text: 'node --test verify.mjs', exitCode: 1 }],
    }, signal)
    assert.deepEqual(JSON.parse(answer), { passed: false, report: 'The repository check failed.' })
    const formatted = requests.at(-1)
    assert.equal(formatted?.messages[0].role, 'user')
    assert.match(formatted?.messages[0].content ?? '', /node --test verify\.mjs","exit":1/)
    const edited = await normalizeCodingReport('I updated src/tags.mjs using the write tool and the check passed.', false, endpoint, 'coder', {
      changedPaths: ['src/tags.mjs'], readOnly: false, commands: [{ kind: 'command', text: 'node --test verify.mjs', exitCode: 0 }],
    }, signal, 'OpenCode')
    assert.equal(JSON.parse(edited).action, 'report')
    const workerPrompt = requests.at(-1)?.messages[0].content ?? ''
    assert.match(workerPrompt, /"changedFileCount":1,"changedPaths":\["src\/tags\.mjs"\]/)
    assert.match(workerPrompt, /node --test verify\.mjs","exit":0/)
    await assert.rejects(normalizeCodingReport('', true, endpoint, 'coder', emptyCheckout, signal), /no report/)
  } finally {
    upstream.closeAllConnections()
    await new Promise<void>(resolve => upstream.close(() => resolve()))
  }
})
