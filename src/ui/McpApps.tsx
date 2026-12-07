import { createContext, lazy, Suspense, useContext, useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { Cable, ExternalLink, FileText, Play, Plug, Puzzle, Trash2, Wrench, X } from 'lucide-react'
import { appCommandSchema, googleWorkspaceClient, linearMcpEndpoint, slackCallbackPort, slackClientId, slackMcpEndpoint } from "@omnicog/core/shared/mcp-apps"
import type { AppArguments, AppCommand, AppResult, AppServer, AppTool, AppView, McpCapture } from "@omnicog/core/shared/mcp-apps"
import type { DesktopBridge, McpSwarmSource, SwarmSource } from '../shared/protocol.js'
import { Modal } from './Editor.js'
import { ToolArguments } from './McpToolArguments.js'
import { GoogleWorkspace } from './GoogleWorkspace.js'

const McpFrame = lazy(() => import('./McpFrame.js'))
const Context = createContext<{ send?: (command: AppCommand) => Promise<AppResult>; servers: AppServer[]; slackConfigured?: boolean;
  googleWorkspaceConfigured?: boolean; update: (servers: AppServer[]) => void }>({ servers: [], update: () => undefined })
export type McpConnector = 'linear' | 'slack' | 'google'
export function serverMatchesConnector(server: AppServer, connector: McpConnector) {
  return connector === 'google' ? server.connector === 'google' : server.endpoint === (connector === 'linear' ? linearMcpEndpoint : slackMcpEndpoint)
}
export const McpAttachmentTargetContext = createContext<'swarm' | 'assistant'>('swarm')
export const McpEvidenceContext = createContext<((source: SwarmSource) => string | undefined) | undefined>(undefined)
export const useMcpApps = () => useContext(Context)
const message = (error: unknown) => (error as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

export function McpAppsProvider({ desktop, children }: { desktop?: DesktopBridge; children: ReactNode }) {
  const [servers, update] = useState<AppServer[]>([])
  const [configured, setConfigured] = useState<Pick<AppResult, 'slackConfigured' | 'googleWorkspaceConfigured'>>({})
  const send = desktop?.mcpApps
  useEffect(() => {
    let active = true
    let sawUpdate = false
    const unsubscribe = desktop?.onMcpApps?.(next => { sawUpdate = true; update(next) })
    void send?.({ type: 'list' }).then(result => {
      if (!active) return
      if (!sawUpdate) update(result.servers ?? [])
      setConfigured({ slackConfigured: result.slackConfigured, googleWorkspaceConfigured: result.googleWorkspaceConfigured })
    }).catch(() => undefined)
    return () => { active = false; unsubscribe?.() }
  }, [desktop, send])
  return <Context.Provider value={{ send, servers, ...configured, update }}>{children}</Context.Provider>
}

export function McpAppsPage({ connector }: { connector?: McpConnector }) {
  const { send, servers, slackConfigured, googleWorkspaceConfigured, update } = useMcpApps()
  const [connecting, setConnecting] = useState<AppServer | true | McpConnector>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef<string>(undefined)
  const requested = useRef(connector)
  const savedSlack = servers.some(server => server.endpoint === slackMcpEndpoint && server.connector === 'slack')
  const savedGoogle = servers.some(server => server.connector === 'google')
  const useGoogleDefault = googleWorkspaceConfigured || savedGoogle

  async function openConnection(command: Extract<AppCommand, { type: 'connect' | 'reconnect' | 'connectLinear' | 'connectSlack' | 'connectGoogleWorkspace' }>) {
    if (!send || pending.current) return
    setBusy(true)
    setError('')
    const attempt = crypto.randomUUID()
    pending.current = attempt
    try {
      const result = await send({ ...command, attempt })
      if (pending.current !== attempt) return
      update(result.servers ?? [])
      setConnecting(undefined)
    } catch (cause) { if (pending.current === attempt) setError(message(cause)) }
    finally {
      if (pending.current === attempt) { pending.current = undefined; setBusy(false) }
    }
  }

  function startLinear() {
    setConnecting('linear')
    void openConnection({ type: 'connectLinear' })
  }

  function startRegisteredConnector(connector: 'slack' | 'google') {
    setError('')
    setConnecting(connector)
  }

  useEffect(() => {
    const target = requested.current
    if (!target || !send) return
    requested.current = undefined
    const status = servers.find(server => serverMatchesConnector(server, target))?.status
    if (status !== 'connected' && status !== 'connecting') {
      if (target === 'linear') startLinear()
      else startRegisteredConnector(target)
    }
  }, [send, servers])

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const serverId = typeof connecting === 'object' ? connecting.id : undefined
    void openConnection({ type: 'connect', serverId, url: String(form.get('url')).trim(),
      token: String(form.get('token')).trim() || undefined, remember: Boolean(serverId || form.get('remember')),
    })
  }

  function reconnect(server: AppServer) {
    if (server.endpoint === linearMcpEndpoint && !server.needs) { startLinear(); return }
    if (server.connector) { startRegisteredConnector(server.connector); return }
    setConnecting(server)
    setError('')
    if (!server.needs) void openConnection({ type: 'reconnect', serverId: server.id })
  }

  async function cancelConnect() {
    const attempt = pending.current
    pending.current = undefined
    setConnecting(undefined)
    setBusy(false)
    if (attempt && send) {
      try { update((await send({ type: 'cancelConnect', attempt })).servers ?? []) }
      catch (cause) { setError(message(cause)) }
    }
  }

  async function closeServer(type: 'disconnect' | 'forget', id: string) {
    setBusy(true)
    setError('')
    try { update((await send?.({ type, serverId: id }))?.servers ?? []) }
    catch (cause) { setError(message(cause)) }
    finally { setBusy(false) }
  }

  return <div className="page-stack">
    <header className="page-hero"><div><h1>Connected apps</h1><p>Bring files and context into your swarm. Choose an app below to get started.</p></div>
      <button className="primary" disabled={!send || busy} onClick={() => { setError(''); setConnecting(true) }}><Plug size={16} /> Add custom connection</button>
    </header>
    {error && !connecting && <p className="callout warning" role="alert">{error}</p>}
    {!savedGoogle && <button className="quiet" disabled={!send || busy} onClick={() => startRegisteredConnector('google')}>Connect Google Workspace</button>}
    {!servers.length && <div className="live-empty panel"><span className="provider-symbol"><Puzzle size={21} /></span><h2>{send ? 'Bring your context into Omnicog' : 'Open Omnicog desktop'}</h2>
      <p>{send ? 'Connect Google Drive to find files and attach them to your next task.' : 'App connections are available in the desktop app.'}</p></div>}
    {servers.map(server => {
      const offline = server.status === 'disconnected' || server.status === 'connecting'
      return <section className="page-stack" key={server.id}>
        <header className="page-hero mcp-server"><div><h2>{server.name}</h2><p>{server.connector === 'google'
          ? (server.services ?? ['Drive', 'Docs', 'Sheets']).join(' · ') : server.endpoint}</p></div>
          <div className="mcp-server-actions">
            {offline ? <button className="quiet" disabled={busy || server.status === 'connecting'} onClick={() => reconnect(server)}><Cable size={15} />{server.status === 'connecting' ? 'Reconnecting…' : 'Reconnect'}</button>
              : <button className="quiet" disabled={busy} onClick={() => void closeServer('disconnect', server.id)}><X size={15} /> Disconnect</button>}
            {server.saved && offline && <button className="icon-button" title="Forget server" aria-label={'Forget ' + server.name} disabled={busy} onClick={() => void closeServer('forget', server.id)}><Trash2 size={16} /></button>}
          </div>
        </header>
        {server.notice && <p className="muted" role="status">{server.notice}</p>}
        {!offline && !server.apps.length && !server.tools?.length && <p className="muted">This server has no available tools.</p>}
        {server.apps.map(tool => <McpAppPanel key={tool.id} appId={tool.id} />)}
        {server.connector === 'google' && !offline && <GoogleWorkspace server={server} />}
        {Boolean(server.tools?.length) && (server.connector === 'google' ? <details className="workspace-advanced"><summary>Advanced tools</summary><McpToolsPanel server={server} /></details> : <McpToolsPanel server={server} />)}
      </section>
    })}
    {connecting === 'linear' && <Modal title="Connect Linear" close={() => void cancelConnect()}>
      <div className="provider-form">
        {busy && <p role="status">Approve read access when Linear opens in your browser.</p>}
        {error && <p className="callout warning" role="alert">{error}</p>}
      </div>
      <footer className="modal-footer">
        <button className="quiet" onClick={() => void cancelConnect()}>Cancel</button>
        {!busy && <button className="primary" onClick={startLinear}>Retry</button>}
      </footer>
    </Modal>}
    {connecting === 'slack' && <Modal title="Connect Slack" close={() => void cancelConnect()}>
      <form onSubmit={event => {
        event.preventDefault()
        const raw = String(new FormData(event.currentTarget).get('clientId') ?? '').trim()
        const clientId = raw ? slackClientId.safeParse(raw) : undefined
        if (clientId && !clientId.success) { setError(clientId.error.issues[0].message); return }
        void openConnection({ type: 'connectSlack', clientId: clientId?.data })
      }}>
        <div className="provider-form">
          <p>Read and search the Slack channels you can access.</p>
          {slackConfigured || savedSlack ? <details>
              <summary>Use another Slack app</summary>
              <label>Slack app Client ID<input name="clientId" disabled={busy} autoComplete="off" /></label>
              <small className="muted">Enable MCP and PKCE and register <code>http://localhost:{slackCallbackPort}/auth/callback</code>.</small>
            </details> : <>
              <label>Slack app Client ID<input name="clientId" required disabled={busy} autoComplete="off" /></label>
              <small className="muted">Use an MCP-enabled Slack app with PKCE and the redirect <code>http://localhost:{slackCallbackPort}/auth/callback</code>.</small>
            </>}
          {busy && <p role="status">Approve access when Slack opens in your browser.</p>}
          {error && <p className="callout warning" role="alert">{error}</p>}
        </div>
        <footer className="modal-footer">
          <button className="quiet" type="button" onClick={() => void cancelConnect()}>Cancel</button>
          <button className="primary" disabled={busy}>Continue to Slack</button>
        </footer>
      </form>
    </Modal>}
    {connecting === 'google' && <Modal title="Connect Google Workspace" close={() => void cancelConnect()}>
      <form onSubmit={event => {
        event.preventDefault()
        const form = new FormData(event.currentTarget)
        const id = String(form.get('clientId') ?? '').trim()
        const secret = String(form.get('clientSecret') ?? '').trim() || undefined
        const client = id || secret ? googleWorkspaceClient.safeParse({ id, secret }) : undefined
        if (client && !client.success) { setError(client.error.issues[0].message); return }
        void openConnection({ type: 'connectGoogleWorkspace', client: client?.data })
      }}>
        <div className="provider-form">
          <p>Connect once to find your files, preview documents and spreadsheets, and attach them to a swarm.</p>
          <GoogleClientFields busy={busy} useDefault={Boolean(useGoogleDefault)} />
          {busy && <p role="status">Approve read access when Google opens in your browser.</p>}
          {error && <p className="callout warning" role="alert">{error}</p>}
        </div>
        <footer className="modal-footer">
          <button className="quiet" type="button" onClick={() => void cancelConnect()}>Cancel</button>
          <button className="primary" disabled={busy}>Continue to Google</button>
        </footer>
      </form>
    </Modal>}
    {connecting && typeof connecting !== 'string' && <Modal title={connecting === true ? 'Connect an MCP server' : 'Reconnect ' + connecting.name} close={() => void cancelConnect()}>
      <form onSubmit={submit}>
        <div className="provider-form">
          <label>Server endpoint<input name="url" type="url" required disabled={busy} defaultValue={connecting === true ? undefined : connecting.endpoint} placeholder="https://your-server.example/mcp" /></label>
          <label>Bearer token <span className="muted">Optional</span><input name="token" type="password" disabled={busy} autoComplete="off" /></label>
          {connecting === true && <label className="check"><input name="remember" type="checkbox" defaultChecked disabled={busy} />Remember this server</label>}
          {busy && <p role="status">Complete sign-in in your browser if the server asks for access.</p>}
          {error && <p className="callout warning" role="alert">{error}</p>}
        </div>
        <footer className="modal-footer">
          <button className="quiet" type="button" onClick={() => void cancelConnect()}>Cancel</button>
          <button className="primary" disabled={busy}><Cable size={15} />{busy ? 'Connecting…' : 'Connect'}</button>
        </footer>
      </form>
    </Modal>}
  </div>
}

function GoogleClientFields({ busy, useDefault }: { busy: boolean; useDefault: boolean }) {
  const fields = <>
    <label>Google desktop Client ID<input name="clientId" required={!useDefault} disabled={busy} autoComplete="off" /></label>
    <label>Client secret <span className="muted">Optional</span><input type="password" name="clientSecret" disabled={busy} autoComplete="off" /></label>
    <small className="muted">One-time setup: <a href="https://console.cloud.google.com/auth/overview/personal?apis=ws%2Cwsmcp%2Ctasksmcp&clientType=desktop&isAgent=true" target="_blank" rel="noreferrer">open Google’s setup page</a>, choose Desktop app, keep AI-powered agent access enabled, then copy the Client ID and secret here. You won’t need these for everyday use.</small>
  </>
  return useDefault ? <details><summary>Use another Google OAuth app</summary>{fields}</details> : fields
}

function parseToolArguments(input: string, tool: AppTool): AppArguments {
  if (input.length > 24_000) throw new Error('Tool arguments exceed 24 KB.')
  const fields = JSON.parse(input)
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw new Error('Enter a JSON object for the tool arguments.')
  const missing = tool.input.required?.filter(key => !Object.hasOwn(fields, key)) ?? []
  if (missing.length) throw new Error('Required fields: ' + missing.join(', '))
  return fields
}

function EvidenceReview({ capture }: { capture: McpCapture }) {
  const attach = useContext(McpEvidenceContext)
  const [reviewing, setReviewing] = useState<McpSwarmSource>()
  const [error, setError] = useState('')
  if ('problem' in capture && !reviewing) return <p className="muted mcp-panel-description" role="status">{capture.problem}</p>
  return <div className="mcp-panel-description">
    {'source' in capture && (attach ? <button className="quiet" onClick={() => { setError(''); setReviewing(capture.source) }}><FileText size={15} /> Review evidence</button>
      : <pre className="mcp-evidence">{capture.source.text}</pre>)}
    {reviewing && attach && <Modal title="Review attachment" wide close={() => setReviewing(undefined)}>
      <div className="provider-form">
        <strong>{reviewing.name}</strong>
        {reviewing.provenance && <p className="muted">{new Date(reviewing.provenance.capturedAt).toLocaleString()} · {reviewing.provenance.tool}</p>}
        <pre className="mcp-evidence" aria-label="Evidence to attach">{reviewing.text}</pre>
        <p className="muted">When you start the swarm, this evidence is sent to its selected models and saved in the run history.</p>
        {error && <p className="callout warning" role="alert">{error}</p>}
      </div>
      <footer className="modal-footer">
        <button className="quiet" onClick={() => setReviewing(undefined)}>Cancel</button>
        <button className="primary" onClick={() => {
          const problem = attach(reviewing)
          if (problem) setError(problem)
          else setReviewing(undefined)
        }}>Attach to swarm draft</button>
      </footer>
    </Modal>}
  </div>
}

function McpToolsPanel({ server }: { server: AppServer }) {
  const { send } = useMcpApps()
  const [name, setName] = useState('')
  const [draft, setDraft] = useState('{}')
  const [configuring, setConfiguring] = useState(false)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  const [capture, setCapture] = useState<McpCapture>()
  const tool = server.tools?.find(item => item.name === name) ?? server.tools?.[0]
  if (!tool) return null
  return <section className="panel mcp-panel" aria-label={server.name + ' tools'}>
    <header><Wrench size={16} /><h3>Tools</h3></header>
    <div className="mcp-panel-description mcp-tool-picker">
      <label>Tool<select value={tool.name} disabled={working} onChange={event => {
        setName(event.target.value); setDraft('{}'); setCapture(undefined)
      }}>
        {server.tools?.map(item => <option key={item.id} value={item.name}>{item.title}</option>)}
      </select></label>
      <button className="quiet" disabled={!send || working} onClick={() => { setError(''); setConfiguring(true) }}>
        <Play size={14} /> Run tool
      </button>
    </div>
    {capture && <EvidenceReview capture={capture} />}
    {configuring && <Modal title={'Run ' + tool.title} close={() => { if (!working) setConfiguring(false) }}>
      <form onSubmit={event => {
        event.preventDefault()
        if (!send || working) return
        setWorking(true)
        setError('')
        void (async () => {
          try {
            const result = await send({ type: 'runTool', serverId: server.id, name: tool.name, args: parseToolArguments(draft, tool) })
            setCapture(result.capture)
            setConfiguring(false)
          } catch (cause) { setError(message(cause)) }
          finally { setWorking(false) }
        })()
      }}>
        <div className="provider-form">
          {tool.description && <p className="muted">{tool.description}</p>}
          <ToolArguments key={tool.id} draft={draft} setDraft={setDraft} tool={tool} busy={working} />
          {error && <p className="callout warning" role="alert">{error}</p>}
        </div>
        <footer className="modal-footer"><button className="primary" disabled={working}>{working ? 'Running…' : 'Run tool'}</button></footer>
      </form>
    </Modal>}
  </section>
}

export function McpAppPanel({ appId, title }: { appId: string; title?: string }) {
  const { send, servers } = useMcpApps()
  const server = servers.find(entry => entry.id === appId.split('/')[0])
  const app = server?.apps.find(app => app.id === appId)
  const [view, setView] = useState<AppView>()
  const [capture, setCapture] = useState<McpCapture>()
  const [args, setArgs] = useState<AppArguments>({})
  const [draft, setDraft] = useState('{}')
  const [configuring, setConfiguring] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const alive = useRef(false)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  useEffect(() => {
    if (!view || !send) return
    return () => { void send({ type: 'close', instance: view.instance }).catch(() => undefined) }
  }, [send, view])
  useEffect(() => {
    if (!app) { setView(undefined); setCapture(undefined) }
  }, [app])

  async function load() {
    if (!app || !send) return
    setBusy(true)
    setError('')
    try {
      // Reuse the same argument validation as the main process.
      const request = appCommandSchema.parse({ type: 'load', appId })
      const fields = parseToolArguments(draft, app)
      const result = await send(request)
      if (!result.view) throw new Error('The MCP server returned no app view.')
      if (!alive.current) { await send({ type: 'close', instance: result.view.instance }); return }
      setArgs(fields)
      setView(result.view)
      setCapture(undefined)
      setConfiguring(false)
    } catch (cause) { if (alive.current) setError(message(cause)) }
    finally { if (alive.current) setBusy(false) }
  }

  return <section className="panel mcp-panel" aria-label={title ?? app?.title ?? 'MCP App panel'}>
    <header><Puzzle size={16} /><h3>{title ?? app?.title ?? 'MCP App'}</h3>{server && <small>{server.name}</small>}
      {view && <button className="icon-button" aria-label="Close app" title="Close app" onClick={() => { setView(undefined); setCapture(undefined); setError('') }}><X size={16} /></button>}
    </header>
    {!app && <p className="muted mcp-panel-description">{server?.status === 'connecting' ? 'Reconnecting to ' + server.name + '…'
      : server ? 'Reconnect ' + server.name + ' in MCP Apps to open this panel.' : 'Connect the panel’s server in MCP Apps to open it.'}</p>}
    {app && !view && <div className="mcp-panel-description">
      {app.description && <p className="muted">{app.description}</p>}
      <button className="quiet" disabled={busy} onClick={() => {
        setError('')
        if (Object.keys(app.input.properties ?? {}).length) setConfiguring(true)
        else void load()
      }}><ExternalLink size={15} /> {busy ? 'Loading…' : 'Open app'}</button>
      {error && !configuring && <p className="callout warning" role="alert">{error}</p>}
    </div>}
    {app && view && send && <Suspense fallback={<p className="mcp-panel-description muted">Loading panel…</p>}><McpFrame view={view} args={args} send={send} title={app.title} onCapture={setCapture} /></Suspense>}
    {app && view && capture && <EvidenceReview capture={capture} />}
    {configuring && app && <Modal title={'Open ' + app.title} close={() => { if (!busy) setConfiguring(false) }}>
      <form onSubmit={event => { event.preventDefault(); void load() }}>
        <div className="provider-form"><ToolArguments draft={draft} setDraft={setDraft} tool={app} busy={busy} />
          {error && <p className="callout warning" role="alert">{error}</p>}
        </div><footer className="modal-footer"><button className="primary" disabled={busy}>{busy ? 'Loading…' : 'Open app'}</button></footer>
      </form>
    </Modal>}
  </section>
}
