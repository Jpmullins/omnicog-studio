import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { EventType, PROTOCOL_VERSION } from '@ag-ui/core'
import type { AGUIEvent, AgentCapabilities, Interrupt, RunAgentInput, RunFinishedOutcome } from '@ag-ui/core'
import { RunAgentInputSchema } from '@ag-ui/core/schemas'
import { EventEncoder } from '@ag-ui/encoder'
import { z } from 'zod'
import type { AgUiCommand, AgUiConnection, AgUiGrant } from '../shared/ag-ui.js'
import { observeRun } from "@omnicog/core/shared/observation"
import { assignmentProvider } from "@omnicog/core/shared/assignment-models"
import { verifiedDeliverable } from "@omnicog/core/shared/deliverable"
import type { Run } from '../shared/protocol.js'
import { swarmTeamSizeSchema, swarmTopologySchema } from "@omnicog/core/shared/topology"
import type { Workspace } from "@omnicog/core/shared/workspace"
import { portableWorkspace, swarmSurface } from './ag-ui-view.js'
import type { Engine } from './engine.js'
import type { Store } from './store.js'

const encoder = new EventEncoder({ accept: 'text/event-stream' })
const endpoint = '/ag-ui'
const bodyLimit = 400_000
const sessionMax = 512
const waitLimit = 12 * 60_000
const capabilities: AgentCapabilities = {
  identity: { name: 'Omnicog', type: 'swarm' },
  transport: { streaming: true, websocket: false, httpBinary: false, resumable: false },
  state: { snapshots: true, deltas: true },
  multiAgent: { supported: true, delegation: true, handoffs: true },
  tools: { clientProvided: false },
  output: { supportedMimeTypes: ['text/plain'] },
}

type Thread = { localRunId?: string; busy?: boolean; submitted: Set<string>; pending?: Interrupt; workspace?: Workspace }
type Session = { connection: AgUiConnection; server: Server; threads: Map<string, Thread>; accepted: Set<string>; responses: Set<ServerResponse>; workspace?: Workspace }
type InputAction = { type: 'observe' } | { type: 'prompt' | 'view'; id: string; text: string } | { type: 'resume'; recipient?: string; text?: string } | { type: 'abandon' }
class RequestError extends Error { constructor(readonly status: number, message: string) { super(message) } }

function json(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
  response.end(JSON.stringify(value))
}

function allowLocalOrigin(origin: string): boolean {
  try {
    const url = new URL(origin)
    return url.origin === origin && ['http:', 'https:'].includes(url.protocol) && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  } catch { return false }
}

async function readInput(request: IncomingMessage): Promise<RunAgentInput> {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) throw new RequestError(415, 'Send AG-UI input as application/json.')
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > bodyLimit) throw new RequestError(413, 'AG-UI input exceeds 400 KB.')
    chunks.push(chunk)
  }
  let value: unknown
  try { value = JSON.parse(Buffer.concat(chunks).toString()) } catch { throw new RequestError(400, 'The AG-UI request contains malformed JSON.') }
  const result = RunAgentInputSchema.safeParse(value)
  if (!result.success) throw new RequestError(400, 'The AG-UI request has invalid input fields.')
  const input = result.data
  if (!input.runId || input.runId.length > 200 || !input.threadId || input.threadId.length > 200) throw new RequestError(400, 'Use runId and threadId values between 1 and 200 characters.')
  if (input.protocolVersion && !/^1\.\d+$/.test(input.protocolVersion)) throw new RequestError(400, 'Omnicog supports AG-UI protocol version 1.x.')
  return input
}

const forwarded = z.object({ omnicog: z.object({
  observe: z.boolean().optional(),
  a2ui: z.boolean().optional(),
  topology: swarmTopologySchema.optional(),
  teamSize: swarmTeamSizeSchema.optional(),
  view: z.string().trim().min(1).max(4000).optional(),
}).optional() })
type Preferences = NonNullable<z.infer<typeof forwarded>['omnicog']>
const reply = z.strictObject({ recipient: z.string().min(1).max(80), message: z.string().trim().min(1).max(8000) })

function inputAction(session: Session, thread: Thread, input: RunAgentInput, preferences: Preferences, run?: Run): InputAction {
  const message = input.messages.findLast(entry => entry.role === 'user')
  const text = message?.role === 'user' ? (typeof message.content === 'string' ? message.content :
    message.content.filter(part => part.type === 'text').map(part => part.text).join('\n')).trim() : ''
  if (!preferences.observe && !input.resume?.length && /^\/view(?:\s|$)/i.test(text)) {
    if (session.connection.grant.access !== 'run') throw new RequestError(403, 'This connection shares a read-only view.')
    if (!run) throw new RequestError(409, 'Start a swarm on this thread before asking for a view.')
    if (thread.pending) throw new RequestError(409, 'Answer the pending swarm interrupt before revising the view.')
    if (!message?.id || thread.submitted.has(message.id)) throw new RequestError(409, 'Send a new message to revise the view.')
    const description = text.slice(5).trim()
    if (!description || description.length > 4000) throw new RequestError(400, 'Describe the swarm view in 1 to 4000 characters.')
    return { type: 'view', id: message.id, text: description }
  }
  if (session.connection.grant.access === 'observe') return { type: 'observe' }
  if (preferences.observe) {
    if (!run) throw new RequestError(404, 'Start a swarm on this AG-UI thread first.')
    if (input.resume?.length) throw new RequestError(400, 'A monitoring request cannot answer a swarm interrupt.')
    return { type: 'observe' }
  }
  if (thread.pending) {
    const answer = input.resume?.find(entry => entry.interruptId === thread.pending?.id)
    if (!answer) throw new RequestError(409, 'Answer the pending interrupt or monitor the swarm without changing it.')
    if (answer.status === 'cancelled') return { type: 'abandon' }
    if (thread.pending.reason === 'swarm_paused') {
      if (answer.payload !== true) throw new RequestError(400, 'Send true to resume the paused swarm.')
      return { type: 'resume' }
    }
    const result = reply.safeParse(answer.payload)
    if (!result.success || !run?.definition.tasks.some(task => task.id === result.data.recipient && task.role === 'worker' && run.tasks[task.id].status === 'waiting')) {
      throw new RequestError(400, 'Send a message and the ID of a waiting worker.')
    }
    return { type: 'resume', recipient: result.data.recipient, text: result.data.message }
  }
  if (input.resume?.length) throw new RequestError(409, 'There is no interrupt open on this AG-UI thread.')
  if (!message || message.role !== 'user' || !message.id) throw new RequestError(400, 'Include a user message to start or steer a swarm.')
  if (thread.submitted.has(message.id)) throw new RequestError(409, 'This user message was already submitted. Send a new message or monitor the swarm.')
  const steering = run?.status === 'running' || run?.status === 'paused'
  if (!text || text.length > (steering ? 8000 : 12000)) throw new RequestError(400, 'Include a non-empty text goal or steering message within the swarm input limit.')
  return { type: 'prompt', id: message.id, text }
}

function projectRun(run: Run) {
  return {
    id: run.id, title: run.definition.name, status: run.status, pauseReason: run.pauseReason ?? null,
    revision: run.revision, messageCount: run.messages.length, topology: run.mode ? run.topology ?? 'mesh' : null,
    deliverable: verifiedDeliverable(run) ?? null,
    members: run.definition.tasks.map(task => ({
      id: task.id, name: task.agent ?? task.title, role: task.role, lane: task.lane ?? null,
      status: run.tasks[task.id].status, attempt: run.tasks[task.id].attempt,
      executor: run.tasks[task.id].executor?.name ?? null, model: run.tasks[task.id].executor?.model ?? run.tasks[task.id].provider?.model ?? null,
    })),
    board: run.messages.slice(-50).map(({ id, at, from, to, text }) => ({ id, at, from, to, text: text.slice(0, 1400) })),
    research: run.research ? {
      signedIn: run.research.signedIn === true,
      sourcesRead: run.research.visits.filter(visit => visit.page).length,
      visits: run.research.visits.slice(-24).map(visit => ({
        id: visit.id, agent: visit.agent, url: visit.page?.url ?? visit.address, requestedUrl: visit.address,
        title: visit.page?.title ?? null, status: visit.page ? 'read' : visit.error ? 'failed' : 'reading', at: visit.finishedAt ?? visit.at,
        model: visit.inference?.model ?? null, executor: visit.inference?.executor?.name ?? null,
        action: visit.action ?? null, submission: visit.page?.submission ?? null,
      })),
    } : null,
  }
}

type RunProjection = ReturnType<typeof projectRun>
type StateOperations = Extract<AGUIEvent, { type: EventType.STATE_DELTA }>['delta']

function sameFields(before: Record<string, unknown>, after: Record<string, unknown>) {
  return Object.entries(before).every(([key, value]) => after[key] === value)
}

function runDelta(previous: RunProjection, snapshot: RunProjection): StateOperations {
  const { members, board, ...fields } = snapshot
  const delta: StateOperations = []
  for (const [key, value] of Object.entries(fields)) {
    if (JSON.stringify(previous[key as keyof typeof fields]) !== JSON.stringify(value)) {
      delta.push({ op: 'replace', path: '/omnicog/' + key, value })
    }
  }
  if (members.length !== previous.members.length || members.some((member, index) => member.id !== previous.members[index].id)) {
    delta.push({ op: 'replace', path: '/omnicog/members', value: members })
  } else {
    for (const [index, member] of members.entries()) {
      if (!sameFields(previous.members[index], member)) delta.push({ op: 'replace', path: '/omnicog/members/' + index, value: member })
    }
  }

  const offset = previous.board.length ? previous.board.findIndex(post => post.id === board[0]?.id) : 0
  const retained = offset >= 0 ? previous.board.slice(offset) : []
  if (offset >= 0 && retained.length <= board.length && retained.every((post, index) => sameFields(post, board[index]))) {
    for (let index = 0; index < offset; index += 1) delta.push({ op: 'remove', path: '/omnicog/board/0' })
    for (const post of board.slice(retained.length)) delta.push({ op: 'add', path: '/omnicog/board/-', value: post })
  } else delta.push({ op: 'replace', path: '/omnicog/board', value: board })
  return delta
}

function a2ui(state: ReturnType<typeof projectRun>): AGUIEvent {
  const recentSource = state.research?.visits.findLast(visit => visit.status === 'read')
  const members = state.members.slice(0, 8).map(member => member.name + ' · ' + member.status)
  const memberCount = state.members.length
  if (memberCount > members.length) members.push('+' + (memberCount - members.length) + ' more')
  return swarmSurface(state.id, [
    { id: 'root', component: 'Card', child: 'summary' },
    { id: 'summary', component: 'Column', children: ['title', 'status', 'members', ...(state.research ? ['sources'] : []), 'latest'] },
    { id: 'title', component: 'Text', text: { '@path': '/title' } },
    { id: 'status', component: 'Text', variant: 'caption', text: { '@path': '/status' } },
    { id: 'members', component: 'Text', text: { '@path': '/members' } },
    ...(state.research ? [{ id: 'sources', component: 'Text', text: { '@path': '/sources' } }] : []),
    { id: 'latest', component: 'Text', text: { '@path': '/latest' } },
  ], {
    title: state.title, status: 'Swarm ' + state.status + ' · ' + state.messageCount + ' board posts',
    members: members.join('\n\n'),
    sources: state.research ? 'Pages read · ' + state.research.sourcesRead + (recentSource ? '\n\n' + (recentSource.title ?? recentSource.url) : '') : '',
    latest: state.board.at(-1)?.text ?? '',
  })
}

function assistantMessage(send: (event: AGUIEvent) => void, messageId: string, content: string) {
  send({ type: EventType.TEXT_MESSAGE_START, messageId, role: 'assistant' })
  if (content) send({ type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta: content })
  send({ type: EventType.TEXT_MESSAGE_END, messageId })
}

function interrupt(run: Run): Interrupt {
  const paused = run.pauseReason !== 'waiting'
  const waiting = run.definition.tasks.filter(task => run.tasks[task.id].status === 'waiting' && task.role === 'worker')
  return {
    id: run.id + ':resume:' + (run.messages.at(-1)?.id ?? 0),
    reason: paused ? 'swarm_paused' : 'worker_input_required',
    message: paused ? 'Confirm to resume this paused swarm.' : 'Send a reply to a waiting worker. Read the board for the context it requested.',
    responseSchema: paused ? { type: 'boolean', const: true } : {
      type: 'object', required: ['recipient', 'message'], additionalProperties: false,
      properties: { recipient: { type: 'string', enum: waiting.map(task => task.id) }, message: { type: 'string', minLength: 1, maxLength: 8000 } },
    },
  }
}

export class AgUiBridge {
  private session?: Session
  private starting?: Promise<AgUiConnection>

  constructor(private readonly engine: Engine, private readonly store: Store) {}

  async command(command: AgUiCommand): Promise<{ connection?: AgUiConnection }> {
    if (command.type === 'status') return { connection: this.session?.connection }
    if (command.type === 'stop') { await this.close(); return {} }
    if (this.session || this.starting) throw new Error('Stop the existing AG-UI connection before sharing another grant.')
    this.starting = this.start(command.grant)
    try { return { connection: await this.starting } } finally { this.starting = undefined }
  }

  private async start(grant: AgUiGrant): Promise<AgUiConnection> {
    if (grant.access === 'run') {
      const provider = this.store.getProvider(grant.providerId)
      if (!provider || (provider.kind === 'openai-plan' && !this.engine.providerKey(provider.id))) throw new Error('Choose a connected model provider.')
    }
    if (grant.access === 'observe' && !this.store.getRun(grant.runId)) throw new Error('Choose an available swarm to share.')
    const workspace = grant.workspaceId ? this.store.getWorkspace(grant.workspaceId) : undefined
    if (grant.workspaceId && !workspace) throw new Error('Choose an available saved view to share.')
    const connection = { url: '', token: randomBytes(32).toString('base64url'), grant }
    const server = createServer({ requestTimeout: 30_000 }, (request, response) => {
      void this.request(session, request, response).catch(() => {
        if (!response.headersSent) json(response, 500, { error: 'Omnicog could not handle the AG-UI request.' })
        else response.destroy()
      })
    })
    const session: Session = { connection, server, threads: new Map(), accepted: new Set(), responses: new Set(), workspace }
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const address = server.address()
    if (!address || typeof address === 'string') { server.close(); throw new Error('Could not start the AG-UI listener.') }
    connection.url = 'http://127.0.0.1:' + address.port + endpoint
    this.session = session
    return connection
  }

  async close(): Promise<void> {
    await this.starting?.catch(() => undefined)
    const session = this.session
    this.session = undefined
    if (!session) return
    for (const response of session.responses) {
      response.end(encoder.encode({ type: EventType.RUN_ERROR, code: 'BRIDGE_CLOSED', message: 'The Omnicog AG-UI connection was closed.' }))
    }
    await new Promise<void>(resolve => {
      session.server.close(() => resolve())
      session.server.closeIdleConnections()
      const deadline = setTimeout(() => session.server.closeAllConnections(), 1000)
      deadline.unref()
    })
  }

  private async request(session: Session, request: IncomingMessage, response: ServerResponse): Promise<void> {
    const route = request.url === endpoint || request.url === endpoint + '/capabilities'
    const origin = request.headers.origin
    if (origin && route) {
      if (!allowLocalOrigin(origin)) return json(response, 403, { error: 'Use a loopback application origin or a local backend.' })
      response.setHeader('access-control-allow-origin', origin)
      response.setHeader('vary', 'Origin')
      if (request.method === 'OPTIONS') {
        response.writeHead(204, {
          'access-control-allow-methods': 'GET, POST, OPTIONS',
          'access-control-allow-headers': 'Authorization, Content-Type',
        })
        response.end()
        return
      }
    }
    const expected = Buffer.from('Bearer ' + session.connection.token)
    const credential = Buffer.from(request.headers.authorization ?? '')
    if (credential.length !== expected.length || !timingSafeEqual(credential, expected)) return json(response, 401, { error: 'Use the bearer token shown in Omnicog Connections.' })
    if (request.method === 'GET' && [endpoint, endpoint + '/capabilities'].includes(request.url ?? '')) return json(response, 200, {
      ...capabilities,
      humanInTheLoop: { interrupts: session.connection.grant.access === 'run' },
      custom: { omnicog: { access: session.connection.grant.access, a2uiVersion: '1.0', a2uiDefault: session.connection.grant.a2ui === true,
        canGenerateView: session.connection.grant.access === 'run', workspace: session.workspace?.name } },
    })
    if (request.url !== endpoint) return json(response, 404, { error: 'Unknown AG-UI endpoint.' })
    if (request.method !== 'POST') return json(response, 405, { error: 'Use POST to start an AG-UI stream.' })
    let input: RunAgentInput, action: InputAction, thread: Thread, preferences: Preferences
    try {
      input = await readInput(request)
      if (this.session !== session || response.destroyed) return
      if (session.accepted.has(input.runId)) throw new RequestError(409, 'This AG-UI run ID was already accepted. Use a new run ID to follow the thread.')
      if (session.accepted.size >= sessionMax) throw new RequestError(429, 'Restart the AG-UI connection to start additional exchanges.')
      thread = session.threads.get(input.threadId) ?? { submitted: new Set() }
      if (thread.busy || session.responses.size >= 12) throw new RequestError(409, 'Wait for the active AG-UI exchange to close.')
      const runId = session.connection.grant.access === 'observe' ? session.connection.grant.runId : thread.localRunId
      const known = runId ? this.store.getRun(runId) : undefined
      if (runId && !known) throw new RequestError(404, 'The swarm attached to this thread is no longer available.')
      const settings = forwarded.safeParse(input.forwardedProps ?? {})
      if (!settings.success) throw new RequestError(400, 'Omnicog view or swarm settings are invalid.')
      preferences = settings.data.omnicog ?? {}
      action = inputAction(session, thread, input, preferences, known)
      session.accepted.add(input.runId)
      session.threads.set(input.threadId, thread)
      thread.busy = true
    } catch (cause) {
      if (cause instanceof RequestError) return json(response, cause.status, { error: cause.message })
      throw cause
    }

    session.responses.add(response)
    const ids = { threadId: input.threadId, runId: input.runId }
    const send = (event: AGUIEvent) => {
      if (response.destroyed || response.writableEnded) return
      if (response.writableLength > 1_000_000) { response.destroy(); return }
      response.write(encoder.encode(event))
    }
    const finish = (outcome: RunFinishedOutcome) => send({ type: EventType.RUN_FINISHED, ...ids, outcome })
    const fail = (message: string, code = 'SWARM_ERROR') => send({ type: EventType.RUN_ERROR, message, code })
    response.writeHead(200, {
      'content-type': encoder.getContentType(), 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no', 'x-content-type-options': 'nosniff',
    })
    const disconnected = new AbortController()
    response.once('close', () => { session.responses.delete(response); disconnected.abort() })
    send({ type: EventType.RUN_STARTED, ...ids, protocolVersion: PROTOCOL_VERSION, parentRunId: input.parentRunId })
    const keepAlive = setInterval(() => { if (!response.destroyed && !response.writableEnded) response.write(': keep-alive\n\n') }, 10_000)
    try {
      const { grant } = session.connection
      if (action.type === 'abandon') {
        thread.pending = undefined
        finish({ type: 'cancelled' })
      } else {
        const description = action.type === 'view' ? action.text : action.type === 'prompt' ? preferences.view : undefined
        const generated = description && grant.access === 'run' ? await this.engine.generateWorkspace({
          providerId: grant.providerId, current: action.type === 'view' ? thread.workspace ?? session.workspace : session.workspace,
          prompt: 'Design a portable observation view for this user request. Use titles supplied by the user.\n' + description,
        }, disconnected.signal) : undefined
        if (generated) disconnected.signal.throwIfAborted()
        await this.advance(grant, thread, action, input, preferences)
        const localId = grant.access === 'observe' ? grant.runId : thread.localRunId
        if (!localId) throw new Error('Omnicog did not create a swarm for this thread.')
        if (generated) thread.workspace = generated
        if (action.type === 'view' && generated) {
          thread.submitted.add(action.id)
          assistantMessage(send, input.runId + ':view', 'Updated the swarm view to ' + generated.name + '.')
        }
        const render = action.type === 'view' || (preferences.a2ui ?? (Boolean(thread.workspace) || grant.a2ui === true))
        const done = await this.follow(localId, input, { render, workspace: thread.workspace ?? session.workspace, once: action.type === 'view' }, response, send)
        if (!done) return
        if (action.type === 'view' || (grant.access === 'observe' && done.status === 'paused')) finish({ type: 'success' })
        else if (done.status === 'canceled') { thread.pending = undefined; finish({ type: 'cancelled' }) }
        else if (done.status === 'complete') { thread.pending = undefined; finish({ type: 'success' }) }
        else if (done.pauseReason === 'failed') {
          thread.pending = undefined
          fail(done.definition.tasks.map(task => done.tasks[task.id].error).find(Boolean) ?? 'The swarm paused after a task failed.')
        } else {
          thread.pending ??= interrupt(done)
          finish({ type: 'interrupt', interrupts: [thread.pending] })
        }
      }
    } catch (cause) { fail((cause as Error).message) }
    finally {
      clearInterval(keepAlive)
      thread.busy = false
      session.responses.delete(response)
      if (!response.writableEnded && !response.destroyed) response.end()
    }
  }

  private async advance(grant: AgUiGrant, thread: Thread, action: InputAction, input: RunAgentInput, preferences: Preferences) {
    if (grant.access !== 'run' || action.type === 'observe' || action.type === 'abandon' || action.type === 'view') return
    if (action.type === 'resume') {
      if (!thread.localRunId) throw new Error('There is no swarm to resume.')
      const current = this.store.getRun(thread.localRunId)
      if (current?.status === 'paused') {
        if (action.recipient && action.text) await this.engine.command({ type: 'swarmMessage', runId: thread.localRunId, recipient: action.recipient, message: action.text })
        else await this.engine.command({ type: 'control', runId: thread.localRunId, action: 'resume' })
      }
      thread.pending = undefined
      return
    }
    const context = input.context?.map(entry => entry.description + '\n' + entry.value).join('\n\n').trim().slice(0, 12_000)
    const current = thread.localRunId ? this.store.getRun(thread.localRunId) : undefined
    if (current?.status === 'running' || current?.status === 'paused') {
      thread.submitted.add(action.id)
      const message = context ? action.text + '\n\nApplication context supplied by the user:\n' + context.slice(0, Math.max(0, 7950 - action.text.length)) : action.text
      await this.engine.command({ type: 'swarmMessage', runId: current.id, recipient: 'coordinator', message: message.slice(0, 8000) })
    } else {
      const history = input.messages.filter(entry => (entry.role === 'user' || entry.role === 'assistant') && entry.id !== action.id)
        .slice(-10).map(entry => typeof entry.content === 'string' ? entry.role + ': ' + entry.content.slice(0, 1800) : '').filter(Boolean).join('\n')
      const evidence = [context, history && 'Prior conversation supplied by the client:\n' + history].filter(Boolean).join('\n\n').slice(0, 24_000)
      const result = await this.engine.command({ type: 'launchSwarm', providerId: grant.providerId, objective: action.text,
        sources: evidence ? [{ name: 'AG-UI application context', text: evidence }] : undefined,
        topology: preferences.topology, teamSize: preferences.teamSize })
      thread.localRunId = result.runId
      thread.workspace = undefined
      thread.submitted.add(action.id)
    }
  }

  private follow(id: string, input: RunAgentInput, view: { render: boolean; workspace?: Workspace; once: boolean }, response: ServerResponse, send: (event: AGUIEvent) => void): Promise<Run | undefined> {
    if (response.destroyed || response.writableEnded) return Promise.resolve(undefined)
    return new Promise((resolve, reject) => {
      let previous: RunProjection | undefined
      const sent = new Set(input.messages.map(message => message.id))
      const dispose = () => {
        unsubscribe()
        clearTimeout(deadline)
        response.off('close', onClose)
        response.off('finish', onClose)
      }
      const onClose = () => { dispose(); resolve(undefined) }
      const update = (run: Run | undefined) => {
        try {
          if (!run) throw new Error('The swarm is no longer available.')
          const snapshot = projectRun(run)
          const delta = previous ? runDelta(previous, snapshot) : []
          if (!previous) send({ type: EventType.STATE_SNAPSHOT, snapshot: { omnicog: snapshot } })
          else if (delta.length) send({ type: EventType.STATE_DELTA, delta })
          if (view.render && (!previous || delta.length)) {
            if (view.workspace) {
              const models = new Map<string, string>()
              for (const key of new Set([run.providerId, ...run.definition.tasks.map(task => assignmentProvider(run, task))])) {
                const model = key && this.store.getProvider(key)?.model
                if (key && model) models.set(key, model)
              }
              send(portableWorkspace(view.workspace, observeRun(run, models), run.status))
            } else send(a2ui(snapshot))
          }
          previous = snapshot
          for (const post of run.messages) {
            if (post.from !== 'coordinator' || post.to !== 'you') continue
            const messageId = id + ':' + post.id
            if (sent.has(messageId)) continue
            sent.add(messageId)
            assistantMessage(send, messageId, post.text)
          }
          if (view.once || run.status !== 'running') { dispose(); resolve(run) }
        } catch (cause) { dispose(); reject(cause) }
      }
      const unsubscribe = this.store.watchRun(id, update)
      const deadline = setTimeout(() => { dispose(); reject(new Error('The AG-UI exchange timed out. Follow the existing swarm with a new run ID.')) }, waitLimit)
      response.once('close', onClose)
      response.once('finish', onClose)
      update(this.store.getRun(id))
    })
  }
}
