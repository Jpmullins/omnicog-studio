import { Component, lazy, Suspense, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Braces, Download, LayoutTemplate, Plus, Save, Sparkles, Trash2, Upload } from 'lucide-react'
import type { Observation, ObserverResult } from "@omnicog/core/shared/observation"
import { canPostGuidance } from '../shared/protocol.js'
import type { Command, Provider, Result, Run } from '../shared/protocol.js'
import { exampleWorkspace, workspaceSchema } from "@omnicog/core/shared/workspace"
import type { SavedWorkspace, Workspace } from "@omnicog/core/shared/workspace"
import { download, Modal } from './Editor.js'
import { useMcpApps } from './McpApps.js'
import type { EarlierMessages } from './Observe.js'
import type { WorkspaceTimeline } from './WorkspaceSurface.js'
import type { GuidanceAccess } from './GuidanceComposer.js'

const WorkspaceSurface = lazy(() => import('./WorkspaceSurface.js').then(module => ({ default: module.WorkspaceSurface })))
const message = (error: unknown) => (error as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
const serialize = (workspace: Workspace) => JSON.stringify(workspace, null, 2)

class PreviewBoundary extends Component<{ children: ReactNode }, { error?: string }> {
  state: { error?: string } = {}
  static getDerivedStateFromError(cause: unknown) { return { error: message(cause) } }
  render() {
    return this.state.error ? <p className="callout warning" role="alert">Could not render this workspace. {this.state.error}</p> : this.props.children
  }
}

export function Workspaces({ observation, providers, saved, command, run, connect, openAgent, openPage, onChannel, onThread, loadedThread, earlierMessages, boardError, stale, selection, timeline, offline, initialWorkspaceId, onWorkspaceSelection }: {
  observation: Observation
  providers: Provider[]
  saved: SavedWorkspace[]
  command: (input: Command) => Promise<Result>
  run?: Run
  connect: () => void
  openAgent?: (id: string) => void
  openPage?: (url: string) => Promise<void>
  onChannel?: (id: string) => void
  onThread?: (id?: string) => void
  loadedThread?: ObserverResult['thread']
  earlierMessages?: EarlierMessages
  boardError?: string
  stale?: boolean
  selection?: { agent?: string; select: (id?: string) => void }
  timeline: WorkspaceTimeline
  offline?: boolean
  initialWorkspaceId?: string | null
  onWorkspaceSelection?: (id: string | null) => void
}) {
  const initialWorkspace = initialWorkspaceId === null ? undefined
    : saved.find(entry => entry.id === initialWorkspaceId) ?? saved[0]
  const [id, setId] = useState(initialWorkspace?.id)
  const { servers } = useMcpApps()
  const [view, setView] = useState<Workspace | undefined>(initialWorkspace?.workspace ?? exampleWorkspace)
  const [revision, setRevision] = useState(0)
  const [provider, setProvider] = useState<string>()
  const [prompt, setPrompt] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [source, setSource] = useState<string>()
  const [deleting, setDeleting] = useState(false)
  const [modelChange, setModelChange] = useState<{ agent: string; provider: string }>()
  const file = useRef<HTMLInputElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const sourceProvider = providers.find(item => item.id === provider) ?? providers.find(item => item.id === run?.providerId) ?? providers[0]
  const selectedView = id ? saved.find(item => item.id === id)?.workspace : undefined
  const savedVersion = view && selectedView && serialize(view) === serialize(selectedView)
  const ownSwarm = run?.mode === 'swarm' && !run.sample ? run : undefined
  const swarmActive = ownSwarm?.status === 'running' || ownSwarm?.status === 'paused'
  const active = swarmActive && timeline.cursor === null
  const verifying = active && run?.definition.tasks.some(task => task.role === 'verifier' && run.tasks[task.id].status === 'running')

  useEffect(() => { onWorkspaceSelection?.(id ?? null) }, [id, onWorkspaceSelection])

  function show(workspace?: Workspace, workspaceId?: string) {
    setView(workspace)
    setId(workspaceId)
    setRevision(current => current + 1)
    setError('')
    setNotice('')
  }

  async function generate() {
    if (!sourceProvider || !prompt.trim()) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const apps = servers.flatMap(server => server.apps.map(app => ({ id: app.id, title: app.title }))).slice(0, 60)
      const result = await command({ type: 'generateWorkspace', providerId: sourceProvider.id, prompt, current: view, apps })
      if (!result.workspace) throw new Error('The provider returned no workspace.')
      show(workspaceSchema.parse(result.workspace), id)
      setPrompt('')
      setNotice('Preview updated.')
    } catch (cause) { setError(message(cause)) }
    finally { setBusy(false) }
  }

  async function save() {
    if (!view) return
    setBusy(true)
    setError('')
    try {
      const result = await command({ type: 'saveWorkspace', id, workspace: view })
      if (!result.workspaceId) throw new Error('The workspace could not be saved.')
      setId(result.workspaceId)
      setNotice('Saved to your workspaces.')
    } catch (cause) { setError(message(cause)) }
    finally { setBusy(false) }
  }

  function apply(value: string, workspaceId?: string) {
    if (value.length > 100_000) throw new Error('Workspace files can be at most 100 KB.')
    const result = workspaceSchema.safeParse(JSON.parse(value))
    if (!result.success) throw new Error(result.error.issues.slice(0, 3).map(issue => issue.path.join('.') + ' · ' + issue.message).join('\n'))
    show(result.data, workspaceId)
  }

  async function remove() {
    if (!id) return
    setBusy(true)
    setError('')
    try {
      await command({ type: 'removeWorkspace', id })
      show(exampleWorkspace)
      setDeleting(false)
      setNotice('Workspace removed.')
    } catch (cause) { setError(message(cause)) }
    finally { setBusy(false) }
  }

  async function changeModel() {
    if (!run || !modelChange || !modelChange.provider) return
    setBusy(true)
    setError('')
    try {
      await command({ type: 'agentControl', runId: run.id, taskId: modelChange.agent, action: 'model', providerId: modelChange.provider })
      setModelChange(undefined)
      setNotice('Model assignment updated.')
    } catch (cause) { setError(message(cause)) }
    finally { setBusy(false) }
  }

  const modelAgent = observation.agents.find(agent => agent.id === modelChange?.agent)
  const canChangeModel = (agent: string) => Boolean(active && !run?.repository && !run?.execution && !verifying && providers.length &&
    run?.definition.tasks.some(task => task.id === agent && task.role === 'worker' && !task.purpose) && run?.tasks[agent]?.status !== 'retired')
  const canAddress = (recipient: string) => Boolean(ownSwarm && canPostGuidance(ownSwarm, recipient))
  const guidance: GuidanceAccess | undefined = ownSwarm && {
    active: swarmActive,
    canAddress,
    submit: async (recipient, message, submissionId) => {
      if (!active || !canAddress(recipient)) throw new Error('Return to an active swarm and choose a current member.')
      await command({ type: 'swarmMessage', runId: ownSwarm.id, recipient, message, submissionId })
    },
  }
  const modalError = (source !== undefined || deleting || modelChange) && error

  return <div className="workspace-views">
    <div className="generated-toolbar">
      <label className="generated-library"><LayoutTemplate size={17} /><select aria-label="Workspace library" value={id ?? (view === exampleWorkspace ? 'example' : 'draft')} disabled={busy} onChange={event => {
        const entry = saved.find(item => item.id === event.target.value)
        show(entry?.workspace ?? (event.target.value === 'example' ? exampleWorkspace : undefined), entry?.id)
      }}>
        <option value="example">Swarm overview · example</option>
        {!id && view !== exampleWorkspace && <option value="draft">{view?.name ?? 'New workspace'}</option>}
        {saved.map(item => <option value={item.id} key={item.id}>{item.workspace.name}</option>)}
      </select></label>
      <div className="generated-tools">
        <button className="quiet" disabled={busy} onClick={() => { show(); setPrompt(''); input.current?.focus() }}><Plus size={15} /> New view</button>
        <button className="icon-button" disabled={busy} title="Import workspace" aria-label="Import workspace" onClick={() => file.current?.click()}><Upload size={16} /></button>
        <button className="icon-button" disabled={!view || busy} title="Edit A2UI source" aria-label="Edit A2UI source" onClick={() => { setError(''); if (view) setSource(serialize(view)) }}><Braces size={17} /></button>
        <button className="icon-button" disabled={!view || busy} title="Export workspace" aria-label="Export workspace" onClick={() => { if (view) download(view.name + '.a2ui.json', serialize(view), 'application/json') }}><Download size={16} /></button>
        {id && <button className="icon-button" disabled={busy} title="Remove saved workspace" aria-label="Remove saved workspace" onClick={() => { setError(''); setDeleting(true) }}><Trash2 size={16} /></button>}
        <button className="quiet" disabled={!view || busy || Boolean(savedVersion)} onClick={() => void save()}><Save size={15} /> {savedVersion ? 'Saved' : 'Save view'}</button>
      </div>
      <input ref={file} hidden type="file" accept=".json,application/json" onChange={event => {
        const document = event.target.files?.[0]
        event.target.value = ''
        if (!document) return
        setBusy(true)
        void (async () => {
          try {
            if (document.size > 100_000) throw new Error('Workspace files can be at most 100 KB.')
            apply(await document.text())
            setNotice('Workspace imported.')
          } catch (cause) { setError(message(cause)) }
          finally { setBusy(false) }
        })()
      }} />
    </div>
    {!offline && <form className="generated-composer" onSubmit={event => { event.preventDefault(); void generate() }}>
      <Sparkles size={19} />
      <textarea ref={input} aria-label="Describe your workspace" rows={2} maxLength={4000} disabled={busy} value={prompt} onChange={event => setPrompt(event.target.value)}
        placeholder={view ? 'Ask for a change, like “Group reviewers by model and put the message board beside the map.”' : 'Describe the view you want to see.'} />
      <div>
        {sourceProvider && <select aria-label="Workspace model" value={sourceProvider.id} disabled={busy} onChange={event => setProvider(event.target.value)}>
          {providers.map(item => <option key={item.id} value={item.id}>{item.name} · {item.model}</option>)}
        </select>}
        {sourceProvider ? <button className="primary" disabled={busy || !prompt.trim()}>{busy ? 'Working…' : view ? 'Revise view' : 'Generate view'}</button> :
          <button type="button" className="quiet" onClick={connect}>Connect a model</button>}
      </div>
    </form>}
    {error && !modalError && <p className="callout warning generated-error" role="alert">{error}</p>}
    {notice && <p className="generated-notice" role="status">{notice}</p>}
    {view && <PreviewBoundary key={revision}><Suspense fallback={<p className="generated-placeholder">Loading workspace…</p>}>
      <WorkspaceSurface workspace={view} observation={observation} stale={stale} selection={selection} timeline={timeline} offline={offline} openAgent={openAgent} openPage={openPage} canChangeModel={canChangeModel} guidance={guidance}
        changeModel={agent => {
          setError('')
          setModelChange({ agent, provider: '' })
        }} onChannel={onChannel} onThread={onThread} loadedThread={loadedThread} earlierMessages={earlierMessages} boardError={boardError} />
    </Suspense></PreviewBoundary>}
    {source !== undefined && <Modal title="A2UI workspace source" wide close={() => { setSource(undefined); setError('') }}>
      <div className="provider-form"><label>Workspace JSON<textarea className="generated-source" rows={16} value={source} maxLength={100_000} onChange={event => setSource(event.target.value)} spellCheck={false} /></label>
        {error && <p className="callout warning generated-error" role="alert">{error}</p>}</div>
      <footer className="modal-footer"><button className="primary" onClick={() => {
        try { apply(source, id); setSource(undefined); setNotice('Preview updated.') }
        catch (cause) { setError(message(cause)) }
      }}>Apply to preview</button></footer>
    </Modal>}
    {deleting && <Modal title="Remove saved workspace?" close={() => { if (!busy) { setDeleting(false); setError('') } }}>
      <div className="inspector">{selectedView?.name}{error && <p className="callout warning" role="alert">{error}</p>}</div>
      <footer className="modal-footer"><button className="quiet" disabled={busy} onClick={() => { setDeleting(false); setError('') }}>Keep view</button><button className="primary" disabled={busy} onClick={() => void remove()}>Remove view</button></footer>
    </Modal>}
    {modelChange && <Modal title={'Change model for ' + (modelAgent?.name ?? 'agent')} close={() => { if (!busy) { setModelChange(undefined); setError('') } }}>
      <div className="provider-form"><p>The worker will restart its assignment with the model you choose.</p>
        <label>New model<select value={modelChange.provider} disabled={busy} onChange={event => setModelChange({ ...modelChange, provider: event.target.value })}>
          <option value="">Choose a connected model</option>
          {providers.map(item => <option key={item.id} value={item.id}>{item.name} · {item.model}</option>)}
        </select></label>{error && <p className="callout warning" role="alert">{error}</p>}
      </div>
      <footer className="modal-footer"><button disabled={busy || !modelChange.provider} className="primary" onClick={() => void changeModel()}>Restart with model</button></footer>
    </Modal>}
  </div>
}
