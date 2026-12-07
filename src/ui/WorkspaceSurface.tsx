import { createContext, Fragment, lazy, Suspense, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { FC, ReactNode } from 'react'
import { A2uiSurface, createComponentImplementation } from '@a2ui/react'
import type { ReactA2uiComponentProps } from '@a2ui/react'
import { Catalog, MessageProcessor } from '@a2ui/web_core'
import type { ComponentApi } from '@a2ui/web_core'
import { CommonSchemas } from '@a2ui/web_core/v1_0'
import { ArrowLeft, ChevronRight, Clock3, Globe2, Hash, ShieldCheck, UsersRound } from 'lucide-react'
import { z } from 'zod/v3'
import { replayActivity } from '../shared/replay-activity.js'
import type { Observation, ObservedAgent, ObservedMessage, ObserverResult } from "@omnicog/core/shared/observation"
import type { Workspace, WorkspaceFilter } from "@omnicog/core/shared/workspace"
import { workspaceAgentMatches, workspaceCatalog, workspaceLiveData, workspaceNeedsAttention, workspaceStates, workspaceSurface } from "@omnicog/core/shared/workspace"
import { McpAppPanel } from './McpApps.js'
import type { EarlierMessages } from './Observe.js'
import { GuidanceComposer } from './GuidanceComposer.js'
import type { GuidanceAccess } from './GuidanceComposer.js'
import { ResearchSources } from './Research.js'
import { ToolEvidence } from './ToolEvidence.js'
import { useReplayJump } from './ReplayTransport.js'
import type { ReplayPosition } from './ReplayTransport.js'
import { renderDeliverableMarkdown } from './deliverable-markdown.js'

const MapView = lazy(() => import('./SwarmMap.js'))
const number = new Intl.NumberFormat()
const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const normalized = (text?: string) => text?.trim().toLowerCase()
const status = (state: string) => ({ running: 'Working', waiting: 'Standing by', queued: 'Queued', blocked: 'Blocked', interrupted: 'Interrupted', offline: 'Offline', unknown: 'Unknown', complete: 'Complete', retired: 'Retired' })[state] ?? state

export type WorkspaceTimeline = ReplayPosition & { history: Observation; active?: boolean }

type Context = {
  observation: Observation
  timeline: WorkspaceTimeline
  navigation: ReturnType<typeof useReplayJump>
  stale?: boolean
  offline?: boolean
  selected?: string
  select: (id: string) => void
  openAgent?: (id: string) => void
  openPage?: (url: string) => Promise<void>
  changeModel?: (id: string) => void
  canChangeModel?: (id: string) => boolean
  guidance?: GuidanceAccess
  onChannel?: (id: string) => void
  onThread?: (id?: string) => void
  loadedThread?: ObserverResult['thread']
  earlierMessages?: EarlierMessages
  boardError?: string
}
const Source = createContext<Context | null>(null)
const useSource = () => useContext(Source)!

function MapPanel({ title, lane, model, role, state }: WorkspaceFilter & { title?: string }) {
  const { observation, selected, select } = useSource()
  const visible = useMemo(() => observation.agents.filter(agent => workspaceAgentMatches(agent, { lane, model, role, state })), [observation.agents, lane, model, role, state])
  const messages = useMemo(() => observation.messages.slice(-80), [observation.messages])
  return <section className="generated-panel generated-swarm" aria-label={title ?? 'Swarm map'}>
    <header><Globe2 size={16} /><h3>{title ?? 'Swarm map'}</h3><span>{number.format(visible.length)} agents</span></header>
    <div className="generated-map">
      <Suspense fallback={<p className="generated-empty">Loading swarm map…</p>}>
        <MapView roster={observation.agents} visible={visible} messages={messages} selected={selected} onSelect={select} />
      </Suspense>
      {!visible.length && <div className="map-empty">No agents match this filter.</div>}
    </div>
  </section>
}

function BoardPanel({ title, channel, focus }: { title?: string; channel?: string; focus?: 'all' | 'selected' }) {
  const { observation, timeline, navigation, selected, onChannel, onThread, loadedThread, earlierMessages, boardError, offline } = useSource()
  const [override, setOverride] = useState<string>()
  const [localThread, setLocalThread] = useState<string>()
  const [messageLimit, setMessageLimit] = useState(80)
  const thread = onThread ? loadedThread?.id : localThread
  const requestedChannel = observation.channels.find(room => normalized(room.name) === normalized(channel) || room.id === channel)?.id
  const current = (onChannel ? observation.currentChannel ?? requestedChannel : override ?? requestedChannel)
    ?? (!channel ? observation.currentChannel ?? observation.messages.at(-1)?.channel ?? observation.channels[0]?.id : undefined)
  const lastChannel = useRef<string>(undefined)
  const board = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!requestedChannel || !onChannel || lastChannel.current === requestedChannel) return
    lastChannel.current = requestedChannel
    if (observation.currentChannel !== requestedChannel) onChannel(requestedChannel)
  }, [requestedChannel, observation.currentChannel, onChannel])
  useEffect(() => { if (navigation.revision && board.current) board.current.scrollTop = 0 }, [navigation.revision])
  useEffect(() => { setMessageLimit(80) }, [current, thread])
  const selectedAgent = focus === 'selected' && selected ? observation.agents.find(agent => agent.id === selected) : undefined
  const messages = thread && loadedThread?.id === thread ? loadedThread.messages : observation.messages
  const threadRoots = useMemo(() => new Set(messages.flatMap(post => post.thread ? [post.thread] : [])), [messages])
  const opener = thread && messages.find(post => post.id === thread && post.channel === current)
  const related = messages.filter(post => post.channel === current && (thread ? post.id !== thread && post.thread === thread :
    !selectedAgent || post.from === selectedAgent.id || post.to === selectedAgent.id))
  const posts = related.slice(-messageLimit).reverse()
  function open(id?: string) {
    setLocalThread(id)
    onThread?.(id)
  }
  function renderPost(post: ObservedMessage) {
    return <article key={post.id}>
      <div><strong>{post.author}</strong><time dateTime={new Date(post.at).toISOString()}>{new Date(post.at).toLocaleTimeString()}</time></div>
      <p>{post.text}</p>
      {onThread && !thread && (!offline || post.thread || threadRoots.has(post.id)) && <button className="generated-thread" onClick={() => open(post.thread ?? post.id)}>Open thread <ChevronRight size={12} /></button>}
    </article>
  }
  return <section className="generated-panel generated-board" aria-label={title ?? 'Message board'}>
    <header><Hash size={16} /><h3>{title ?? 'Message board'}</h3>
      {observation.channels.length > 1 && <select aria-label="Workspace board channel" value={current ?? ''} onChange={event => {
        if (onChannel) onChannel(event.target.value)
        else { open(undefined); setOverride(event.target.value) }
      }}>
        {!current && <option value="">Choose channel</option>}
        {observation.channels.map(room => <option key={room.id} value={room.id}>{room.name}</option>)}
      </select>}
    </header>
    {thread ? <button className="generated-thread-back" onClick={() => open()}><ArrowLeft size={14} /> Back to channel</button> : selectedAgent && <div className="generated-board-focus">Posts involving {selectedAgent.name}</div>}
    {opener && <div className="generated-posts generated-thread-opener" role="region" aria-label="Thread opener">{renderPost(opener)}</div>}
    {boardError && <p className="generated-empty" role="status">{boardError}</p>}
    <div className="generated-posts" ref={board}>
      {posts.map(renderPost)}
      {!posts.length && <p className="generated-empty">{channel && !current ? 'Channel “' + channel + '” is unavailable.' : thread ? 'No replies in this view.' : 'No messages in this view.'}</p>}
      {related.length > messageLimit ? <button className="generated-more" onClick={() => setMessageLimit(limit => limit + 80)}>Show earlier messages</button>
        : earlierMessages && <button className="generated-more" disabled={earlierMessages.pending} onClick={() => {
          setMessageLimit(limit => limit + 80)
          earlierMessages.load()
        }}>{earlierMessages.pending ? 'Loading earlier messages…' : 'Load earlier from Msgboard'}</button>}
    </div>
  </section>
}

function TimelinePanel() {
  const { timeline, stale } = useSource()
  const { history } = timeline
  return <section className="generated-panel generated-timeline" aria-label="Activity">
    <header><Clock3 size={16} /><h3>Activity</h3><span>{stale ? 'Connection delayed' : history.live ? 'Live' : 'Latest'}</span></header>
    <p>{history.messages.length.toLocaleString()} messages · {history.agents.length.toLocaleString()} participants</p>
  </section>
}

function GuidancePanel(props: { title?: string; recipient?: 'coordinator' | 'selected' }) {
  const { timeline, selected, guidance } = useSource()
  return <GuidanceComposer {...props} access={guidance} replay={timeline.cursor !== null}
    selected={timeline.history.agents.find(agent => agent.id === selected)} />
}

function RosterPanel({ title, groupBy, action, lane, role, model, state }: WorkspaceFilter & {
  title?: string; groupBy?: 'model' | 'lane' | 'state'; action?: 'changeModel'
}) {
  const { observation, selected, select, openAgent, canChangeModel, changeModel } = useSource()
  const [search, setSearch] = useState('')
  const [limit, setLimit] = useState(60)
  const agents = useMemo(() => observation.agents.filter(agent => workspaceAgentMatches(agent, { lane, role, model, state }) &&
    (!search || [agent.name, agent.model, agent.group].some(value => normalized(value)?.includes(normalized(search) ?? '')))), [observation.agents, lane, role, model, state, search])
  const groups = new Map<string, ObservedAgent[]>()
  for (const agent of agents) {
    const key = groupBy === 'model' ? agent.model ?? 'Model unavailable' : groupBy === 'lane' ? agent.group : groupBy === 'state' ? status(agent.state) : ''
    const group = groups.get(key)
    if (group) group.push(agent)
    else groups.set(key, [agent])
  }
  let remaining = limit
  const visibleGroups = [...groups].flatMap(([key, group]) => {
    if (!remaining) return []
    const visible = group.slice(0, remaining)
    remaining -= visible.length
    return [{ key, total: group.length, visible }]
  })
  return <section className="generated-panel generated-roster" aria-label={title ?? 'Agent roster'}>
    <header><UsersRound size={16} /><h3>{title ?? 'Agent roster'}</h3><span>{number.format(agents.length)} agents</span>
      {(observation.agents.length > 12 || search) && <input aria-label="Search workspace agents" placeholder="Find an agent" value={search} onChange={event => {
        setSearch(event.target.value)
        setLimit(60)
      }} />}
    </header>
    {!agents.length && <p className="generated-empty">No agents match this filter.</p>}
    <div className="generated-roster-body">
      {visibleGroups.map(({ key, total, visible }) => <div key={key}>
        {key && <h4>{key} <small>{number.format(total)}</small></h4>}
        <ul>{visible.map(agent => <li key={agent.id}>
          <button className="generated-agent" aria-pressed={selected === agent.id} onClick={() => select(agent.id)}>
            <i className={workspaceNeedsAttention(agent.state) ? 'attention' : agent.state === 'running' ? 'working' : ''} />
            <strong>{agent.name}</strong><span>{status(agent.state)}</span>
          </button>
          {openAgent && <button className="generated-agent-action" aria-label={'Inspect ' + agent.name} onClick={() => openAgent(agent.id)}><ChevronRight size={15} /></button>}
          {action === 'changeModel' && changeModel && canChangeModel?.(agent.id) && <button className="generated-agent-action" onClick={() => changeModel(agent.id)}>Change model</button>}
        </li>)}</ul>
      </div>)}
    </div>
    {agents.length > limit && <button className="generated-more" onClick={() => setLimit(current => current + 60)}>Show more agents</button>}
  </section>
}

function SourceEvidence({ title = 'Source evidence', focus }: { title?: string; focus?: 'all' | 'selected' }) {
  const { observation, openPage, selected } = useSource()
  const agent = focus === 'selected' ? selected : undefined
  const hasCalls = observation.mcpReceipts !== undefined
  return <>
    {(observation.research || !hasCalls) && <ResearchSources compact research={observation.research} agents={observation.agents} open={openPage} title={title} focus={agent} />}
    {hasCalls && <ToolEvidence compact receipts={observation.mcpReceipts} agents={observation.agents} title={observation.research ? undefined : title} focus={agent} />}
  </>
}

function VerifiedDeliverable({ title }: { title?: string }) {
  const { observation, openAgent } = useSource()
  const result = observation.deliverable
  const heading = title ?? result?.title ?? 'Verified deliverable'
  const markup = useMemo(() => result ? renderDeliverableMarkdown(result.text) : '', [result])
  return <section className="generated-panel generated-deliverable" aria-label={heading}>
    <header><ShieldCheck size={16} /><h3>{heading}</h3>
      {result && <><time dateTime={new Date(result.publishedAt).toISOString()}>{clock.format(result.publishedAt)}</time>
        {openAgent && <button className="generated-agent-action" onClick={() => openAgent(result.taskId)}>Open report <ChevronRight size={14} /></button>}</>}
    </header>
    {result ? <div className="generated-document" dangerouslySetInnerHTML={{ __html: markup }} />
      : <p className="generated-empty">No verified deliverable at this point.</p>}
  </section>
}

function ExternalApp({ appId, title }: { appId: string; title?: string }) {
  return useSource().offline ? <p className="generated-empty">External app unavailable in this recording.</p> : <McpAppPanel appId={appId} title={title} />
}

const filter = {
  lane: z.string().optional(), model: z.string().optional(), role: z.enum(['worker', 'verifier']).optional(),
  state: z.enum([...workspaceStates, 'attention']).optional(),
}
const { ChildList, ComponentId, DynamicString } = CommonSchemas as unknown as Record<'ChildList' | 'ComponentId' | 'DynamicString', z.ZodTypeAny>

// The protocol package uses Zod 3. Keep its recursive binder types at the catalog boundary.
function component<Props>(name: string, schema: unknown, render: FC<{ props: Props; buildChild: (id: string) => ReactNode }>) {
  return createComponentImplementation({ name, schema: schema as ComponentApi['schema'] },
    render as FC<ReactA2uiComponentProps<unknown>>)
}

const catalog = new Catalog(workspaceCatalog, '1.0', [
  component<{ children: string[] }>('Column', z.object({ children: ChildList }), ({ props, buildChild }) =>
    <div className="generated-column">{props.children.map(id => <Fragment key={id}>{buildChild(id)}</Fragment>)}</div>),
  component<{ children: string[] }>('Row', z.object({ children: ChildList }), ({ props, buildChild }) =>
    <div className="generated-row">{props.children.map(id => <div className="generated-cell" key={id}>{buildChild(id)}</div>)}</div>),
  component<{ title?: string; child: string }>('Card', z.object({ title: z.string().optional(), child: ComponentId }), ({ props, buildChild }) =>
    <section className="generated-panel generated-card">{props.title && <header><h3>{props.title}</h3></header>}<div className="generated-card-body">{buildChild(props.child)}</div></section>),
  component<{ text?: string; variant?: string }>('Text', z.object({ text: DynamicString, variant: z.enum(['heading', 'caption', 'body']).optional() }), ({ props }) =>
    props.variant === 'heading' ? <h3 className="generated-text">{props.text}</h3> : <p className={'generated-text ' + (props.variant ?? 'body')}>{props.text}</p>),
  component<{ title: string; value?: string }>('Metric', z.object({ title: z.string(), value: DynamicString }), ({ props }) =>
    <div className="generated-metric"><span>{props.title}</span><strong>{props.value ?? '—'}</strong></div>),
  component('SwarmMap', z.object({ title: z.string().optional(), ...filter }), ({ props }: { props: Parameters<typeof MapPanel>[0] }) => <MapPanel {...props} />),
  component('MessageBoard', z.object({ title: z.string().optional(), channel: z.string().optional(), focus: z.enum(['all', 'selected']).optional() }), ({ props }: { props: Parameters<typeof BoardPanel>[0] }) => <BoardPanel {...props} />),
  component('ReplayTimeline', z.object({ title: z.string().optional() }), () => <TimelinePanel />),
  component('GuidanceComposer', z.object({ title: z.string().optional(), recipient: z.enum(['coordinator', 'selected']).optional() }), ({ props }: { props: Parameters<typeof GuidancePanel>[0] }) => <GuidancePanel {...props} />),
  component('SourceEvidence', z.object({ title: z.string().optional(), focus: z.enum(['all', 'selected']).optional() }), ({ props }: { props: Parameters<typeof SourceEvidence>[0] }) => <SourceEvidence {...props} />),
  component('VerifiedDeliverable', z.object({ title: z.string().optional() }), ({ props }: { props: Parameters<typeof VerifiedDeliverable>[0] }) => <VerifiedDeliverable {...props} />),
  component('AgentRoster', z.object({ title: z.string().optional(), ...filter, groupBy: z.enum(['model', 'lane', 'state']).optional(), action: z.literal('changeModel').optional() }), ({ props }: { props: Parameters<typeof RosterPanel>[0] }) => <RosterPanel {...props} />),
  component('McpApp', z.object({ appId: z.string(), title: z.string().optional() }), ({ props }: { props: Parameters<typeof ExternalApp>[0] }) => <ExternalApp {...props} />),
], [])

export function WorkspaceSurface({ workspace, selection, ...source }: Omit<Context, 'select' | 'selected' | 'navigation'> & {
  workspace: Workspace; selection?: { agent?: string; select: (id?: string) => void }
}) {
  const [localAgent, setLocalAgent] = useState<string>()
  const selected = selection ? selection.agent : localAgent
  const setSelected = selection?.select ?? setLocalAgent
  const { observation, timeline, stale } = source
  const navigation = useReplayJump(timeline.seek)
  const status = stale ? 'Connection delayed' : observation.live ? 'Live' : 'Run history'
  const hasTimeline = workspace.messages[1].updateComponents.components.some(item => item.component === 'ReplayTimeline')
  const model = useMemo(() => workspaceLiveData(observation, status), [observation, status])
  const [processor] = useState(() => {
    const processor = new MessageProcessor([catalog])
    processor.processMessages([...workspace.messages, { version: '1.0', updateDataModel: { surfaceId: workspaceSurface, path: '/', value: model } }])
    return processor
  })
  useEffect(() => {
    processor.processMessages([{ version: '1.0', updateDataModel: { surfaceId: workspaceSurface, path: '/', value: model } }])
  }, [processor, model])
  const surface = processor.model.surfacesMap.get(workspaceSurface)
  return <Source.Provider value={{ ...source, navigation, selected, select: id => setSelected(selected === id ? undefined : id) }}>
    <div className="generated-surface">{surface && <A2uiSurface surface={surface} />}</div>
  </Source.Provider>
}
