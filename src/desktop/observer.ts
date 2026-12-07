import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { withThreadMessages } from "@omnicog/core/shared/observation"
import type { DepartedAgent, Observation, ObservedAgent, ObservedChannel, ObservedMessage, ObservedState, ObserverCommand, ObserverResult, StateEvent } from "@omnicog/core/shared/observation"

const roster = z.object({ swarm: z.string(), agents_total: z.number(), workers_total: z.number().optional(),
  pending_prompts: z.number().optional(), cost_usd: z.number().optional(), released: z.unknown().optional(),
})
const agentPage = z.object({
  agents: z.array(z.object({
    name: z.string(), type: z.string(), state: z.string(), pending: z.number().optional(), model: z.string().optional(),
    last_heartbeat: z.string().nullish(), created_at: z.string().optional(), worker: z.string().nullish(),
    msgboard_principal: z.string().nullish(),
  })),
  cursor: z.string().nullish(),
})
const channelList = z.object({ channels: z.array(z.object({ id: z.number(), name: z.string(), kind: z.string().optional() })) })
const messagePage = z.object({
  messages: z.array(z.object({
    id: z.int().positive(), seq: z.int().positive(), created_at: z.union([z.number(), z.string()]),
    body: z.string(), thread_id: z.number().nullish(), reply_to: z.number().nullish(),
    sender: z.object({ id: z.number().optional(), external_id: z.string(), display_name: z.string().nullish() }),
  })),
  next_cursor: z.number().nullish(),
  has_more: z.boolean().optional(),
})
const healthSchema = z.object({ body: z.object({ alerts: z.array(z.object({ msg: z.string() })).optional() }) })

type Credentials = { url: string; token?: string }
type Connection = Extract<ObserverCommand, { type: 'connect' }>
type Board = NonNullable<Connection['board']>
type BoardPage = z.infer<typeof messagePage>['messages']
type HistoryPage = { before?: number; messages: ObservedMessage[] }
type BoardCapture = HistoryPage & { cursor: number }
type ThreadCapture = HistoryPage & { id: string; channel: string }
type Registry = { agents: ObservedAgent[]; complete: boolean }
const boardPageSize = 250
const threadPageSize = 500
const boardHistoryLimit = 4000
const compareBoardPosts = (a: ObservedMessage, b: ObservedMessage) => a.at - b.at || Number(a.id) - Number(b.id)

class ExternalError extends Error {
  constructor(service: string, readonly status?: number, readonly retryMs?: number) {
    super(status ? service + ' returned HTTP ' + status + '.' : service + ' could not be reached.')
  }
}

function endpoint(value: string, token?: string) {
  const url = new URL(value.trim())
  if (url.username || url.password || url.hash || url.search) throw new Error('Enter a base URL without credentials, a query, or a fragment.')
  if (token && url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new Error('Use HTTPS or a local SSH tunnel when sending a token.')
  }
  return url.href.replace(/\/+$/, '')
}

async function readJson(service: string, url: string, headers: Record<string, string>, signal: AbortSignal): Promise<unknown> {
  let response: Response
  try {
    response = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(9000)]) })
  } catch {
    throw new ExternalError(service)
  }
  if (!response.ok) {
    const header = response.headers.get('retry-after')
    const time = header ? Number(header) : NaN
    const retry = Number.isFinite(time) ? time * 1000 : header ? Date.parse(header) - Date.now() : undefined
    await response.body?.cancel()
    throw new ExternalError(service, response.status, retry)
  }
  const reader = response.body?.getReader()
  if (!reader) throw new ExternalError(service)
  const decoder = new TextDecoder()
  let text = ''
  let bytes = 0
  try {
    while (true) {
      const part = await reader.read()
      if (part.done) break
      bytes += part.value.byteLength
      if (bytes > 8_000_000) throw new Error(service + ' returned more data than the observation limit.')
      text += decoder.decode(part.value, { stream: true })
    }
    return JSON.parse(text + decoder.decode())
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

function credentialHeaders(server: Credentials, proxyToken?: string): Record<string, string> {
  const headers: Record<string, string> = { accept: 'application/json' }
  if (server.token) {
    headers['X-Legion-Token'] = server.token
    headers.authorization = 'Bearer ' + server.token
  }
  if (proxyToken) headers.authorization = 'Bearer ' + proxyToken
  return headers
}

function status(state: string, pending?: number): ObservedState {
  if (state === 'working') return 'running'
  if (state === 'stuck') return 'blocked'
  if (state === 'dead') return 'offline'
  if (state === 'idle') return pending ? 'queued' : 'waiting'
  return 'unknown'
}

function timestamp(value: number | string | null | undefined): number | undefined {
  if (value === undefined || value === null) return undefined
  const time = typeof value === 'number' ? (value < 10_000_000_000 ? value * 1000 : value) : Date.parse(value)
  return Number.isFinite(time) && Math.abs(time) <= 8_640_000_000_000_000 ? Math.trunc(time) : undefined
}

function boardMessages(channel: string, page: BoardPage, existing: ObservedMessage[], threadId?: string) {
  const messages = new Map(existing.map(message => [message.id, message]))
  for (const message of page) {
    const at = timestamp(message.created_at)
    if (at === undefined) continue
    const key = String(message.id)
    const parent = messages.get(String(message.reply_to ?? message.thread_id ?? ''))
    messages.set(key, {
      id: key, at, text: message.body, channel, from: message.sender.external_id,
      author: message.sender.display_name || message.sender.external_id,
      thread: message.thread_id ? String(message.thread_id) : undefined, to: parent?.from,
    })
  }
  const recent = [...messages.values()].sort(compareBoardPosts).slice(-boardHistoryLimit)
  const opener = threadId && messages.get(threadId)
  if (!opener || recent.some(post => post.id === threadId)) return recent
  return [opener, ...recent.slice(1)].sort(compareBoardPosts)
}

function earlierCursor(page: z.infer<typeof messagePage>, limit: number) {
  if (!page.messages.length || !(page.has_more ?? page.messages.length === limit)) return undefined
  // The upstream next_cursor points to the newest message even in a backward page.
  return Math.min(...page.messages.map(message => message.seq))
}

function recordRoster(observation: Observation, registry: Registry, at: number) {
  const previous = new Map(observation.agents.map(agent => [agent.id, agent]))
  const incoming = new Map(registry.agents.map(agent => [agent.id, agent]))
  const past = observation.departedAgents ?? []
  const departures = new Map(past.map(agent => [agent.id, agent.leftAt]))
  const newlyLeft: DepartedAgent[] = []
  const events: StateEvent[] = []

  for (const agent of observation.agents) {
    const next = incoming.get(agent.id)
    const replaced = next?.joinedAt !== undefined && agent.joinedAt !== undefined && next.joinedAt > agent.joinedAt
    if (next && !replaced) continue
    const leftAt = Math.max(at, agent.joinedAt ?? at)
    newlyLeft.push({ ...agent, leftAt })
    departures.set(agent.id, leftAt)
    previous.delete(agent.id)
    events.push({ at: leftAt, agent: agent.id, state: registry.complete || replaced ? 'retired' : 'unknown' })
  }

  const agents = registry.agents.map(agent => {
    const prior = previous.get(agent.id)
    const joinedAt = prior?.joinedAt ?? Math.max(agent.joinedAt ?? at, departures.get(agent.id) ?? -Infinity)
    if (prior?.state !== agent.state || prior.model !== agent.model) {
      events.push({ at: Math.max(at, joinedAt), agent: agent.id, state: agent.state, model: agent.model })
    }
    return { ...agent, joinedAt }
  })

  return {
    agents,
    departedAgents: newlyLeft.length ? [...past, ...newlyLeft].slice(-10_000) : observation.departedAgents,
    states: events.length ? [...observation.states, ...events].slice(-35_000) : observation.states,
  }
}

export class LiveObserver {
  private connection?: Connection
  private lifetime = new AbortController()
  private selected?: string
  private attachmentId?: string
  private ended = false
  private channel?: string
  private sources: z.infer<typeof roster>[] = []
  private observation?: Observation
  private boardError?: string
  private lastRoster = 0
  private lastAgents = 0
  private lastChannels = 0
  private boardRetryAt = 0
  private lastHealth = 0
  private readonly boardHistory = new Map<string, BoardCapture>()
  private readonly threadHistory = new Map<string, ThreadCapture>()
  private threadId?: string
  private threadRequest = 0
  private lastPoll?: Promise<ObserverResult>

  private get thread() { return this.threadId ? this.threadHistory.get(this.threadId) : undefined }

  private result(extra: Partial<ObserverResult> = {}): ObserverResult {
    const capture = this.channel ? this.boardHistory.get(this.channel) : undefined
    const thread = this.thread
    return {
      sources: this.sources.map(item => ({ id: item.swarm, name: item.swarm, agents: item.agents_total })), connected: Boolean(this.connection),
      attachmentId: this.attachmentId, observation: this.observation, ended: this.ended || undefined,
      boardError: this.boardError,
      thread: thread && { id: thread.id, messages: thread.messages, earlierMessages: !this.ended && thread.before !== undefined && thread.messages.length < boardHistoryLimit },
      earlierMessages: !this.ended && capture?.before !== undefined && capture.messages.length < boardHistoryLimit,
      ...extra,
    }
  }

  async command(input: ObserverCommand): Promise<ObserverResult> {
    if (input.type === 'disconnect') {
      this.disconnect()
      return this.result()
    }
    if (input.type === 'connect') {
      const url = endpoint(input.url, input.token || input.proxyToken)
      const board = input.board && { ...input.board, url: endpoint(input.board.url, input.board.token) }
      if (input.proxyToken && !new URL(url).hostname.endsWith('.hf.jobs')) {
        throw new Error('A Hugging Face Jobs proxy token requires an hf.jobs controller address.')
      }
      this.disconnect()
      this.connection = { ...input, url, board }
      return this.poll()
    }
    if (input.type === 'capture') {
      const observation = this.observation
      if (!observation || observation.id !== input.id) throw new Error('Open the swarm you want to record.')
      const messages = new Map<string, ObservedMessage>()
      const channels = new Set(this.boardHistory.keys())
      for (const post of observation.messages) {
        messages.set(post.id, post)
        channels.add(post.channel)
      }
      for (const capture of [...this.boardHistory.values(), ...this.threadHistory.values()]) {
        for (const post of capture.messages) messages.set(post.id, post)
      }
      return this.result({ observation: {
        ...observation, live: false, messages: [...messages.values()].sort(compareBoardPosts),
        channels: observation.channels.filter(channel => channels.has(channel.id)),
        currentChannel: observation.currentChannel && channels.has(observation.currentChannel) ? observation.currentChannel : undefined,
      } })
    }
    if (!this.connection) return this.result()
    if (input.type === 'earlier') return this.readEarlier(input.channel, input.thread)
    if (input.type === 'thread') return this.openThread(input.id)
    if (input.type === 'select') {
      if (!this.sources.some(source => source.swarm === input.id)) throw new Error('That swarm is no longer available.')
      this.lifetime.abort()
      this.lifetime = new AbortController()
      this.lastPoll = undefined
      this.select(input.id)
    }
    if (input.type === 'channel' && input.id !== this.channel) {
      if (!this.observation?.channels.some(channel => channel.id === input.id)) throw new Error('That channel is no longer available.')
      if (!this.ended) {
        this.lifetime.abort()
        this.lifetime = new AbortController()
        this.lastPoll = undefined
      }
      this.channel = input.id
      this.boardRetryAt = 0
      this.threadId = undefined
      this.observation = { ...this.observation, currentChannel: input.id, messages: this.boardHistory.get(input.id)?.messages ?? [] }
    }
    if (this.ended && input.type === 'channel') return this.result()
    return this.poll()
  }

  disconnect() {
    this.lifetime.abort()
    this.lifetime = new AbortController()
    this.connection = undefined
    this.selected = undefined
    this.attachmentId = undefined
    this.ended = false
    this.sources = []
    this.observation = undefined
    this.lastPoll = undefined
    this.lastRoster = 0
    this.lastAgents = 0
    this.lastChannels = 0
    this.boardRetryAt = 0
    this.lastHealth = 0
    this.channel = undefined
    this.boardHistory.clear()
    this.threadHistory.clear()
    this.threadId = undefined
    this.boardError = undefined
  }

  private select(id: string) {
    this.selected = id
    this.attachmentId = randomUUID()
    this.ended = false
    this.channel = undefined
    this.boardHistory.clear()
    this.threadHistory.clear()
    this.threadId = undefined
    this.lastAgents = 0
    this.lastChannels = 0
    this.boardRetryAt = 0
    this.boardError = undefined
    this.lastHealth = 0
    this.observation = {
      id, title: id, source: 'legion', live: true, updatedAt: Date.now(),
      agents: [], messages: [], states: [], channels: [],
    }
  }

  private retainLastCapture() {
    const observation = this.observation
    if (!observation || this.ended) return
    this.ended = true
    this.threadRequest++
    this.boardError = undefined
    const messages = this.thread?.messages.length ? withThreadMessages(observation, this.thread.messages).messages : observation.messages
    const room = this.channel && this.boardHistory.get(this.channel)
    if (room) room.messages = messages
    this.observation = {
      ...observation, live: false, messages,
      channels: observation.channels.filter(channel => this.boardHistory.has(channel.id)),
    }
  }

  private poll(): Promise<ObserverResult> {
    if (!this.connection) return Promise.resolve(this.result())
    if (this.lastPoll) return this.lastPoll
    const signal = this.lifetime.signal
    const polling = this.read(this.connection, signal)
    this.lastPoll = polling
    void polling.finally(() => { if (this.lastPoll === polling) this.lastPoll = undefined }).catch(() => undefined)
    return polling
  }

  private async read(connection: Connection, signal: AbortSignal): Promise<ObserverResult> {
    const read = (path: string) => readJson('Legion', connection.url + path, credentialHeaders(connection, connection.proxyToken), signal)
    try {
      const now = Date.now()
      if (now - this.lastRoster >= 15_000) {
        const sources = z.array(roster).parse(await read('/swarms'))
        if (signal.aborted) return this.result()
        this.sources = sources
        this.lastRoster = now
      }
      if (this.selected && !this.sources.some(source => source.swarm === this.selected)) this.retainLastCapture()
      if (this.ended) return this.result({ nextPollMs: 5000 })
      const id = this.selected ?? this.sources[0]?.swarm
      if (id && !this.selected) this.select(id)
      if (!id || !this.observation || signal.aborted) return this.result()
      const path = '/swarms/' + encodeURIComponent(id)
      const observation = this.observation
      const current = this.sources.find(source => source.swarm === id)
      const registry = now - this.lastAgents >= 5000
      const refreshHealth = now - this.lastHealth >= 30_000
      const health = refreshHealth
        ? read(path + '/health').then(value => healthSchema.safeParse(value)).catch(() => undefined)
        : Promise.resolve(undefined)
      const [agentResult, healthResult, board] = await Promise.all([
        registry ? this.readAgents(path, read).then(roster => ({ roster }), error => ({ error })) : Promise.resolve(undefined),
        health,
        connection.board ? this.readBoard(connection.board, observation, signal) : Promise.resolve(undefined),
      ])
      if (signal.aborted) return this.result()
      const nextRoster = agentResult && 'roster' in agentResult ? agentResult.roster : undefined
      const registryError = agentResult && 'error' in agentResult ? agentResult.error : undefined
      if (registryError instanceof ExternalError && registryError.status === 404) this.lastRoster = 0
      if (registry && !registryError) this.lastAgents = now
      if (refreshHealth) this.lastHealth = now
      const capture = this.channel ? this.boardHistory.get(this.channel) : undefined
      this.observation = {
        ...observation,
        ...(nextRoster && recordRoster(observation, nextRoster, now)),
        live: !current?.released,
        updatedAt: registryError ? observation.updatedAt : now,
        messages: capture?.messages ?? board?.messages ?? observation.messages,
        channels: board?.channels ?? observation.channels,
        currentChannel: this.channel,
        stats: {
          queued: current?.pending_prompts ?? 0, workers: current?.workers_total ?? 0, cost: current?.cost_usd,
          alerts: healthResult?.success ? healthResult.data.body.alerts?.map(alert => alert.msg) : observation.stats?.alerts,
        },
      }
      if (registryError) return this.result({
        error: registryError instanceof ExternalError ? registryError.message : 'Legion returned an unsupported agent roster.',
        nextPollMs: Math.max(5000, Math.min(120_000, registryError instanceof ExternalError ? registryError.retryMs ?? 5000 : 5000)),
      })
      return this.result({ nextPollMs: 1750 })
    } catch (cause) {
      if (signal.aborted) return this.result()
      const error = cause instanceof Error && !(cause instanceof z.ZodError) ? cause.message : 'The controller returned an unsupported response.'
      const wait = cause instanceof ExternalError ? cause.retryMs : undefined
      return this.result({ error, nextPollMs: Math.max(5000, Math.min(120_000, wait ?? 5000)) })
    }
  }

  private async readAgents(path: string, read: (path: string) => Promise<unknown>): Promise<Registry> {
    const agents = new Map<string, ObservedAgent>()
    const cursors = new Set<string>()
    let cursor: string | undefined
    do {
      const parameters = new URLSearchParams({ limit: '500' })
      if (cursor) parameters.set('cursor', cursor)
      const page = agentPage.parse(await read(path + '/agents?' + parameters))
      for (const member of page.agents) agents.set(member.name, {
        id: member.name, name: member.name, group: member.type, state: status(member.state, member.pending),
        model: member.model, role: member.type, detail: member.worker ? 'Worker ' + member.worker : undefined,
        heartbeat: timestamp(member.last_heartbeat), joinedAt: timestamp(member.created_at),
      })
      if (page.cursor && cursors.has(page.cursor)) throw new Error('Legion returned a repeated roster cursor.')
      cursor = page.cursor ?? undefined
      if (cursor) cursors.add(cursor)
    } while (cursor && agents.size < 10_000 && cursors.size < 20)
    return { agents: [...agents.values()].slice(0, 10_000), complete: !cursor && agents.size <= 10_000 }
  }

  private async openThread(id?: string): Promise<ObserverResult> {
    const request = ++this.threadRequest
    const channel = this.channel
    if (!id || !channel) {
      this.threadId = undefined
      return this.result()
    }
    const saved = this.threadHistory.get(id)
    if (saved?.channel === channel) {
      this.rememberThread(saved)
      return this.result()
    }
    const knownPosts = () => this.observation?.messages.filter(post => post.channel === channel && (post.id === id || post.thread === id)) ?? []
    if (this.ended) {
      this.threadId = undefined
      const messages = knownPosts()
      if (messages.length) this.rememberThread({ id, channel, messages })
      return this.result()
    }
    const board = this.connection?.board
    if (!board) return this.result()
    const signal = this.lifetime.signal
    const current = () => !signal.aborted && request === this.threadRequest && this.channel === channel
    const read = async (parameters: URLSearchParams) => messagePage.parse(await this.boardRequest(
      board, '/channels/' + encodeURIComponent(channel) + '/messages?' + parameters, signal))
    try {
      const page = await read(new URLSearchParams({ thread: id, before: String(Number.MAX_SAFE_INTEGER), limit: String(threadPageSize) }))
      if (!current()) return this.result()
      const before = earlierCursor(page, threadPageSize)
      let opener: BoardPage = []
      if (before !== undefined && !page.messages.some(post => String(post.id) === id) && !knownPosts().some(post => post.id === id)) {
        const first = await read(new URLSearchParams({ thread: id, after: '0', limit: '1' }))
        opener = first.messages.filter(post => String(post.id) === id)
      }
      if (current()) {
        const messages = boardMessages(channel, [...opener, ...page.messages], knownPosts(), id)
        this.rememberThread({ id, channel, before, messages })
      }
    } catch (error) {
      if (current()) {
        if (error instanceof z.ZodError) throw new Error('Msgboard returned an unsupported thread page.')
        throw error
      }
    }
    return this.result()
  }

  private rememberThread(thread: ThreadCapture) {
    this.threadId = thread.id
    this.threadHistory.delete(thread.id)
    this.threadHistory.set(thread.id, thread)
    if (this.threadHistory.size > 8) this.threadHistory.delete(this.threadHistory.keys().next().value!)
  }

  private async readEarlier(channel: string, thread?: string): Promise<ObserverResult> {
    const board = this.connection?.board
    const activeCapture = () => thread ? (this.thread?.id === thread ? this.thread : undefined) : this.boardHistory.get(channel)
    const capture = activeCapture()
    const before = capture?.before
    if (!board || this.ended || this.channel !== channel || !capture || before === undefined) return this.result()
    const limit = Math.min(boardPageSize, boardHistoryLimit - capture.messages.length)
    if (limit <= 0) return this.result()
    const signal = this.lifetime.signal
    const current = () => !signal.aborted && !this.ended && this.channel === channel && activeCapture()?.before === before
    try {
      const parameters = new URLSearchParams({ before: String(before), limit: String(limit) })
      if (thread) parameters.set('thread', thread)
      const page = messagePage.parse(await this.boardRequest(board, '/channels/' + encodeURIComponent(channel) + '/messages?' + parameters, signal))
      if (!current()) return this.result()
      if (page.messages.some(message => message.seq >= before)) throw new Error('Msgboard returned an overlapping history page. Try loading earlier messages again.')
      const latest = activeCapture()!
      const messages = boardMessages(channel, page.messages, latest.messages, thread)
      const earlier = earlierCursor(page, limit)
      if ('id' in latest) this.threadHistory.set(latest.id, { ...latest, before: earlier, messages })
      else {
        this.boardHistory.set(channel, { ...latest, before: earlier, messages })
        if (this.observation) this.observation = { ...this.observation, messages }
      }
    } catch (error) {
      if (current()) {
        if (error instanceof z.ZodError) throw new Error('Msgboard returned an unsupported history page.')
        throw error
      }
    }
    return this.result()
  }

  private async readBoard(board: Board, observation: Observation, signal: AbortSignal) {
    if (Date.now() < this.boardRetryAt) return
    const read = (path: string) => this.boardRequest(board, path, signal)
    let rooms: ObservedChannel[] = observation.channels
    try {
      if (Date.now() - this.lastChannels >= 30_000) {
        const channels = channelList.parse(await read('/channels'))
        rooms = channels.channels.filter(room => room.kind !== 'dm').map(room => ({ id: String(room.id), name: room.name }))
        if (signal.aborted) return
        this.lastChannels = Date.now()
      }
      const channel = rooms.find(room => room.id === this.channel) ?? rooms.find(room => room.name === 'general') ?? rooms[0]
      if (!channel) {
        this.channel = undefined
        this.threadId = undefined
        return { channels: rooms, messages: [] }
      }
      const switched = this.channel !== channel.id
      const cursor = this.boardHistory.get(channel.id)?.cursor
      const parameters = new URLSearchParams({ limit: String(boardPageSize) })
      if (cursor === undefined) parameters.set('before', String(Number.MAX_SAFE_INTEGER))
      else parameters.set('after', String(cursor))
      const page = messagePage.parse(await read('/channels/' + encodeURIComponent(channel.id) + '/messages?' + parameters))
      if (signal.aborted) return
      const captured = this.boardHistory.get(channel.id)
      const messages = boardMessages(channel.id, page.messages, captured?.messages ?? [])
      for (const [id, thread] of this.threadHistory) {
        if (thread.channel !== channel.id) continue
        const updates = page.messages.filter(message => String(message.id) === id || String(message.thread_id) === id)
        if (updates.length) this.threadHistory.set(id, { ...thread, messages: boardMessages(channel.id, updates, thread.messages, id) })
      }
      this.channel = channel.id
      if (switched) this.threadId = undefined
      const nextCursor = Math.max(cursor ?? 0, page.next_cursor ?? 0, ...page.messages.map(message => message.seq))
      this.boardHistory.delete(channel.id)
      this.boardHistory.set(channel.id, { messages, cursor: nextCursor, before: captured ? captured.before : earlierCursor(page, boardPageSize) })
      if (this.boardHistory.size > 8) {
        const oldest = this.boardHistory.keys().next().value!
        this.boardHistory.delete(oldest)
        for (const [id, thread] of this.threadHistory) {
          if (thread.channel === oldest) this.threadHistory.delete(id)
        }
      }
      this.boardError = undefined
      this.boardRetryAt = 0
      return { channels: rooms, messages }
    } catch (cause) {
      if (!signal.aborted) {
        this.boardError = cause instanceof ExternalError ? cause.message : 'Msgboard returned an unsupported response.'
        this.boardRetryAt = Date.now() + Math.max(5000, Math.min(120_000, cause instanceof ExternalError ? cause.retryMs ?? 5000 : 5000))
        return { channels: rooms, messages: observation.messages }
      }
    }
  }

  private boardRequest(board: Board, path: string, signal: AbortSignal) {
    const headers: Record<string, string> = { accept: 'application/json' }
    if (board.token) headers.authorization = 'Bearer ' + board.token
    return readJson('Msgboard', board.url + '/v1' + path, headers, signal)
  }
}
