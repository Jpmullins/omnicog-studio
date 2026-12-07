import { z } from 'zod'
import type { McpReceipt, Run, TaskStatus } from './protocol.js'
import { codingRuntimeNames } from './coding.js'
import type { ResearchRun } from './research.js'
import { assignmentProvider, assignmentWorkers } from './assignment-models.js'
import { verifiedDeliverable } from './deliverable.js'
import { institutionAt } from './institution-observation.js'
import type { InstitutionObservation } from './institution-observation.js'

export type ObservedState = TaskStatus | 'offline' | 'unknown'
export type ObservedAgent = {
  id: string
  name: string
  group: string
  state: ObservedState
  model?: string
  executor?: string
  role?: string
  kind?: 'worker' | 'verifier'
  detail?: string
  heartbeat?: number
  joinedAt?: number
}
export type DepartedAgent = ObservedAgent & { leftAt: number }
export type ObservedMessage = {
  id: string
  at: number
  from: string
  author: string
  channel: string
  text: string
  to?: string
  thread?: string
}
export type StateEvent = { at: number; agent: string; state: ObservedState; worker?: { name: string; model: string }; model?: string }
export type ObservedChannel = { id: string; name: string }
export type Observation = {
  id: string
  title: string
  source: 'local' | 'recorded' | 'legion'
  live: boolean
  updatedAt: number
  agents: ObservedAgent[]
  departedAgents?: DepartedAgent[]
  messages: ObservedMessage[]
  states: StateEvent[]
  channels: ObservedChannel[]
  currentChannel?: string
  research?: ResearchRun
  mcpReceipts?: McpReceipt[]
  institution?: InstitutionObservation
  deliverable?: NonNullable<ReturnType<typeof verifiedDeliverable>> & { publishedAt: number }
  stats?: { queued: number; workers: number; cost?: number; alerts?: string[] }
}

export function withThreadMessages(observation: Observation, thread: ObservedMessage[]) {
  const messages = new Map(observation.messages.map(post => [post.id, post]))
  for (const post of thread) messages.set(post.id, post)
  return { ...observation, messages: [...messages.values()].sort((a, b) => a.at - b.at) }
}

export function observationBounds(observation: Observation) {
  let begin = observation.updatedAt
  let end = begin
  const include = (time?: number) => {
    if (time === undefined || !Number.isFinite(time)) return
    begin = Math.min(begin, time)
    end = Math.max(end, time)
  }
  for (const message of observation.messages) include(message.at)
  for (const event of observation.states) include(event.at)
  for (const visit of observation.research?.visits ?? []) {
    include(Date.parse(visit.at))
    if (visit.finishedAt) include(Date.parse(visit.finishedAt))
  }
  for (const receipt of observation.mcpReceipts ?? []) {
    include(receipt.requestedAt)
    include(receipt.finishedAt)
  }
  if (observation.institution) {
    include(observation.institution.startedAt)
    for (const evidence of observation.institution.evidence) include(evidence.at)
    for (const entry of observation.institution.dissent) include(entry.at)
    for (const entry of observation.institution.spending) include(entry.at)
    include(observation.institution.decision?.at)
  }
  include(observation.deliverable?.publishedAt)
  return { begin, end }
}

export function observationAt(observation: Observation, time: number): Observation {
  const { departedAgents, ...current } = observation
  return {
    ...current, live: false, updatedAt: time,
    agents: observedAgentsAt(observation, time),
    messages: observation.messages.filter(message => message.at <= time),
    states: observation.states.filter(event => event.at <= time),
    research: observation.research && researchAt(observation.research, time),
    mcpReceipts: observation.mcpReceipts && mcpReceiptsAt(observation.mcpReceipts, time),
    institution: observation.institution && institutionAt(observation.institution, time),
    deliverable: observation.deliverable && observation.deliverable.publishedAt <= time ? observation.deliverable : undefined,
    stats: undefined,
  }
}

export function mcpReceiptsAt(receipts: McpReceipt[], time: number): McpReceipt[] {
  return receipts.filter(receipt => receipt.requestedAt <= time).map(receipt => {
    if (receipt.finishedAt === undefined || receipt.finishedAt <= time) return receipt
    const { id, task, server, tool, title, requestedAt } = receipt
    return { id, task, server, tool, title, requestedAt, status: 'pending' }
  })
}

const threadId = z.string().regex(/^\d{1,16}$/)

export const observerCommandSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('connect'), url: z.url({ protocol: /^https?$/ }), token: z.string().max(8192).optional(),
    board: z.object({ url: z.url({ protocol: /^https?$/ }), token: z.string().max(8192).optional() }).optional(),
    proxyToken: z.string().max(8192).optional(),
  }),
  z.object({ type: z.literal('select'), id: z.string().min(1).max(200) }),
  z.object({ type: z.literal('channel'), id: z.string().min(1).max(200) }),
  z.object({ type: z.literal('earlier'), channel: z.string().min(1).max(200), thread: threadId.optional() }),
  z.object({ type: z.literal('thread'), id: threadId.optional() }),
  z.object({ type: z.literal('capture'), id: z.string().min(1).max(200) }),
  z.object({ type: z.literal('poll') }),
  z.object({ type: z.literal('disconnect') }),
])
export type ObserverCommand = z.infer<typeof observerCommandSchema>
export type ObserverResult = {
  sources: { id: string; name: string; agents: number }[]
  connected?: boolean
  attachmentId?: string
  ended?: boolean
  observation?: Observation
  error?: string
  boardError?: string
  nextPollMs?: number
  earlierMessages?: boolean
  thread?: { id: string; messages: ObservedMessage[]; earlierMessages?: boolean }
}

const core = [
  { id: 'coordinator', name: 'Coordinator', group: 'Coordination' },
  { id: 'you', name: 'You', group: 'Operators' },
  { id: 'monitor', name: 'Monitor', group: 'Coordination' },
]

type ObservableRun = Pick<Run, 'id' | 'definition' | 'status' | 'createdAt' | 'tasks' | 'messages' | 'sample' |
  'activity' | 'research' | 'mcpReceipts' | 'providerId' | 'execution' | 'assignmentModels' | 'laneModels'> & {
  repository?: Pick<NonNullable<Run['repository']>, 'model' | 'runtime'>
}

export function observeRun(run: ObservableRun, models: ReadonlyMap<string, string> = new Map()): Observation {
  const known = new Map(core.map(agent => [agent.id, agent.name]))
  const firstActivity = new Map<string, number>()
  for (const event of run.activity ?? []) {
    if (!firstActivity.has(event.agent)) firstActivity.set(event.agent, event.at)
  }
  const created = Date.parse(run.createdAt)
  const agents: ObservedAgent[] = run.definition.tasks.map(task => {
    const state = run.tasks[task.id]
    const name = task.agent ?? task.title
    known.set(task.id, name)
    return {
      id: task.id, name, group: task.lane ?? (task.role === 'verifier' ? 'Verification' : 'Workers'),
      role: task.title, kind: task.role, state: state.status,
      model: state.executor?.model ?? state.provider?.model ?? (run.repository ? run.repository.model
        : assignmentWorkers(run, task) ? undefined : models.get(assignmentProvider(run, task) ?? '')),
      executor: state.executor?.name ?? (run.repository && state.attempt > 0 ? codingRuntimeNames[run.repository.runtime ?? 'codex'] : undefined),
      joinedAt: firstActivity.get(task.id) ?? created,
      detail: state.error,
    }
  })
  const completed = !['running', 'paused'].includes(run.status)
  const used = new Set(run.messages.flatMap(message => [message.from, message.to]))
  const participants: ObservedAgent[] = core.filter(agent => used.has(agent.id) || agent.id === 'coordinator').map(agent => ({
    ...agent, state: agent.id === 'coordinator' && completed ? 'complete' : 'unknown',
    joinedAt: created,
  }))
  const messages: ObservedMessage[] = run.messages.map(message => ({
    id: String(message.id), at: Date.parse(message.at), from: message.from,
    author: known.get(message.from) ?? message.from,
    to: message.to === 'all' ? undefined : message.to, channel: 'general', text: message.text,
  }))
  const states = run.activity?.length ? run.activity : run.definition.tasks.flatMap(task => {
    const current = run.tasks[task.id]
    const history: StateEvent[] = [{ at: created, agent: task.id, state: 'queued' }]
    if (current.startedAt) history.push({ at: Date.parse(current.startedAt), agent: task.id, state: 'running' })
    if (current.endedAt) history.push({ at: Date.parse(current.endedAt), agent: task.id, state: current.status })
    return history
  })
  const result = verifiedDeliverable(run)
  const published = result && messages.findLast(message => message.from === 'coordinator' && message.to === 'you' &&
    (message.text === result.text || message.text.startsWith(result.text + '\n\nVerification\n')))
  return {
    id: run.id, title: run.definition.name, source: run.sample ? 'recorded' : 'local', live: !completed,
    updatedAt: states.reduce((latest, event) => Math.max(latest, event.at),
      messages.reduce((latest, message) => Math.max(latest, message.at), created)),
    agents: [...participants, ...agents], messages, states,
    channels: [{ id: 'general', name: 'Swarm board' }], research: run.research,
    mcpReceipts: run.mcpReceipts && Object.values(run.mcpReceipts).sort((first, second) => first.requestedAt - second.requestedAt),
    deliverable: result && published && { ...result, publishedAt: published.at },
  }
}

export function observedAgentsAt(observation: Pick<Observation, 'agents' | 'departedAgents' | 'states'>, time: number): ObservedAgent[] {
  const roster = observation.departedAgents?.length ? [...observation.departedAgents, ...observation.agents] : observation.agents
  return agentsAt(roster, observation.states, time)
}

export function agentsAt(agents: (ObservedAgent & { leftAt?: number })[], events: StateEvent[], time: number): ObservedAgent[] {
  const present = agents.filter(agent => (agent.joinedAt === undefined || agent.joinedAt <= time) &&
    (agent.leftAt === undefined || time < agent.leftAt))
  const members = new Map(present.map(agent => [agent.id, agent]))
  const latest = new Map<string, StateEvent>()
  const observed = new Set<string>()
  const trackedAssignments = new Set<string>()
  for (const event of events) {
    const member = members.get(event.agent)
    if (!member || event.at < (member.joinedAt ?? -Infinity) || event.at >= (member.leftAt ?? Infinity)) continue
    observed.add(event.agent)
    if (event.worker || event.model) trackedAssignments.add(event.agent)
    const previous = latest.get(event.agent)
    if (event.at <= time && (!previous || previous.at <= event.at)) latest.set(event.agent, event)
  }
  return present.map(({ leftAt, ...agent }) => {
    const event = latest.get(agent.id)
    return {
      ...agent, state: event?.state ?? (leftAt !== undefined || observed.has(agent.id) ? 'unknown' : agent.state),
      ...(trackedAssignments.has(agent.id) ? { executor: event?.worker?.name, model: event?.worker?.model ?? event?.model } : {}),
    }
  })
}

export function researchAt(research: ResearchRun, time: number): ResearchRun {
  return {
    ...research,
    visits: research.visits.filter(visit => Date.parse(visit.at) <= time).map(visit =>
      visit.finishedAt && Date.parse(visit.finishedAt) > time
        ? { ...visit, finishedAt: undefined, page: undefined, error: undefined }
        : visit),
  }
}
