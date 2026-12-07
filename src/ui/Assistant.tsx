import { RepositorySource } from './RepositorySource.js'
import { McpAppsPage, McpAttachmentTargetContext, McpEvidenceContext, useMcpApps } from './McpApps.js'
import { GoogleWorkspace } from './GoogleWorkspace.js'
import { Repositories } from './Repositories.js'
import { AssistantRunCard, AssistantWorkCard } from './AssistantWork.js'
import { AssistantCollective, AssistantCollectiveAuthoring } from './AssistantCollective.js'
import { InstitutionAnalysis } from './InstitutionAnalysis.js'
import { sourceSchema, sourceTextLimit, sourcesSchema } from '../shared/protocol.js'
import { AssistantSettings } from './AssistantSettings.js'
import { useEffect, useRef, useState } from 'react'
import { Brain, Ellipsis, FileText, FolderPlus, Network, PanelRight, Plus, Send, Settings2, Square, X } from 'lucide-react'
import type { AssistantAction, AssistantCommand, AssistantMemory, AssistantResult, AssistantSession } from '../shared/assistant.js'
import type { Command, DesktopBridge, Provider, Result, Run, SwarmPlan, SwarmSource } from '../shared/protocol.js'
import type { WorkerStatus } from "@omnicog/core/shared/workers"
import { ConnectionModelPicker } from './ConnectionModelPicker.js'
import { SwarmPlanReview } from './SwarmPlanReview.js'
import type { WorldFocus } from './WorldEntity.js'
import { Modal } from "@omnicog/worlds/ui/Modal"
import { NewWorld } from './NewWorld.js'

const empty: AssistantResult = { sessions: [], projects: [], memories: [] }
const reason = (cause: unknown) => (cause as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
function savedChat(key: string) { try { return localStorage.getItem(key) ?? '' } catch { return '' } }

export function Assistant({ desktop, providers, workers, runs, command, openRun, sources, removeSource, clearSources, initialRunId, initialSessionId, repository, removeRepository, buildInstitution, organization, compact = false, initialInstruction, instructionConsumed, attachment, clearAttachment, onPanel, panelOpen, onWorldFocus, onWorlds, onSource, worlds, openWorldId, onWorldWiki, onWorldActivity }: {
  initialSessionId?: string; initialInstruction?: { key: string; text: string }; instructionConsumed?: () => void;
  organization?: { id: string; focusId?: string; focusName?: string; name: string; revision?: number; building?: boolean; stopBuilding: () => void; constructionStarted?: () => void; focus?: (id: string) => void }; compact?: boolean;
  buildInstitution: (instruction: string, societyId?: string, sessionId?: string, followConstruction?: boolean, startedWork?: import('./world-handoffs.js').HandoffCursor) => void;
  repository?: import("@omnicog/core/shared/coding").SelectedRepository; removeRepository: () => void;
  initialRunId?: string; desktop?: DesktopBridge; providers: Provider[]; workers: WorkerStatus[]; runs: Run[]; command: (command: Command) => Promise<Result>
  worlds?: ReadonlyArray<{ id: string; name: string; revision: number }>; openWorldId?: string;
  attachment?: WorldFocus; clearAttachment?: () => void; onPanel?: () => void; panelOpen?: boolean; onWorlds?: () => void;
  onWorldActivity?: (id: string) => void
  onWorldWiki?: (id: string, focus?: string) => void
  onWorldFocus?: (id: string, focus?: string) => void; onSource?: (source: SwarmSource, id: string) => void;
  openRun: (id: string, title?: string) => void; sources: SwarmSource[]; removeSource: (index: number) => void; clearSources: () => void
}) {
  const send = desktop?.assistant
  const chatKey = organization ? 'omnicog-architecture-chat:' + organization.id : 'omnicog-assistant-chat'
  const [data, setData] = useState<AssistantResult>(empty)
  const [session, setSession] = useState<AssistantSession>()
  const [projectId, setProjectId] = useState('')
  const [runId, setRunId] = useState('')
  const [providerId, setProviderId] = useState('')
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [planningId, setPlanningId] = useState<string>()
  const [error, setError] = useState('')
  const [memoryOpen, setMemoryOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [worldOpen, setWorldOpen] = useState(false)
  const [projectOpen, setProjectOpen] = useState(false)
  const [projectWorld, setProjectWorld] = useState('')
  const [projectWorldsLoading, setProjectWorldsLoading] = useState(false)
  const [projectWorlds, setProjectWorlds] = useState<{ id: string; name: string }[]>([])
  const [projectError, setProjectError] = useState('')
  const [projectBusy, setProjectBusy] = useState(false)
  const projectRequest = useRef<{ intent: string; id: string } | undefined>(undefined)
  const [renameOpen, setRenameOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [modelOpen, setModelOpen] = useState(false)
  const [sourceOpen, setSourceOpen] = useState(false)
  const [connectedOpen, setConnectedOpen] = useState<'files' | 'repositories'>()
  const [linkedRepository, setLinkedRepository] = useState<import("@omnicog/core/shared/coding").SelectedRepository>()
  const currentRepository = linkedRepository ?? repository
  const [pinnedSources, setPinnedSources] = useState<SwarmSource[]>([])
  const attachedSources = [...sources, ...pinnedSources]
  const [pendingPlan, setPlan] = useState<{ plan: SwarmPlan; sessionId: string; messageId: string }>()
  const plan = pendingPlan?.sessionId === session?.id ? pendingPlan?.plan : undefined
  const startedPlan = useRef<{ planId: string; runId: string } | undefined>(undefined)
  const [remembered, setRemembered] = useState<AssistantMemory[]>([])
  const initialSent = useRef('')
  const focusedMessage = useRef('')
  const epoch = useRef(0)
  const selected = useRef('')
  const alive = useRef(true)
  const transcript = useRef<HTMLDivElement>(null)
  const atLatest = useRef(true)
  const activeRun = runs.find(item => !item.sample && item.id === session?.runId)
  const provider = providers.find(item => item.id === (providerId || session?.providerId || data.preferences?.providerId) && item.available !== false)
    ?? providers.find(item => item.available !== false)
  const responding = Boolean(session && data.sessions.find(item => item.id === session.id)?.responding)
  const constructing = session?.messages.some(message => message.organizationChange?.construction?.state === 'running') ?? false
  const activeExecution = session?.messages.some(message => {
    const state = message.organizationChange?.execution?.state
    return state === 'running' || state === 'queued' || state === 'canceling'
  })
  const activeWork = data.work?.some(work => ['creating', 'constructing', 'dispatching', 'executing'].includes(work.state)) ?? false
  const authoring = new Map(data.collectiveAuthoring?.map(job => [job.id, job]))
  const activeCollective = !!(data.collectives?.some(attempt => attempt.state === 'queued' || attempt.state === 'running') ||
    data.collectiveAuthoring?.some(job => job.state === 'queued' || job.state === 'running'))
  const working = busy || responding
  const pending = session?.messages.at(-1)?.role === 'user'
  const memories = data.memories.filter(item => !item.projectId || item.projectId === projectId)
  const currentProject = data.projects.find(project => project.id === projectId)
  const conversationScope = currentProject?.title ?? organization?.name ?? worlds?.find(world => world.id === session?.organization?.id)?.name
  const sessions = data.sessions.filter(item => (!organization || item.organization?.id === organization.id) && (item.projectId ?? '') === projectId)

  function apply(result: AssistantResult, show = true) {
    setData(result)
    if (show && result.session) {
      if (selected.current !== result.session.id) {
        if (selected.current) clearAttachment?.()
        atLatest.current = true
        setDraft(result.session.draft ?? ''); setProviderId(result.session.providerId ?? ''); setRemembered([]); setPinnedSources(result.session.draftSources ?? []); setLinkedRepository(undefined)
      }
      selected.current = result.session.id
      setSession(result.session); setProjectId(result.session.projectId ?? ''); setRunId(result.session.runId ?? '')
      try { localStorage.setItem(chatKey, result.session.id) } catch { /* Session history still lives in SQLite. */ }
    }
    if (result.remembered?.length) setRemembered(result.remembered)
  }
  async function request(value: AssistantCommand, show = true) {
    if (!send) throw new Error('Open the desktop app to use your assistant.')
    const generation = epoch.current
    if (session && !working && !pending && (value.type === 'create' || value.type === 'read' && value.id !== session.id)) {
      await send({ type: 'saveDraft', id: session.id, text: draft, sources: pinnedSources })
    }
    const result = await send(value)
    if (alive.current && epoch.current === generation) apply(result, show)
    return result
  }
  useEffect(() => {
    alive.current = true; const generation = ++epoch.current
    if (send) void send({ type: 'list' }).then(async result => {
      if (!alive.current || generation !== epoch.current) return
      apply(result, false)
      const matching = result.sessions.filter(item => !organization || item.organization?.id === organization.id)
      const id = initialRunId ? matching.find(item => item.runId === initialRunId)?.id : (initialSessionId && matching.some(item => item.id === initialSessionId) ? initialSessionId : savedChat(chatKey) || matching[0]?.id)
      if (initialRunId && !id) setRunId(initialRunId)
      if (id && matching.some(item => item.id === id)) await request({ type: 'read', id })
      else await request({ type: 'create', key: organization ? 'architecture-entry:' + organization.id : 'assistant-entry:' + (initialRunId ?? 'personal'), runId: initialRunId, organization: organization && { id: organization.id, focusId: organization.focusId } })
    }).catch(cause => { if (alive.current) setError(reason(cause)) })
    return () => { alive.current = false; epoch.current++ }
  }, [send, organization?.id, initialSessionId])
  useEffect(() => {
    if (!send || !session || (!responding && !constructing && !activeWork && !activeExecution && !activeCollective) || busy) return
    let stopped = false
    const timer = setInterval(() => {
      void send({ type: 'read', id: session.id }).then(result => {
        if (!stopped && selected.current === session.id) apply(result)
      }).catch(cause => { if (!stopped) setError(reason(cause)) })
    }, 1200)
    return () => { stopped = true; clearInterval(timer) }
  }, [session?.id, responding, constructing, activeWork, activeExecution, activeCollective, busy, send])
  useEffect(() => {
    if (!send || !session || working || pending) return
    const timer = setTimeout(() => { void send({ type: 'saveDraft', id: session.id, text: draft, sources: pinnedSources }).catch(() => undefined) }, 400)
    return () => clearTimeout(timer)
  }, [session?.id, draft, pinnedSources, working, pending, send])
  useEffect(() => {
    const log = transcript.current
    if (log && atLatest.current) log.scrollTop = log.scrollHeight
  }, [session?.id, session?.messages.length, plan?.id, activeRun?.status, busy])

  useEffect(() => {
    const message = session?.messages.at(-1)
    if (!message || message.organizationChange?.status !== 'focused' || !message.organizationChange.focusId || focusedMessage.current === message.id) return
    focusedMessage.current = message.id; organization?.focus?.(message.organizationChange.focusId)
  }, [session?.messages.at(-1)?.id, organization?.id])
  useEffect(() => {
    if (!initialInstruction || !session || !provider || working || !organization || session.organization?.id !== organization.id) return
    if (session.messages.some(message => message.id === initialInstruction.key)) { instructionConsumed?.(); return }
    if (initialSent.current === initialInstruction.key) return
    initialSent.current = initialInstruction.key
    void talk(false, initialInstruction).then(() => instructionConsumed?.())
  }, [initialInstruction?.key, session?.id, provider?.id, working, organization?.id])
  function newProject() {
    setProjectError('')
    setProjectWorld(openWorldId ?? organization?.id ?? session?.organization?.id ?? '')
    setProjectWorlds(worlds ? [...worlds] : [])
    setHistoryOpen(false)
    setProjectOpen(true)
    if (desktop?.world) {
      setProjectWorldsLoading(true)
      void desktop.world({ type: 'list' }).then(result => setProjectWorlds(result.worlds))
        .catch(cause => setProjectError(reason(cause))).finally(() => setProjectWorldsLoading(false))
    }
  }

  async function createProject(title: string) {
    if (projectBusy) return
    const intent = JSON.stringify([title, projectWorld])
    if (projectRequest.current?.intent !== intent) projectRequest.current = { intent, id: crypto.randomUUID() }
    const requestId = projectRequest.current.id
    setProjectBusy(true)
    setProjectError('')
    try {
      const result = await request({ type: 'project', requestId, title, worldId: projectWorld || undefined }, false)
      const project = result.projects.find(item => item.id === requestId)
      if (!project) throw new Error('The project was not returned. Try opening it again.')
      const created = await request({ type: 'create', key: 'project-entry:' + requestId, projectId: project.id })
      const focus = created.session?.organization
      if (focus && onWorldFocus) onWorldFocus(focus.id, focus.focusId)
      else if (focus?.id === organization?.id && focus?.focusId) organization?.focus?.(focus.focusId)
      setRunId('')
      setProjectOpen(false)
      projectRequest.current = undefined
    } catch (cause) {
      setProjectError(reason(cause))
    } finally {
      setProjectBusy(false)
    }
  }

  async function choose(id: string) {
    if (busy) return
    clearAttachment?.()
    setError(''); setRemembered([])
    try { await request({ type: 'read', id }) }
    catch (cause) { setError(reason(cause)) }
  }
  async function talk(retry = false, initial?: { key: string; text: string }) {
    if (busy || !provider || !send || (!retry && !(initial?.text ?? draft).trim())) return
    setBusy(true); setError(''); setRemembered([])
    let id = session?.id
    try {
      if (!id) id = (await request({ type: 'create', projectId: projectId || undefined, runId: runId || undefined, organization: organization && { id: organization.id, focusId: organization.focusId } })).session!.id
      if (!retry && attachment && (session?.organization?.id !== attachment.id || session.organization?.focusId !== attachment.focusId)) {
        await request({ type: 'linkOrganization', id, organization: { id: attachment.id, focusId: attachment.focusId }, replace: true })
      }
      const value: AssistantCommand = retry ? { type: 'retry', id, providerId: provider.id }
        : { type: 'send', id, requestId: initial?.key, organization: organization && { id: organization.id, focusId: organization.focusId }, providerId: provider.id, text: (initial?.text ?? draft).trim(), sources: attachedSources.length ? attachedSources : undefined, repository: currentRepository?.repository }
      // The daemon durably saves the user turn before inference. Reload it even after a failed response.
      const response = send(value)
      const readTimer = setTimeout(() => { void request({ type: 'read', id: id! }).catch(() => undefined) }, 150)
      try { const result = await response; if (alive.current) { apply(result); setDraft(''); clearSources(); setPinnedSources([])
        const change = result.session?.messages.at(-1)?.organizationChange
        const following = change?.status === 'building' || change?.status === 'built'
        if (organization && following) organization.constructionStarted?.()
        if (change?.status === 'focused' && onWorldFocus) {
          if (!change.focusId && result.session?.organization?.id === change.id) clearAttachment?.()
          onWorldFocus(change.id, change.focusId)
        }
        else if (!organization && result.session?.organization && change && (following || (change.status === 'launched' && change.commissionId))) {
          const started = change.commissionId && change.commissionSequence !== undefined
            ? { commissionId: change.commissionId, sequence: change.commissionSequence } : undefined
          buildInstitution('', result.session.organization.id, result.session.id, following, started)
        }
        const reply = result.session?.messages.at(-1)
        const proposal = reply?.actions?.find(action => action.type === 'draftSwarm')
        if (onPanel && result.session && reply && proposal && pendingPlan?.sessionId !== result.session.id) {
          await preparePlan(result.session, provider.id, proposal.objective, reply.id)
        }
      } }
      finally { clearTimeout(readTimer) }
    } catch (cause) {
      if (alive.current) setError(reason(cause))
      if (id && alive.current) await request({ type: 'read', id }).catch(() => undefined)
    } finally { if (alive.current) setBusy(false) }
  }
  async function detachWorld() {
    clearAttachment?.()
    if (session?.organization) await request({ type: 'linkOrganization', id: session.id, organization: null }).catch(cause => setError(reason(cause)))
  }
  async function preparePlan(thread: AssistantSession, modelId: string, objective: string, messageId: string) {
    const attachments = thread.messages.flatMap(message => message.sources ?? [])
    const id = crypto.randomUUID()
    setPlanningId(id)
    try {
      const result = await command({ type: 'launchSwarm', objective, providerId: modelId, reviewOnly: true, planningId: id,
        repository: thread.repository ?? currentRepository?.repository,
        sources: attachments.length ? [...new Map(attachments.map(source => [source.name, source])).values()].slice(-5) : undefined })
      if (!result.swarmPlan) throw new Error('The work plan could not be prepared.')
      if (alive.current) setPlan({ plan: result.swarmPlan, sessionId: thread.id, messageId })
    } finally { if (alive.current) setPlanningId(undefined) }
  }

  async function action(value: AssistantAction, messageId: string) {
    if (value.type === 'buildInstitution') { setDraft(value.instruction); return }
    if (value.type === 'setup') { setSettingsOpen(true); return }
    if (value.type === 'files') { setConnectedOpen('files'); return }
    if (value.type === 'repositories') { setConnectedOpen('repositories'); return }
    if (value.type === 'openRun') { openRun(value.runId); return }
    if (value.type !== 'draftSwarm' || !session || !provider || busy || plan) return
    setBusy(true)
    setError('')
    try { await preparePlan(session, provider.id, value.objective, messageId) }
    catch (cause) { setError(reason(cause)) }
    finally { setBusy(false) }
  }

  return <div className={'assistant-page' + (compact ? ' assistant-compact' : '') + (historyOpen ? ' history-open' : '')}>
    <aside className="assistant-sidebar" aria-label="Projects and conversations">
      <button className="primary" disabled={working} onClick={() => { setDraft(''); setError(''); setRemembered([]); setRunId(''); setHistoryOpen(false); void request({ type: 'create', projectId: projectId || undefined, organization: organization && { id: organization.id, focusId: organization.focusId } }).catch(cause => setError(reason(cause))) }}><Plus size={15} /> New conversation</button>
      <details className="assistant-projects"><summary>{currentProject?.title ?? 'Personal'}</summary><label>Project<select value={projectId} disabled={working} onChange={event => {
        const projectId = event.target.value; setProjectId(projectId); setDraft(''); setRunId(''); setError(''); setRemembered([])
        void request({ type: 'create', projectId: projectId || undefined, organization: organization && { id: organization.id, focusId: organization.focusId } }).catch(cause => setError(reason(cause)))
      }}><option value="">Personal</option>{data.projects.map(project => <option key={project.id} value={project.id}>{project.title}</option>)}</select></label>
        <button className="quiet" disabled={!send || busy} onClick={newProject}><FolderPlus size={15} /> New project</button>
      </details>
      {!!sessions.length && <span className="assistant-recent">Recent</span>}
      <nav aria-label="Conversation history">{sessions.map(item => <button className={'assistant-session' + (session?.id === item.id ? ' selected' : '')}
        key={item.id} title={item.title} aria-current={session?.id === item.id ? 'true' : undefined} disabled={working} onClick={() => { setHistoryOpen(false); void choose(item.id) }}>{item.title}</button>)}</nav>
      {onWorlds && <button className="assistant-rail-action quiet" type="button" onClick={() => { setHistoryOpen(false); onWorlds() }}><Network size={16} /> Worlds</button>}
      <button className="assistant-rail-action quiet" type="button" onClick={() => setSettingsOpen(true)}><Settings2 size={16} /> Configure assistant</button>
      <button className="assistant-rail-action quiet" type="button" onClick={() => setMemoryOpen(true)}><Brain size={15} /> Memory{memories.length ? ' · ' + memories.length : ''}</button>
    </aside>
    {compact && <div className="assistant-compact-history"><label>Conversation<select value={session?.id ?? ''} disabled={working} onChange={event => void choose(event.target.value)}>{sessions.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label><button className="quiet" disabled={working} onClick={() => { void request({ type: 'create', projectId: projectId || undefined, organization: organization && { id: organization.id, focusId: organization.focusId } }).catch(cause => setError(reason(cause))) }}>New chat</button><button className="quiet" disabled={working} onClick={newProject}>New project</button></div>}
    <section className="assistant-conversation" aria-label="Personal assistant conversation">
      <header><div><h1 title={session?.title}>{session?.title ?? 'New conversation'}</h1>{conversationScope && <p>{conversationScope}</p>}</div>
        <div className="assistant-header-actions"><button type="button" className="quiet assistant-history-toggle" aria-expanded={historyOpen} onClick={() => setHistoryOpen(value => !value)}>History</button>
          {desktop?.world && onWorldFocus && <details className="assistant-create-menu" onKeyDown={event => {
            if (event.key !== 'Escape') return
            event.currentTarget.open = false
            event.currentTarget.querySelector('summary')?.focus()
          }}>
            <summary className="quiet" aria-label="Create world or project"><Plus size={15} /> Create</summary>
            <div className="panel">
              <button type="button" className="quiet" disabled={working} onClick={event => {
                event.currentTarget.closest('details')!.open = false
                setWorldOpen(true)
              }}><Network size={15} /> New world</button>
              <button type="button" className="quiet" disabled={!send || working} onClick={event => {
                event.currentTarget.closest('details')!.open = false
                newProject()
              }}><FolderPlus size={15} /> New project</button>
            </div>
          </details>}
          {onPanel && <button id="assistant-panel-toggle" type="button" className="quiet" aria-expanded={panelOpen} onClick={onPanel}><PanelRight size={16} /> Panel</button>}
          {!organization && session?.organization && <button type="button" className="quiet" onClick={() => onWorldFocus ? onWorldFocus(session.organization!.id, session.organization!.focusId) : buildInstitution('', session.organization!.id, session.id)}>Open world</button>}
          {compact ? <><button className="quiet" onClick={() => setSettingsOpen(true)}>Configure assistant</button><button className="quiet" onClick={() => setMemoryOpen(true)}>Memory</button></>
            : session?.messages.length ? <details className="assistant-conversation-menu"><summary className="icon-button" aria-label="Conversation options"><Ellipsis size={17} /></summary>
              <button className="quiet" type="button" disabled={working} onClick={event => {
                event.currentTarget.closest('details')!.open = false
                setRenameOpen(true)
              }}>Rename conversation</button></details> : null}</div></header>
      <div className="assistant-transcript" ref={transcript} role="log" aria-label="Assistant messages" aria-live="polite"
        onScroll={event => { const log = event.currentTarget; atLatest.current = log.scrollHeight - log.clientHeight - log.scrollTop < 70 }}>
        {!session?.messages.length && <div className="assistant-welcome"><h2>{organization ? 'What would you like to change?' : 'What would you like to get done?'}</h2>
          {!provider && <p>Write a request, then connect an AI to send it.</p>}
        </div>}
        {session?.messages.map((message, index) => <article className={'assistant-message ' + message.role} key={message.id}><strong>{message.role === 'user' ? 'You' : data.preferences?.name ?? 'Assistant'}</strong><div>{message.text}</div>
          {message.role === 'assistant' && message.repositoryRead && <p className={message.repositoryRead.status === 'failed' ? 'callout warning' : 'assistant-memory-note'} role={message.repositoryRead.status === 'failed' ? 'alert' : 'status'}>{message.repositoryRead.status === 'failed' ? 'Repository capture failed: ' + message.repositoryRead.error : 'Captured ' + message.repositoryRead.paths.length + ' committed ' + (message.repositoryRead.paths.length === 1 ? 'file' : 'files') + ' at ' + message.repositoryRead.revision?.slice(0, 12) + '. The saved snapshot is attached to your message.'}</p>}
          {!message.collective && message.collectiveAuthoringId && authoring.has(message.collectiveAuthoringId) &&
            <AssistantCollectiveAuthoring job={authoring.get(message.collectiveAuthoringId)!} sessionId={session.id} request={request} />}
          {message.collective && <AssistantCollective project={message.collective} sessionId={session.id} providerId={provider?.id}
            attempts={data.collectives ?? []} request={request} />}
          {message.swarmChange && <div className={message.swarmChange.status === 'failed' ? 'callout warning' : 'assistant-memory-note'}><p>{message.swarmChange.message}</p></div>}
          {message.organizationChange && <div className={['failed', 'interrupted', 'needs-model'].includes(message.organizationChange.status) ? 'callout warning' : 'assistant-memory-note'}><p>{message.organizationChange.status === 'building' && !message.organizationChange.construction && !message.organizationChange.workId ? 'Construction was requested. Live completion tracking is unavailable for this older message; check construction activity.' : message.organizationChange.message}</p>{message.organizationChange.construction?.summary && <p>{message.organizationChange.construction.summary}</p>}{message.organizationChange.construction?.error && <p role="alert">{message.organizationChange.construction.error}</p>}{message.organizationChange.analysis && <InstitutionAnalysis report={message.organizationChange.analysis} currentRevision={organization?.revision ?? worlds?.find(world => world.id === message.organizationChange!.id)?.revision} focus={onWorldFocus ? id => onWorldFocus(message.organizationChange!.id, id) : organization?.focus} />}{message.organizationChange.matches?.length && message.organizationChange.status === 'searched' ? <div className="assistant-actions">{message.organizationChange.matches.map(place => <button className="quiet" key={place.id} onClick={() => onWorldFocus ? onWorldFocus(message.organizationChange!.id, place.id) : organization?.focus?.(place.id)}>{place.path}</button>)}</div> : null}</div>}
          {message.organizationChange?.execution && <section className="assistant-run-card" aria-label="Institutional work progress">
            <header><h2>{message.organizationChange.execution.kind === 'workflow' ? 'Workflow' : 'Decision'}</h2>
              <span>{message.organizationChange.execution.state.replaceAll('-', ' ')}</span></header>
            {message.organizationChange.execution.verdict && <p>Verdict · {message.organizationChange.execution.verdict}</p>}
            {!!message.organizationChange.execution.decisions?.length && <ul>{message.organizationChange.execution.decisions.map(step =>
              <li key={step.step}>{step.step.replaceAll('-', ' ')} · {step.verdict ?? step.status}</li>)}</ul>}
            {message.organizationChange.execution.error && <p role="alert">{message.organizationChange.execution.error}</p>}
            {onWorldActivity && <button type="button" className="quiet" onClick={() => onWorldActivity(message.organizationChange!.id)}>Open world activity</button>}
          </section>}
          {onWorldWiki && message.organizationChange && (message.organizationChange.status === 'built' || message.organizationChange.status === 'launched') &&
            <button type="button" className="quiet" onClick={() => onWorldWiki(message.organizationChange!.id)}>Open world wiki</button>}
          {message.organizationChange?.workId && session.messages.findIndex(item => item.organizationChange?.workId === message.organizationChange!.workId) === index && (() => {
            const work = data.work?.find(item => item.id === message.organizationChange!.workId)
            return work ? <AssistantWorkCard work={work} control={async action => { await request({ type: 'controlWork', id: session.id, workId: work.id, action }) }} focus={onWorldFocus ? id => onWorldFocus(work.societyId, id) : organization?.id === work.societyId ? organization.focus : undefined} /> : null
          })()}
          {!!message.sources?.length && <div className="assistant-message-sources">{message.sources.map((source, index) =>
            onSource ? <button type="button" className="quiet assistant-source-link" key={index} title={source.name}
              onClick={() => onSource(source, message.id + ':' + index)}><FileText size={14} /><span>{source.name}</span></button>
              : <RepositorySource key={index} source={source} />)}</div>}
          {(message.id === pendingPlan?.messageId && plan) ? <SwarmPlanReview key={plan.id} inline={!!onPanel} plan={plan} providers={providers} workers={workers}
            close={() => { void command({ type: 'discardSwarmPlan', planId: plan.id }).catch(cause => setError(reason(cause))); setPlan(undefined) }}
            suggest={(taskId, request, current) => command({ type: 'suggestAssignmentRevision', planId: plan.id, taskId, request, current })}
            start={async (edits, laneModels) => {
              setBusy(true)
              try {
                let id = startedPlan.current?.planId === plan.id ? startedPlan.current.runId : undefined
                if (!id) {
                  id = (await command({ type: 'startReviewedSwarm', planId: plan.id, assistantSessionId: session.id, edits, laneModels })).runId
                  if (!id) throw new Error('The work could not be started.')
                  startedPlan.current = { planId: plan.id, runId: id }
                }
                await request({ type: 'linkRun', id: session.id, runId: id })
                setPlan(undefined)
                startedPlan.current = undefined
                if (!onPanel) openRun(id)
              } finally { setBusy(false) }
            }} /> : message.actions?.map((value, index) => {
              if (value.type === 'draftSwarm' && activeRun && value.objective.trim() === activeRun.definition.objective
                && Date.parse(message.at) <= Date.parse(activeRun.createdAt)) return null
              const label = value.type === 'buildInstitution' ? 'Build world' : value.type === 'draftSwarm' ? 'Prepare plan' : value.type === 'openRun' ? 'View activity'
                : value.type === 'files' ? 'Browse Google files' : value.type === 'repositories' ? 'Choose a repository' : 'Set up connections'
              return <div className="assistant-actions" key={index}><button className="quiet" disabled={working || Boolean(plan && value.type === 'draftSwarm')}
                onClick={() => void action(value, message.id)}>{label}</button></div>
            })}
        </article>)}
        {organization?.building && <div className="assistant-build-status" role="status">Building in the live map… <button type="button" className="quiet" onClick={organization.stopBuilding}>Stop construction</button></div>}
        {activeRun && <AssistantRunCard key={activeRun.id} run={activeRun} command={command} onActivity={() => openRun(activeRun.id, activeRun.definition.name)}
          onResult={onSource ? result => onSource({ name: result.title, text: result.text }, 'result:' + activeRun.id + ':' + result.taskId) : undefined} />}
        {working && <p role="status" className="muted">{planningId ? 'Preparing the plan…' : 'Working on it…'}</p>}
        {remembered.length > 0 && <div className="assistant-memory-note" role="status">Remembered: {remembered.map(item => item.text).join(' · ')} <button className="plain-link" onClick={() => setMemoryOpen(true)}>Review memory</button></div>}
        {error && <p role="alert" className="callout warning">{error}</p>}
        {!working && pending && <button className="quiet" disabled={!provider} onClick={() => void talk(true)}>Retry unanswered message</button>}
      </div>
      <form className="assistant-composer" onSubmit={event => { event.preventDefault(); void talk() }}>
        {!compact && (attachment || session?.organization) && <div className="assistant-attachment" aria-label="World context in conversation">
          <span>{attachment ? [attachment.name, attachment.focusName].filter((value, index, values) => index === 0 || value !== values[0]).join(' / ') : 'Linked world'}</span>
          <button type="button" className="icon-button" aria-label="Remove world context" disabled={working} onClick={() => void detachWorld()}><X size={14} /></button>
        </div>}
        {(currentRepository || session?.repository) && <div className="assistant-attachment"><FileText size={15} />Repository · {currentRepository?.name ?? session?.repository?.directory.split('/').at(-1)}<button className="icon-button" type="button" aria-label="Remove repository" disabled={working} onClick={() => { setLinkedRepository(undefined); removeRepository(); if (session) void request({ type: 'setRepository', id: session.id, repository: null }).catch(cause => setError(reason(cause))) }}><X size={14} /></button></div>}
        {attachedSources.map((source, index) => <div className="assistant-attachment" key={index}><FileText size={15} />{source.name}<button type="button" className="icon-button" aria-label={'Remove ' + source.name} onClick={() => index < sources.length ? removeSource(index) : setPinnedSources(current => current.filter((_, offset) => offset !== index - sources.length))} disabled={working}><X size={14} /></button></div>)}
        <label className="sr-only" htmlFor="assistant-message">Message your assistant</label>
        <textarea id="assistant-message" value={draft} onChange={event => setDraft(event.target.value)} maxLength={12_000} rows={2} placeholder={organization ? "Describe what to build or change in " + (organization.focusName ?? organization.name) + "…" : "Ask Omnicog…"} disabled={working || Boolean(pending)} onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit() }
        }} />
        <div className="assistant-composer-actions">
          <details className="assistant-context-menu"><summary><Plus size={15} /> Add context</summary><div>
            <button type="button" className="quiet" disabled={working || attachedSources.length >= 5} onClick={event => {
              event.currentTarget.closest('details')!.open = false
              setSourceOpen(true)
            }}>Pin source</button>
            <button type="button" className="quiet" disabled={working} onClick={event => {
              event.currentTarget.closest('details')!.open = false
              setConnectedOpen('repositories')
            }}>Repository</button>
            <button type="button" className="quiet" disabled={working} onClick={event => {
              event.currentTarget.closest('details')!.open = false
              setConnectedOpen('files')
            }}><FileText size={15} /> Add Google files</button>
          </div></details>
          {provider && (compact ? <button type="button" className="quiet assistant-compact-model" disabled={working}
            title={provider.name + ' · ' + provider.model} onClick={() => setSettingsOpen(true)}>{provider.name}</button> :
            <details className="assistant-context-menu assistant-model-menu"><summary title={provider.name + ' · ' + provider.model}>{provider.name}</summary><div>
              <label>Assistant AI connection<select value={provider.id} disabled={working} onChange={event => setProviderId(event.target.value)}>
                {providers.map(item => <option key={item.id} value={item.id} disabled={item.available === false}>{item.name} · {item.model}</option>)}
              </select></label>
              <button type="button" className="quiet" disabled={working} onClick={event => {
                event.currentTarget.closest('details')!.open = false
                setModelOpen(true)
              }}>Change model</button>
            </div></details>)}
          {!provider ? <button type="button" className="primary" onClick={() => setSettingsOpen(true)}>Connect AI</button> :
            working ? <button className="quiet assistant-stop" type="button" onClick={() => {
              if (planningId) void command({ type: 'cancelSwarmPlanning', planningId }).catch(cause => setError(reason(cause)))
              else if (session) void request({ type: 'stop', id: session.id }).catch(cause => setError(reason(cause)))
            }}><Square size={14} /> Stop</button>
              : <button className="primary assistant-send" disabled={!send || !draft.trim() || Boolean(pending)} aria-label="Send" title="Send"><Send size={17} /><span className="sr-only">Send</span></button>}
        </div>
        <small>History lives on this Mac. Your selected AI receives messages, attachments, and relevant memories.</small>
      </form>
    </section>
    {connectedOpen && <Modal title={connectedOpen === 'files' ? 'Add Google files to this conversation' : 'Repository for this conversation'} wide close={() => setConnectedOpen(undefined)}>
      <McpAttachmentTargetContext.Provider value="assistant"><McpEvidenceContext.Provider value={source => {
        const checked = sourcesSchema.safeParse([...attachedSources, source])
        if (!checked.success) return 'This conversation can hold five sources totaling 70,000 characters. Remove a source or select a smaller file.'
        setPinnedSources(current => [...current, source]); setConnectedOpen(undefined); return undefined
      }}>
        {connectedOpen === 'files' ? <AssistantGoogleFiles /> : <Repositories desktop={desktop} selecting target="assistant" useRepository={selected => { setLinkedRepository(selected); if (session) void request({ type: 'setRepository', id: session.id, repository: selected.repository }).catch(cause => setError(reason(cause)));setConnectedOpen(undefined) }}
          useIssueInSwarm={source => { const checked = sourcesSchema.safeParse([...attachedSources, source]); if (!checked.success) return 'Remove a source or select a smaller issue.';setPinnedSources(current => [...current, source]);setConnectedOpen(undefined) }}
          reviewInSwarm={source => { const checked = sourcesSchema.safeParse([...attachedSources, source]); if (!checked.success) { setError('Remove a source or select a smaller pull request.');return };setPinnedSources(current => [...current, source]);setConnectedOpen(undefined) }} />}
      </McpEvidenceContext.Provider></McpAttachmentTargetContext.Provider>
    </Modal>}
    {sourceOpen && <Modal title="Pin source material" wide close={() => setSourceOpen(false)}><form onSubmit={event => {
      event.preventDefault(); const form = new FormData(event.currentTarget)
      const parsed = sourceSchema.safeParse({ name: String(form.get('name')), text: String(form.get('text')) })
      if (!parsed.success) { setError(parsed.error.issues[0]?.message ?? 'Check the source material.'); return }
      if (attachedSources.length >= 5) return
      setPinnedSources(current => [...current, parsed.data]); setSourceOpen(false)
    }}><div className="provider-form"><p>Paste the exact material agents should evaluate. This is saved with your message and pinned unchanged when a decision starts.</p><label>Source name<input name="name" required maxLength={120} defaultValue="Source material" /></label><label>Source text<textarea name="text" required rows={10} maxLength={sourceTextLimit} /></label><small>This source goes to your selected assistant AI and to the agents assigned to the decision.</small></div><footer className="modal-footer"><button type="button" className="quiet" onClick={() => setSourceOpen(false)}>Cancel</button><button className="primary">Attach source</button></footer></form></Modal>}
    {settingsOpen && <AssistantSettings desktop={desktop} providers={providers} preferences={data.preferences} close={() => setSettingsOpen(false)} save={async preferences => { await request({ type: 'configure', preferences }, false); setProviderId(preferences.providerId ?? '') }} />}
    {memoryOpen && <Modal title="What your assistant remembers" wide close={() => setMemoryOpen(false)}><div className="provider-form"><p>Personal preferences apply across projects. Project facts apply only in their project.</p>
      {!memories.length && <p className="muted">No memories yet. Tell your assistant about your preferences or project to get started.</p>}
      {memories.map(memory => <form className="assistant-memory-edit" key={memory.id} onSubmit={event => {
        event.preventDefault(); const text = String(new FormData(event.currentTarget).get('text'))
        void request({ type: 'editMemory', id: memory.id, text }, false).catch(cause => setError(reason(cause)))
      }}><label>{memory.projectId ? 'This project' : 'Personal'}<textarea name="text" defaultValue={memory.text} rows={2} maxLength={400} required /></label><small>From: “{memory.evidence}”</small>
        <div><button className="quiet">Save edit</button><button className="quiet" type="button" onClick={() => void request({ type: 'forgetMemory', id: memory.id }, false).catch(cause => setError(reason(cause)))}>Forget</button></div></form>)}
    </div></Modal>}
    {worldOpen && desktop?.world && <NewWorld modal desktop={desktop} providers={providers} onCancel={() => setWorldOpen(false)}
      onCreated={async id => {
        await request({ type: 'create', key: 'world-entry:' + id, organization: { id } })
        setWorldOpen(false)
        onWorldFocus?.(id)
      }} />}
    {(projectOpen || renameOpen) && <Modal title={projectOpen ? 'New project' : 'Rename conversation'} close={() => {
      if (!projectBusy) { setProjectOpen(false); setRenameOpen(false) }
    }}><form onSubmit={async event => {
      event.preventDefault(); const title = String(new FormData(event.currentTarget).get('title'))
      try {
        if (projectOpen) { await createProject(title.trim()) }
        else if (session) { await request({ type: 'rename', id: session.id, title }); setRenameOpen(false) }
      } catch (cause) { setError(reason(cause)) }
    }}><div className="provider-form"><label>Name<input name="title" defaultValue={projectOpen ? '' : session?.title} maxLength={100} required autoFocus /></label>{projectOpen && desktop?.world && <label>World<select value={projectWorld} disabled={projectBusy || projectWorldsLoading} onChange={event => setProjectWorld(event.target.value)}><option value="">New world</option>{projectWorlds.map(world => <option value={world.id} key={world.id}>{world.name}</option>)}</select></label>}{projectOpen && projectError && <p role="alert" className="error">{projectError}</p>}</div><footer className="modal-footer"><button className="primary" disabled={projectBusy || (projectOpen && projectWorldsLoading)}>{projectOpen ? projectBusy ? 'Creating…' : 'Create project' : 'Save name'}</button></footer></form></Modal>}
    {modelOpen && provider && <ConnectionModelPicker provider={provider} chatgpt={desktop?.chatgpt} savedProvider={desktop?.savedProvider} close={() => setModelOpen(false)} selected={id => { setProviderId(id); setModelOpen(false) }} />}

  </div>
}

function AssistantGoogleFiles() {
  const { servers } = useMcpApps()
  const google = servers.filter(server => server.connector === 'google' && server.status !== 'disconnected' && server.status !== 'connecting')
  const [selected, setSelected] = useState('')
  const server = google.find(item => item.id === selected) ?? google[0]
  if (!server) return <McpAppsPage connector="google" />
  return <div className="provider-form">
    {google.length > 1 && <label>Google account<select value={server.id} onChange={event => setSelected(event.target.value)}>{google.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
    <GoogleWorkspace key={server.id} server={server} />
  </div>
}
