import { randomBytes, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { parseArgs } from 'node:util'
import { providerSchema } from '../shared/protocol.js'
import { workerAddress, workerPairingCode } from '../shared/workers.js'
import { serveA2aWorker } from './a2a-worker.js'
import { discover } from './providers.js'

const cloud = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
}

function integer(value: string | undefined, fallback: number, min: number, max: number, flag: string) {
  if (value === undefined) return fallback
  const number = Number(value)
  if (!/^\d+$/.test(value) || number < min || number > max) throw new Error(`${flag} must be an integer from ${min} to ${max}.`)
  return number
}

export async function runWorker(args: string[], command = 'merocosm worker') {
  const { values } = parseArgs({ args, options: {
    help: { type: 'boolean', short: 'h' }, name: { type: 'string' }, slots: { type: 'string' },
    port: { type: 'string' }, listen: { type: 'string' }, 'provider-url': { type: 'string' },
    'provider-kind': { type: 'string' }, model: { type: 'string' }, 'direct-responses': { type: 'boolean' },
    'tls-cert': { type: 'string' }, 'tls-key': { type: 'string' }, 'pair-url': { type: 'string' },
    'ssh-session': { type: 'boolean' },
  } })
  if (values.help) {
    console.log(`${command} [--name NAME] [--slots 2] [--port PORT] [--listen 127.0.0.1]
  [--provider-kind compatible|openai|anthropic|gemini] [--provider-url URL] [--model ID]
  [--direct-responses] [--tls-cert FILE --tls-key FILE] [--pair-url URL]

By default the worker detects a local model endpoint and prints a private pairing code.
Use --pair-url to give the desktop a reachable HTTPS URL when the local listen address is different.
Set MEROCOSM_WORKER_TOKEN to reuse a pairing token and MEROCOSM_WORKER_MODEL_KEY for model API authentication.`)
    return
  }
  const kind = values['provider-kind'] ?? 'compatible'
  if (kind !== 'compatible' && !Object.hasOwn(cloud, kind)) throw new Error('Choose compatible, openai, anthropic, or gemini for --provider-kind.')
  const preset = kind === 'compatible' && !values['provider-url'] ? (await discover()).find(item => !values.model || item.models.includes(values.model)) : undefined
  const baseUrl = values['provider-url'] ?? preset?.baseUrl ?? cloud[kind as keyof typeof cloud]
  const model = values.model ?? preset?.models[0]
  if (!baseUrl || !model) throw new Error('Specify --provider-url and --model for your inference endpoint. Cloud presets require --model.')
  if (Boolean(values['tls-cert']) !== Boolean(values['tls-key'])) throw new Error('Pass both --tls-cert and --tls-key to enable TLS.')
  const tls = values['tls-cert'] && values['tls-key']
    ? { cert: await readFile(values['tls-cert'], 'utf8'), key: await readFile(values['tls-key'], 'utf8') } : undefined
  const name = values.name?.trim() || hostname()
  const thinking = kind === 'compatible' && (values['direct-responses'] || (preset?.server === 'vllm' && /(?:^|[/_-])qwen3[.\d-]/i.test(model))) ? 'disabled' : undefined
  const provider = providerSchema.parse({ id: randomUUID(), kind, name, model, baseUrl, thinking })
  const provisionedToken = process.env.MEROCOSM_WORKER_TOKEN
  const token = provisionedToken || randomBytes(32).toString('base64url')
  const pairUrl = values['pair-url'] ? workerAddress(values['pair-url']).href : undefined
  if (pairUrl && pairUrl.length > 2048) throw new Error('Use a pairing URL at most 2,048 characters long.')
  const worker = await serveA2aWorker({
    provider, token, key: process.env.MEROCOSM_WORKER_MODEL_KEY, name, tls, host: values.listen,
    slots: integer(values.slots, 2, 1, 32, '--slots'), port: integer(values.port, 0, 0, 65535, '--port'),
  })
  const endpoint = pairUrl ?? worker.url
  console.log('Worker endpoint: ' + endpoint)
  if (!provisionedToken) {
    console.log('Worker token: ' + token)
    console.log('Pairing code: ' + workerPairingCode(endpoint, token))
  }
  console.log(`${worker.name} · ${worker.info.model} · ${worker.info.slots} slots`)
  await new Promise<void>(resolve => {
    let heartbeat: NodeJS.Timeout | undefined
    let closing = false
    function close() {
      if (closing) return
      closing = true
      clearTimeout(heartbeat)
      if (values['ssh-session']) {
        process.stdin.off('data', renew)
        process.stdin.off('end', close)
        process.stdin.pause()
      }
      process.off('SIGINT', close)
      process.off('SIGTERM', close)
      void worker.close().then(resolve)
    }
    function renew() {
      clearTimeout(heartbeat)
      heartbeat = setTimeout(close, 35_000)
    }
    process.once('SIGINT', close)
    process.once('SIGTERM', close)
    if (values['ssh-session']) {
      process.stdin.once('end', close)
      process.stdin.on('data', renew)
      renew()
    }
  })
}
