import { randomUUID } from 'node:crypto'
import { AGENT_CARD_PATH, Role, TaskState } from '@a2a-js/sdk'
import { ClientFactory, DefaultAgentCardResolver, JsonRpcTransportFactory } from '@a2a-js/sdk/client'
import type { Client } from '@a2a-js/sdk/client'
import {
  workerAddress, workerExtension, workerInfoSchema, workerMeteredExtension, workerMeteredReceipt, workerSkill, workerToken,
} from '../shared/workers.js'
import type { WorkerMeteredReceipt, WorkerMeteredRequest } from '../shared/workers.js'
import { textFrom, textPart } from './a2a-worker.js'

export async function connectA2aWorker(endpoint: string, token: string, connectionSignal?: AbortSignal) {
  if (!workerToken.safeParse(token).success) throw new Error('Enter the worker pairing token.')
  const address = workerAddress(endpoint)
  const useUrl = address.href.replace(/\/+$/, '')
  const workerFetch: typeof fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.origin !== address.origin) throw new Error('The worker advertised an interface on a different origin.')
    const headers = new Headers(init?.headers)
    headers.set('authorization', 'Bearer ' + token)
    return fetch(input, { ...init, headers, redirect: 'error', signal: init?.signal ?? AbortSignal.timeout(20_000) })
  }
  const resolver = new DefaultAgentCardResolver({ fetchImpl: (input, init) =>
    workerFetch(input, { ...init, signal: connectionSignal ?? init?.signal }) })
  const card = await resolver.resolve(useUrl + '/' + AGENT_CARD_PATH, '').catch(cause => {
    if (cause instanceof Error && cause.name === 'TimeoutError') throw new Error('Timed out reading the worker’s A2A agent card.')
    throw cause
  })
  if (!card.capabilities?.streaming || !card.skills.some(skill => skill.id === workerSkill)) throw new Error('Choose an A2A worker that advertises the Merocosm inference skill and streaming.')
  const reported = workerInfoSchema.safeParse(card.capabilities.extensions.find(extension => extension.uri === workerExtension)?.params)
  if (!reported.success) throw new Error('The worker did not advertise an executor identity, model, and slot count.')
  const rpc = card.supportedInterfaces.find(spec => spec.protocolBinding.toUpperCase() === 'JSONRPC' && /^1\.\d+$/.test(spec.protocolVersion))
  if (!rpc) throw new Error('The worker does not expose an A2A 1.x JSON-RPC interface.')
  const rpcUrl = new URL(rpc.url)
  if (rpcUrl.search || rpcUrl.hash || rpcUrl.username || rpcUrl.password) throw new Error('The worker advertised an invalid RPC endpoint.')
  // Preserve the RPC path while keeping the bearer token on the authorized
  // origin. A forwarded SSH address can differ from the card's origin.
  address.pathname = rpcUrl.pathname
  const client = await new ClientFactory({ transports: [new JsonRpcTransportFactory({ fetchImpl: workerFetch })] }).createFromAgentCard({
    ...card, supportedInterfaces: [{ ...rpc, url: address.href }],
  })
  return { info: reported.data, client, name: card.name.trim().slice(0, 100) || 'Merocosm worker',
    metered: card.capabilities.extensions.some(extension => extension.uri === workerMeteredExtension) }
}

export async function dispatchA2aWorker(client: Client, prompt: string, signal: AbortSignal, options: {
  metered?: WorkerMeteredRequest; onReceipt?: (id: string) => void; onDisconnect?: () => void
} = {}) {
  const artifacts = new Map<string, string>()
  let metering: WorkerMeteredReceipt | undefined
  let remoteId = ''
  let terminal = false
  function recordArtifact(artifact: { artifactId: string; parts: Parameters<typeof textFrom>[0]; metadata?: Record<string, unknown> }, append = false) {
    artifacts.set(artifact.artifactId, (append ? artifacts.get(artifact.artifactId) ?? '' : '') + textFrom(artifact.parts))
    if (options.metered && artifact.metadata?.[workerMeteredExtension]) {
      metering = workerMeteredReceipt.parse(artifact.metadata[workerMeteredExtension])
    }
  }
  try {
    const metered = options.metered
    for await (const event of client.sendMessageStream({
      tenant: '', configuration: undefined, metadata: undefined,
      message: {
        role: Role.ROLE_USER, messageId: randomUUID(), parts: [textPart(prompt)], contextId: '', taskId: '', referenceTaskIds: [],
        metadata: metered && { [workerMeteredExtension]: { system: metered.system, maxOutputTokens: metered.maxOutputTokens,
          ...(metered.temperature !== undefined && { temperature: metered.temperature }) } },
        extensions: metered ? [workerMeteredExtension] : [],
      },
    }, { signal })) {
      const payload = event.payload
      if (!payload) continue
      if (payload.$case === 'message') {
        terminal = true
        const text = textFrom(payload.value.parts)
        if (text && !metered) return { text, metering, remoteId }
        throw new Error('The remote worker returned no report.')
      }
      if (payload.$case === 'task') {
        if (remoteId !== payload.value.id) {
          remoteId = payload.value.id
          options.onReceipt?.(remoteId)
        }
        for (const artifact of payload.value.artifacts) recordArtifact(artifact)
      }
      if (payload.$case === 'artifactUpdate') {
        const artifact = payload.value.artifact
        if (artifact) recordArtifact(artifact, payload.value.append)
      }
      if (payload.$case === 'task' || payload.$case === 'statusUpdate') {
        const status = payload.value.status
        if (status?.state === TaskState.TASK_STATE_COMPLETED) {
          terminal = true
          const text = [...artifacts.values()].join('\n') || (status.message ? textFrom(status.message.parts) : '')
          if (metered ? metering !== undefined && artifacts.size === 1 : text) return { text, metering, remoteId }
          throw new Error('The remote worker completed without the required report.')
        }
        if (status && [TaskState.TASK_STATE_FAILED, TaskState.TASK_STATE_REJECTED, TaskState.TASK_STATE_CANCELED].includes(status.state)) {
          terminal = true
          throw new Error((status.message && textFrom(status.message.parts)) || 'The remote worker did not complete the task.')
        }
      }
    }
    throw new Error('The remote worker closed its stream before completing the task.')
  } catch (cause) {
    if (!terminal) options.onDisconnect?.()
    throw cause
  } finally {
    if (!terminal && remoteId) await client.cancelTask({ id: remoteId, tenant: '', metadata: undefined }, { signal: AbortSignal.timeout(2500) }).catch(() => undefined)
  }
}
