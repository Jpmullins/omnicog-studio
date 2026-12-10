import { randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { createServer as createTlsServer } from 'node:https'
import express from 'express'
import { AGENT_CARD_PATH, A2A_PROTOCOL_VERSION, Role, TaskState } from '@a2a-js/sdk'
import type { AgentCard, Message, Part, TaskStatus } from '@a2a-js/sdk'
import { AgentEvent, DefaultRequestHandler, InMemoryTaskStore } from '@a2a-js/sdk/server'
import type { AgentExecutor, ExecutionEventBus, RequestContext } from '@a2a-js/sdk/server'
import { agentCardHandler, jsonRpcHandler, UserBuilder } from '@a2a-js/sdk/server/express'
import type { Provider } from '../shared/protocol.js'
import { workerExtension, workerInfoSchema, workerMeteredExtension, workerMeteredRequest, workerSkill, workerToken } from '../shared/workers.js'
import { generate, generateMetered, providerUrl, validateKey } from './providers.js'

export const workerRpcPath = '/a2a'

export function textPart(value: string): Part {
  return { content: { $case: 'text', value }, filename: '', mediaType: 'text/plain', metadata: undefined }
}

export function textFrom(parts: Part[]): string {
  return parts.flatMap(part => part.content?.$case === 'text' ? [part.content.value] : []).join('\n')
}

function agentMessage(text: string, context: RequestContext): Message {
  return {
    role: Role.ROLE_AGENT, messageId: randomUUID(), parts: [textPart(text)], taskId: context.taskId,
    contextId: context.contextId, metadata: undefined, extensions: [], referenceTaskIds: [],
  }
}

type WorkerOptions = {
  provider: Provider; token: string; key?: string; name: string; slots: number; port?: number; host?: string;
  tls?: { cert: string; key: string };
}

export async function serveA2aWorker(options: WorkerOptions) {
  const host = options.host ?? '127.0.0.1'
  if (!options.tls && !['127.0.0.1', '::1'].includes(host)) throw new Error('Use TLS to listen outside loopback.')
  if (!workerToken.safeParse(options.token).success) throw new Error('Use a worker token between 24 and 256 non-whitespace characters.')
  validateKey(options.provider, options.key)
  providerUrl(options.provider)
  const info = workerInfoSchema.parse({ instanceId: randomUUID(), model: options.provider.model, slots: options.slots })
  const supportsMetering = options.provider.kind !== 'openai-plan'
  const active = new Map<string, AbortController>()
  let closing = false
  let completed = 0
  let canceled = 0
  const executor: AgentExecutor = {
    async execute(context: RequestContext, bus: ExecutionEventBus) {
      const { taskId, contextId, userMessage } = context
      const status = (state: TaskState, message?: string): TaskStatus => ({
        state, message: message ? agentMessage(message, context) : undefined, timestamp: new Date().toISOString(),
      })
      const update = (state: TaskState, message?: string) => bus.publish(AgentEvent.statusUpdate({ taskId, contextId, status: status(state, message), metadata: undefined }))
      bus.publish(AgentEvent.task(context.task ?? {
        id: taskId, contextId, status: status(TaskState.TASK_STATE_SUBMITTED), artifacts: [], history: [], metadata: undefined,
      }))
      const prompt = textFrom(userMessage.parts)
      if (!prompt.trim() || Buffer.byteLength(prompt) > 160_000) { update(TaskState.TASK_STATE_FAILED, 'Send a text assignment under 160 KB.'); return }
      const metered = userMessage.extensions.includes(workerMeteredExtension)
      const requested = metered ? workerMeteredRequest.safeParse(userMessage.metadata?.[workerMeteredExtension]) : undefined
      if (metered && (!supportsMetering || !requested?.success)) { update(TaskState.TASK_STATE_FAILED, 'Send a supported metered assignment.'); return }
      if (closing || active.size >= info.slots) { update(TaskState.TASK_STATE_FAILED, 'This worker is at capacity.'); return }
      const controller = new AbortController()
      active.set(taskId, controller)
      update(TaskState.TASK_STATE_WORKING)
      try {
        const result = requested?.success
          ? await generateMetered(options.provider, options.key, { ...requested.data, prompt }, controller.signal)
          : undefined
        const answer = result?.text ?? await generate(options.provider, options.key, prompt.trim(), controller.signal)
        const metadata = result && { [workerMeteredExtension]: { instanceId: info.instanceId, model: info.model, complete: result.complete,
          ...(result.requestId && { requestId: result.requestId }),
          ...(result.usage && { usage: Object.fromEntries(Object.entries(result.usage).filter(([, value]) => value !== undefined)) }) } }
        controller.signal.throwIfAborted()
        bus.publish(AgentEvent.artifactUpdate({ taskId, contextId, artifact: {
          artifactId: randomUUID(), name: 'Report', description: '', parts: [textPart(answer)], metadata, extensions: result ? [workerMeteredExtension] : [],
        }, append: false, lastChunk: true, metadata: undefined }))
        completed += 1
        update(TaskState.TASK_STATE_COMPLETED)
      } catch (cause) {
        if (controller.signal.aborted) {
          canceled += 1
          update(TaskState.TASK_STATE_CANCELED)
        } else update(TaskState.TASK_STATE_FAILED, cause instanceof Error ? cause.message.slice(0, 500) : 'Inference failed.')
      } finally { active.delete(taskId) }
    },
    async cancelTask(id) { active.get(id)?.abort() },
  }
  const card: AgentCard = {
    name: options.name.trim().slice(0, 100) || 'Merocosm worker', description: 'Execute a text inference assignment using this worker’s locally configured model.',
    version: '0.1.0', provider: undefined,
    supportedInterfaces: [{ url: '', protocolBinding: 'JSONRPC', tenant: '', protocolVersion: A2A_PROTOCOL_VERSION }],
    capabilities: { streaming: true, extensions: [
      { uri: workerExtension, description: 'Text report executor, instance identity and concurrency.', required: false, params: info },
      ...(supportsMetering ? [{ uri: workerMeteredExtension, description: 'Provider token receipt for a bounded model call.', required: false, params: undefined }] : []),
    ] },
    defaultInputModes: ['text/plain'], defaultOutputModes: ['text/plain'],
    securitySchemes: { bearer: { scheme: { $case: 'httpAuthSecurityScheme', value: { scheme: 'bearer', description: 'Worker pairing token', bearerFormat: '' } } } },
    securityRequirements: [{ schemes: { bearer: { list: [] } } }],
    skills: [{ id: workerSkill, name: 'Text inference', description: 'Generate a text report for an assignment.', tags: ['inference'], examples: [], inputModes: ['text/plain'], outputModes: ['text/plain'], securityRequirements: [] }],
    signatures: [],
  }
  const app = express()
  app.disable('x-powered-by')
  const expected = Buffer.from('Bearer ' + options.token)
  app.use((request, response, next) => {
    const provided = Buffer.from(request.headers.authorization ?? '')
    if (provided.length !== expected.length || !timingSafeEqual(expected, provided)) {
      response.setHeader('www-authenticate', 'Bearer')
      response.status(401).json({ error: 'A valid worker token is required.' })
    } else next()
  })
  const handler = new DefaultRequestHandler(card, new InMemoryTaskStore(), executor)
  app.use('/' + AGENT_CARD_PATH, agentCardHandler({ agentCardProvider: handler, cache: { maxAge: 0 } }))
  app.get('/health', (_request, response) => { response.json({ ...info, active: active.size, completed, canceled }) })
  app.use(workerRpcPath, express.json({ limit: '650kb' }), jsonRpcHandler({ requestHandler: handler, userBuilder: UserBuilder.noAuthentication }))
  const server = options.tls ? createTlsServer(options.tls, app) : createServer(app)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port ?? 0, host, resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Could not determine the worker port.')
  const url = (options.tls ? 'https://' : 'http://') + (host.includes(':') ? '[' + host + ']' : host) + ':' + address.port
  card.supportedInterfaces[0].url = url + workerRpcPath
  return {
    url, info, name: card.name,
    close: async () => {
      closing = true
      for (const job of active.values()) job.abort()
      await new Promise<void>(resolve => { server.close(() => resolve()); server.closeIdleConnections() })
    },
  }
}
