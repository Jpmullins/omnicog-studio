import { useEffect, useRef, useState } from 'react'
import { defaultLocalThinking, localModelEndpoints } from '../shared/local-models.js'
import { ArrowLeft, AudioLines, Bot, Cable, Check, ChevronRight, CircleDot, Cpu, Download, ExternalLink, GitFork, Globe2, KeyRound, Plug, Plus, Radio, Slack, Trash2, Workflow } from 'lucide-react'
import type { Command, DesktopBridge, Discovery, Provider, ProviderModel, ProviderRoute, SshModelEndpoint, Result, Run } from '../shared/protocol.js'
import { Modal } from './Editor.js'
import { AgUiConnectionPanel } from './AgUiConnection.js'
import { McpSharePanel } from './McpShare.js'
import { WorkerConnections } from './WorkerConnections.js'
import { serverMatchesConnector, useMcpApps } from './McpApps.js'
import type { McpConnector } from './McpApps.js'
import type { WorkerStatus } from "@omnicog/core/shared/workers"
import type { ChatgptAccount, ChatgptCommand, ChatgptResult } from '../shared/chatgpt-plan.js'
import type { SavedWorkspace } from "@omnicog/core/shared/workspace"

function connectionError(cause: unknown) {
  const detail = (cause as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
  try {
    const issues: unknown = JSON.parse(detail)
    if (Array.isArray(issues) && issues.every(issue => issue && typeof issue.message === 'string')) return issues.map(issue => issue.message).join(' ')
  } catch { /* Normal server errors are already plain text. */ }
  return detail
}

export const providerOptions = [
  { kind: 'compatible', label: 'Local or compatible', url: 'http://127.0.0.1:11434/v1', icon: Cpu },
  { kind: 'openai', label: 'OpenAI API', url: 'https://api.openai.com/v1', icon: CircleDot },
  { kind: 'anthropic', label: 'Anthropic API', url: 'https://api.anthropic.com/v1', icon: AudioLines },
  { kind: 'gemini', label: 'Gemini API', url: 'https://generativelanguage.googleapis.com/v1beta', icon: Bot },
] as const

const catalog = [
  { name: 'GitHub', icon: GitFork, description: 'Repositories, issues, and pull requests' },
  { name: 'Google Workspace', icon: Globe2, description: 'Drive files, Docs, and Sheets' },
  { name: 'Linear', icon: Workflow, description: 'Issues and project context' },
  { name: 'Slack', icon: Slack, description: 'Channels and threads' },
]

export function Connections({ providers, workers, runs, workspaces, command, connect, providerModels, savedProvider, desktop, sshHosts, sshModelEndpoints, chatgpt, exportPlugin, openPlugin, agUi, mcpShare, connectWorker, startSshWorker, resumeDraft, onStart, openRepositories, openConnector }: {
  providers: Provider[]; command: (command: Command) => Promise<Result>; connect: DesktopBridge['connect']; desktop: boolean
  providerModels?: DesktopBridge['providerModels']
  savedProvider?: DesktopBridge['savedProvider']
  workers: WorkerStatus[]
  connectWorker?: DesktopBridge['connectWorker']
  startSshWorker?: DesktopBridge['sshWorker']
  runs: Run[]
  workspaces: SavedWorkspace[]
  sshModelEndpoints?: DesktopBridge['sshModelEndpoints']
  sshHosts?: DesktopBridge['sshHosts']
  chatgpt?: DesktopBridge['chatgpt']
  exportPlugin?: DesktopBridge['exportPlugin']
  openPlugin?: DesktopBridge['openPlugin']
  agUi?: DesktopBridge['agUi']
  mcpShare?: DesktopBridge['mcpShare']
  resumeDraft?: () => void
  onStart: () => void
  openRepositories: () => void
  openConnector: (connector: McpConnector) => void
}) {
  const { servers } = useMcpApps()
  const [form, setForm] = useState<typeof providerOptions[number] | null>(null)
  const [discovered, setDiscovered] = useState<Discovery[]>([])
  const [preset, setPreset] = useState<Discovery>()
  const [source, setSource] = useState<Provider>()
  const [reconnect, setReconnect] = useState<Provider>()
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [signingIn, setSigningIn] = useState(false)
  const [accounts, setAccounts] = useState<ChatgptAccount[]>([])
  const [modelPicker, setModelPicker] = useState<{ account: ChatgptAccount; models: NonNullable<ChatgptResult['models']> }>()
  const [pluginRun, setPluginRun] = useState('sample')
  const [pluginView, setPluginView] = useState('')
  const [pluginExported, setPluginExported] = useState(false)
  const [acceptDrafts, setAcceptDrafts] = useState(false)
  const modelState = providers.filter(provider => provider.kind === 'openai-plan').map(provider => provider.id + ':' + provider.available + ':' + provider.model).join(',')
  const apiProviders = providers.filter(provider => provider.kind !== 'openai-plan')
  useEffect(() => {
    if (!chatgpt) return
    let live = true
    void chatgpt({ type: 'list' }).then(result => { if (live) setAccounts(result.accounts) }, cause => {
      if (live) setError((cause as Error).message)
    })
    return () => { live = false }
  }, [chatgpt, modelState])
  async function action(work: () => Promise<void>) {
    setNotice('')
    setError('')
    setBusy(true)
    try { await work() }
    catch (cause) { setError(connectionError(cause)) }
    finally { setBusy(false) }
  }
  async function chatgptAction(input: ChatgptCommand) {
    if (!chatgpt) return
    const result = await chatgpt(input)
    setAccounts(result.accounts)
    if (result.message) setNotice(result.message)
    return result
  }
  function signIn(id?: string) {
    if (!chatgpt) return
    setSigningIn(true)
    void action(async () => {
      try { await chatgptAction({ type: 'start', id }) }
      finally { await chatgptAction({ type: 'list' }).catch(() => undefined) }
    }).finally(() => setSigningIn(false))
  }
  function openProvider(option: typeof providerOptions[number], endpoint?: Discovery, saved?: Provider) {
    setPreset(endpoint)
    setSource(saved)
    setForm(option)
  }
  return <div className="page-stack">
    <header className="page-hero"><div>{resumeDraft && <button className="plain-link" onClick={resumeDraft}><ArrowLeft size={14} /> Back to draft</button>}
      <h1>Set up Omnicog</h1><p>Choose an AI to do the work. Add your apps only when you need files or context.</p></div>
      <button className="quiet" disabled={busy || !desktop} onClick={() => void action(async () => {
        const result = await command({ type: 'discover' })
        setDiscovered(result.discovered ?? [])
        if (!result.discovered?.length) setNotice('No local endpoints responded. You can enter a custom URL.')
      })}><Radio size={16} /> Detect local endpoints</button>
    </header>
    <section className="setup-guide panel" aria-label="Setup progress">
      <div><strong>1. Connect your AI</strong><p>{providers.some(item => item.available !== false) ? 'Ready. Your AI is connected.' : 'Use your ChatGPT subscription, a local model, or an API key below.'}</p></div>
      <div><strong>2. Add files when needed</strong><p>Google Drive and the other apps below are optional.</p></div>
      <div><strong>3. Tell your swarm what to do</strong><button className="primary" disabled={!providers.some(item => item.available !== false)} onClick={resumeDraft ?? onStart}>{resumeDraft ? 'Continue your task' : 'Create a swarm'}<ChevronRight size={15} /></button></div>
    </section>
    {!desktop && <p className="callout"><KeyRound size={16} /> Open the desktop app to connect live providers.</p>}
    {notice && <p role="status" className="callout"><Check size={16} /> {notice}</p>}
    {error && <p role="alert" className="callout warning">{error}</p>}
    {apiProviders.length > 0 && <section className="panel"><div className="panel-title"><span><Cable size={17} /> Your AI connections</span></div>
      {apiProviders.map(provider => <div className="connected-row provider-connection" key={provider.id}>
        <span className="provider-symbol"><Cpu size={18} /></span><div><strong>{provider.name}</strong><small>{provider.model}{provider.available === false && ' · Reconnect required'}</small></div>
        <div className="provider-actions">
        {savedProvider && provider.available === false && <button className="quiet" disabled={busy} onClick={() => setReconnect(provider)}>Reconnect</button>}
        {savedProvider && provider.available !== false && <button className="quiet" disabled={busy} onClick={() => {
          const option = providerOptions.find(option => option.kind === provider.kind)
          if (option) openProvider(option, undefined, provider)
        }}>Add model</button>}
        {savedProvider && provider.available !== false &&
          <button className="icon-button" title="Reconnect" aria-label={'Reconnect ' + provider.name} disabled={busy} onClick={() => setReconnect(provider)}><KeyRound size={15} /></button>}
        {provider.available !== false && <button className="quiet" disabled={busy} onClick={() => void action(async () => setNotice((await command({ type: 'testProvider', id: provider.id })).message ?? 'Connected.'))}>Test connection</button>}
        <button className="icon-button" aria-label={'Disconnect ' + provider.name} disabled={busy} onClick={() => void action(async () => {
          await command({ type: 'removeProvider', id: provider.id })
          setNotice('Provider disconnected.')
        })}><Trash2 size={16} /></button>
        </div>
      </div>)}
    </section>}
    {discovered.length > 0 && <section className="panel"><div className="panel-title"><span><Radio size={17} /> Detected endpoints</span></div>
      {discovered.map(item => <button className="artifact-row" key={item.baseUrl} onClick={() => openProvider(providerOptions[0], item)}>
        <span className="provider-symbol"><Cpu size={18} /></span><span><strong>{item.name}</strong><small>{item.requiresKey ? 'Server key needed' : item.models.length + (item.models.length === 1 ? ' model' : ' models')}</small></span><ChevronRight size={17} />
      </button>)}
    </section>}
    <section><h2 className="section-heading">Choose your AI</h2>
      <div className="card-grid">
        <button className="panel connection-card" disabled={!desktop || !chatgpt || busy} onClick={() => signIn()}>
          <span className="provider-symbol"><CircleDot size={21} /></span><strong>{signingIn ? 'Waiting for sign-in…' : 'Continue with ChatGPT'}</strong><Plus size={16} /></button>
        {providerOptions.map(option => <button key={option.kind} className="panel connection-card" disabled={!desktop} onClick={() => openProvider(option)}>
        <span className="provider-symbol"><option.icon size={21} /></span><strong>{option.label}</strong><Plus size={16} />
      </button>)}</div>
      {signingIn && <button className="quiet" onClick={() => void chatgpt?.({ type: 'cancel' })}>Cancel sign-in</button>}
    </section>
    {accounts.length > 0 && <section className="panel"><div className="panel-title"><span><CircleDot size={17} /> ChatGPT accounts</span><button className="plain-link" disabled={busy} onClick={() => void action(async () => { await chatgptAction({ type: 'usage' }) })}>Manage usage</button></div>
      {accounts.map(account => <div className="connected-row chatgpt-account" key={account.id}>
        <div><strong>{account.label}</strong><small>{account.status === 'ready' ? account.model ? 'Using ChatGPT plan · ' + account.model : 'Choose a model'
          : account.status === 'consent' ? 'Plan usage needs permission' : 'Sign-in required'}</small></div>
        <div className="chatgpt-account-actions">
          {account.status === 'ready' ? <>
            <button className="quiet" disabled={busy} onClick={() => void action(async () => {
              const result = await chatgptAction({ type: 'models', id: account.id })
              setModelPicker({ account, models: result?.models ?? [] })
            })}>Choose model</button>
            {account.model && <button className="quiet" disabled={busy} onClick={() => void action(async () => {
              const result = await command({ type: 'testProvider', id: account.id })
              setNotice(result.message ?? 'Connected.')
            })}>Test connection</button>}
          </> : <button className="quiet" disabled={busy} onClick={() => signIn(account.id)}>{account.status === 'consent' ? 'Enable plan usage' : 'Reconnect'}</button>}
          {account.canSignOut && <button className="quiet" disabled={busy} onClick={() => void action(async () => { await chatgptAction({ type: 'signOut', id: account.id }) })}>Sign out</button>}
        </div>
      </div>)}
    </section>}
    <section><h2 className="section-heading">Add your files and apps <small>Optional</small></h2>
      <div className="card-grid">{catalog.map(item => {
        const connector = item.name === 'Linear' ? 'linear' : item.name === 'Slack' ? 'slack' : 'google'
        const status = servers.find(server => serverMatchesConnector(server, connector))?.status
        const action = status === 'connected' || status === 'connecting' ? 'Open' : status === 'disconnected' ? 'Reconnect' : 'Connect'
        return <div className="panel catalog-card" key={item.name}>
          <span className="provider-symbol"><item.icon size={20} /></span><strong>{item.name}</strong><small>{item.description}</small>
          {item.name === 'GitHub' ? <button className="quiet" onClick={openRepositories}>Open Repositories</button>
            : <button className="quiet" disabled={!desktop} onClick={() => openConnector(connector)}>{action} {item.name}</button>}
        </div>
      })}</div>
    </section>
    <details className="setup-advanced"><summary>Advanced connections and sharing</summary><p className="muted">Remote workers, developer integrations, and publishing options. You can start a swarm without these.</p>
    <WorkerConnections workers={workers} connect={connectWorker} startSsh={startSshWorker} command={command} sshHosts={sshHosts} />
    <AgUiConnectionPanel send={agUi} providers={providers.filter(provider => provider.available !== false)} runs={runs} workspaces={workspaces} />
    <section className="panel" aria-label="ChatGPT and MCP sharing">
      <div className="panel-title"><span><Plug size={17} /> ChatGPT and MCP sharing</span><div className="repo-actions">
        <button className="quiet" disabled={!desktop || busy || !exportPlugin} onClick={() => void action(async () => {
          const result = await exportPlugin?.({ runId: runs.some(run => run.id === pluginRun) ? pluginRun : 'sample',
            workspaceId: workspaces.find(view => view.id === pluginView)?.id, acceptDrafts: acceptDrafts || undefined })
          if (result?.directory) {
            setNotice('Local marketplace saved to ' + result.directory)
            setPluginExported(true)
          }
        })}><Download size={15} /> Export marketplace</button>
        {pluginExported && openPlugin && <button className="primary" disabled={!desktop || busy} onClick={() => void action(openPlugin)}><ExternalLink size={15} /> Open in ChatGPT</button>}
      </div></div>
      <div className="ag-ui-fields">
        <p>Choose the swarm and view to share with a compatible client.</p>
        <div className="ag-ui-grant">
          <label>Plugin swarm<select value={runs.some(run => run.id === pluginRun) ? pluginRun : 'sample'} disabled={!desktop || busy} onChange={event => { setPluginRun(event.target.value); setPluginExported(false) }}>
            <option value="sample">Recorded sample</option>
            {runs.filter(run => !run.sample).map(run => <option key={run.id} value={run.id}>{run.definition.name}</option>)}
          </select></label>
          {workspaces.length > 0 && <label>Plugin view<select value={workspaces.some(view => view.id === pluginView) ? pluginView : ''} disabled={!desktop || busy} onChange={event => { setPluginView(event.target.value); setPluginExported(false) }}>
            <option value="">Swarm observer</option>
            {workspaces.map(view => <option key={view.id} value={view.id}>{view.workspace.name}</option>)}
          </select></label>}
        </div>
        <label className="check"><input type="checkbox" checked={acceptDrafts} disabled={!desktop || busy} onChange={event => {
          setAcceptDrafts(event.target.checked); setPluginExported(false)
        }} /> Accept swarm drafts</label>
        {acceptDrafts && <p className="muted">New exports and shares can send drafts to Run history. Review each plan before running it.</p>}
      </div>
      <McpSharePanel send={mcpShare} runs={runs} runId={runs.some(run => run.id === pluginRun) ? pluginRun : 'sample'}
        workspaceId={workspaces.find(view => view.id === pluginView)?.id} acceptDrafts={acceptDrafts} />
    </section>
    </details>
    {modelPicker && <Modal title="Choose a ChatGPT model" close={() => setModelPicker(undefined)}>
      <form onSubmit={event => {
        event.preventDefault()
        const model = String(new FormData(event.currentTarget).get('model') ?? '')
        if (!model) return
        void action(async () => { await chatgptAction({ type: 'model', id: modelPicker.account.id, model }); setModelPicker(undefined) })
      }}>
        <div className="provider-form">{modelPicker.models.length ? <label>Model<select name="model" defaultValue={modelPicker.account.model ?? modelPicker.models[0].id}>
          {modelPicker.models.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
        </select></label> : <p>This account has no eligible models.</p>}</div>
        <footer className="modal-footer"><button type="button" className="quiet" onClick={() => setModelPicker(undefined)}>Close</button><button className="primary" disabled={busy || !modelPicker.models.length}>Use model</button></footer>
      </form>
    </Modal>}
    {form && <ProviderConnectionForm option={form} preset={preset} source={source} onLocalModels={source ? undefined : async () => (await command({ type: 'discover' })).discovered ?? []} onSshModels={source ? undefined : sshModelEndpoints} sshHosts={source ? undefined : sshHosts}
      onModels={source && savedProvider ? async () => (await savedProvider({ type: 'models', id: source.id })).models ?? [] : providerModels}
      onClose={() => setForm(null)} onConnect={async (provider, key) => {
      const response = source && savedProvider
        ? await savedProvider({ type: 'add', id: source.id, model: provider.model, name: provider.name.trim() || undefined, thinking: provider.thinking ?? 'default' })
        : await connect(provider, key)
      setNotice(response.message ?? 'Provider connected.')
      setForm(null)
    }} />}
    {reconnect && savedProvider && <ReconnectProvider provider={reconnect} close={() => setReconnect(undefined)} save={async key => {
      const response = await savedProvider({ type: 'reconnect', id: reconnect.id, key })
      setNotice(response.message ?? 'Provider connected.')
      setReconnect(undefined)
    }} />}
  </div>
}

export function ProviderConnectionForm({ option, preset, source, onClose, onConnect, onModels, sshHosts, onSshModels, onLocalModels }: {
  option: typeof providerOptions[number]; preset?: Discovery; onClose: () => void
  source?: Provider
  onConnect: (provider: Provider, key: string) => Promise<void>
  onLocalModels?: () => Promise<Discovery[]>
  onModels?: DesktopBridge['providerModels']
  onSshModels?: DesktopBridge['sshModelEndpoints']
  sshHosts?: DesktopBridge['sshHosts']
}) {
  const [error, setError] = useState('')
  const [serverKey, setServerKey] = useState('')
  const catalogRequest = useRef(0)
  const autoTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const formRef = useRef<HTMLFormElement>(null)
  const [pending, setPending] = useState<'catalog' | 'connect' | 'ssh' | 'local'>()
  const localFinder = useRef(onLocalModels); localFinder.current = onLocalModels
  const [locals, setLocals] = useState<Discovery[]>([])
  const [local, setLocal] = useState<Discovery | undefined>(preset)
  const [manualUrl, setManualUrl] = useState(Boolean(option.kind !== 'compatible' || preset || source || !onLocalModels))
  const [localSearched, setLocalSearched] = useState(false)
  const [endpoints, setEndpoints] = useState<SshModelEndpoint[]>([])
  const [endpoint, setEndpoint] = useState<SshModelEndpoint>()
  const [manualSsh, setManualSsh] = useState(!onSshModels)
  const [remotePort, setRemotePort] = useState('11434')
  const [remotePath, setRemotePath] = useState('/v1')
  const [overSsh, setOverSsh] = useState(false)
  const [aliases, setAliases] = useState<string[]>([])
  const [model, setModel] = useState(preset?.models.length === 1 ? preset.models[0] : '')
  const [catalog, setCatalog] = useState<ProviderModel[] | undefined>(preset && !preset.requiresKey ? preset.models.map(id => ({ id })) : undefined)
  const [listedModel, setListedModel] = useState(Boolean(preset?.models.length === 1))
  const [manual, setManual] = useState(false)
  const [baseUrl, setBaseUrl] = useState(preset?.baseUrl ?? option.url)
  const [thinking, setThinking] = useState<'default' | 'disabled' | undefined>(source ? source.thinking ?? 'default' : undefined)
  const showCatalog = Boolean(catalog?.length && !manual)
  const mode = thinking ?? defaultLocalThinking(overSsh ? undefined : local, baseUrl, model)
  const protectedServer = overSsh ? endpoint?.requiresKey : local?.baseUrl === baseUrl && local?.requiresKey
  const showDirectFields = overSsh ? manualSsh || Boolean(endpoint) : manualUrl || Boolean(local)
  useEffect(() => { if (option.kind === 'compatible' && !source && !preset && localFinder.current) void findLocal() }, [])
  useEffect(() => { void sshHosts?.().then(setAliases, () => undefined) }, [sshHosts])

  function clearCatalog() {
    clearTimeout(autoTimer.current)
    catalogRequest.current++
    setPending(undefined)
    setCatalog(undefined)
    setError('')
    if (listedModel) {
      setModel('')
      setListedModel(false)
    }
  }

  function chooseEndpoint(value: SshModelEndpoint, reset = true) {
    if (reset) clearCatalog();setServerKey('');setEndpoint(value);setRemotePort(String(value.ssh.destinationPort));setRemotePath(value.ssh.path)
    setCatalog(value.requiresKey ? undefined : value.models);const single = value.models.length === 1 ? value.models[0].id : '';setModel(single);setListedModel(Boolean(single));setManual(false)
  }
  function chooseLocal(value: Discovery, reset = true) {
    if (reset) clearCatalog();setServerKey('');setLocal(value);setBaseUrl(value.baseUrl)
    setCatalog(value.requiresKey ? undefined : value.models.map(id => ({ id })));const single = value.models.length === 1 ? value.models[0] : '';setModel(single);setListedModel(Boolean(single));setManual(false)
  }
  async function findLocal() {
    clearTimeout(autoTimer.current)
    const request = ++catalogRequest.current;setPending('local');setError('');setServerKey('');setLocal(undefined);setLocals([]);setLocalSearched(false)
    try {
      if (!localFinder.current) return
      const found = localModelEndpoints(await localFinder.current())
      if (request !== catalogRequest.current) return
      setLocals(found);setLocalSearched(true)
      if (found.length === 1) chooseLocal(found[0], false)
    } catch (cause) { if (request === catalogRequest.current) { setLocalSearched(false);setError(connectionError(cause)) } }
    finally { if (request === catalogRequest.current) setPending(undefined) }
  }
  async function findSsh(form: HTMLFormElement) {
    clearTimeout(autoTimer.current)
    const request = ++catalogRequest.current;setPending('ssh');setError('');setServerKey('');setEndpoints([]);setEndpoint(undefined)
    try {
      const host = String(new FormData(form).get('host') ?? '').trim()
      if (!host) throw new Error('Choose the computer running your models.')
      if (!onSshModels) throw new Error('Enter the server port in advanced settings.')
      const found = await onSshModels(host)
      if (request !== catalogRequest.current) return
      setEndpoints(found)
      if (found.length === 1) chooseEndpoint(found[0], false)
      else if (!found.length) setError('No model catalog was found on common ports. If your model uses another port, enter it in Server details below.')
    } catch (cause) { if (request === catalogRequest.current) setError(connectionError(cause)) }
    finally { if (request === catalogRequest.current) setPending(undefined) }
  }
  async function submit(form: HTMLFormElement, connect: boolean) {
    clearTimeout(autoTimer.current)
    if (pending === 'connect') return
    const request = ++catalogRequest.current
    const data = new FormData(form)
    const key = String(data.get('key') ?? '')
    const useSsh = data.get('route') === 'ssh'
    const route: ProviderRoute = {
      kind: option.kind, baseUrl: String(data.get('baseUrl') ?? baseUrl),
      ssh: useSsh ? { host: String(data.get('host') ?? ''), destinationPort: Number(data.get('port')),
        path: String(data.get('path') ?? '/v1') } : undefined,
    }
    if (!useSsh && option.kind === 'compatible' && !manualUrl && !local) { await findLocal();return }
    if (useSsh && !manualSsh && !endpoint) { await findSsh(form);return }
    setError('')
    try {
      if (protectedServer && !key.trim()) throw new Error('Enter the server key to load this endpoint’s models.')
      let id = model.trim()
      if (!connect || !id) {
        if (!onModels) throw new Error('Enter a model ID to connect.')
        setPending('catalog')
        const currentModel = source?.kind === 'gemini' ? source.model.replace(/^models\//, '') : source?.model
        const models = (await onModels(route, key)).filter(model => model.id !== currentModel)
        if (request !== catalogRequest.current) return
        setCatalog(models)
        if (!models.length) throw new Error(source ? 'The catalog has no other models. Enter another model ID directly.' : 'This endpoint returned no available models. Enter a model ID directly if you know it.')
        if (id && !models.some(model => model.id === id)) {
          setManual(true)
          setListedModel(false)
        } else {
          id ||= models.length === 1 ? models[0].id : ''
          setModel(id)
          setManual(false)
          setListedModel(Boolean(id))
        }
        if (!connect || !id) return
      }
      setPending('connect')
      await onConnect({
        ...route, id: crypto.randomUUID(), name: String(data.get('name') ?? '').trim() || (source ? '' : useSsh ? route.ssh!.host + ' · ' + id : local ? local.name + ' · ' + id : preset?.name ?? id), model: id,
        thinking: option.kind === 'compatible' &&
          (thinking ?? defaultLocalThinking(overSsh ? undefined : local, baseUrl, id)) === 'disabled' ? 'disabled' : undefined,
      }, key)
    } catch (cause) { if (request === catalogRequest.current) setError(connectionError(cause)) }
    finally { if (request === catalogRequest.current) setPending(undefined) }
  }
  useEffect(() => {
    return () => { clearTimeout(autoTimer.current); catalogRequest.current++ }
  }, [])

  return <Modal title={source ? 'Add model · ' + source.name : 'Connect ' + (preset?.name ?? option.label)} close={() => { if (pending !== 'connect') onClose() }}>
    <form ref={formRef} onChange={event => {
      if (!onModels || pending === 'connect') return
      const target = event.target
      if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement)) return
      if (!['baseUrl', 'host', 'port', 'path', 'key', 'route'].includes(target.name)) return
      const route = new FormData(event.currentTarget).get('route')
      if (target.name === 'route' || route === 'local' && !local || route === 'ssh' && !manualSsh && !endpoint) return
      clearTimeout(autoTimer.current)
      autoTimer.current = setTimeout(() => {
        const form = formRef.current
        if (!form) return
        const data = new FormData(form)
        if (data.get('route') === 'ssh' && (!String(data.get('host') ?? '').trim() || !Number(data.get('port')))) return
        if (option.kind !== 'compatible' && !String(data.get('key') ?? '').trim()) return
        void submit(form, false)
      }, 800)
    }} onSubmit={event => { event.preventDefault(); clearTimeout(autoTimer.current); void submit(event.currentTarget, true) }}>
      <fieldset className="provider-form provider-catalog-fields" disabled={pending === 'connect'}>
        <details><summary>Connection name (optional)</summary><label>Display name<input name="name" defaultValue={source ? '' : preset?.name ?? ''} placeholder={source ? source.name + ' · model ID' : 'Named from the selected model'} /></label></details>
        {source && <p className="muted">Uses the saved connection for {source.name}.</p>}
        {!source && option.kind === 'compatible' && <>
          <label>Connection route<select name="route" value={overSsh ? 'ssh' : manualUrl ? 'direct' : 'local'} onChange={event => { const route = event.target.value;setOverSsh(route === 'ssh');setManualUrl(route === 'direct');setLocal(undefined);setServerKey('');setEndpoint(undefined);setEndpoints([]);setModel('');clearCatalog();if (route === 'local') void findLocal() }}>{onLocalModels && <option value="local">This Mac · find models automatically</option>}<option value="direct">Enter a server URL</option><option value="ssh">Another computer (SSH tunnel)</option></select></label>
          {overSsh ? <><label>Computer running your models<input name="host" list="ssh-aliases" placeholder="Choose an SSH alias or enter user@hostname" onChange={() => { setServerKey('');clearCatalog();setEndpoint(undefined);setEndpoints([]);setModel('') }} required /><datalist id="ssh-aliases">{aliases.map(alias => <option value={alias} key={alias} />)}</datalist></label>
            {onSshModels && !manualSsh && <><p className="muted">Omnicog checks common model-server ports through SSH. Your key is used only after you choose a server.</p>{endpoints.length > 1 && <div className="catalog-actions" aria-label="Detected model servers">{endpoints.map(item => <button type="button" className="quiet" aria-pressed={endpoint?.destinationPort === item.destinationPort} key={item.destinationPort} onClick={() => chooseEndpoint(item)}>{item.name} · port {item.destinationPort} · {item.requiresKey ? 'server key needed' : item.models.length + ' models'}</button>)}</div>}{endpoint && <p role="status">{endpoint.name} · port {endpoint.destinationPort}{endpoint.requiresKey ? ' · Enter its server key to load models.' : endpoint.models.length ? ' · Models found.' : ' · No models are installed yet.'}</p>}{endpoints.length > 0 && <button type="button" className="plain-link" disabled={Boolean(pending)} onClick={event => { if (event.currentTarget.form) void findSsh(event.currentTarget.form) }}>Search again</button>}</>}
            <details open={manualSsh || undefined}><summary>Server details (advanced)</summary>{onSshModels && <label><input type="checkbox" checked={manualSsh} onChange={event => { setManualSsh(event.target.checked);setServerKey('');clearCatalog();setEndpoint(undefined) }} /> Enter a port manually</label>}
              <label>Remote endpoint port<input name="port" type="number" min={1} max={65535} value={remotePort} onChange={event => { setRemotePort(event.target.value);setServerKey('');clearCatalog() }} required readOnly={!manualSsh} /></label>
              <label>Endpoint path<input name="path" value={remotePath} onChange={event => { setRemotePath(event.target.value);setServerKey('');clearCatalog() }} required readOnly={!manualSsh} /></label></details></>
            : manualUrl ? <label>Endpoint URL<input name="baseUrl" type="url" value={baseUrl} onChange={event => { setBaseUrl(event.target.value);setLocal(undefined);setServerKey('');clearCatalog() }} required /></label> : <>
              {locals.length > 1 && <div className="catalog-actions" aria-label="Model servers on this Mac">{locals.map(item => <button type="button" className="quiet" aria-pressed={local?.baseUrl === item.baseUrl} key={item.baseUrl} onClick={() => chooseLocal(item)}>{item.name} · port {new URL(item.baseUrl).port || (new URL(item.baseUrl).protocol === 'https:' ? '443' : '80')} · {item.requiresKey ? 'server key needed' : item.models.length + (item.models.length === 1 ? ' model' : ' models')}{item.models.length > 0 && <small>{item.models.slice(0, 2).join(', ')}{item.models.length > 2 ? '…' : ''}</small>}</button>)}</div>}
              {local && <p role="status">{local.name} · port {new URL(local.baseUrl).port || (new URL(local.baseUrl).protocol === 'https:' ? '443' : '80')}{local.requiresKey ? ' · Enter its server key to load models.' : local.models.length ? ' · Models found.' : ' · No models are installed yet.'}</p>}
              {localSearched && !locals.length && <p role="status">No model server was found on this Mac. Start your local model server and search again, or choose another connection route.</p>}
              {localSearched && <button type="button" className="plain-link" disabled={Boolean(pending)} onClick={() => void findLocal()}>Search this Mac again</button>}
            </>}
        </>}
        {!source && showDirectFields && <label>{overSsh || protectedServer ? 'Server key' : 'API key'} {option.kind === 'compatible' && !protectedServer && <span className="muted">(optional)</span>}<input name="key" type="password" autoComplete="off" value={serverKey} onChange={event => { setServerKey(event.target.value);clearCatalog() }} required={option.kind !== 'compatible' || Boolean(protectedServer)} /></label>}
        {showDirectFields && (!protectedServer || catalog !== undefined) && (showCatalog ? <label>Available models<select value={model} onChange={event => { setModel(event.target.value); setListedModel(true); setError('') }}>
          <option value="" disabled>Choose a model</option>
          {catalog?.map(item => <option key={item.id} value={item.id}>{item.label && item.label !== item.id ? item.label + ' · ' + item.id : item.id}</option>)}
        </select></label> : <label>Model ID <span className="muted">(optional — found automatically)</span><input name="model" list="discovered-models" value={model} onChange={event => { setModel(event.target.value); setListedModel(false); setError('') }} />
          <datalist id="discovered-models">{!overSsh && preset?.baseUrl === baseUrl && preset.models.map(item => <option value={item} key={item} />)}</datalist></label>)}
        {pending === 'local' && <p role="status" className="muted">Finding model servers on this Mac…</p>}
        {pending === 'ssh' && <p role="status" className="muted">Looking for model servers through SSH…</p>}
        {pending === 'connect' && <p role="status" className="muted">Sending a short test to the selected model before saving this connection. No swarm agents will run.</p>}
        {pending === 'catalog' && <p className="muted" role="status">Finding available models…</p>}
        {onModels && showDirectFields && <div className="catalog-actions">
          <button type="button" className="quiet" onClick={event => { if (event.currentTarget.form) void submit(event.currentTarget.form, false) }}>
            {pending === 'catalog' ? 'Loading models…' : catalog?.length ? 'Refresh models' : 'Load models'}
          </button>
          {catalog?.length ? <button type="button" className="plain-link" onClick={() => {
            if (manual && !catalog.some(item => item.id === model)) setModel('')
            setManual(!manual)
            setError('')
          }}>{showCatalog ? 'Enter model ID' : 'Choose from catalog'}</button> : null}
        </div>}
        {option.kind === 'compatible' && <details><summary>Model options</summary>
          <label>Thinking mode<select aria-label="Thinking mode" value={mode} onChange={event => setThinking(event.target.value as 'default' | 'disabled')}>
            <option value="default">Server default</option><option value="disabled">Direct responses (vLLM / Qwen)</option>
          </select></label>
        </details>}
        {error && <p role="alert" className="callout warning">{error}</p>}
      </fieldset>
      <footer className="modal-footer"><button type="button" className="quiet" onClick={onClose} disabled={pending === 'connect'}>Cancel</button>
        <button className="primary" disabled={Boolean(pending) || Boolean(showCatalog && !model) || Boolean(overSsh && !manualSsh && !endpoint && endpoints.length > 1) || Boolean(!overSsh && !manualUrl && !local && locals.length > 1)}>{pending === 'connect' ? 'Checking model…' : option.kind === 'compatible' && !overSsh && !manualUrl && !local ? locals.length > 1 ? 'Choose a server above' : 'Find models on this Mac' : overSsh && !manualSsh && !endpoint ? endpoints.length > 1 ? 'Choose a server above' : 'Find model servers' : source ? 'Add model' : 'Connect'}<ChevronRight size={16} /></button></footer>
    </form>
  </Modal>
}

function ReconnectProvider({ provider, close, save }: { provider: Provider; close: () => void; save: (key: string) => Promise<void> }) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  return <Modal title={'Reconnect ' + provider.name} close={() => { if (!pending) close() }}>
    <form onSubmit={async event => {
      event.preventDefault()
      if (pending) return
      const key = String(new FormData(event.currentTarget).get('key') ?? '')
      setPending(true)
      setError('')
      try { await save(key) }
      catch (cause) { setError(connectionError(cause)) }
      finally { setPending(false) }
    }}>
      <div className="provider-form">
        <p className="muted">{provider.model}</p>
        <label>API key<input name="key" type="password" autoComplete="off" placeholder="Use saved key" disabled={pending} /></label>
        {error && <p role="alert" className="callout warning">{error}</p>}
      </div>
      <footer className="modal-footer"><button className="quiet" type="button" disabled={pending} onClick={close}>Cancel</button>
        <button className="primary" disabled={pending}>{pending ? 'Reconnecting…' : 'Reconnect'}</button></footer>
    </form>
  </Modal>
}
