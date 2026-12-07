import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { IncomingMessage } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream } from 'node:stream/web'
import { promisify } from 'node:util'
import { z } from 'zod'
import { contentHash } from "@omnicog/core/kernel/canonical"
import { createRelayMeter } from "@omnicog/core/runtime/relay-meter"
import type { Provider } from '../shared/protocol.js'
import type { CodingCheckOutput, CodingInference } from "@omnicog/core/shared/coding"
import { codingRuntimeNames, supportsCodingProvider } from "@omnicog/core/shared/coding"
import type { RuntimeEvent, RuntimeResult } from './coding-process.js'
import { runCodingProcess } from './coding-process.js'
import { completeCodexResponses } from './codex-responses.js'
import { providerUrl, validateKey } from "@omnicog/core/daemon/providers"

const exec = promisify(execFile)
const image = 'node:24-bookworm@sha256:49f7adaf9f1574bc45c20ea317139b39a59d7e758d0e93745e112fd85cb42623'
const requestLimit = 4_000_000
export type CodingModel = { provider: Provider; key?: string }

export type ContainedAssistant = 'claude' | 'codex' | 'opencode'
const runtimes = { claude: 'claude-code', codex: 'codex-container', opencode: 'opencode' } as const
const openCodeProtocols = {
  compatible: 'completions', openai: 'responses', 'openai-plan': 'responses', anthropic: 'messages', gemini: 'gemini',
} as const

export function validateContainedModel(assistant: ContainedAssistant, model?: CodingModel): asserts model is CodingModel {
  const runtime = runtimes[assistant]
  if (!model || !supportsCodingProvider(runtime, model.provider)) {
    const supported = assistant === 'claude' ? 'an Anthropic Messages' : assistant === 'codex' ? 'an OpenAI Responses' : 'a compatible'
    throw new Error('Choose ' + supported + ' model connection for this coding assistant.')
  }
  validateKey(model.provider, model.key)
  if (model.provider.kind !== 'compatible' && !model.key) throw new Error('Reconnect the model provider to use this coding assistant.')
}

function bind(source: string, target: string, readOnly = false) {
  return ['--mount', 'type=bind,"source=' + source.replace(/"/g, '""') + '",target=' + target + (readOnly ? ',readonly' : '')]
}

function isolatedCheckoutArgs(checkout: string, name: string) {
  return [
    'run', '--rm', '--init', '--interactive', '--name', name, '--network', 'none', '--read-only',
    '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pids-limit', '256', '--memory', '3g',
    '--user', `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`,
    '--tmpfs', '/tmp:rw,nosuid,nodev,size=512m,mode=1777', '--workdir', '/workspace', '-e', 'HOME=/tmp',
    ...bind(checkout, '/workspace'), ...bind(join(checkout, '.git'), '/workspace/.git', true),
  ]
}

function containerArgs(checkout: string, binary: string, name: string, assistant: ContainedAssistant) {
  return [
    ...isolatedCheckoutArgs(checkout, name),
    ...(assistant === 'codex' ? ['--tmpfs', '/session:rw,nosuid,nodev,size=128m,mode=1777', '-e', 'CODEX_HOME=/session'] : []),
    ...bind(binary, '/runtime/' + assistant, true),
  ]
}

async function removeContainer(name: string) {
  await exec('docker', ['rm', '--force', name], { timeout: 6000, maxBuffer: 16000 }).catch(() => undefined)
}

export async function runCheckoutCheck(checkout: string, command: string, signal: AbortSignal) {
  const name = 'omnicog-check-' + randomUUID()
  const deadline = AbortSignal.timeout(180_000)
  const output = (stdout = '', stderr = ''): CodingCheckOutput => {
    const limit = 6000
    return { stdout: stdout.slice(-limit), stderr: stderr.slice(-limit),
      truncated: stdout.length > limit || stderr.length > limit ? true : undefined }
  }
  try {
    signal.throwIfAborted()
    const result = await exec('docker', [
      ...isolatedCheckoutArgs(checkout, name), image, 'bash', '-e', '-o', 'pipefail', '-c', command,
    ], { signal: AbortSignal.any([signal, deadline]), maxBuffer: 512_000, windowsHide: true })
    return { exitCode: 0, output: output(result.stdout, result.stderr) }
  } catch (cause) {
    signal.throwIfAborted()
    if (deadline.aborted) throw new Error('The verification command exceeded three minutes.')
    const error = cause as { code?: number | string; stdout?: string; stderr?: string }
    if (typeof error.code !== 'number') {
      if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new Error('The verification command exceeded the output limit.')
      throw new Error('Could not run the verification command in Docker.')
    }
    return { exitCode: error.code, output: output(error.stdout, error.stderr) }
  } finally { await removeContainer(name) }
}

export async function probeCodingContainer(assistant: ContainedAssistant, binary: string, checkout: string, privateFile: string) {
  const name = 'omnicog-probe-' + randomUUID()
  const probe = `
    const fs = require('node:fs');
    const os = require('node:os');
    const run = require('node:child_process').execFileSync;
    if (Object.keys(os.networkInterfaces()).some(name => name !== 'lo') || fs.existsSync(process.argv[1])) process.exit(9);
    for (const path of ['/workspace/.git/omnicog-probe','/etc/omnicog-probe']) {
      try { fs.writeFileSync(path, 'unsafe'); process.exit(9); } catch (error) {
        if (!['EACCES', 'EROFS'].includes(error.code)) throw error;
      }
    }
    run(process.argv[2], ['--version']);
    run('git', ['--version']);
    fs.writeFileSync('/workspace/inside', 'ok');
  `
  try {
    await exec('docker', [...containerArgs(checkout, binary, name, assistant), image, 'node', '-e', probe, privateFile, '/runtime/' + assistant], {
      timeout: 240_000, maxBuffer: 50000, windowsHide: true,
    })
    if ((await readFile(join(checkout, 'inside'), 'utf8')) !== 'ok') throw new Error('The checkout write probe did not run.')
  } catch (cause) {
    const details = (cause as { stderr?: string }).stderr?.trim().split('\n').at(-1)?.slice(0, 220)
    throw new Error('The coding assistant could not open an isolated Docker checkout.' + (details ? ' ' + details : ''))
  } finally { await removeContainer(name) }
}

async function modelBody(request: IncomingMessage) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > requestLimit) throw new Error('Model request exceeds the size limit.')
    chunks.push(chunk)
  }
  const parsed = z.looseObject({ model: z.string().optional() }).safeParse(JSON.parse(Buffer.concat(chunks).toString()))
  if (!parsed.success) throw new Error('Invalid model request.')
  return parsed.data
}

const responseInput = z.looseObject({ type: z.string().optional(), role: z.string().optional(), content: z.unknown().optional() })

function normalizeCompatibleResponses(input: unknown[]) {
  const messages: unknown[] = []
  const instructions: unknown[] = []
  for (const item of input) {
    const parsed = responseInput.safeParse(item).data
    // Direct-response Qwen templates accept a single system message. Carry
    // instructions and tool call history forward without replaying hidden reasoning.
    if (parsed?.type === 'reasoning') continue
    if (parsed?.role === 'developer' || parsed?.role === 'system') {
      if (typeof parsed.content === 'string') instructions.push({ type: 'input_text', text: parsed.content })
      else if (Array.isArray(parsed.content)) instructions.push(...parsed.content)
      else messages.push(item)
    } else messages.push(item)
  }
  return instructions.length ? [{ type: 'message', role: 'system', content: instructions }, ...messages] : messages
}

export async function serveCodingRelay(socket: string, assistant: ContainedAssistant, { provider, key }: CodingModel, model: string, runSignal: AbortSignal,
  record?: (receipt: CodingInference) => void) {
  const base = providerUrl(provider)
  const protocol = assistant === 'claude' ? 'messages' : assistant === 'codex' ? 'responses' : openCodeProtocols[provider.kind]
  const geminiModel = encodeURIComponent(model.replace(/^models\//, ''))
  const geminiStream = '/v1beta/models/' + geminiModel + ':streamGenerateContent'
  const geminiSingle = '/v1beta/models/' + geminiModel + ':generateContent'
  const server = createServer(async (incoming, outgoing) => {
    const path = incoming.url?.split('?')[0]
    const fail = (status: number, message: string) => {
      if (outgoing.headersSent) { outgoing.destroy(); return }
      outgoing.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      outgoing.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message } }))
    }
    const allowed = protocol === 'messages' ? path === '/v1/messages' || path === '/v1/messages/count_tokens'
      : protocol === 'completions' ? path === '/v1/chat/completions'
        : protocol === 'gemini' ? path === geminiStream || path === geminiSingle
          : path === '/v1/responses'
    if (incoming.method !== 'POST' || !path || !allowed) { fail(404, 'Use the configured model API.'); return }
    const controller = new AbortController()
    outgoing.once('close', () => { if (!outgoing.writableFinished) controller.abort() })
    const signal = AbortSignal.any([runSignal, controller.signal, AbortSignal.timeout(180_000)])
    let body: Awaited<ReturnType<typeof modelBody>>
    try { body = await modelBody(incoming) }
    catch { fail(400, 'The request did not contain a valid model body within the size limit.'); return }
    if (!(protocol === 'gemini' && body.model === undefined) && model !== body.model) { fail(403, 'Choose the model for this assignment in Omnicog.'); return }
    const headers = new Headers({ 'content-type': 'application/json' })
    if (protocol === 'messages') {
      headers.set('anthropic-version', '2023-06-01')
      const beta = incoming.headers['anthropic-beta']
      if (provider.kind === 'anthropic' && typeof beta === 'string') headers.set('anthropic-beta', beta)
    }
    if (key) {
      if (provider.kind === 'anthropic') headers.set('x-api-key', key)
      else if (provider.kind === 'gemini') headers.set('x-goog-api-key', key)
      else headers.set('authorization', 'Bearer ' + key)
    }
    if (protocol === 'responses') body.store = false
    if (provider.kind === 'compatible' && provider.thinking === 'disabled') {
      body.chat_template_kwargs = { enable_thinking: false }
      if (protocol === 'messages') body.thinking = { type: 'disabled' }
      else if (protocol === 'responses' && Array.isArray(body.input)) body.input = normalizeCompatibleResponses(body.input)
    }
    const started = performance.now()
    const request = JSON.stringify(body)
    try {
      const suffix = protocol === 'messages' && incoming.url?.endsWith('?beta=true') ? '?beta=true' : path === geminiStream ? '?alt=sse' : ''
      const upstreamPath = protocol === 'gemini' ? path.slice('/v1beta'.length) : path.slice('/v1'.length)
      const response = await fetch(base + upstreamPath + suffix, { method: 'POST', redirect: 'error', headers, body: request, signal })
      if (!response.ok) {
        await response.body?.cancel()
        const hint = response.status === 404 || response.status === 405 ? ' Check that the endpoint serves ' + upstreamPath + '.' : ''
        fail(response.status, 'The model endpoint returned HTTP ' + response.status + '.' + hint)
        return
      }
      if (!response.body) { fail(502, 'The model endpoint returned no response.'); return }
      const contentType = response.headers.get('content-type') ?? 'application/json'
      outgoing.writeHead(response.status, { 'content-type': contentType, 'cache-control': 'no-store' })
      const stream = Readable.fromWeb(response.body as unknown as ReadableStream)
      const meter = record && path !== '/v1/messages/count_tokens'
        ? createRelayMeter({ protocol, contentType, model, requestHash: contentHash(request), started, record }) : undefined
      if (assistant === 'codex' && provider.kind === 'compatible' && /^text\/event-stream\b/i.test(contentType)) {
        if (meter) await pipeline(stream, meter, completeCodexResponses, outgoing, { signal })
        else await pipeline(stream, completeCodexResponses, outgoing, { signal })
      } else if (meter) await pipeline(stream, meter, outgoing, { signal })
      else await pipeline(stream, outgoing, { signal })
    } catch { if (!outgoing.destroyed) fail(502, 'The selected model endpoint could not be reached.') }
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(socket, resolve)
  })
  return async () => {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
}

export async function runContainedCoding(assistant: ContainedAssistant, binary: string, options: {
  checkout: string; directory: string; model: string; args: string[]; environment: string[]; schemaFile?: string; openCodeConfig?: string;
  prompt: string; endpoint: CodingModel; signal: AbortSignal; read: (value: unknown, result: RuntimeResult) => void;
  onModelEvent?: (event: RuntimeEvent) => void;
}) {
  const name = 'omnicog-' + assistant + '-' + randomUUID()
  const launcherPath = join(options.directory, name + '.mjs')
  const launcher = await readFile(new URL('./coding-container-launcher.js', import.meta.url))
  await writeFile(launcherPath, launcher, { mode: 0o400 })
  const bridgeDir = await mkdtemp(join(tmpdir(), 'omnicog-model-'))
  let stop: (() => Promise<void>) | undefined
  try {
    stop = await serveCodingRelay(join(bridgeDir, 'model.sock'), assistant, options.endpoint, options.model, options.signal, inference => {
      const { usage } = inference
      options.onModelEvent?.({ kind: 'inference', inference, text: usage
        ? 'Model usage recorded · ' + usage.inputTokens + ' input · ' + usage.outputTokens + ' output'
        : 'The model response did not include complete token usage.' })
    })
    const schemaMount = options.schemaFile ? bind(options.schemaFile, '/runtime/schema.json', true) : []
    const configMount = options.openCodeConfig ? bind(options.openCodeConfig, '/etc/opencode/opencode.json', true) : []
    return await runCodingProcess('docker', [
      ...containerArgs(options.checkout, binary, name, assistant),
      ...bind(launcherPath, '/runtime/launch.mjs', true), ...bind(bridgeDir, '/relay', true), ...schemaMount, ...configMount,
      ...options.environment.flatMap(setting => ['-e', setting]),
      image, 'node', '/runtime/launch.mjs', assistant, ...options.args,
    ], {
      name: codingRuntimeNames[runtimes[assistant]], cwd: options.checkout, signal: options.signal,
      input: options.prompt, read: options.read,
    })
  } finally {
    await removeContainer(name)
    await stop?.()
    await rm(bridgeDir, { recursive: true, force: true })
  }
}
