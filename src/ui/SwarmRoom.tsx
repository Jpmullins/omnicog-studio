import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import {
  ArrowRight, ArrowUp, AudioLines, Bot, Check, ChevronRight, CirclePause, FileSpreadsheet, FileText, GitBranch, LocateFixed, X,
  Globe2, MessageSquare, Network, Plus, Radio, Send, Settings2, ShieldCheck, Sparkles, Users, WandSparkles,
} from 'lucide-react'
import type { Command, Provider, Result, Run, SwarmPlan, SwarmSource, TaskDefinition } from '../shared/protocol.js'
import type { SelectedRepository } from "@omnicog/core/shared/coding"
import { codingIntentSchema, codingRuntimeNames, supportsCodingProvider } from "@omnicog/core/shared/coding"
import type { RemoteExecution, WorkerStatus } from "@omnicog/core/shared/workers"
import { swarmRoutingSchema, swarmTeamLimits, swarmTopologies } from "@omnicog/core/shared/topology"
import type { SwarmPlanningProgress, SwarmTopology } from "@omnicog/core/shared/topology"
import type { ResearchConfig } from "@omnicog/core/shared/research"
import { researchUrl } from "@omnicog/core/shared/research"
import { csvInputSchema, datasetLimits, readDataset } from "@omnicog/core/shared/dataset"
import type { CsvInput } from "@omnicog/core/shared/dataset"
import { ResearchSettings, researchLinks } from './Research.js'
import { Modal } from "@omnicog/worlds/ui/Modal"
import { ExecutionSettings } from './ExecutionSettings.js'
import { AssignmentModelSettings } from './AssignmentModelSettings.js'
import { assignmentProvider, assignmentWorkers, laneRoute } from "@omnicog/core/shared/assignment-models"
import type { AssignmentModels, LaneModel } from "@omnicog/core/shared/assignment-models"
import { Status } from './Swarm.js'
import { SwarmPlanReview } from './SwarmPlanReview.js'
import { useMcpApps } from './McpApps.js'
import { AgentSettings } from './AgentSettings.js'
import { ConnectionModelPicker } from './ConnectionModelPicker.js'

const colors = ['mint', 'blue', 'ochre', 'lilac']
export type CsvAttachment = { name: string; rows: number } & ({ input: CsvInput } | { sourceRunId: string })

export function SwarmRoom({ run, providers, workers, command, onRun, onConnect, discoverLocal, connectLocal, onReport, onBoard, onPlanUsage, onGoogleWorkspace, browseRepositories, chatgpt, savedProvider, starting = false, canReview, draft, selectedRepository, onRepository, chooseRepository, dataset, onDataset, sources = [], onRemoveSource, execution, onExecution, assignmentModels, onAssignmentModels, teamSize, onTeamSize, topology, onTopology, workerLanes, laneModels, onClearLanes, research, onResearch, liveMcpTool, onLiveMcpTool, swarmPlanning, compact, revealed = true, onClose, onExpand, focus, replayTime, openPage }: {
  run?: Run
  providers: Provider[]
  workers: WorkerStatus[]
  command: (value: Command) => Promise<Result>
  onRun: (id: string) => void
  onConnect: (prompt: string) => void
  discoverLocal?: () => Promise<Provider[]>
  connectLocal?: (provider: Provider) => Promise<Result>
  onReport: (id: string) => void
  onBoard: () => void
  onPlanUsage?: () => void
  onGoogleWorkspace?: () => void
  browseRepositories?: () => void
  chatgpt?: import('../shared/protocol.js').DesktopBridge['chatgpt']
  savedProvider?: import('../shared/protocol.js').DesktopBridge['savedProvider']
  starting?: boolean
  canReview?: boolean
  draft?: { objective: string; setObjective: (objective: string) => void; providerId: string; setProvider: (id: string) => void; reconnectResearch?: boolean; mcpDraftId?: string }
  selectedRepository?: SelectedRepository
  onRepository?: (repository?: SelectedRepository) => void
  chooseRepository?: () => Promise<SelectedRepository | undefined>
  dataset?: CsvAttachment
  onDataset?: (file?: CsvAttachment) => void
  sources?: SwarmSource[]
  onRemoveSource?: (index: number) => void
  execution?: RemoteExecution
  onExecution?: (pool?: RemoteExecution) => void
  assignmentModels?: AssignmentModels
  onAssignmentModels?: (models?: AssignmentModels) => void
  teamSize?: number
  onTeamSize?: (size?: number) => void
  topology?: SwarmTopology
  onTopology?: (topology?: SwarmTopology) => void
  workerLanes?: (string | null)[]
  laneModels?: LaneModel[]
  onClearLanes?: () => void
  research?: ResearchConfig | null
  onResearch?: (config: ResearchConfig | null) => void
  liveMcpTool?: string
  onLiveMcpTool?: (id?: string) => void
  swarmPlanning?: SwarmPlanningProgress[]
  compact?: boolean
  revealed?: boolean
  onClose?: () => void
  onExpand?: () => void
  focus?: { agent?: string; select: (agent?: string) => void }
  replayTime?: number | null
  openPage?: (url: string) => Promise<void>
}) {
  const { servers } = useMcpApps()
  const mcpTools = starting ? servers.flatMap(server => (server.tools ?? []).map(tool => ({ ...tool, server: server.name }))) : []
  const activeMcpTool = mcpTools.find(tool => tool.id === liveMcpTool)
  const [localMember, setLocalMember] = useState('coordinator')
  const member = focus ? (focus.agent && run?.tasks[focus.agent] ? focus.agent : 'coordinator') : localMember
  const [reply, setReply] = useState('')
  const message = draft?.objective ?? reply
  const setMessage = draft?.setObjective ?? setReply
  const [replyProviderId, setReplyProviderId] = useState('')
  const selectedProvider = replyProviderId || draft?.providerId || ''
  const [localModels, setLocalModels] = useState<Provider[]>()
  const [busy, setBusy] = useState(false)
  const [planningReview, setPlanningReview] = useState(false)
  const [stoppingPlan, setStoppingPlan] = useState(false)
  const [recruit, setRecruit] = useState(false)
  const [agentSettings, setAgentSettings] = useState(false)
  const [poolSettings, setPoolSettings] = useState(false)
  const [modelSettings, setModelSettings] = useState(false)
  const [topologySettings, setTopologySettings] = useState(false)
  const [researchSettings, setResearchSettings] = useState(false)
  const [expandedHandoff, setExpandedHandoff] = useState<number>()
  const [error, setError] = useState('')
  const [choosingRepository, setChoosingRepository] = useState(false)
  const [readingDataset, setReadingDataset] = useState(false)
  const [choosingModel, setChoosingModel] = useState(false)
  const [configure, setConfigure] = useState(false)
  const [swarmPlan, setSwarmPlan] = useState<SwarmPlan>()
  const planningRequest = useRef<{ id: string; stop: () => Promise<Result> }>(undefined)
  const mounted = useRef(true)
  const conversation = useRef<HTMLDivElement>(null)
  const filePicker = useRef<HTMLInputElement>(null)
  const planProgress = swarmPlanning?.find(progress => progress.id === planningRequest.current?.id)
  const progressText = planProgress && {
    drafting: 'Coordinator is drafting the roster',
    outline: 'Coordinator is outlining the swarm',
    scopes: `Scoping groups · ${planProgress.completedGroups} of ${planProgress.totalGroups}`,
    rosters: `Recruiting groups · ${planProgress.completedGroups} of ${planProgress.totalGroups}`,
  }[planProgress.phase]
  const replay = typeof replayTime === 'number'
  const active = Boolean(!replay && run?.mode === 'swarm' && !run.sample && ['running', 'paused'].includes(run.status) && !starting)
  const activeTask = run?.definition.tasks.find(task => task.id === member)
  const activeState = run?.tasks[member]
  const runWorkers = run ? workers.filter(worker => assignmentWorkers(run, { role: 'worker' })?.includes(worker.id)) : []
  const configuredPool = execution && { ...execution, workers: assignmentWorkers({ execution, assignmentModels }, { role: 'worker' }) ?? [] }
  const reservedWorker = assignmentModels?.reviewer?.kind === 'worker' ? assignmentModels.reviewer.workerId : undefined
  const turns = (run?.messages ?? []).filter(entry => {
    if (starting || (replay && Date.parse(entry.at) > replayTime)) return false
    if (member === 'coordinator') {
      return entry.to === 'you' || (entry.from === 'you' && entry.to === 'coordinator')
        || (entry.from === 'coordinator' && entry.to === 'all')
        || (entry.from !== 'coordinator' && entry.from !== 'you' && entry.to !== 'coordinator')
    }
    return entry.from === member || entry.to === member
  })
  const running = run?.definition.tasks.filter(task => run.tasks[task.id].status === 'running').length ?? 0
  const waiting = run?.definition.tasks.filter(task => run.tasks[task.id].status === 'waiting').length ?? 0
  const connectedModel = providers.find(provider => provider.available !== false)
  const shouldDiscover = Boolean(starting && discoverLocal && connectLocal)
  const discovering = shouldDiscover && !connectedModel && localModels === undefined
  const options = [...providers, ...(localModels?.filter(local => !providers.some(provider => provider.id === local.id)) ?? [])]
  const selectedModel = selectedProvider ? options.find(provider => provider.id === selectedProvider)
    : connectedModel ?? (localModels?.length === 1 ? localModels[0] : undefined)
  const providerId = selectedModel?.id ?? ''
  const selectedRuntime = selectedRepository?.repository.runtime ?? 'codex'
  const savedLaneModels = !selectedRepository && !dataset ? laneModels : undefined
  const requiresReview = Boolean(draft?.mcpDraftId || savedLaneModels?.length)
  const usesModelConnection = selectedRuntime !== 'codex'
  const compatibleCodingProviders = options.filter(provider => provider.available !== false && supportsCodingProvider(selectedRuntime, provider))
  const savedCodingProvider = selectedRepository?.repository.providerId
  const codingProvider = savedCodingProvider ? compatibleCodingProviders.find(provider => provider.id === savedCodingProvider)
    : compatibleCodingProviders.find(provider => provider.id === providerId) ?? compatibleCodingProviders[0]
  const hasPullRequest = sources.some(source => !source.provenance)
  const hasGitHubSource = hasPullRequest || sources.some(source => source.provenance?.kind === 'github-issue')
  const browserResearch = onResearch && starting && !dataset && !selectedRepository && research !== null
    ? research ?? (hasGitHubSource ? undefined : researchLinks(message)) : undefined
  const teamLimit = browserResearch || selectedRepository ? swarmTeamLimits.flat : swarmTeamLimits.grouped
  const replyProvider = active && run ? activeTask ? assignmentWorkers(run, activeTask) ? undefined : assignmentProvider(run, activeTask) : run.providerId : providerId
  const reviewProvider = assignmentModels?.reviewer?.kind === 'provider' ? assignmentModels.reviewer.providerId : undefined
  const usesChatgptPlan = providers.some(provider => provider.kind === 'openai-plan' && provider.available !== false &&
    (provider.id === replyProvider || starting && (provider.id === reviewProvider || !execution && provider.id === assignmentModels?.workerProviderId))) ||
    Boolean(starting && selectedRepository && usesModelConnection && codingProvider?.kind === 'openai-plan')

  function name(id: string) {
    const task = run?.definition.tasks.find(task => task.id === id)
    return task?.agent ?? task?.title ?? ({ coordinator: 'Coordinator', you: 'You', monitor: 'Monitor', all: 'Swarm' }[id] || id)
  }

  function chooseProvider(id: string) {
    if (draft && providers.some(provider => provider.id === id)) {
      setReplyProviderId('')
      draft.setProvider(id)
    } else setReplyProviderId(id)
    setError('')
  }

  useEffect(() => {
    const element = conversation.current
    if (element && revealed) element.scrollTop = run?.sample && member === 'coordinator' && !compact ? 0 : element.scrollHeight
  }, [turns.at(-1)?.id, member, busy, run?.sample, revealed, compact])

  useEffect(() => {
    if (!shouldDiscover || !discoverLocal) return
    let mounted = true
    void discoverLocal().then(models => { if (mounted) setLocalModels(models) }, () => {
      if (!mounted) return
      setLocalModels([])
      setError('Could not check for local models. Open Connections to try again.')
    })
    return () => { mounted = false }
  }, [shouldDiscover, discoverLocal])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      void planningRequest.current?.stop().catch(() => {})
    }
  }, [])

  async function stopPlanning() {
    setStoppingPlan(true)
    try { await planningRequest.current?.stop() }
    catch (cause) { setError((cause as Error).message); setStoppingPlan(false) }
  }

  async function send(reviewOnly?: true) {
    if (!message.trim() || busy || readingDataset || discovering) return
    if (requiresReview) reviewOnly = true
    const text = message.trim().replace(/^\/swarm\s+/i, '')
    if (!text) return
    if (starting && !dataset && teamSize !== undefined && (!Number.isInteger(teamSize) || teamSize < 1 || teamSize > teamLimit)) {
      setError('Choose a worker count from 1 to ' + teamLimit + '.')
      return
    }
    if (starting && !dataset && workerLanes && teamSize !== workerLanes.length) {
      setConfigure(true)
      setError('Keep the saved lane layout’s team size or choose Use new lane layout.')
      return
    }
    if (starting && liveMcpTool && !activeMcpTool) {
      setError('Reconnect the selected MCP tool or remove it in Configure.')
      return
    }
    if (!active && !providerId) {
      if (selectedProvider && options.some(provider => provider.available !== false)) setError('The previous coordinator connection is unavailable. Choose a model to continue.')
      else if (localModels?.length) setError('Choose a local model to continue.')
      else onConnect(draft?.objective ?? text)
      return
    }
    if (!active && selectedModel?.available === false) {
      setError('Reconnect the selected model in Connections or choose another model.')
      return
    }
    if (selectedRepository && usesModelConnection && !codingProvider) {
      setError(selectedRuntime === 'claude-code' ? 'Choose a connection that serves Anthropic Messages.'
        : selectedRuntime === 'codex-container' ? 'Choose a connection that serves OpenAI Responses.' : 'Choose a model connection for OpenCode.')
      return
    }
    setBusy(true)
    setPlanningReview(Boolean(reviewOnly))
    setError('')
    if (!draft && !reviewOnly) setMessage('')
    try {
      const selectedLocal = active ? [] : (localModels ?? []).filter(model => !providers.some(provider => provider.id === model.id)
        && (model.id === providerId || Boolean(selectedRepository && usesModelConnection && model.id === codingProvider?.id)))
      for (const local of selectedLocal) await connectLocal?.(local)
      if (!mounted.current) return
      if (draft && selectedLocal.some(local => local.id === providerId)) {
        draft.setProvider(providerId)
        setReplyProviderId('')
      }
      const models = starting && !selectedRepository && assignmentModels
        ? { ...assignmentModels, workerProviderId: execution ? undefined : assignmentModels.workerProviderId } : undefined
      const planningId = starting && !dataset ? crypto.randomUUID() : undefined
      if (planningId) planningRequest.current = { id: planningId, stop: () => command({ type: 'cancelSwarmPlanning', planningId }) }
      const result = await command(active && run
        ? { type: 'swarmMessage', runId: run.id, recipient: member, message: text }
        : starting && dataset ? { type: 'launchCsvSwarm', providerId, objective: text, sources,
          ...('input' in dataset ? { file: dataset.input } : { sourceRunId: dataset.sourceRunId }), execution, assignmentModels: models, liveMcpTool, reviewOnly, mcpDraftId: draft?.mcpDraftId }
        : { type: 'launchSwarm', providerId, objective: text, repository: selectedRepository && {
          ...selectedRepository.repository, providerId: usesModelConnection ? codingProvider?.id : undefined,
          verificationCommand: selectedRepository.repository.verificationCommand?.trim() || undefined,
        }, execution: starting ? execution : undefined, assignmentModels: models, teamSize: starting ? teamSize : undefined,
        topology: starting ? topology : undefined, workerLanes: starting ? workerLanes : undefined,
        research: browserResearch, sources, liveMcpTool: starting ? liveMcpTool : undefined,
        reviewOnly, planningId, mcpDraftId: draft?.mcpDraftId })
      if (!mounted.current) return
      if (result.swarmPlan) setSwarmPlan(result.swarmPlan)
      if ((!active || !run) && result.runId) onRun(result.runId)
    } catch (cause) {
      if (!mounted.current) return
      if (!draft) setMessage(active ? '' : text)
      const detail = (cause as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
      if (detail !== 'Swarm planning stopped.') setError(detail)
    } finally {
      planningRequest.current = undefined
      if (mounted.current) {
        setBusy(false)
        setPlanningReview(false)
        setStoppingPlan(false)
      }
    }
  }

  async function attachDataset(file: File) {
    setReadingDataset(true)
    setError('')
    try {
      if (file.size > datasetLimits.bytes) throw new Error('Choose a CSV under 225 KB.')
      const text = await file.text()
      const input = csvInputSchema.safeParse({ name: file.name, text })
      if (!input.success) throw new Error('Choose a named CSV with a header and at least one data row.')
      onDataset?.({ input: input.data, name: input.data.name, rows: readDataset(input.data).rows.length })
    } catch (cause) { setError((cause as Error).message) }
    finally { setReadingDataset(false) }
  }

  async function attachRepository() {
    if (!chooseRepository) return
    setChoosingRepository(true)
    setError('')
    try {
      const result = await chooseRepository()
      if (result) {
        const runtime = result.repository.runtime
        const alternate = runtime && runtime !== 'codex' && !options.some(provider => supportsCodingProvider(runtime, provider))
          ? result.runtimes?.find(choice => choice.kind !== 'codex' && options.some(provider => supportsCodingProvider(choice.kind, provider))) : undefined
        onRepository?.(alternate ? { ...result, runtimeVersion: alternate.version, repository: { ...result.repository, runtime: alternate.kind } } : result)
      }
    } catch (cause) { setError((cause as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')) }
    finally { setChoosingRepository(false) }
  }

  function choose(id: string) {
    if (focus) focus.select(id)
    else setLocalMember(id)
    setError('')
  }

  return <div className={'swarm-room' + (starting ? ' room-new' : '') + (compact ? ' room-docked' : '') + (configure ? ' room-configuring' : '')}>
    {choosingModel && selectedModel && <ConnectionModelPicker provider={selectedModel} chatgpt={chatgpt} savedProvider={savedProvider} close={() => setChoosingModel(false)} selected={id => { chooseProvider(id); setChoosingModel(false) }} />}
    <section className="room-conversation" aria-label="Swarm conversation">
      <header className="room-conversation-head">
        <span className="room-avatar coordinator-avatar">{activeTask ? <AgentGlyph task={activeTask} /> : <Bot size={20} strokeWidth={1.75} />}</span>
        <div><h2>{activeTask ? name(activeTask.id) : compact ? 'Conversation' : 'Coordinator'}</h2>{!compact && !starting && <p>{activeTask ? activeTask.title : 'Directs the team and reports back'}</p>}</div>
        {member !== 'coordinator' && <button className="quiet return-coordinator" onClick={() => choose('coordinator')}><MessageSquare size={14} /> Coordinator</button>}
        {!compact && !starting && member === 'coordinator' && <span className="room-indicator"><i className={!replay && run?.status === 'running' ? 'online' : ''} />{replay ? 'Replay' : run?.sample ? 'Recorded sample' : run?.status === 'running' ? 'Live' : 'Run history'}</span>}
        {compact && <div className="room-dock-actions">
          <button className="icon-button" aria-label="Expand conversation" title="Expand conversation" onClick={onExpand}><ArrowRight size={16} /></button>
          <button className="icon-button" aria-label="Minimize conversation" title="Minimize conversation" onClick={onClose}><X size={16} /></button>
        </div>}
      </header>
      <div className="room-transcript" ref={conversation} role="log" aria-label={name(member) + ' transcript'} aria-live="polite">
        {starting && !busy && <div className="room-intro">
          <span><WandSparkles size={25} strokeWidth={1.7} /></span>
          <h3>What would you like to get done?</h3>
          <p>Describe the result you want. Omnicog builds the team, divides the work, and checks the result.</p>
          <ol className="swarm-start-steps" aria-label="Get started">
            <li><strong>1. Choose your AI</strong><span>{selectedModel ? selectedModel.model : 'Connect ChatGPT or a local model once.'}</span>{!selectedModel && <button type="button" className="quiet" onClick={() => onConnect(message)}>Connect an AI</button>}</li>
            <li><strong>2. Add context if needed</strong><span>Google files, a spreadsheet, or a repository.</span>{onGoogleWorkspace && <button type="button" className="quiet" onClick={onGoogleWorkspace}>Browse Google Drive</button>}</li>
            <li><strong>3. Describe the job below</strong><span>Start with a goal. Team settings are optional.</span></li>
          </ol>
          <div className="swarm-examples" aria-label="Example tasks">{['Summarize these files and list the next steps.', 'Compare these options and recommend a path.', 'Review this work and flag anything missing.'].map(example => <button type="button" className="quiet" key={example} onClick={() => setMessage(example)}>{example}</button>)}</div>
        </div>}
        {!starting && turns.map(entry => member === 'coordinator' && !['coordinator', 'you', 'monitor'].includes(entry.from) && entry.to !== 'you'
          ? <div className="room-handoff" key={entry.id}>
            <button aria-expanded={expandedHandoff === entry.id} onClick={() => setExpandedHandoff(current => current === entry.id ? undefined : entry.id)}>
              <span className="handoff-icon"><Send size={13} /></span><strong>{name(entry.from)}</strong><ArrowRight size={13} /><strong>{name(entry.to)}</strong><span className="handoff-label">Handoff</span><ChevronRight className="handoff-chevron" size={14} />
            </button>
            {expandedHandoff === entry.id && <p><MessageText text={entry.text} open={openPage} error={setError} /></p>}
          </div>
          : <article className={'room-post ' + (entry.from === 'you' ? 'from-user' : '')} key={entry.id}>
          <div className="room-post-head">
            <span className={'post-avatar ' + (entry.from === 'you' ? 'user-avatar' : '')}>
              {entry.from === 'you' ? 'Y' : entry.from === 'monitor' ? <Radio size={13} /> : entry.from === 'coordinator' ? <Bot size={14} /> : initials(name(entry.from))}
            </span>
            <strong>{name(entry.from)}</strong>
            {entry.from !== 'you' && entry.from !== 'coordinator' && <span><ChevronRight size={11} />{name(entry.to)}</span>}
            <time dateTime={entry.at}>{new Date(entry.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time>
          </div>
          <div className="room-message"><MessageText text={entry.text} open={openPage} error={setError} /></div>
        </article>)}
        {!starting && activeTask && !turns.length && <p className="room-empty">Messages with {name(activeTask.id)} will appear here.</p>}
        {!replay && activeTask && activeState?.output && <button className="room-report" onClick={() => onReport(activeTask.id)}><FileText size={16} /><span>Read {name(activeTask.id)}’s report</span><ArrowRight size={15} /></button>}
        {busy && <div className="room-pending"><p className="room-thinking" role="status"><span aria-hidden="true" /><span aria-hidden="true" /><span aria-hidden="true" />{progressText || (active ? name(member) + ' received your message'
          : planningReview ? 'Coordinator is drafting the plan'
          : dataset ? 'Coordinator is planning the row assignments and reviews' : selectedRepository ? 'Preparing the coding runtime and recruiting the team'
          : (teamSize ?? 0) > swarmTeamLimits.flat ? 'Coordinator is planning groups and recruiting agents' : 'Coordinator is recruiting the team')}</p>
          {planProgress && <button className="quiet" type="button" disabled={stoppingPlan} onClick={() => void stopPlanning()}>{stoppingPlan ? 'Stopping…' : 'Stop planning'}</button>}
        </div>}
      </div>
      {error && <p role="alert" className="callout warning room-error">{error}</p>}
      {replay ? <p className="room-empty room-readonly">Return to live to send a message.</p> : !starting && (run?.dataset || compact && !active) ? null : activeState?.status === 'retired' ? <p className="room-empty room-readonly">This worker’s transcript is archived.</p> : <form className="room-composer" onSubmit={event => { event.preventDefault(); void send() }}>
        {starting && sources.map((source, index) => <div className="composer-repository" key={index}>
          <FileText size={16} /><div><strong>{source.name}</strong><small>{source.provenance?.kind === 'github-issue' ? 'GitHub issue snapshot'
            : source.provenance?.kind === 'mcp' ? 'Attached file or context' : 'Pull request patch'}</small></div>
          <button type="button" className="icon-button" disabled={busy} onClick={() => onRemoveSource?.(index)}
            aria-label={source.provenance ? 'Remove ' + source.name : 'Remove pull request source'}><X size={16} /></button>
        </div>)}
        {starting && dataset && <div className="composer-repository">
          <FileSpreadsheet size={16} /><div><strong>{dataset.name}</strong><small>{dataset.rows.toLocaleString()} {dataset.rows === 1 ? 'row' : 'rows'} · One assignment per row</small></div>
          <button type="button" className="icon-button" disabled={busy} onClick={() => onDataset?.()} aria-label="Remove CSV"><X size={16} /></button>
        </div>}
        {starting && selectedRepository && <div className="composer-repository">
          <GitBranch size={16} /><div><strong>{selectedRepository.name}</strong><small>Commit {selectedRepository.repository.revision.slice(0, 8)} · {selectedRepository.runtimeVersion}</small></div>
          <button type="button" className="icon-button" disabled={busy} onClick={() => onRepository?.()} aria-label="Remove repository"><X size={16} /></button>
          <div className="coding-runtime-options">
            {selectedRepository.runtimes && <label>Coding assistant<select value={selectedRuntime} disabled={busy} onChange={event => {
              const runtime = selectedRepository.runtimes?.find(candidate => candidate.kind === event.target.value)
              if (runtime) onRepository?.({
                ...selectedRepository, runtimeVersion: runtime.version,
                repository: { ...selectedRepository.repository, runtime: runtime.kind, model: undefined, providerId: undefined,
                  verificationCommand: runtime.kind === 'codex' ? undefined : selectedRepository.repository.verificationCommand },
              })
            }}>{!selectedRepository.runtimes.some(runtime => runtime.kind === selectedRuntime) && <option value={selectedRuntime} disabled>{codingRuntimeNames[selectedRuntime]} · Unavailable</option>}
              {selectedRepository.runtimes.map(runtime => <option key={runtime.kind} value={runtime.kind}>{codingRuntimeNames[runtime.kind]}{runtime.kind === 'codex-container' ? ' (Preview)' : ''}</option>)}</select></label>}
            {usesModelConnection && <label>Coding model connection<select value={codingProvider?.id ?? ''} disabled={busy} onChange={event => onRepository?.({
              ...selectedRepository, repository: { ...selectedRepository.repository, providerId: event.target.value || undefined, model: undefined },
            })}>{!codingProvider && <option value="">{savedCodingProvider ? 'Previous coding model unavailable' : 'Choose a model'}</option>}{compatibleCodingProviders.map(provider => <option key={provider.id} value={provider.id}>{provider.name} · {provider.model}</option>)}</select></label>}
            <label>Model override<input value={selectedRepository.repository.model ?? ''} maxLength={120} placeholder={usesModelConnection ? codingProvider?.model ?? 'Endpoint default' : 'Codex default'} disabled={busy} onChange={event => onRepository?.({
              ...selectedRepository, repository: { ...selectedRepository.repository, model: event.target.value || undefined },
            })} /></label>
            {usesModelConnection && <label className="coding-check">Verification command<input
              value={selectedRepository.repository.verificationCommand ?? ''} maxLength={500} placeholder="Optional, e.g. npm test"
              disabled={busy} onChange={event => onRepository?.({
                ...selectedRepository, repository: { ...selectedRepository.repository, verificationCommand: event.target.value || undefined },
              })} /></label>}
          </div>
          {selectedRepository.dirty && <small className="repository-note">Coding agents will use the pinned commit. Your local changes stay in the original checkout.</small>}
        </div>}
        <textarea aria-label={active ? 'Message ' + name(member) : 'Swarm objective'} readOnly={starting && busy}
          placeholder={active ? 'Message ' + name(member) + '…' : dataset ? 'What should the swarm do with each row?' : 'Describe a task for your swarm…'}
          rows={2} value={message} onChange={event => setMessage(event.target.value)} onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              event.currentTarget.form?.requestSubmit()
            }
          }} />
        <div className="room-composer-bar">
          <div className="composer-recipient">{starting && onGoogleWorkspace && <button type="button" className="quiet" disabled={busy} onClick={onGoogleWorkspace}><FileText size={14} /> Google Drive</button>}
            {starting && chooseRepository && !selectedRepository && !dataset && !hasPullRequest && <button type="button" className="quiet" disabled={busy || choosingRepository || readingDataset} onClick={() => browseRepositories ? browseRepositories() : void attachRepository()} title="Choose or create a repository for this swarm"><GitBranch size={14} />{choosingRepository ? 'Opening…' : 'Add repository'}</button>}
            {starting && onDataset && !selectedRepository && !dataset && !hasPullRequest && <>
              <button type="button" className="quiet" disabled={busy || choosingRepository || readingDataset} onClick={() => filePicker.current?.click()}><FileSpreadsheet size={14} />{readingDataset ? 'Reading…' : 'Add CSV'}</button>
              <input hidden ref={filePicker} type="file" accept=".csv,text/csv" aria-label="CSV file" onChange={event => {
                const selected = event.currentTarget.files?.[0]
                event.currentTarget.value = ''
                if (selected) void attachDataset(selected)
              }} />
            </>}
            {active ? <><MessageSquare size={14} /> {name(member)}</> : options.length
            ? <><AudioLines size={15} /><select aria-label="Swarm model" title="Coordinator model" value={selectedProvider || providerId} disabled={busy || discovering}
              onChange={event => chooseProvider(event.target.value)}>
              {selectedProvider && !selectedModel ? <option value={selectedProvider} disabled>Previous coordinator unavailable</option>
                : !providerId && <option value="">{localModels?.length ? 'Choose a local model' : 'Choose a provider'}</option>}
              {options.map(provider => <option key={provider.id} value={provider.id} disabled={provider.available === false}>
                {provider.name + ' · ' + provider.model}
              </option>)}
            </select></>
            : !discoverLocal && <><Sparkles size={14} /> Start with an objective</>}
            {discovering ? <span role="status">Looking for local models…</span> : shouldDiscover && !connectedModel && !localModels?.length &&
              <button type="button" className="quiet" disabled={busy} onClick={() => onConnect(message)}><AudioLines size={15} /> Connect a model</button>}
            {starting && selectedModel && (chatgpt || savedProvider) && <button type="button" className="quiet" disabled={busy} onClick={() => setChoosingModel(true)}>Change model · {selectedModel.model}</button>}
            {starting && <button type="button" className="quiet" disabled={busy} aria-expanded={configure} onClick={() => setConfigure(value => !value)}><Settings2 size={15} /> Team options{browserResearch ? ' · ' + browserResearch.seeds.length + ' sources' : ''}{liveMcpTool ? ' · 1 tool' : ''}</button>}
          </div>
          <div className="room-launch-actions">
            {starting && canReview && !requiresReview && <button type="button" className="quiet" disabled={busy || discovering || choosingRepository || readingDataset || !message.trim()}
              onClick={() => void send(true)}>Review plan</button>}
            <button className="primary" disabled={busy || discovering || choosingRepository || readingDataset || !message.trim()}>{active ? 'Send' : requiresReview ? 'Review plan' : dataset ? 'Start CSV swarm' : selectedRepository ? 'Start coding swarm'
              : browserResearch?.signedIn ? 'Start signed-in research' : browserResearch?.interactive ? 'Start interactive research' : browserResearch ? 'Start research swarm' : 'Start swarm'}{active ? <ArrowUp size={15} /> : <Send size={15} />}</button>
          </div>
        </div>
        {starting && dataset && <div className="room-plan-usage">The coordinator sees column names. Workers receive their assigned rows, and reviewers receive their batch.</div>}
        {draft?.mcpDraftId && <div className="room-plan-usage">The requesting MCP connection can follow the run and read its results after you approve the plan.</div>}
        {starting && draft?.reconnectResearch && research === null && <div className="room-plan-usage">Share the signed-in page again to use it in this swarm.</div>}
        {browserResearch?.signedIn && <div className="room-plan-usage">Use the Browser tab session for {researchUrl(browserResearch.seeds[0]).origin}. Captured page text goes to the swarm’s models.</div>}
        {usesChatgptPlan && <div className="room-plan-usage">Using ChatGPT plan {onPlanUsage && <button className="plain-link" type="button" onClick={onPlanUsage}>Manage usage</button>}</div>}
      </form>}
    </section>
    {!compact && (!starting || configure) && <aside className="room-team" aria-label={starting ? 'Optional team settings' : 'Swarm members'}>
      <div className="team-header">
        <div><Users size={18} /><h2>{starting ? 'Optional team settings' : 'Swarm members'}</h2></div>
        {active && <button className="icon-button" title="Recruit an agent" aria-label="Recruit an agent" onClick={() => setRecruit(true)}><Plus size={19} /></button>}
      </div>
      {(starting && !dataset || run?.mode) && <div className="room-topology">
        {starting || (active && run?.topology !== 'pipeline')
          ? <button className="quiet" onClick={() => setTopologySettings(true)}><Network size={15} /> {starting ? (topology ? swarmTopologies[topology].name : 'How the team works') : swarmTopologies[run?.topology ?? 'mesh'].name}</button>
          : <span><Network size={15} /> {swarmTopologies[run?.topology ?? 'mesh'].name}</span>}
      </div>}
      {starting && onTeamSize && !dataset && <label className="room-team-size">
        Number of workers (automatic by default)<input type="number" min={1} max={teamLimit} placeholder="Automatic" disabled={busy} value={teamSize ?? ''}
          onChange={event => onTeamSize(event.target.value ? event.target.valueAsNumber : undefined)} />
      </label>}
      {starting && workerLanes && !dataset && <div className="room-team-size">
        <span>Saved lane layout · {workerLanes.length} {workerLanes.length === 1 ? 'worker' : 'workers'}</span>
        <button className="plain-link" type="button" disabled={busy} onClick={() => { onClearLanes?.(); setError('') }}>Use new lane layout</button>
      </div>}
      {starting && !selectedRepository && onLiveMcpTool && (mcpTools.length > 0 || liveMcpTool) && <label className="room-team-size">
        Advanced: live app tool
        <select disabled={busy} value={liveMcpTool ?? ''} onChange={event => onLiveMcpTool(event.target.value || undefined)}>
          <option value="">None</option>
          {liveMcpTool && !activeMcpTool && <option value={liveMcpTool}>Disconnected tool</option>}
          {mcpTools.map(tool => <option key={tool.id} value={tool.id}>{tool.title} · {tool.server}</option>)}
        </select>
        {liveMcpTool && <small>Each request requires your approval.</small>}
      </label>}
      {starting && onResearch && !selectedRepository && !dataset && <div className="room-topology">
        <button className="quiet" disabled={busy} onClick={() => setResearchSettings(true)}><Globe2 size={15} /> Research sites{browserResearch ? ' (' + browserResearch.seeds.length + ')' : ''}</button>
      </div>}
      {starting && !selectedRepository && (configuredPool || workers.some(worker => worker.id !== reservedWorker)) && <div className="room-topology"><button type="button" className="quiet" disabled={busy} onClick={() => setPoolSettings(true)}><Network size={15} /> {configuredPool ? `${configuredPool.workers.length} paired ${configuredPool.workers.length === 1 ? 'worker' : 'workers'}` : 'Execution pool'}</button></div>}
      {starting && !selectedRepository && onAssignmentModels && (assignmentModels || providers.length > 0 || workers.length > 0) && <div className="room-topology">
        <button type="button" className="quiet" disabled={busy} onClick={() => setModelSettings(true)}><Settings2 size={15} /> Assignment models</button>
      </div>}
      {!starting && <>
        <button className={'team-member ' + (member === 'coordinator' ? 'active' : '')} onClick={() => choose('coordinator')} aria-pressed={member === 'coordinator'}>
          <span className="room-avatar coordinator-avatar"><Bot size={19} strokeWidth={1.75} /></span>
          <span><strong>Coordinator</strong><small>Team lead</small></span><ChevronRight size={15} />
        </button>
        <div className="team-subhead"><span>Agents</span><span>{running ? running + ' working' : waiting ? waiting + ' standing by' : run?.definition.tasks.length}</span></div>
        {run?.definition.tasks.map((task, index) => <button className={'team-member ' + (member === task.id ? 'active' : '')} onClick={() => choose(task.id)} key={task.id} aria-pressed={member === task.id}>
          <span className={'room-avatar ' + colors[index % colors.length]}><AgentGlyph task={task} /></span>
          <span><strong>{name(task.id)}</strong><small>{run.tasks[task.id].executor ? `${run.tasks[task.id].executor?.name} · ${run.tasks[task.id].executor?.model}` : run.tasks[task.id].provider?.model ?? task.title}</small></span>
          <span title={run.tasks[task.id].status} aria-label={run.tasks[task.id].status} className={'team-state ' + run.tasks[task.id].status}>{run.tasks[task.id].status === 'complete' ? <Check size={14} /> : run.tasks[task.id].status === 'blocked' ? <CirclePause size={15} /> : <i />}</span>
        </button>)}
        {activeState && <div className="team-context"><LocateFixed size={14} /><span>{name(member)}</span><Status status={activeState.status} />
          {!replay && !run?.sample && run?.mode === 'swarm' && ['running', 'paused', 'complete'].includes(run.status) && activeTask && activeState.status !== 'retired' && <button className="quiet" title="Edit this agent’s instructions and model" aria-label="Agent settings" onClick={() => setAgentSettings(true)}><Settings2 size={16} /> Edit agent</button>}
        </div>}
        <button className="team-board" onClick={onBoard}>Shared message board <ArrowRight size={16} /></button>
      </>}
    </aside>}
    {recruit && run && <Recruit run={run} providers={providers} workers={runWorkers} command={command} close={() => setRecruit(false)} />}
    {agentSettings && run && activeTask && <AgentSettings run={run} task={activeTask} providers={providers} workers={runWorkers} command={command} close={() => setAgentSettings(false)} />}
    {poolSettings && <ExecutionSettings workers={workers.filter(worker => worker.id !== reservedWorker)} execution={configuredPool}
      save={pool => { onExecution?.(pool); setPoolSettings(false) }} close={() => setPoolSettings(false)} />}
    {modelSettings && <AssignmentModelSettings providers={providers} workers={workers} execution={execution} models={assignmentModels}
      save={models => { onAssignmentModels?.(models); setModelSettings(false) }} close={() => setModelSettings(false)} />}
    {researchSettings && <ResearchSettings research={browserResearch} close={() => setResearchSettings(false)} save={config => { onResearch?.(config); setResearchSettings(false) }} />}
    {swarmPlan && <SwarmPlanReview plan={swarmPlan} providers={providers} workers={workers} initialLaneModels={savedLaneModels}
      suggest={(taskId, request, current) => command({ type: 'suggestAssignmentRevision', planId: swarmPlan.id, taskId, request, current })}
      close={() => {
        setSwarmPlan(undefined)
        void command({ type: 'discardSwarmPlan', planId: swarmPlan.id }).catch(() => {})
      }} start={async (edits, laneModels) => {
        const result = await command({ type: 'startReviewedSwarm', planId: swarmPlan.id, edits, laneModels })
        if (!result.runId) throw new Error('The runtime did not start the reviewed swarm.')
        onRun(result.runId)
      }} />}
    {topologySettings && <TopologySettings starting={starting} topology={starting ? topology : run?.topology ?? 'mesh'} close={() => setTopologySettings(false)} save={async value => {
      if (starting) onTopology?.(value)
      else if (run && value) await command({ type: 'swarmRouting', runId: run.id, routing: swarmRoutingSchema.parse(value) })
      setTopologySettings(false)
    }} />}
  </div>
}

function MessageText({ text, open, error }: { text: string; open?: (url: string) => Promise<void>; error: (message: string) => void }) {
  if (!open) return text
  return text.split(/(https?:\/\/[^\s<>"'`]+)/gi).map((part, index) => {
    if (index % 2 === 0) return part
    const url = part.replace(/[.,;!?)]+$/, '')
    try { researchUrl(url, true) } catch { return part }
    return <span key={index}><a href={url} onClick={event => {
      event.preventDefault()
      void open(url).catch(cause => error((cause as Error).message))
    }}>{url}</a>{part.slice(url.length)}</span>
  })
}

function TopologySettings({ starting, topology, close, save }: {
  starting: boolean; topology?: SwarmTopology; close: () => void; save: (value?: SwarmTopology) => Promise<void>;
}) {
  const [selected, setSelected] = useState(topology)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const choices: { id?: SwarmTopology; name: string; description: string }[] =
    (Object.keys(swarmTopologies) as SwarmTopology[]).filter(id => starting || id !== 'pipeline').map(id => ({ id, ...swarmTopologies[id] }))
  if (starting) choices.unshift({ name: 'Automatic', description: 'Let the coordinator choose a topology for your goal.' })
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try { await save(selected) }
    catch (cause) { setError((cause as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')) }
    finally { setBusy(false) }
  }
  return <Modal title={starting ? 'Swarm topology' : 'Message routing'} close={close}>
    <form onSubmit={submit}>
      <div className="provider-form">
        <div className="worker-pool-options topology-options">{choices.map(choice => <label key={choice.id ?? 'auto'}>
          <input type="radio" name="topology" checked={selected === choice.id} onChange={() => setSelected(choice.id)} />
          <span><strong>{choice.name}</strong><small>{choice.description}</small></span>
        </label>)}</div>
        {error && <p className="callout warning" role="alert">{error}</p>}
      </div>
      <footer className="modal-footer"><button type="button" className="quiet" onClick={close}>Cancel</button><button className="primary" disabled={busy}>Apply</button></footer>
    </form>
  </Modal>
}

function WorkerOptions({ workers, defaultLabel = 'Any worker in the pool' }: { workers: WorkerStatus[]; defaultLabel?: string }) {
  return <><option value="">{defaultLabel}</option>{workers.map(worker => <option key={worker.id} value={worker.id} disabled={!worker.online}>{worker.name} · {worker.model}</option>)}</>
}


function initials(name: string) {
  return name.trim().split(/\s+/).slice(0, 2).map(word => word[0]?.toUpperCase()).join('')
}

function AgentGlyph({ task }: { task: TaskDefinition }) {
  return task.role === 'verifier' ? <ShieldCheck size={18} /> : <span>{initials(task.agent ?? task.title)}</span>
}

function Recruit({ run, providers, workers, command, close }: {
  run: Run; providers: Provider[]; workers: WorkerStatus[]; command: (value: Command) => Promise<Result>; close: () => void
}) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const modelDefault = run.laneModels?.length ? 'Use the lane or swarm default' : undefined
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    try {
      await command({ type: 'recruit', runId: run.id, name: String(form.get('name')), brief: String(form.get('brief')), lane: String(form.get('lane') ?? '').trim() || undefined,
        codingIntent: run.repository ? codingIntentSchema.parse(form.get('intent')) : undefined,
        providerId: String(form.get('provider') ?? '') || undefined, workerId: String(form.get('worker') ?? '') || undefined })
      close()
    } catch (cause) {
      setError((cause as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    } finally { setBusy(false) }
  }
  return <Modal title="Recruit an agent" close={close}>
    <form onSubmit={submit}>
      <div className="provider-form">
        <label>Agent name<input required maxLength={80} name="name" placeholder="For example, Reviewer" /></label>
        <label>Brief<textarea required maxLength={8000} name="brief" rows={4} placeholder="What should this agent contribute?" /></label>
        {run.repository && <label>Assignment<select name="intent"><option value="edit">Produce a patch</option><option value="inspect">Inspect the checkout</option></select></label>}
        {(run.topology === 'lanes' || modelDefault) && <label>Lane<input name="lane" maxLength={80} placeholder="Workers" list="swarm-lanes" /><datalist id="swarm-lanes">{[...new Set(run.definition.tasks.flatMap(task => task.lane && task.role === 'worker' && !task.purpose ? [task.lane] : []))].map(lane => <option key={lane} value={lane} />)}</datalist></label>}
        {run.repository ? <p>{codingRuntimeNames[run.repository.runtime ?? 'codex']}{run.repository.model ? ' · ' + run.repository.model : ''}</p> : run.execution ? <label>Worker<select name="worker"><WorkerOptions workers={workers} defaultLabel={modelDefault} /></select></label> : <label>Model<select name="provider"><option value="">{modelDefault ?? 'Use swarm model'}</option>{providers.map(provider => <option value={provider.id} key={provider.id}>{provider.name} · {provider.model}</option>)}</select></label>}
        {error && <p className="callout warning" role="alert">{error}</p>}
      </div>
      <footer className="modal-footer"><button type="button" className="quiet" onClick={close}>Cancel</button><button className="primary" disabled={busy}><Plus size={15} /> Recruit</button></footer>
    </form>
  </Modal>
}
