import { WorkflowAuditReader } from './WorkflowAuditReader.js'
import type { AuditRequest } from './WorkflowAuditReader.js'
import type { AssistantPreferences } from '../shared/assistant.js'
import { Organizations } from './Organizations.js'
import type { OrganizationRequest } from './Organizations.js'
import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ArrowDownToLine, ArrowRight, BookOpen, ChevronRight, CircleHelp, CirclePause, Clock3, CloudOff,
  DraftingCompass, FileText, GitBranch, Globe2, Layers3, LayoutTemplate, Network, PanelRight, Pencil, Play, Plus,
  MessageSquare, Plug, Puzzle, Radio, Search, ShieldCheck, SlidersHorizontal, Square, Workflow as WorkflowIcon, X,
} from 'lucide-react'
import type { Command, Definition, DesktopBridge, Result, Run, Snapshot, SwarmSource } from '../shared/protocol.js'
import { sourceCountLimit, sourcesTextLimit } from '../shared/protocol.js'
import type { SelectedRepository } from "@omnicog/core/shared/coding"
import type { RemoteExecution } from "@omnicog/core/shared/workers"
import type { SwarmTopology } from "@omnicog/core/shared/topology"
import type { ResearchConfig } from "@omnicog/core/shared/research"
import type { AssignmentModels, LaneModel } from "@omnicog/core/shared/assignment-models"
import { assignmentWorkers, canChangeReviewModel } from "@omnicog/core/shared/assignment-models"
import { teamSettingsFromRun } from "@omnicog/core/shared/swarm-setup"
import type { SwarmTeamSettings } from "@omnicog/core/shared/swarm-setup"
import { sample, starterTemplates } from '../shared/templates.js'
import { discoveredProviders } from '../shared/local-models.js'
import { Artifacts, Blocked, Graph, Status, Timeline } from './Swarm.js'
import { download, Editor, Inspector, Modal } from './Editor.js'
import { Connections } from './Connections.js'
import { BrowserPane } from './BrowserPane.js'
import { ResearchSources } from './Research.js'
import { ToolEvidence } from './ToolEvidence.js'
import { Repositories } from './Repositories.js'
import { SwarmRoom } from './SwarmRoom.js'
import type { CsvAttachment } from './SwarmRoom.js'
import { Assistant } from './Assistant.js'
import { AssistantDock } from './AssistantDock.js'
import { WorldWiki } from './WorldWiki.js'
import type { PanelTab } from './AssistantDock.js'
import type { WorldFocus } from './WorldEntity.js'
import type { WorldWorkResult } from '../shared/world-work.js'
import { Observe } from './Observe.js'
import { Institution } from './Institution.js'
import { Institutions } from './Institutions.js'
import { LiveSources, useLiveSources } from './LiveSources.js'
import { Workspaces } from './Workspaces.js'
import { McpAppsPage, McpAppsProvider, McpEvidenceContext, McpAttachmentTargetContext } from './McpApps.js'
import type { McpConnector } from './McpApps.js'
import { CodeChanges } from './CodeChanges.js'
import { AssignmentModelSettings } from './AssignmentModelSettings.js'
import { SwarmSetupDialog, SwarmSetups } from './SwarmSetups.js'
import type { SetupAction } from './SwarmSetups.js'
import { observeRun } from "@omnicog/core/shared/observation"
import { InstitutionControl } from '../shared/institution-client.js'
import type { WorkbenchLocation } from '../shared/workbench-session.js'
import type { WorldRunLink } from '../shared/world.js'
import '@fontsource-variable/plus-jakarta-sans'
import '@fontsource-variable/jetbrains-mono'
import './styles.css'
import './workbench.css'

declare global { interface Window { omnicog?: DesktopBridge } }

const initial: Snapshot = { runs: [sample], providers: [], templates: starterTemplates, workspaces: [], workers: [] }
const browserInstitution = document.querySelector('meta[name="omnicog-institution-service"][content="same-origin"]')
  ? new InstitutionControl(location.origin) : undefined
const sendBrowserInstitution: DesktopBridge['institutionControl'] | undefined = browserInstitution
  ? command => browserInstitution.command(command) : undefined
const mainNav = [
  { id: 'assistant', title: 'Assistant', icon: MessageSquare },
  { id: 'swarms', title: 'Run', icon: Network },
  { id: 'live', title: 'Live connection', icon: Radio },
  { id: 'organizations', title: 'Worlds', icon: ShieldCheck },
  { id: 'institutions', title: 'Institutional service', icon: ShieldCheck },
  { id: 'templates', title: 'Templates', icon: Layers3 },
  { id: 'repositories', title: 'Repositories', icon: GitBranch },
  { id: 'apps', title: 'Connected apps', icon: Puzzle },
  { id: 'connections', title: 'Connections', icon: Plug },
] as const
const navigation = mainNav.filter(item => item.id !== 'swarms' && item.id !== 'live')
const tabs = [
  { id: 'observe', label: 'Observe', icon: Radio },
  { id: 'institution', label: 'Institution', icon: ShieldCheck },
  { id: 'workspaces', label: 'Custom views', icon: LayoutTemplate },
  { id: 'room', label: 'Full conversation', icon: MessageSquare },
  { id: 'graph', label: 'Network', icon: Network },
  { id: 'timeline', label: 'Timeline', icon: Clock3 },
  { id: 'artifacts', label: 'Artifacts', icon: FileText },
  { id: 'sources', label: 'Evidence', icon: BookOpen },
  { id: 'changes', label: 'Code changes', icon: GitBranch },
] as const
type Page = typeof mainNav[number]['id']
type Tab = typeof tabs[number]['id']
type DockView = PanelTab & (
  | { kind: 'world' | 'world-activity' }
  | { kind: 'wiki'; worldId: string; nodeId?: string; entry: string }
  | { kind: 'run'; runId: string }
  | { kind: 'source'; source: SwarmSource }
  | { kind: 'file'; file: NonNullable<WorldWorkResult['file']> }
)
type DockState = { tabs: DockView[]; selected?: string; open: boolean }
const worldView: DockView = { kind: 'world', id: 'world', title: 'World' }
const worldActivityView: DockView = { kind: 'world-activity', id: 'world-activity', title: 'World activity' }
type Edit = { definition?: Definition; run?: Run }
type WorkbenchStartup = { assistantPreferences?: AssistantPreferences; snapshot: Snapshot; location?: WorkbenchLocation }
const quickShortcut = /Mac/.test(navigator.userAgent) ? '⌘ K' : 'Ctrl K'

function App({ startup }: { startup: WorkbenchStartup }) {
  const desktop = window.omnicog
  const restored = startup.location
  const [data, setData] = useState(startup.snapshot)
  const restoreWorld = startup.assistantPreferences?.startOnAssistant === false && restored?.page === 'organizations'
  const [page, setPage] = useState<Page>(startup.assistantPreferences?.startOnAssistant === false && !restoreWorld ? restored?.page ?? 'assistant' : 'assistant')
  const [tab, setTab] = useState<Tab>(restored?.tab ?? 'observe')
  const [selected, setSelected] = useState(restored?.selected ?? sample.id)
  const [edit, setEdit] = useState<Edit | null>(null)
  const [inspected, setInspected] = useState<string | null>(null)
  const [palette, setPalette] = useState(false)
  const [search, setSearch] = useState('')
  const [paletteIndex, setPaletteIndex] = useState(0)
  const [auditRequest, setAuditRequest] = useState<AuditRequest>()
  const [popup, setPopup] = useState<'views' | 'tools' | null>(null)
  const [browserOpen, setBrowserOpen] = useState(restored?.browser ?? false)
  const [conversationOpen, setConversationOpen] = useState(restored?.conversation ?? false)
  const [boardOpen, setBoardOpen] = useState(restored?.board ?? false)
  const [workspaceOpened, setWorkspaceOpened] = useState(restored?.tab === 'workspaces')
  const [watchAgent, setWatchAgent] = useState(restored?.agent)
  const [lane, setLane] = useState(restored?.lane ?? '')
  const [boardChannel, setBoardChannel] = useState(restored?.channel)
  const [boardThread, setBoardThread] = useState(restored?.thread)
  const [layoutId, setLayoutId] = useState(restored?.layout)
  const [starting, setStarting] = useState(false)
  const [draft, setDraft] = useState('')
  const [draftNumber, setDraftNumber] = useState(0)
  const [mcpDraftId, setMcpDraftId] = useState<string>()
  const [draftProviderId, setDraftProviderId] = useState('')
  const [reconnectResearch, setReconnectResearch] = useState(false)
  const [preparingFollowUp, setPreparingFollowUp] = useState(false)
  const [repository, setRepository] = useState<SelectedRepository>()
  const [dataset, setDataset] = useState<CsvAttachment>()
  const [sources, setSources] = useState<SwarmSource[]>([])
  const [execution, setExecution] = useState<RemoteExecution>()
  const [assignmentModels, setAssignmentModels] = useState<AssignmentModels>()
  const [reviewSettings, setReviewSettings] = useState<{ runId: string; revision: number }>()
  const [teamSize, setTeamSize] = useState<number>()
  const [topology, setTopology] = useState<SwarmTopology>()
  const [workerLanes, setWorkerLanes] = useState<(string | null)[]>()
  const [laneModels, setLaneModels] = useState<LaneModel[]>()
  const [setupAction, setSetupAction] = useState<SetupAction>()
  const [setupSaved, setSetupSaved] = useState(false)
  const [selectingRepository, setSelectingRepository] = useState(false)
  const [assistantRepositoryTarget, setAssistantRepositoryTarget] = useState(false)
  const [assistantRepository, setAssistantRepository] = useState<SelectedRepository>()
  const [assistantFiles, setAssistantFiles] = useState(false)
  const [assistantSources, setAssistantSources] = useState<SwarmSource[]>([])
  const [worldRunLinks, setWorldRunLinks] = useState<WorldRunLink[]>([])
  const [organizationRequest, setOrganizationRequest] = useState<OrganizationRequest>()
  const [assistantRun, setAssistantRun] = useState<string>()
  const [dock, setDock] = useState<DockState>(() => restoreWorld
    ? { tabs: [worldView], selected: worldView.id, open: true } : { tabs: [], open: false })
  const [assistantWorlds, setAssistantWorlds] = useState<{ id: string; name: string; revision: number; nodes: number }[]>([])
  const [selectedPanelWorld, setSelectedPanelWorld] = useState<string>()
  const [worldAttachment, setWorldAttachment] = useState<WorldFocus>()
  const activeDockView = dock.tabs.find(item => item.id === dock.selected)
  const openPanelWorld = dock.open && dock.tabs.some(tab => tab.kind === 'world' || tab.kind === 'world-activity') ? selectedPanelWorld : undefined
  const worldVisible = dock.open && (activeDockView?.kind === 'world' || activeDockView?.kind === 'world-activity')
  const [mcpConnector, setMcpConnector] = useState<McpConnector>()
  const [research, setResearch] = useState<ResearchConfig | null>()
  const [liveMcpTool, setLiveMcpTool] = useState<string>()
  const [researchTab, setResearchTab] = useState<string>()
  const [help, setHelp] = useState(false)
  const [confirmStop, setConfirmStop] = useState(false)
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)
  const [controlling, setControlling] = useState(false)
  const followUpSequence = useRef(0)
  const snapshots = useRef(0)
  const browserTrigger = useRef<HTMLElement | null>(null)
  const run = data.runs.find(candidate => candidate.id === selected) ?? data.runs.at(-1) ?? sample
  const observation = useMemo(() => {
    const observed = observeRun(run, new Map(data.providers.map(provider => [provider.id, provider.model])))
    return boardChannel && observed.channels.some(channel => channel.id === boardChannel)
      ? { ...observed, currentChannel: boardChannel } : observed
  }, [boardChannel, run, data.providers])
  const displayed = observation
  const thread = useMemo(() => boardThread ? {
    id: boardThread,
    messages: displayed.messages.filter(post => post.id === boardThread || post.thread === boardThread),
  } : undefined, [boardThread, displayed.messages])
  const inRun = page === 'swarms' && !starting
  const inObservatory = inRun && tab === 'observe'
  const live = useLiveSources(desktop, page === 'live', restored?.live)
  const attached = page === 'live' ? live.observed : undefined
  const immersive = inObservatory || Boolean(attached && !live.custom)
  const observing = attached ?? (inRun ? observation : undefined)
  const delayed = Boolean(attached && !live.result.ended && (live.result.error || live.pollError))
  const currentLive = observing?.live && !delayed
  const runLabel = delayed ? 'Delayed' : currentLive ? 'Live'
    : attached ? (live.result.ended ? 'Ended' : 'Connected') : run.sample ? 'Example' : run.status === 'complete' ? 'Completed' : run.status
  const agentCount = attached ? live.displayed?.agents.length ?? 0
    : displayed.agents.filter(agent => agent.kind === 'worker' || agent.kind === 'verifier').length
  const attachedSources = run.definition.sources
  const hasEvidence = Boolean(observation.research || observation.mcpReceipts?.length || attachedSources?.length)
  const visibleTabs = tabs.filter(item =>
    (item.id !== 'institution' || observation.institution) && (item.id !== 'changes' || run.repository) &&
    (item.id !== 'sources' || hasEvidence) && (item.id !== 'graph' || !run.mode))
  const openPlanUsage = desktop ? () => { void desktop.chatgpt({ type: 'usage' }).catch(cause => setError((cause as Error).message)) } : undefined

  useEffect(() => {
    if (!desktop?.workbench || starting) return
    void desktop.workbench({ type: 'location', location: {
      page: page === 'assistant' && worldVisible ? 'organizations' : page, selected, tab, cursor: null, agent: watchAgent, lane, channel: boardChannel, thread: boardThread,
      layout: layoutId, board: boardOpen, conversation: conversationOpen, browser: browserOpen, live: live.location,
    } }).catch(() => undefined)
  }, [desktop, starting, page, worldVisible, selected, tab, watchAgent, lane, boardChannel, boardThread,
    layoutId, boardOpen, conversationOpen, browserOpen, live.location])

  const refresh = useCallback(async () => {
    if (!desktop) return
    const sequence = ++snapshots.current
    const next = await desktop.snapshot()
    if (sequence !== snapshots.current) return
    setData(next)
    setReady(true)
  }, [desktop])

  const discoverLocal = useCallback(async () => {
    const result = await desktop?.command({ type: 'discover' })
    return discoveredProviders(result?.discovered ?? [])
  }, [desktop])

  useEffect(() => {
    if (!desktop) return
    let finished = false
    async function poll() {
      try { await refresh() }
      catch { if (!finished) setReady(false) }
    }
    void poll()
    const unwatch = desktop.watchState(() => { void poll() })
    const timer = setInterval(() => { void poll() }, 6500)
    return () => { finished = true; unwatch(); clearInterval(timer) }
  }, [desktop, refresh])

  useEffect(() => {
    if (!desktop?.world) return
    let active = true
    void desktop.world({ type: 'list' }).then(result => {
      if (active) setWorldRunLinks(result.runLinks ?? [])
    }).catch(() => undefined)
    return () => { active = false }
  }, [desktop, data.runs.length, worldVisible])

  const command = async (input: Command): Promise<Result> => {
    if (desktop) {
      const result = await desktop.command(input, input.type === 'launchSwarm' && input.research?.signedIn ? researchTab : undefined)
      if (result.runId && result.worldId) {
        const link = { runId: result.runId, worldId: result.worldId, projectId: result.projectId }
        setWorldRunLinks(current => [...current.filter(item => item.runId !== link.runId), link])
      }
      await refresh()
      return result
    }
    if (input.type === 'saveTemplate') {
      setData(current => ({ ...current, templates: [...current.templates.filter(template => template.name !== input.definition.name), input.definition] }))
      return { message: 'Template saved in this preview.' }
    }
    if (input.type === 'saveWorkspace') {
      const id = input.id ?? globalThis.crypto.randomUUID()
      setData(current => ({ ...current, workspaces: [{ id, workspace: input.workspace }, ...current.workspaces.filter(item => item.id !== id)] }))
      return { workspaceId: id }
    }
    if (input.type === 'removeWorkspace') {
      setData(current => ({ ...current, workspaces: current.workspaces.filter(item => item.id !== input.id) }))
      return {}
    }
    throw new Error('Open the desktop app to run this operation.')
  }

  async function connect(provider: Parameters<DesktopBridge['connect']>[0], key: string) {
    if (!desktop) throw new Error('Open the desktop app to connect a provider.')
    const result = await desktop.connect(provider, key)
    await refresh()
    return result
  }

  async function savedProvider(input: Parameters<DesktopBridge['savedProvider']>[0]) {
    if (!desktop) throw new Error('Open the desktop app to manage a provider.')
    const result = await desktop.savedProvider(input)
    if (input.type !== 'models') await refresh()
    return result
  }

  function selectRun(id: string) {
    followUpSequence.current++
    setPreparingFollowUp(false)
    setReviewSettings(undefined)
    if (inRun && selected === id) { setPopup(null); return }
    setPage('swarms')
    setSelected(id)
    setTab('observe')
    setPopup(null)
    setStarting(false)
    setDraft('')
    setRepository(undefined)
    setDataset(undefined)
    setSources([])
    setExecution(undefined)
    setAssignmentModels(undefined)
    setTeamSize(undefined)
    setTopology(undefined)
    clearStoredLanes()
    setSetupSaved(false)
    setResearch(undefined)
    setLiveMcpTool(undefined)
    setResearchTab(undefined)
    setWatchAgent(undefined)
    setLane('')
    setBoardChannel(undefined)
    setBoardThread(undefined)
    setLayoutId(undefined)
    setBoardOpen(false)
    setConversationOpen(false)
    setWorkspaceOpened(false)
    setInspected(null)
    setError('')
  }

  const selectBoardChannel = useCallback((id: string) => {
    setBoardChannel(id)
    setBoardThread(undefined)
  }, [])

  const selectMember = (id: string) => setInspected(id === 'all' ? 'coordinator' : id)
  function navigate(target: Page) {
    if (target === 'organizations') { openWorld(); return }
    followUpSequence.current++
    setPreparingFollowUp(false)
    setPage(target)
    setPopup(null)
    setSetupSaved(false)
    setMcpConnector(undefined)
    setError('')
  }

  function clearStoredLanes() {
    setWorkerLanes(undefined)
    setLaneModels(undefined)
  }

  function newSwarm(prompt = '', options: Partial<SwarmTeamSettings> & { repository?: SelectedRepository; dataset?: CsvAttachment; sources?: SwarmSource[]; research?: ResearchConfig | null; researchTab?: string; reconnectResearch?: boolean; liveMcpTool?: string; mcpDraftId?: string } = {}) {
    followUpSequence.current++
    setPreparingFollowUp(false)
    setPage('swarms')
    setPopup(null)
    setStarting(true)
    setDraft(prompt)
    setMcpDraftId(options.mcpDraftId)
    setDraftNumber(number => number + 1)
    setDraftProviderId(options.providerId ?? '')
    setReconnectResearch(Boolean(options.reconnectResearch))
    setRepository(options.repository)
    setDataset(options.dataset)
    setSources(options.sources ?? [])
    setExecution(options.execution)
    setAssignmentModels(options.assignmentModels)
    setTeamSize(options.teamSize)
    setTopology(options.topology)
    setWorkerLanes(options.workerLanes)
    setLaneModels(options.laneModels)
    setSetupSaved(false)
    setResearch(options.research)
    setLiveMcpTool(options.liveMcpTool)
    setResearchTab(options.researchTab)
    setTab('room')
    setError('')
  }

  function attachEvidence(source: SwarmSource, defaultObjective = '') {
    if (assistantFiles) {
      if (assistantSources.length >= sourceCountLimit || assistantSources.reduce((size, item) => size + item.text.length, source.text.length) > sourcesTextLimit) return 'Remove an assistant attachment before adding another file.'
      setAssistantSources(current => [...current, source]); setAssistantFiles(false); navigate('assistant'); return
    }
    if (!starting) { newSwarm(defaultObjective, { sources: [source] }); return }
    const alreadyAttached = sources.some(item => item.name === source.name && item.text === source.text &&
      item.provenance?.capturedAt === source.provenance?.capturedAt)
    if (!alreadyAttached) {
      if (sources.length >= sourceCountLimit) return 'Remove a source from the swarm draft to attach another.'
      if (sources.reduce((size, item) => size + item.text.length, source.text.length) > sourcesTextLimit) {
        return 'These sources exceed the swarm attachment limit. Remove a source and try again.'
      }
      setSources(current => [...current, source])
    }
    if (defaultObjective) setDraft(current => current.trim() ? current : defaultObjective)
    navigate('swarms')
    setTab('room')
  }

  function connectForSwarm(prompt: string) {
    if (starting) setDraft(prompt)
    else newSwarm(prompt)
    navigate('connections')
  }

  async function followUpSwarm(original: Run) {
    const sequence = ++followUpSequence.current
    setPopup(null)
    setError('')
    if (original.repository) setPreparingFollowUp(true)
    try {
      const repository = original.repository ? (await command({ type: 'inspectSwarmRepository', runId: original.id })).repository : undefined
      if (sequence !== followUpSequence.current) return
      if (original.repository && !repository) throw new Error('The run’s coding repository is unavailable.')
      newSwarm(original.definition.objective, {
        ...teamSettingsFromRun(original), sources: original.definition.sources, repository,
        dataset: original.dataset && { sourceRunId: original.id, name: original.dataset.name, rows: original.dataset.rows.length },
        research: original.research && (original.research.signedIn ? null : { seeds: original.research.seeds, interactive: original.research.interactive }),
        reconnectResearch: original.research?.signedIn,
        liveMcpTool: original.mcpTool?.id,
      })
    } catch (cause) {
      if (sequence === followUpSequence.current) {
        setPreparingFollowUp(false)
        setError((cause as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
      }
    }
  }

  async function openSource(url: string) {
    if (!desktop) throw new Error('Open the desktop app to view this page.')
    await desktop.browser({ type: 'open', url })
    showBrowser()
  }

  function showBrowser() {
    if (!browserOpen) browserTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setPopup(null)
    setBrowserOpen(true)
  }

  function hideBrowser() {
    setPopup(null)
    setBrowserOpen(false)
    const trigger = browserTrigger.current
    browserTrigger.current = null
    requestAnimationFrame(() => {
      if (trigger?.isConnected) trigger.focus()
      else document.querySelector<HTMLElement>('.workbench-actions [aria-label="Tools"]')?.focus()
    })
  }

  function attachPage(url: string, id?: string) {
    const previous = page === 'swarms' && starting && research && Boolean(research.signedIn) === Boolean(id) ? research : undefined
    const sameSession = id ? researchTab === id && previous?.seeds.every(seed => new URL(seed).origin === new URL(url).origin) : true
    const next: ResearchConfig = {
      seeds: [...new Set([url, ...(sameSession ? previous?.seeds ?? [] : [])])].slice(0, 8),
      interactive: id ? true : previous?.interactive, signedIn: id ? true : undefined,
      submitForms: sameSession ? previous?.submitForms : undefined,
    }
    if (page === 'swarms' && starting) {
      setDataset(undefined)
      setResearch(next)
      setResearchTab(id)
    } else newSwarm('', { research: next, researchTab: id })
    setBrowserOpen(false)
  }

  function selectView(view: Tab) {
    if (view === 'workspaces') setWorkspaceOpened(true)
    setTab(view)
    setPopup(null)
  }

  function showBoard() {
    selectView('observe')
    setBoardOpen(value => !inObservatory || !value)
  }

  const connectWorker: DesktopBridge['connectWorker'] | undefined = desktop && ready ? async (config, token) => {
    const result = await desktop.connectWorker(config, token)
    await refresh()
    return result
  } : undefined

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setSearch('')
        setPaletteIndex(0)
        setPalette(current => !current)
      }
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'b' && desktop) {
        event.preventDefault()
        if (browserOpen) hideBrowser()
        else showBrowser()
      }
      if (event.key === 'Escape' && !document.querySelector('dialog[open]')) {
        if (popup) setPopup(null)
        else if (browserOpen) hideBrowser()
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [desktop, browserOpen, popup])

  async function control(action: 'pause' | 'resume' | 'cancel') {
    setControlling(true)
    setError('')
    try {
      await command({ type: 'control', runId: run.id, action })
      setConfirmStop(false)
    } catch (cause) { setError((cause as Error).message) }
    finally { setControlling(false) }
  }

  function openPanel(view: DockView) {
    setDock(current => ({
      tabs: current.tabs.some(tab => tab.id === view.id) ? current.tabs.map(tab => tab.id === view.id ? view : tab) : [...current.tabs, view],
      selected: view.id,
      open: true,
    }))
    if (page !== 'assistant') navigate('assistant')
    else setPopup(null)
  }

  function closePanel() {
    setDock(current => ({ ...current, open: false }))
    document.getElementById('assistant-panel-toggle')?.focus()
  }

  function closePanelTab(id: string) {
    setDock(current => {
      const index = current.tabs.findIndex(tab => tab.id === id)
      const tabs = current.tabs.filter(tab => tab.id !== id)
      const selected = current.selected === id ? tabs[Math.min(index, tabs.length - 1)]?.id : current.selected
      return { tabs, selected, open: tabs.length > 0 }
    })
    if (dock.tabs.length === 1) document.getElementById('assistant-panel-toggle')?.focus()
  }

  function openRunActivity(runId: string, title?: string) {
    openPanel({ kind: 'run', id: 'run:' + runId, runId, title: title ?? data.runs.find(item => item.id === runId)?.definition.name ?? 'Work activity' })
  }

  function openWorldFocus(societyId: string, focusId?: string) {
    setOrganizationRequest({ instruction: '', societyId, focusId, key: crypto.randomUUID() })
    openPanel(worldView)
  }

  function openWorldActivity(id: string) {
    setOrganizationRequest({ instruction: '', societyId: id, key: crypto.randomUUID() })
    openPanel(worldActivityView)
  }

  function openWiki(worldId: string, nodeId?: string) {
    const name = assistantWorlds.find(world => world.id === worldId)?.name
    openPanel({ kind: 'wiki', id: 'wiki:' + worldId, worldId, nodeId, title: name ? name + ' wiki' : 'World wiki', entry: crypto.randomUUID() })
  }

  function openWorld() {
    const linked = inRun && worldRunLinks.find(item => item.runId === run.id)
    if (linked) openWorldFocus(linked.worldId)
    else openPanel(worldView)
  }

  function togglePanel() {
    if (dock.open) closePanel()
    else if (dock.tabs.length) setDock(current => ({ ...current, open: true }))
    else openWorld()
  }

  const unassignedRuns = data.runs.filter(candidate => !candidate.sample && !worldRunLinks.some(link => link.runId === candidate.id))
  const commands = [
    ...(desktop ? [{ title: 'Open browser panel', key: 'browser', icon: Globe2, action: showBrowser }] : []),
    ...navigation.map(item => ({ title: item.title, key: item.id, icon: item.icon, action: () => navigate(item.id) })),
    ...data.runs.filter(item => !item.sample).map(item => ({ title: item.definition.name, key: 'run-' + item.id, icon: Network, action: () => selectRun(item.id) })),
  ].filter(item => item.title.toLowerCase().includes(search.trim().toLowerCase()))

  function executeCommand(index: number) {
    if (!commands[index]) return
    setPalette(false)
    commands[index].action()
  }

  return <McpAttachmentTargetContext.Provider value={assistantFiles ? 'assistant' : 'swarm'}><McpEvidenceContext.Provider value={attachEvidence}><div className={'workbench' + (immersive ? ' is-observatory' : page === 'assistant' ? ' assistant-workbench' : '')}>
    <header className="workbench-header">
      <button className="workbench-brand" aria-label="Omnicog home" onClick={() => { setAssistantRun(undefined); navigate('assistant') }}>
        <WorkflowIcon size={22} strokeWidth={1.65} /><span>Omnicog</span>
      </button>
      <div className="workbench-context">
        <h1 title={inRun ? run.definition.objective : undefined}>{attached?.title ?? (inRun ? observation.title : page === 'swarms' ? 'Plan a team' : mainNav.find(item => item.id === page)?.title)}</h1>
        {observing && <><span className={'run-mode' + (currentLive ? ' live' : '')}><i />{runLabel}</span>
          <span className="workbench-agent-count">{agentCount.toLocaleString()} {agentCount === 1 ? 'agent' : 'agents'}</span></>}
      </div>
      <div className="workbench-actions">
        <button className="workbench-control" aria-label="Worlds" aria-expanded={page === 'assistant' && dock.open && activeDockView?.kind === 'world'} onClick={openWorld}><Network size={16} /><span>Worlds</span></button>
        {page !== 'assistant' && <button className="workbench-control" onClick={() => { setAssistantRun(inRun ? run.id : undefined); navigate('assistant') }}><MessageSquare size={16} /><span>Assistant</span></button>}
        {inRun && <>
          {!inObservatory && <button className="workbench-control" onClick={() => selectView('observe')} title="Open observatory"><Radio size={16} /><span>Observe</span></button>}
          {inObservatory && <button className="workbench-control" aria-label="Conversation" aria-expanded={conversationOpen} onClick={() => setConversationOpen(value => !value)} title="Conversation"><MessageSquare size={16} /><span>Conversation</span></button>}
          <button className="workbench-control" aria-label="Board" aria-expanded={inObservatory && boardOpen} onClick={showBoard} title="Message board"><PanelRight size={16} /><span>Board</span></button>
          <button className="workbench-control" aria-label="Views" aria-expanded={popup === 'views'} onClick={() => setPopup(value => value === 'views' ? null : 'views')} title="Views"><LayoutTemplate size={16} /><span>Views</span></button>
          {run.status === 'running' && <button className="workbench-control workbench-icon" aria-label="Pause" disabled={controlling} onClick={() => void control('pause')} title="Pause run"><CirclePause size={17} /></button>}
          {run.status === 'paused' && <button className="workbench-control workbench-icon" aria-label="Resume" disabled={controlling} onClick={() => void control('resume')} title="Resume run"><Play size={16} /></button>}
          {canChangeReviewModel(run) && <button className="workbench-control" aria-label="Review model"
            title="Change the review model" onClick={() => setReviewSettings({ runId: run.id, revision: run.revision })}><ShieldCheck size={16} /><span>Review model</span></button>}
        </>}
        {attached && <>
          {live.custom && <button className="workbench-control" aria-label="Observe" onClick={live.showObservatory} title="Open observatory"><Radio size={16} /><span>Observe</span></button>}
          <button className="workbench-control" aria-label="Board" aria-expanded={!live.custom && live.board} onClick={live.showBoard} title="Message board"><PanelRight size={16} /><span>Board</span></button>
          <button className="workbench-control" aria-label="Views" aria-expanded={popup === 'views'} onClick={() => setPopup(value => value === 'views' ? null : 'views')} title="Views"><LayoutTemplate size={16} /><span>Views</span></button>
        </>}
        <button className="workbench-control" aria-label="Tools" aria-expanded={popup === 'tools'} onClick={() => setPopup(value => value === 'tools' ? null : 'tools')} title="Tools"><SlidersHorizontal size={16} /><span>Tools</span></button>
      </div>
      {popup && <button className="workbench-scrim" aria-label="Dismiss menu" onClick={() => setPopup(null)} />}
      {popup === 'views' && <nav className="workbench-popover workbench-views" aria-label="Swarm views">
        {attached ? <>
          <button className="workbench-menu-action" aria-current={!live.custom ? 'page' : undefined} onClick={() => { live.showObservatory(); setPopup(null) }}><Radio size={16} /> Observe</button>
          <button className="workbench-menu-action" aria-current={live.custom ? 'page' : undefined} onClick={() => { live.showCustom(); setPopup(null) }}><LayoutTemplate size={16} /> Custom views</button>
        </> : visibleTabs.map(item => <button className="workbench-menu-action" key={item.id} aria-current={tab === item.id ? 'page' : undefined} onClick={() => selectView(item.id)}><item.icon size={16} />{item.label}</button>)}
      </nav>}
      {popup === 'tools' && <nav className="workbench-popover workbench-tools" aria-label="Tools">
        {desktop && <button className="workbench-menu-action" onClick={browserOpen ? hideBrowser : showBrowser}><Globe2 size={16} />{browserOpen ? 'Dismiss browser' : 'Browser'}</button>}
        {navigation.map(item => <button className="workbench-menu-action" key={item.id} aria-current={page === item.id ? 'page' : undefined} onClick={() => navigate(item.id)}><item.icon size={16} />{item.title}</button>)}
        {desktop?.auditReview && <button className="workbench-menu-action" onClick={() => { setPopup(null);setAuditRequest({ key: crypto.randomUUID(), name: 'Choose a workflow audit' }) }}><ShieldCheck size={16} />Review an audit</button>}
        <button className="workbench-menu-action" onClick={() => { setPopup(null); setSearch(''); setPaletteIndex(0); setPalette(true) }}><Search size={16} /> Quick switch <kbd>{quickShortcut}</kbd></button>
        {inRun && <div className="workbench-menu-footer">
          {(run.mode || run.dataset) && ['complete', 'canceled'].includes(run.status) && <button className="workbench-menu-action" disabled={preparingFollowUp} onClick={() => void followUpSwarm(run)}><MessageSquare size={16} /> Follow up</button>}
          {desktop && ready && !run.sample && run.providerId && (run.mode || run.dataset) && <button className="workbench-menu-action" onClick={() => {
            setPopup(null)
            setSetupAction({ type: 'save', runId: run.id, name: run.definition.name })
          }}><Layers3 size={16} /> Save team setup</button>}
          {!run.mode && !run.dataset && <button className="workbench-menu-action" onClick={() => { setPopup(null); setEdit({ definition: run.definition, run: ['running', 'paused'].includes(run.status) ? run : undefined }) }}><Pencil size={16} />{['running', 'paused'].includes(run.status) ? 'Edit workflow' : 'Use as template'}</button>}
          {['running', 'paused'].includes(run.status) && <button className="workbench-menu-action" onClick={() => { setPopup(null); setConfirmStop(true) }}><Square size={14} /> Cancel run</button>}
          <button className="workbench-menu-action" onClick={() => { setPopup(null); download(run.definition.name + '.run.json', JSON.stringify(run, null, 2), 'application/json') }}><ArrowDownToLine size={16} /> Export run</button>
        </div>}
        {page === 'live' && desktop && <div className="workbench-menu-footer">
          {(live.result.sources.length > 1 || (live.result.ended && live.result.sources.length > 0)) && <label className="workbench-source-picker">Legion swarm<select aria-label="Select Legion swarm" value={live.result.ended ? '' : attached?.id ?? ''} disabled={live.working} onChange={event => { void live.submit({ type: 'select', id: event.target.value }); setPopup(null) }}>
            {live.result.ended && <option value="" disabled>Choose a live swarm</option>}
            {live.result.sources.map(source => <option key={source.id} value={source.id}>{source.name}</option>)}
          </select></label>}
          <button className="workbench-menu-action" disabled={live.working} onClick={() => { live.openConnection(); setPopup(null) }}><Plug size={16} />{live.connected ? 'Change connection' : 'Connect live swarm'}</button>
          {live.connected && <button className="workbench-menu-action" disabled={live.working} onClick={() => { void live.submit({ type: 'disconnect' }); setPopup(null) }}><Square size={14} /> Disconnect</button>}
        </div>}
        <button className="workbench-menu-action" onClick={() => { setPopup(null); setHelp(true) }}><CircleHelp size={16} /> Help</button>
      </nav>}
    </header>
    <div className={'workbench-body' + (browserOpen ? ' has-browser' : '')}>
      <main className={'workbench-main' + (immersive ? ' immersive' : page === 'assistant' ? ' assistant-main' : '')}>
      <div className={immersive ? 'observatory-space' : page === 'assistant' ? 'assistant-app-content' : 'content'}>
        {page === 'swarms' && starting && <div className="new-swarm">
          <SwarmRoom key={draftNumber} starting canReview={Boolean(desktop && ready)} draft={{ objective: draft, setObjective: setDraft, providerId: draftProviderId, setProvider: setDraftProviderId, reconnectResearch, mcpDraftId }} providers={data.providers} workers={data.workers} command={command} onRun={selectRun} onConnect={connectForSwarm} onReport={selectMember} onBoard={showBoard} onPlanUsage={openPlanUsage}
            discoverLocal={desktop && ready ? discoverLocal : undefined} connectLocal={desktop && ready ? provider => connect(provider, '') : undefined}
            dataset={dataset} onDataset={desktop && ready ? input => {
              setDataset(input)
              if (input) { setResearch(undefined); setResearchTab(undefined); clearStoredLanes() }
            } : undefined}
            browseRepositories={() => { setSelectingRepository(true); setAssistantRepositoryTarget(false); navigate('repositories') }}
            onGoogleWorkspace={desktop && ready ? () => { setAssistantFiles(false); navigate('apps'); setMcpConnector('google') } : undefined}
            chatgpt={desktop?.chatgpt} savedProvider={savedProvider}
            sources={sources} onRemoveSource={index => setSources(current => current.filter((_, position) => position !== index))}
            assignmentModels={assignmentModels} onAssignmentModels={setAssignmentModels} swarmPlanning={data.swarmPlanning}
            selectedRepository={repository} onRepository={source => {
              setRepository(source)
              if (source) { setExecution(undefined); setLiveMcpTool(undefined); setLaneModels(undefined) }
            }} chooseRepository={desktop?.chooseCodingRepository} execution={execution} onExecution={setExecution} teamSize={teamSize} onTeamSize={setTeamSize} topology={topology} onTopology={setTopology}
            workerLanes={workerLanes} laneModels={laneModels} onClearLanes={clearStoredLanes} research={research} onResearch={desktop && ready ? setResearch : undefined}
            liveMcpTool={liveMcpTool} onLiveMcpTool={desktop && ready ? setLiveMcpTool : undefined} />
        </div>}
        {inRun && <div className={'run-workspace' + (inObservatory ? ' is-immersive' : ' page-stack')}>
          <div className="run-alerts"><Blocked run={run} />{preparingFollowUp && <p className="callout" role="status">Checking the coding repository…</p>}{error && <p className="callout warning" role="alert">{error}</p>}
            {setupSaved && <div className="callout team-setup-actions" role="status">
              Team setup saved.
              <button className="plain-link" onClick={() => navigate('templates')}>Open Team setups</button>
              <button className="icon-button" aria-label="Dismiss setup confirmation" onClick={() => setSetupSaved(false)}><X size={14} /></button>
            </div>}
          </div>
          <div className="observatory-canvas" hidden={!inObservatory}>
            <Observe key={run.id} data={observation} active={inObservatory} run={run} command={command}
              openTranscript={selectMember} openPage={openSource}
              onChannel={selectBoardChannel} onThread={setBoardThread} loadedThread={thread}
              laneFilter={{ lane, select: setLane }}
              observatory={{ cursor: null, seek: () => undefined, agent: watchAgent, select: setWatchAgent, board: boardOpen,
                openBoard: () => setBoardOpen(true), closeBoard: () => setBoardOpen(false) }} />
          </div>
          {tab === 'institution' && <Institution history={observation} displayed={displayed} position={{ cursor: null, seek: () => undefined }} />}
          {workspaceOpened && <div hidden={tab !== 'workspaces'}>
            <Workspaces key={run.id} observation={displayed} selection={{ agent: watchAgent, select: setWatchAgent }}
              initialWorkspaceId={layoutId} onWorkspaceSelection={setLayoutId}
              timeline={{ history: observation, cursor: null, seek: () => undefined, active: tab === 'workspaces' }}
              openPage={openSource} providers={data.providers} saved={data.workspaces}
              loadedThread={thread}
              run={run} command={command} openAgent={selectMember} connect={() => navigate('connections')} />
          </div>}
          {<div className={inObservatory ? 'conversation-drawer' : 'full-conversation'} hidden={tab !== 'room' && !(inObservatory && conversationOpen)}>
            <SwarmRoom key={run.id} run={run} providers={data.providers} workers={data.workers} command={command} onRun={selectRun} onConnect={connectForSwarm} onReport={selectMember}
              onBoard={showBoard} onPlanUsage={openPlanUsage} compact={inObservatory} revealed={tab === 'room' || (inObservatory && conversationOpen)}
              onClose={() => setConversationOpen(false)} onExpand={() => selectView('room')}
              focus={{ agent: watchAgent, select: setWatchAgent }} openPage={openSource} />
          </div>}
          {tab === 'graph' && <Graph run={run} onSelect={selectMember} key={run.id} />}
          {tab === 'timeline' && <Timeline run={run} onSelect={selectMember} />}
          {tab === 'artifacts' && <Artifacts run={run} onSelect={selectMember} />}
          {tab === 'sources' && displayed.research && <ResearchSources key={run.id} research={displayed.research} agents={displayed.agents} open={openSource} />}
          {tab === 'sources' && observation.mcpReceipts?.length ? <ToolEvidence key={run.id} receipts={displayed.mcpReceipts} agents={displayed.agents} /> : null}
          {tab === 'sources' && Boolean(attachedSources?.length) && <section className="panel">
            <div className="panel-title"><span><FileText size={16} /> Attached sources</span></div>
            <div className="inspector">{attachedSources?.map((item, index) => <details key={index}>
              <summary>{item.name}</summary>
              {item.provenance?.kind === 'mcp' && <p className="muted">{item.provenance.server} · {item.provenance.tool} · {new Date(item.provenance.capturedAt).toLocaleString()}</p>}
              {item.provenance?.kind === 'github-issue' && <p className="muted">GitHub issue · Captured {new Date(item.provenance.capturedAt).toLocaleString()}</p>}
              <pre>{item.text}</pre>
            </details>)}</div>
          </section>}
          {tab === 'changes' && run.repository && <CodeChanges key={run.id} run={run} command={command} git={desktop?.git} openRepositories={() => navigate('repositories')} />}
        </div>}
        {page === 'templates' && <div className="page-stack">
          <header className="page-hero"><div><h1>Templates</h1></div><button className="primary" onClick={() => setEdit({})}><Plus size={17} /> New workflow</button></header>
          <SwarmSetups setups={data.swarmSetups ?? []} providers={data.providers} edit={setSetupAction} useSetup={setup => newSwarm('', setup.settings)} />
          <h2 className="section-heading">Workflow templates</h2>
          <div className="card-grid">{data.templates.map(template => <button className="panel template-card" key={template.name} onClick={() => setEdit({ definition: template })}>
            <span className="provider-symbol"><DraftingCompass size={22} /></span><h2>{template.name}</h2><p>{template.objective}</p><span className="template-foot">{template.tasks.length} tasks<ArrowRight size={17} /></span>
          </button>)}</div>
        </div>}
        {page === 'assistant' && <AssistantDock open={dock.open} tabs={dock.tabs} selected={dock.selected}
          onTab={id => setDock(current => ({ ...current, selected: id }))} onCloseTab={closePanelTab} onClose={closePanel}
          conversation={<Assistant buildInstitution={(instruction, societyId, sessionId, followConstruction, startedWork) => {
            setOrganizationRequest({ instruction, societyId, sessionId, followConstruction, startedWork, key: crypto.randomUUID() })
            openPanel(worldView)
          }} desktop={desktop} providers={data.providers} workers={data.workers} runs={data.runs} command={command}
            initialRunId={assistantRun} sources={assistantSources} removeSource={index => setAssistantSources(current => current.filter((_, i) => i !== index))} clearSources={() => setAssistantSources([])}
            repository={assistantRepository} removeRepository={() => setAssistantRepository(undefined)}
            worlds={assistantWorlds} openWorldId={openPanelWorld} attachment={worldAttachment} clearAttachment={() => setWorldAttachment(undefined)}
            onPanel={togglePanel} panelOpen={dock.open} onWorldFocus={openWorldFocus} onWorlds={openWorld} onWorldWiki={openWiki} onWorldActivity={openWorldActivity}
            onSource={(source, id) => openPanel({ kind: 'source', id: 'source:' + id, title: source.name, source })}
            openRun={openRunActivity} />}
          panel={<>
            <div hidden={!worldVisible} className="assistant-world-content">
              <Organizations runs={data.runs} runLinks={worldRunLinks} embedded activityOnly={activeDockView?.kind === 'world-activity'}
                openRun={openRunActivity} onActivity={() => openPanel(worldActivityView)} onWiki={openWiki}
                onWorlds={setAssistantWorlds} onWorldSelection={setSelectedPanelWorld} onUsePlace={focus => { setWorldAttachment(focus); document.getElementById('assistant-message')?.focus() }}
                attachment={worldAttachment}
                onFile={file => openPanel({ kind: 'file', id: 'file:' + file.commit + ':' + file.path, title: file.path.split('/').at(-1) ?? file.path, file })}
                openAssistant={() => document.getElementById('assistant-message')?.focus()}
                reviewAudit={(name, text) => setAuditRequest({ key: crypto.randomUUID(), name, text })}
                desktop={desktop} providers={data.providers} active={worldVisible}
                request={organizationRequest} consumed={() => setOrganizationRequest(undefined)} />
          {(unassignedRuns.length > 0 || !!live.observed || !!data.mcpDrafts?.length) &&
            <details className="world-previous-work">
              <summary>Previous work</summary>
              <div className="world-previous-work-items">
          {data.mcpDrafts?.map(item => <div className="workbench-draft-row" key={item.id}>
            <button className="workbench-menu-action history-run" onClick={() => newSwarm(item.objective, {
              mcpDraftId: item.id, topology: item.topology, teamSize: item.teamSize,
            })}><FileText size={16} /><span><span className="workbench-draft-title">{item.objective.slice(0, 120)}</span><small>{item.origin === 'plugin' ? 'Local plugin draft' : 'MCP draft'}</small></span></button>
            <button className="icon-button" aria-label="Dismiss MCP draft" onClick={() => void command({ type: 'dismissMcpDraft', id: item.id })
              .catch(cause => setError((cause as Error).message))}><X size={15} /></button>
          </div>)}
          {live.observed && <button className="workbench-menu-action history-run" aria-current={attached ? 'page' : undefined} onClick={() => navigate('live')}><Radio size={16} /><span>{live.observed.title}<small>Live connection</small></span></button>}
                {unassignedRuns.map(candidate =>
                  <button className="workbench-menu-action history-run" key={candidate.id} onClick={() => selectRun(candidate.id)}><Network size={16} /><span>{candidate.definition.name}<small>{candidate.status}</small></span></button>)}
              </div>
            </details>}

            </div>
            {dock.tabs.map(view => {
              const hidden = view.id !== dock.selected
              if (view.kind === 'wiki' && desktop?.world) return <div key={view.id} hidden={hidden}>
                <WorldWiki key={view.entry} send={desktop.world} worldId={view.worldId} initialNode={view.nodeId}
                  active={dock.open && !hidden} onMap={openWorldFocus} onRun={openRunActivity}
                  onActivity={openWorldActivity} />
              </div>
              if (view.kind === 'source') return <section key={view.id} hidden={hidden} className="dock-evidence">
                <h2>{view.source.name}</h2>
                {view.source.provenance?.kind === 'repository' && <p className="muted">Committed snapshot · <code>{view.source.provenance.revision.slice(0, 12)}</code></p>}
                <pre>{view.source.text}</pre>
              </section>
              if (view.kind === 'file') return <section key={view.id} hidden={hidden} className="dock-evidence">
                <h2>{view.file.path}</h2><p className="muted">Git revision <code>{view.file.commit}</code></p><pre>{view.file.text}</pre>
              </section>
              if (view.kind === 'run') {
                const activity = data.runs.find(item => item.id === view.runId)
                return <section key={view.id} hidden={hidden} className="dock-run-activity">
                  <h2>{activity?.definition.name ?? view.title}</h2>
                  {activity ? <><p>{activity.definition.objective}</p>
                    <ol>{activity.messages.slice(-12).reverse().map(entry => <li key={entry.id}>{entry.text}</li>)}</ol>
                    <button type="button" className="quiet" onClick={() => selectRun(activity.id)}>Open technical details</button>
                  </> : <p>Work details are unavailable.</p>}
                </section>
              }
              return null
            })}
          </>} />}
        {page === 'connections' && <Connections sshModelEndpoints={desktop?.sshModelEndpoints} command={command} connect={connect} providerModels={desktop?.providerModels} savedProvider={desktop ? savedProvider : undefined} providers={data.providers} workers={data.workers} connectWorker={connectWorker} startSshWorker={ready ? desktop?.sshWorker : undefined} runs={data.runs} workspaces={data.workspaces} agUi={ready ? desktop?.agUi : undefined} mcpShare={ready ? desktop?.mcpShare : undefined} desktop={Boolean(desktop && ready)} sshHosts={desktop?.sshHosts} exportPlugin={desktop?.exportPlugin} openPlugin={desktop?.openPlugin} chatgpt={desktop?.chatgpt} resumeDraft={starting ? () => navigate('swarms') : undefined} onStart={() => newSwarm('')} openRepositories={() => navigate('repositories')}
          openConnector={connector => { navigate('apps'); setMcpConnector(connector) }} />}
        {page === 'repositories' && <Repositories desktop={desktop} selecting={selectingRepository} useRepository={selected => {
          setSelectingRepository(false)
          if (assistantRepositoryTarget) { setAssistantRepository(selected); setAssistantRepositoryTarget(false); navigate('assistant') }
          else if (starting) { setRepository(selected); setDataset(undefined); setExecution(undefined); navigate('swarms') }
          else newSwarm('', { repository: selected })
        }} useIssueInSwarm={source => attachEvidence(source,
          'Use the attached GitHub issue to explain the request, what the selected discussion establishes, and what remains open. Cite the source links and distinguish proposals from decisions.',
        )} reviewInSwarm={source => newSwarm(
          'Review the attached GitHub pull request changes for correctness, regressions, and test coverage. Cite files and changed lines in the supplied patches. State the scope of the review, report supported findings, and identify any questions the patch leaves open.', { sources: [source] },
        )} />}
        {page === 'apps' && <McpAppsPage connector={mcpConnector} />}
        <div hidden={page !== 'institutions'}><Institutions send={desktop ? desktop.institutionControl : sendBrowserInstitution} active={page === 'institutions'} sameOrigin={!desktop && !!sendBrowserInstitution} /></div>
        <LiveSources live={live} visible={page === 'live'} desktop={desktop} providers={data.providers} saved={data.workspaces} command={command} connect={() => navigate('connections')} />
      </div>
      </main>
      {browserOpen && <BrowserPane desktop={desktop} obscured={Boolean(popup || edit || help || palette || inspected || confirmStop)}
        onClose={hideBrowser} onResearch={page === 'swarms' && starting && repository ? undefined : attachPage} attach={page === 'swarms' && starting} />}
    </div>
    {auditRequest && <WorkflowAuditReader key={auditRequest.key} desktop={desktop} initial={auditRequest} consumed={() => setAuditRequest(current => current && current.key === auditRequest?.key ? { ...current, text: undefined } : current)} close={() => setAuditRequest(current => current?.key === auditRequest?.key ? undefined : current)} />}
    {palette && <Modal title="Quick switch" close={() => setPalette(false)}><div className="palette">
      <label className="palette-search"><Search size={17} /><input autoFocus aria-label="Search navigation" value={search} placeholder="Find a view or run" onChange={event => { setSearch(event.target.value); setPaletteIndex(0) }} onKeyDown={event => {
        if (event.key === 'Enter') { event.preventDefault(); executeCommand(paletteIndex) }
        if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && commands.length) {
          event.preventDefault()
          setPaletteIndex(index => (index + commands.length + (event.key === 'ArrowDown' ? 1 : -1)) % commands.length)
        }
      }} /></label>
      <div>{commands.map((item, index) => <button className={'inspector-task' + (paletteIndex === index ? ' command-selected' : '')} key={item.key} onPointerMove={() => setPaletteIndex(index)} onClick={() => executeCommand(index)}><item.icon size={16} />{item.title}<ChevronRight size={14} /></button>)}</div>
      {!commands.length && <p className="muted">No matching views or runs.</p>}
    </div></Modal>}
    {edit && <Editor initial={edit.definition} run={edit.run} providers={data.providers} workers={data.workers} command={command} close={() => setEdit(null)} onStart={id => { selectRun(id); setEdit(null) }} />}
    {inspected && <Inspector providers={data.providers} workers={data.workers} run={run} id={inspected} close={() => setInspected(null)} command={command} />}
    {help && <Modal title="Omnicog workspace" close={() => setHelp(false)}><div className="inspector help">
      <p><BookOpen size={18} /> Open a named agent from the roster to read its messages and send guidance.</p>
      <p><Plug size={18} /> Connect a provider and describe a goal. The coordinator recruits the team.</p>
      <p><CloudOff size={18} /> Run history lives on this machine. Running a model sends the objective and task context to the provider selected for that task.</p>
    </div></Modal>}
    {setupAction && <SwarmSetupDialog action={setupAction} command={command} close={() => setSetupAction(undefined)} saved={() => {
      if (setupAction.type === 'save') setSetupSaved(true)
      setSetupAction(undefined)
    }} />}
    {inRun && reviewSettings?.runId === run.id && <AssignmentModelSettings reviewOnly providers={data.providers} workers={data.workers} models={run.assignmentModels}
      execution={run.execution && { ...run.execution, workers: assignmentWorkers(run, { role: 'worker' }) ?? [] }}
      close={() => setReviewSettings(undefined)} save={async models => {
        await command({ type: 'swarmReviewer', ...reviewSettings, reviewer: models?.reviewer })
        setReviewSettings(undefined)
        setError('')
      }} />}
    {confirmStop && <Modal title="Cancel this run?" close={() => setConfirmStop(false)}><div className="inspector">Completed reports stay in the run history.</div>{error && <p className="callout warning" role="alert">{error}</p>}<footer className="modal-footer"><button className="quiet" onClick={() => setConfirmStop(false)}>Keep run</button><button disabled={controlling} className="primary" onClick={() => void control('cancel')}>Cancel run</button></footer></Modal>}
  </div></McpEvidenceContext.Provider></McpAttachmentTargetContext.Provider>
}

const root = createRoot(document.getElementById('root')!)

async function startWorkbench() {
  const desktop = window.omnicog
  const startup: WorkbenchStartup = { snapshot: initial }
  root.render(<main className="workbench-restoring" role="status">Opening Omnicog…</main>)
  const [workspace, assistant] = await Promise.all([desktop?.workbench?.({ type: 'status' }).catch(() => undefined), desktop?.assistant?.({ type: 'list' }).catch(() => undefined)])
  const session = workspace?.session
  startup.assistantPreferences = assistant?.preferences
  if (desktop && session) {
    const location = session.location
    if (location) {
      root.render(<main className="workbench-restoring" role="status">Restoring workspace…</main>)
      startup.snapshot = await desktop.snapshot().catch(() => initial)
      startup.location = location.page !== 'swarms' || startup.snapshot.runs.some(run => run.id === location.selected && !run.sample)
        ? { ...location, cursor: null }
        : { ...location, page: 'organizations', selected: sample.id, tab: 'observe', cursor: null, lane: '',
          agent: undefined, channel: undefined, thread: undefined, layout: undefined, board: false, conversation: false }
    }
  }
  root.render(<StrictMode><McpAppsProvider desktop={desktop}><App startup={startup} /></McpAppsProvider></StrictMode>)
}

void startWorkbench()
