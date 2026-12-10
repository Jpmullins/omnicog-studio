import { z } from 'zod'
import { swarmTeamSizeSchema } from './topology.js'

export const workerId = z.uuid()
export const workerSshHost = z.string().trim().regex(/^(?:[A-Za-z0-9_][A-Za-z0-9_.-]*@)?[A-Za-z0-9_][A-Za-z0-9_.-]{0,250}$/, 'Enter an SSH host such as spark-tail or user@hostname.').max(300)
const remoteModelUrl = z.url({ protocol: /^https?$/ }).max(2048).refine(value => {
  const url = new URL(value)
  return !url.username && !url.password && !url.search && !url.hash
}, 'Use a model endpoint without embedded credentials, a query string, or a fragment.')
export const sshWorkerLaunch = z.strictObject({
  host: workerSshHost, name: z.string().trim().min(1).max(100).optional(), slots: z.number().int().min(1).max(32),
  provider: z.strictObject({ url: remoteModelUrl, model: z.string().trim().min(1).max(200), requiresKey: z.boolean().optional() }).optional(),
})
export type SshWorkerLaunch = z.infer<typeof sshWorkerLaunch>
export const sshWorkerCommand = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('start'), attempt: z.uuid(), id: workerId.optional(), launch: sshWorkerLaunch,
    key: z.string().trim().max(8192).regex(/^[^\r\n\0]*$/).optional() }),
  z.strictObject({ type: z.literal('cancel'), attempt: z.uuid() }),
])
export type SshWorkerCommand = z.infer<typeof sshWorkerCommand>
export const workerSchema = z.strictObject({
  id: workerId,
  baseUrl: z.url({ protocol: /^https?$/ }).max(2048),
  ssh: z.object({ host: z.string().min(1).max(300), destinationPort: z.number().int().min(1).max(65535) }).optional(),
  launch: sshWorkerLaunch.optional(),
})
export type WorkerConfig = z.infer<typeof workerSchema>

export function workerAddress(value: string): URL {
  const url = new URL(value)
  if (url.username || url.password || url.search || url.hash) throw new Error('Use a worker URL without embedded credentials, query parameters, or fragments.')
  if (url.protocol !== 'https:' && (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
    throw new Error('Use HTTPS or an SSH-forwarded loopback endpoint for a remote worker.')
  }
  return url
}

const pairingCodePrefix = 'merocosm-worker:v1:'
export const workerPairingCodeLimit = 4096
export const workerToken = z.string().regex(/^[\x21-\x7e]{24,256}$/)
const workerPairing = z.strictObject({ url: workerSchema.shape.baseUrl, token: workerToken })

export function workerPairingCode(endpoint: string, token: string) {
  const url = workerAddress(endpoint).href
  const payload = workerPairing.parse({ url, token })
  return pairingCodePrefix + btoa(JSON.stringify(payload)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

export function readWorkerPairingCode(value: string): { url: URL; token: string } | undefined {
  const code = value.trim()
  if (code.length > workerPairingCodeLimit || !code.startsWith(pairingCodePrefix)) return
  const encoded = code.slice(pairingCodePrefix.length)
  if (!/^[a-zA-Z0-9_-]+$/.test(encoded)) return
  try {
    const { url, token } = workerPairing.parse(JSON.parse(atob(encoded.replaceAll('-', '+').replaceAll('_', '/'))))
    return { url: workerAddress(url), token }
  } catch { return }
}

export const workerInfoSchema = z.object({
  instanceId: z.uuid(),
  model: z.string().trim().min(1).max(200),
  slots: z.number().int().min(1).max(32),
})
export const workerExtension = 'urn:merocosm:a2a:inference:1'
export const workerMeteredExtension = 'urn:merocosm:a2a:metered-inference:1'
export const workerMeteredRequest = z.strictObject({
  system: z.string().min(1).max(32_000),
  maxOutputTokens: z.number().int().min(1).max(1_000_000),
  temperature: z.number().min(0).max(1).optional(),
})
const tokenCount = z.number().int().min(0).max(100_000_000_000)
export const workerMeteredReceipt = z.strictObject({
  instanceId: workerId,
  model: z.string().trim().min(1).max(200),
  complete: z.boolean(),
  requestId: z.string().min(1).max(256).optional(),
  usage: z.strictObject({ inputTokens: tokenCount, outputTokens: tokenCount,
    reasoningTokens: tokenCount.optional(), cachedTokens: tokenCount.optional() }).optional(),
})
export type WorkerMeteredRequest = z.infer<typeof workerMeteredRequest>
export type WorkerMeteredReceipt = z.infer<typeof workerMeteredReceipt>
export const workerSkill = 'merocosm-inference'

export type WorkerProfile = WorkerConfig & z.infer<typeof workerInfoSchema> & { name: string }
export type WorkerStatus = WorkerProfile & { online: boolean; active: number; error?: string }
export type ExecutorReceipt = { id: string; name: string; model: string; instanceId: string; remoteTaskId?: string }

export const executionSchema = z.strictObject({
  workers: z.array(workerId).min(1).max(32).refine(ids => new Set(ids).size === ids.length, 'Choose each remote worker only once.'),
  concurrency: z.number().int().min(1).max(64),
  teamSize: swarmTeamSizeSchema.optional(),
})
export type RemoteExecution = z.infer<typeof executionSchema>
