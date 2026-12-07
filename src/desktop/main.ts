import { AuditReviews } from './audit-review.js'
import { SshModelDiscovery } from './ssh-model-discovery.js'
import { societyCommand } from '../shared/society.js'
import { worldCommand } from '../shared/world.js'
import type { WorldResult } from '../shared/world.js'
import { worldWorkCommand } from '../shared/world-work.js'
import { worldEvolutionCommand } from "../shared/world-evolution.js"
import type { WorldWorkResult } from '../shared/world-work.js'
import { GameBrowser } from './game-browser.js'
import type { SocietyResult } from '../shared/society.js'
import { assistantCommand } from '../shared/assistant.js'
import type { AssistantResult } from '../shared/assistant.js'
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { on } from 'node:events'
import { mkdir, readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { app, BrowserWindow, ipcMain, dialog, protocol, shell } from 'electron'
import type { IpcMainInvokeEvent } from 'electron'
import { commandSchema, providerCatalogKeySchema, providerRouteSchema, providerSchema, savedProviderCommandSchema } from '../shared/protocol.js'
import type { BrowserCommand, Provider, ProviderModel, ProviderRoute, Result, SavedProviderResult, Snapshot } from '../shared/protocol.js'
import { call, dataDirectory } from '../daemon/transport.js'
import { EmbeddedBrowser } from './browser.js'
import { WorkbenchSession } from './workbench-session.js'
import { InstitutionControl } from '../shared/institution-client.js'
import { ResearchBrowser } from './research-browser.js'
import { Vault } from './vault.js'
import { GitWorkspace } from './git.js'
import { gitCommandSchema } from '../shared/git.js'
import { Tunnels } from './tunnels.js'
import { ProviderTunnels } from './provider-tunnels.js'
import { ChatgptPlan } from './chatgpt.js'
import { authorize } from './oauth.js'
import { chatgptCommandSchema } from '../shared/chatgpt-plan.js'
import { observerCommandSchema } from "@omnicog/core/shared/observation"
import { LiveObserver } from './observer.js'
import { appCommandSchema } from "@omnicog/core/shared/mcp-apps"
import { appScheme, McpApps } from './mcp-apps.js'
import { McpConnectionStore } from './mcp-connections.js'
import { DesktopSwarmMcp } from './swarm-mcp.js'
import type { SelectedRepository } from "@omnicog/core/shared/coding"
import { agUiCommandSchema } from '../shared/ag-ui.js'
import type { AgUiConnection } from '../shared/ag-ui.js'
import { sshWorkerCommand, workerSchema } from "@omnicog/core/shared/workers"
import type { SshWorkerLaunch, WorkerConfig } from "@omnicog/core/shared/workers"
import { startSshWorker } from './ssh-worker.js'
import type { SshWorkerSession } from './ssh-worker.js'
import { mcpShareCommand, swarmViewGrant } from "@omnicog/core/shared/mcp-swarm"
import type { McpShareConnection, SwarmViewGrant } from "@omnicog/core/shared/mcp-swarm"
import { flatRosterTimeout, swarmPlanningTimeout, swarmSizeTimeout, swarmTeamLimits } from "@omnicog/core/shared/topology"
import { pluginDetailsUrl, writeMarketplace } from './plugin-export.js'
import type { PluginRuntime } from './plugin-export.js'

protocol.registerSchemesAsPrivileged([{ scheme: appScheme, privileges: { standard: true, secure: true } }])

const uiPath = fileURLToPath(new URL('../../../dist/index.html', import.meta.url))
const directory = dataDirectory()
const socket = join(directory, 'omnicog.sock')
const daemon = <T,>(path: string, payload?: unknown, timeoutMs?: number) => call<T>(path, payload, socket, timeoutMs)
const vault = new Vault(join(directory, 'credentials.json'))
const tunnels = new Tunnels()
const sshModelDiscovery = new SshModelDiscovery(tunnels)
const providerTunnels = new ProviderTunnels({
  open: ssh => tunnels.open(ssh), close: port => tunnels.close(port),
  install: (provider, key) => daemon('/connect', { provider, key }),
  unavailable: id => daemon('/drop-tunnel', { id }),
})
const providerSecrets = new Map<string, string>()
const workerPorts = new Map<string, number>()
const workerSecrets = new Map<string, string>()
const remoteWorkerKeys = new Map<string, string>()
const remoteWorkers = new Map<string, SshWorkerSession>()
const remoteWorkerStarts = new Map<string, { id: string; cancel: AbortController }>()
let quitting = false
const chatgpt = new ChatgptPlan(directory, {
  vault,
  authorize: (build, signal) => authorize(build, signal, url => shell.openExternal(url)),
  install: (provider, credential) => daemon('/connect', { provider, ...credential }),
  updateCredential: (id, credential) => daemon('/chatgpt-credential', { id, credential }),
})
let chatgptStartupError = ''
const observation = new LiveObserver()
const auditReviews = new AuditReviews()
let workbench: WorkbenchSession
const institutionControl = new InstitutionControl()
let worker: ChildProcess | undefined
let window: BrowserWindow | undefined
let browser: EmbeddedBrowser | undefined
let git: GitWorkspace | undefined
let exportedMarketplace: string | undefined
const researchBrowser = new ResearchBrowser(async ({ url, fields, signedIn }, signal) => {
  if (!window || signal.aborted) return false
  const result = await dialog.showMessageBox(window, {
    signal, type: 'question', buttons: ['Cancel', 'Send request'], defaultId: 0, cancelId: 0, noLink: true,
    title: 'Review browser form submission', message: 'Send this form to ' + new URL(url).host + '?',
    detail: ['POST ' + url, signedIn ? 'Uses your signed-in Browser session.' : 'Uses an anonymous research session.', fields.length ? fields.join('\n') : 'This form has no fields.'].join('\n\n'),
  })
  return result.response === 1
})
const mcpApps = new McpApps(async ({ server, url, name, args, app: appTool, swarm, signal }) => {
  if (!window || signal?.aborted) return false
  const parameters = swarm ? JSON.stringify(args) : JSON.stringify(args, null, 2)
  const result = await dialog.showMessageBox(window, {
    signal, type: 'question', buttons: ['Decline', 'Run tool'], defaultId: 0, cancelId: 0,
    title: swarm ? 'Swarm tool request' : appTool ? 'MCP App tool request' : 'MCP tool request',
    message: (swarm ? swarm.agent + ' requests ' : 'Run ') + name + ' on ' + server + '?',
    detail: (swarm ? swarm.title + '\n' : '') + url + '\n\n' + (!swarm && parameters.length > 1800 ? parameters.slice(0, 1800) + '\n…' : parameters),
  })
  return result.response === 1
}, url => shell.openExternal(url), {
  store: new McpConnectionStore(join(directory, 'mcp-connections.json'), vault),
  changed: servers => { if (window && !window.isDestroyed()) window.webContents.send('omnicog:mcp-apps-state', servers) },
}, async ({ service, message, question, choices, signal }) => {
  if (!window || signal.aborted) return
  const decline = choices.findIndex(choice => choice.id === 'DENY_ONCE')
  const buttons = choices.map(choice => choice.label)
  if (decline < 0) buttons.unshift('Cancel')
  const answer = await dialog.showMessageBox(window, {
    signal, type: 'question', title: 'Google ' + service + ' approval', noLink: true,
    message: question || 'Review Google ' + service + ' access', detail: message,
    buttons, defaultId: Math.max(0, decline), cancelId: Math.max(0, decline),
  })
  return choices[answer.response - (decline < 0 ? 1 : 0)]?.id
})
const swarmMcp = new DesktopSwarmMcp(mcpApps)
const gameBrowser = new GameBrowser()

function fromApp(event: IpcMainInvokeEvent): void {
  if (event.sender !== window?.webContents || event.senderFrame?.url !== pathToFileURL(uiPath).href) {
    throw new Error('This request did not come from the Omnicog interface.')
  }
}

async function startDaemon() {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  worker = spawn(process.execPath, [fileURLToPath(new URL('../daemon/server.js', import.meta.url))], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', OMNICOG_DATA_DIR: directory },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  })
  const child = worker
  const startup = AbortSignal.timeout(45_000)
  const messages = on(child, 'message', { close: ['disconnect', 'exit'], signal: startup })
  child.once('disconnect', () => researchBrowser.close())
  child.once('disconnect', () => swarmMcp.close())
  child.once('disconnect', () => gameBrowser.close())
  child.on('message', message => {
    if (message && typeof message === 'object' && 'type' in message) {
      if (message.type === 'runtime-ready') return
      if (message.type === 'state-changed') {
        if (window && !window.isDestroyed()) window.webContents.send('omnicog:state')
        return
      }
    }
    void researchBrowser.receive(message, result => { if (child.connected) child.send(result, () => undefined) })
    void swarmMcp.receive(message, result => { if (child.connected) child.send(result, () => undefined) })
    gameBrowser.receive(message, result => { if (child.connected) child.send(result, () => undefined) })
  })
  let ready = false
  try {
    for await (const [message] of messages) {
      if (message?.type !== 'runtime-ready') continue
      ready = true
      break
    }
  } catch (cause) {
    if (startup.aborted) throw new Error('The local runtime took too long to start.', { cause })
    throw cause
  }
  if (!ready) throw new Error('The local runtime exited during startup.')
  const snapshot = await daemon<Snapshot>('/snapshot', undefined, 15_000)
  for (const provider of snapshot.providers) {
    if (provider.kind === 'openai-plan') continue
    const key = providerSecrets.get(provider.id) ?? await vault.get(provider.id).catch(() => '')
    if (provider.ssh && (key || !provider.credentialRequired)) {
      void connectProvider(provider, key, true).catch(() => undefined)
    } else if (key) await daemon('/connect', { provider, key })
  }
  try { await chatgpt.restore(snapshot.providers) }
  catch (error) { chatgptStartupError = (error as Error).message }
  for (const worker of snapshot.workers) {
    const { id, baseUrl, ssh, launch } = worker
    if (launch) continue
    void vault.get('worker:' + id).then(token => token ? connectWorker({ id, baseUrl, ssh }, token) : undefined).catch(() => undefined)
  }
  void (async () => {
    for (const { id, launch } of snapshot.workers) {
      if (launch) await launchSshWorker(id, launch, randomUUID()).catch(() => undefined)
    }
  })()
}

async function connectProvider(provider: Provider, key: string, retryInitial = false) {
  if (!provider.ssh) {
    await providerTunnels.remove(provider.id)
    return daemon('/connect', { provider, key })
  }
  if (provider.kind !== 'compatible') throw new Error('SSH forwarding requires a compatible endpoint.')
  return providerTunnels.connect(provider, key, retryInitial)
}

async function saveApiProvider(provider: Provider, key: string): Promise<Result> {
  // Verify access before saving a profile or replacing its working tunnel/key.
  try {
    if (provider.kind === 'openai-plan') throw new Error('Use the ChatGPT account connection.')
    await loadModelCatalog({ kind: provider.kind, baseUrl: provider.baseUrl, ssh: provider.ssh }, key)
  }
  catch (cause) {
    // Some compatible servers support inference without publishing a catalog.
    if (!(cause instanceof Error) || !/HTTP (404|405)\b/.test(cause.message)) throw cause
  }
  const { ssh, ...direct } = provider
  const probe = ssh ? await tunnels.open(ssh) : undefined
  try {
    await daemon('/provider-check', { provider: probe ? { ...direct, baseUrl: probe.url } : direct, key }, 35_000)
  } finally { if (probe) tunnels.close(probe.port) }
  await connectProvider(provider, key)
  if (key) providerSecrets.set(provider.id, key)
  else providerSecrets.delete(provider.id)
  const remembered = await vault.update(provider.id, key).catch(() => false)
  return { message: key && !remembered ? 'Connected for this session. The API key could not be saved to the system keyring.' : 'Model checked and connected.' }
}

async function loadModelCatalog({ ssh, ...provider }: ProviderRoute, key: string) {
  if (ssh && provider.kind !== 'compatible') throw new Error('SSH forwarding requires a compatible endpoint.')
  const tunnel = ssh ? await tunnels.open(ssh) : undefined
  try {
    return await daemon<ProviderModel[]>('/provider-models', {
      provider: tunnel ? { ...provider, baseUrl: tunnel.url } : provider, key,
    }, 25_000)
  } finally { if (tunnel) tunnels.close(tunnel.port) }
}

async function connectWorker(config: WorkerConfig, token: string, signal?: AbortSignal): Promise<Result> {
  const tunnel = config.ssh ? await tunnels.open({ ...config.ssh, path: '/' }) : undefined
  try {
    signal?.throwIfAborted()
    const result = await daemon<Result>('/workers/connect', { worker: config, token, forwardedUrl: tunnel?.url })
    tunnels.close(workerPorts.get(config.id) ?? -1)
    workerPorts.delete(config.id)
    if (tunnel) {
      workerPorts.set(config.id, tunnel.port)
      const disconnected = () => {
        if (workerPorts.get(config.id) !== tunnel.port) return
        workerPorts.delete(config.id)
        void daemon('/workers/disconnected', { id: config.id }).catch(() => undefined)
      }
      tunnel.child.once('exit', disconnected)
      if (tunnel.child.exitCode !== null || tunnel.child.signalCode !== null) disconnected()
    }
    workerSecrets.set(config.id, token)
    return result
  } catch (cause) {
    if (tunnel) tunnels.close(tunnel.port)
    throw cause
  }
}

async function launchSshWorker(id: string, launch: SshWorkerLaunch, attempt: string, enteredKey?: string): Promise<Result> {
  if (quitting) throw new Error('Omnicog is closing.')
  if (remoteWorkerStarts.has(attempt) || [...remoteWorkerStarts.values()].some(start => start.id === id)) {
    throw new Error('This SSH worker is already starting.')
  }
  const cancel = new AbortController()
  remoteWorkerStarts.set(attempt, { id, cancel })
  let session: SshWorkerSession | undefined
  try {
    const key = launch.provider?.requiresKey ? enteredKey || remoteWorkerKeys.get(id) || await vault.get('worker-model:' + id).catch(() => '') : ''
    if (launch.provider?.requiresKey && !key) throw new Error('Enter the SSH worker’s model API key.')
    session = await startSshWorker(launch, key, join(directory, 'ssh-worker-runtimes'), cancel.signal)
    const active = session
    const ssh = { host: launch.host, destinationPort: session.port }
    await connectWorker({ id, baseUrl: 'http://127.0.0.1', ssh, launch }, session.token, cancel.signal)
    const previous = remoteWorkers.get(id)
    remoteWorkers.set(id, active)
    previous?.close()
    active.onExit(() => {
      if (remoteWorkers.get(id) !== active) return
      remoteWorkers.delete(id)
      const port = workerPorts.get(id)
      workerPorts.delete(id)
      workerSecrets.delete(id)
      if (port !== undefined) tunnels.close(port)
      void daemon('/workers/disconnected', { id }).catch(() => undefined)
    })
    if (key) remoteWorkerKeys.set(id, key)
    else remoteWorkerKeys.delete(id)
    const saved = await vault.update('worker-model:' + id, key).catch(() => false)
    return { message: key && !saved ? 'SSH worker is ready. Its model API key is available for this session.' : 'SSH worker is ready.' }
  } catch (cause) {
    session?.close()
    if (cancel.signal.aborted) throw new Error('SSH worker startup canceled.')
    throw cause
  } finally { remoteWorkerStarts.delete(attempt) }
}

async function linuxRendererExited(pid: number): Promise<boolean> {
  try {
    const status = await readFile('/proc/' + pid + '/status', 'utf8')
    return /^State:\s+[ZXx]\s/m.test(status)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false
    try { process.kill(pid, 0); return false }
    catch (cause) { return (cause as NodeJS.ErrnoException).code === 'ESRCH' }
  }
}

function recoverWorkspace(view: BrowserWindow, recovery: { lastReload: number }) {
  const contents = view.webContents
  let asking = false
  let reloading = false
  const available = () => !quitting && !view.isDestroyed() && window === view

  async function reload(replace: boolean) {
    recovery.lastReload = Date.now()
    reloading = true
    try {
      if (replace) openWindow(view, recovery)
      else await view.loadFile(uiPath)
    } catch (error) { console.error('Could not reload the workspace.', (error as Error).message) }
    finally { reloading = false }
  }

  function recover(replace: boolean, needsApproval: boolean) {
    if (!available() || asking) return
    mcpApps.resetViewSessions()
    void browser?.command({ type: 'bounds', bounds: null }).catch(() => undefined)
    if (!needsApproval && Date.now() - recovery.lastReload >= 30_000) {
      void reload(replace)
      return
    }
    asking = true
    void dialog.showMessageBox(view, {
      type: 'error', title: 'Restore Omnicog workspace', message: 'The workspace display stopped.',
      detail: 'Reload the workspace to reconnect to the local swarm runtime.',
      buttons: ['Reload workspace', 'Close window'], defaultId: 0, cancelId: 1, noLink: true,
    }).then(answer => {
      if (!available()) return
      if (answer.response === 0) void reload(replace)
      else view.close()
    }).catch(error => console.error('Could not show the workspace recovery dialog.', error.message))
      .finally(() => { asking = false })
  }

  contents.on('render-process-gone', (_event, details) => {
    if (details.reason !== 'clean-exit') recover(false, details.reason === 'launch-failed')
  })
  if (process.platform !== 'linux') return
  // Chromium can retain the PID of a dead renderer without reporting its exit.
  let checking = false
  const check = setInterval(async () => {
    if (!available() || asking || reloading || checking || contents.isCrashed()) return
    const pid = contents.getOSProcessId()
    if (pid <= 0) return
    checking = true
    const exited = await linuxRendererExited(pid)
    checking = false
    if (exited && available() && !reloading && !contents.isCrashed() && contents.getOSProcessId() === pid) recover(true, false)
  }, 2000)
  check.unref()
  view.once('closed', () => clearInterval(check))
}

function openWindow(previous?: BrowserWindow, recovery = { lastReload: -Infinity }) {
  const wasMaximized = previous?.isMaximized()
  const wasFullScreen = previous?.isFullScreen()
  const view = new BrowserWindow({
    width: 1440, height: 960, minWidth: 900, minHeight: 650, backgroundColor: '#f7f8f4',
    ...previous?.getNormalBounds(), title: 'Omnicog',
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      preload: fileURLToPath(new URL('./preload.cjs', import.meta.url)),
    },
  })
  window = view
  if (browser) browser.setWindow(view)
  else browser = new EmbeddedBrowser(view)
  if (git) git.setWindow(view)
  else git = new GitWorkspace(view, vault, directory, async runId => {
    const result = await daemon<Result>('/command', { type: 'verifiedCodingPatch', runId })
    if (!result.verifiedPatch) throw new Error('This swarm has no verified patch.')
    return result.verifiedPatch
  })
  recoverWorkspace(view, recovery)
  view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  view.webContents.on('will-navigate', event => event.preventDefault())
  view.webContents.on('will-frame-navigate', event => {
    if (event.isMainFrame) return
    const from = event.initiator?.url
    if (event.url.startsWith(appScheme + '://') && from === pathToFileURL(uiPath).href) return
    if (event.url === 'about:srcdoc' && from?.startsWith(appScheme + '://')) return
    if (event.url === 'about:blank' && (from === pathToFileURL(uiPath).href || from?.startsWith(appScheme + '://'))) return
    event.preventDefault()
  })
  view.on('closed', () => {
    if (window !== view) return
    auditReviews.close()
    workbench.closeWindow()
    institutionControl.disconnect()
    browser?.close()
    browser = undefined
    git?.close()
    git = undefined
    void mcpApps.close()
    swarmMcp.close()
    window = undefined
  })
  if (wasMaximized) view.maximize()
  if (wasFullScreen) view.setFullScreen(true)
  previous?.destroy()
  void view.loadFile(uiPath).catch(error => console.error('Could not load the workspace.', error.message))
  if (!previous) void mcpApps.restore()
}

async function exportPlugin(grant: SwarmViewGrant): Promise<{ directory?: string }> {
  if (!window) return {}
  if (grant.runId || grant.workspaceId) {
    const snapshot = await daemon<Snapshot>('/snapshot')
    if (grant.runId && !snapshot.runs.some(run => run.id === grant.runId)) throw new Error('Choose an available swarm to share.')
    if (grant.workspaceId && !snapshot.workspaces.some(view => view.id === grant.workspaceId)) throw new Error('Choose an available saved view.')
  }
  const choice = await dialog.showOpenDialog(window, {
    title: 'Choose where to save the Omnicog marketplace', properties: ['openDirectory', 'createDirectory'],
  })
  if (choice.canceled || !choice.filePaths[0]) return {}
  const appImage = process.platform === 'linux' && process.env.APPIMAGE && isAbsolute(process.env.APPIMAGE)
    ? process.env.APPIMAGE : undefined
  const extracted = Boolean(appImage && (process.env.APPIMAGE_EXTRACT_AND_RUN === '1' || process.env.APPDIR?.includes('/appimage_extracted_')))
  const runtime: PluginRuntime = appImage ? { kind: 'appImage', executable: appImage, extract: extracted } : {
    kind: 'electron', executable: process.execPath, cli: fileURLToPath(new URL('../daemon/cli.js', import.meta.url)),
  }
  const exported = await writeMarketplace(choice.filePaths[0], { version: app.getVersion(), dataDirectory: directory, runtime, grant })
  exportedMarketplace = exported.marketplacePath
  return { directory: exported.directory }
}

if (process.argv.includes('--omnicog-mcp')) {
  void import('../daemon/mcp.js').then(({ runMcp }) => runMcp(() => app.exit())).catch(error => {
    console.error((error as Error).message)
    app.exit(1)
  })
} else if (app.isPackaged && app.commandLine.hasSwitch('no-sandbox')) {
  const message = process.env.APPIMAGE
    ? 'Omnicog requires Chromium’s sandbox. On Ubuntu or Debian, install the Omnicog Debian package. On other Linux distributions, use the AppImage in a session that supports the Chromium sandbox.'
    : 'Omnicog requires Chromium’s sandbox. Start Omnicog with its standard launcher.'
  console.error(message)
  dialog.showErrorBox('Could not open Omnicog', message)
  app.exit(1)
} else if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore()
    window?.focus()
  })
  ipcMain.handle('omnicog:snapshot', event => {
    fromApp(event)
    return daemon<Snapshot>('/snapshot')
  })
  ipcMain.handle('omnicog:workbench', (event, command: unknown) => {
    fromApp(event)
    return workbench.command(command)
  })
  ipcMain.handle('omnicog:institution-control', (event, command: unknown) => {
    fromApp(event)
    return institutionControl.command(command)
  })
  ipcMain.handle('omnicog:observe', (event, command: unknown) => {
    fromApp(event)
    return observation.command(observerCommandSchema.parse(command))
  })
  ipcMain.handle('omnicog:audit-review', (event, value: unknown) => { fromApp(event);return auditReviews.command(value) })
  ipcMain.handle('omnicog:society', (event, value: unknown) => {
    fromApp(event)
    const command = societyCommand.parse(value)
    return daemon<SocietyResult>(['inspectAdaptive', 'configureAdaptive', 'disableAdaptive'].includes(command.type) ? '/society-adaptive' : '/society', command)
  })
  ipcMain.handle('omnicog:assistant', (event, value: unknown) => {
    fromApp(event)
    return daemon<AssistantResult>('/assistant', assistantCommand.parse(value))
  })
  ipcMain.handle('omnicog:world', (event, value: unknown) => {
    fromApp(event)
    return daemon<WorldResult>('/world', worldCommand.parse(value))
  })
  ipcMain.handle('omnicog:world-evolution', (event, value: unknown) => {
    fromApp(event)
    return call('/world-evolution', worldEvolutionCommand.parse(value))
  })
  ipcMain.handle('omnicog:world-work', async (event, value: unknown) => {
    fromApp(event)
    const command = worldWorkCommand.parse(value)
    const result = await daemon<WorldWorkResult>('/world-work', command)
    if (command.type === 'play' && result.file) {
      await gameBrowser.play(result.file.text)
      return {}
    }
    return result
  })
  ipcMain.handle('omnicog:mcp-apps', (event, command: unknown) => {
    fromApp(event)
    return mcpApps.command(appCommandSchema.parse(command))
  })
  ipcMain.handle('omnicog:mcp-share', (event, value: unknown) => {
    fromApp(event)
    return daemon<{ connection?: McpShareConnection }>('/mcp-share', mcpShareCommand.parse(value))
  })
  ipcMain.handle('omnicog:ag-ui', (event, value: unknown) => {
    fromApp(event)
    return daemon<{ connection?: AgUiConnection }>('/ag-ui-connection', agUiCommandSchema.parse(value))
  })
  ipcMain.handle('omnicog:choose-coding-repository', async event => {
    fromApp(event)
    if (!window) return undefined
    const selected = await dialog.showOpenDialog(window, { title: 'Choose a Git repository for the swarm', properties: ['openDirectory'] })
    if (selected.canceled || !selected.filePaths[0]) return undefined
    return daemon<SelectedRepository>('/inspect-repository', { directory: selected.filePaths[0] })
  })
  ipcMain.handle('omnicog:command', async (event, value: unknown, researchTab?: unknown) => {
    fromApp(event)
    const command = commandSchema.parse(value)
    if (command.type === 'removeWorker' && [...remoteWorkerStarts.values()].some(start => start.id === command.id)) {
      throw new Error('Wait for the SSH worker to start or cancel its startup before removing it.')
    }
    if (command.type === 'removeProvider') {
      const snapshot = await daemon<Snapshot>('/snapshot')
      if (snapshot.providers.some(provider => provider.id === command.id && provider.kind === 'openai-plan')) {
        throw new Error('Sign out from the ChatGPT account in Connections.')
      }
    }
    let grant: string | undefined
    const launch = command.type === 'launchSwarm' || command.type === 'launchCsvSwarm'
    if (launch && command.mcpGrant) throw new Error('Authorize the tool from the swarm configuration.')
    if (command.type === 'launchSwarm') {
      if (command.researchGrant) throw new Error('Choose a browser tab to authorize signed-in research.')
      if (command.research?.signedIn) {
        if (!browser || typeof researchTab !== 'string') throw new Error('Start signed-in research from the signed-in page in Browser.')
        grant = researchBrowser.grantSession(await browser.researchSession(researchTab, command.research.seeds[0]))
        command.researchGrant = grant
      }
    }
    if (launch && command.liveMcpTool) {
      try { command.mcpGrant = swarmMcp.grant(command.liveMcpTool) }
      catch (cause) {
        if (grant) researchBrowser.releaseGrant(grant)
        throw cause
      }
    }
    let timeout: number | undefined
    if (command.type === 'launchSwarm') {
      const teamSize = command.teamSize ?? command.execution?.teamSize
      const sizing = teamSize === undefined ? swarmSizeTimeout : 0
      const margin = 15_000
      if (command.research || command.repository || (teamSize !== undefined && teamSize <= swarmTeamLimits.flat)) {
        const rosterSize = Math.min(teamSize ?? swarmTeamLimits.flat, swarmTeamLimits.flat)
        const codingSetup = command.repository ? 270_000 : 0
        timeout = codingSetup + sizing + 2 * flatRosterTimeout(rosterSize) + margin
      } else timeout = sizing + swarmPlanningTimeout(teamSize ?? swarmTeamLimits.grouped) + margin
    }
    const result = await daemon<Result>('/command', command, timeout).catch(error => {
      if (grant) researchBrowser.releaseGrant(grant)
      if (launch && command.mcpGrant) swarmMcp.release(command.mcpGrant.id)
      throw error
    })
    if (command.type === 'removeProvider') {
      await providerTunnels.remove(command.id)
      // A recovery request already in flight must not recreate the removed profile.
      await daemon('/command', command)
      providerSecrets.delete(command.id)
      await vault.update(command.id, '')
    }
    if (command.type === 'removeWorker') {
      const managed = remoteWorkers.get(command.id)
      remoteWorkers.delete(command.id)
      managed?.close()
      tunnels.close(workerPorts.get(command.id) ?? -1)
      workerPorts.delete(command.id)
      workerSecrets.delete(command.id)
      remoteWorkerKeys.delete(command.id)
      await Promise.all([vault.update('worker:' + command.id, ''), vault.update('worker-model:' + command.id, '')])
    }
    return result
  })
  ipcMain.handle('omnicog:connect', async (event, value: unknown, secret: unknown) => {
    fromApp(event)
    const provider = providerSchema.parse(value)
    if (provider.kind === 'openai-plan') throw new Error('Use Continue with ChatGPT for a plan connection.')
    if (typeof secret !== 'string' || secret.length > 8192) throw new Error('Enter a valid API key.')
    return saveApiProvider(provider, secret.trim())
  })
  ipcMain.handle('omnicog:ssh-model-endpoints', (event, host: unknown) => { fromApp(event); if (typeof host !== 'string') throw new Error('Choose an SSH host.'); return sshModelDiscovery.find(host) })
  ipcMain.handle('omnicog:provider-models', (event, value: unknown, secret: unknown) => {
    fromApp(event)
    return loadModelCatalog(providerRouteSchema.parse(value), providerCatalogKeySchema.parse(secret))
  })
  ipcMain.handle('omnicog:saved-provider', async (event, value: unknown): Promise<SavedProviderResult> => {
    fromApp(event)
    const command = savedProviderCommandSchema.parse(value)
    const source = await daemon<Provider>('/provider-profile', { id: command.id })
    if (source.kind === 'openai-plan') throw new Error('Choose a model from the ChatGPT account in Connections.')
    const key = (command.type === 'reconnect' && command.key) || providerSecrets.get(source.id) || await vault.get(source.id).catch(() => '')
    if (!key && (source.kind !== 'compatible' || source.credentialRequired)) {
      throw new Error(command.type === 'reconnect' ? 'Enter the API key for this connection.' : 'Reconnect this provider with its API key first.')
    }
    if (command.type === 'reconnect') return saveApiProvider(source, key)
    if (command.type === 'models') return { models: await loadModelCatalog({ kind: source.kind, baseUrl: source.baseUrl, ssh: source.ssh }, key) }
    const name = command.name ?? source.name.slice(0, 40) + ' · ' + command.model.slice(0, 57)
    const providerId = randomUUID()
    return { ...await saveApiProvider({ ...source, id: providerId, name, model: command.model,
      thinking: command.thinking === 'default' ? undefined : command.thinking ?? source.thinking }, key), providerId }
  })
  ipcMain.handle('omnicog:connect-worker', async (event, value: unknown, secret: unknown) => {
    fromApp(event)
    const config = workerSchema.parse(value)
    if (config.launch || remoteWorkers.has(config.id)) throw new Error('Reconnect this worker through Start over SSH.')
    if (typeof secret !== 'string' || secret.length > 256) throw new Error('Enter a valid worker token.')
    const token = secret.trim() || workerSecrets.get(config.id) || await vault.get('worker:' + config.id)
    if (!token) throw new Error('Enter the worker pairing token.')
    const result = await connectWorker(config, token)
    const saved = await vault.update('worker:' + config.id, token)
    return { ...result, message: saved ? result.message : 'Worker connected for this session. The system keyring is unavailable.' }
  })
  ipcMain.handle('omnicog:ssh-worker', async (event, value: unknown): Promise<Result> => {
    fromApp(event)
    const command = sshWorkerCommand.parse(value)
    if (command.type === 'cancel') {
      remoteWorkerStarts.get(command.attempt)?.cancel.abort()
      return {}
    }
    if (command.key && !command.launch.provider) throw new Error('Choose a model endpoint before supplying its API key.')
    const launch = command.launch.provider && command.key
      ? { ...command.launch, provider: { ...command.launch.provider, requiresKey: true } } : command.launch
    return launchSshWorker(command.id ?? randomUUID(), launch, command.attempt, command.key)
  })
  ipcMain.handle('omnicog:browser', (event, command?: BrowserCommand) => {
    fromApp(event)
    return browser?.command(command)
  })
  ipcMain.handle('omnicog:git', async (event, command: unknown) => {
    fromApp(event)
    const input = gitCommandSchema.parse(command)
    if (input.type === 'useForSwarm') {
      const status = await git?.command({ type: 'refresh' })
      if (!status?.status?.directory) throw new Error('Open or clone a repository first.')
      return { ...status, selectedRepository: await daemon<SelectedRepository>('/inspect-repository', { directory: status.status.directory }) }
    }
    return git?.command(input)
  })
  ipcMain.handle('omnicog:ssh-hosts', event => {
    fromApp(event)
    return tunnels.hosts()
  })
  ipcMain.handle('omnicog:chatgpt', (event, command: unknown) => {
    fromApp(event)
    const input = chatgptCommandSchema.parse(command)
    if (input.type === 'usage') return shell.openExternal('https://chatgpt.com/settings/usage').then(() => chatgpt.command({ type: 'list' }))
    if (chatgptStartupError) throw new Error(chatgptStartupError)
    return chatgpt.command(input)
  })
  ipcMain.handle('omnicog:export-plugin', (event, grant: unknown) => {
    fromApp(event)
    return exportPlugin(swarmViewGrant.parse(grant ?? {}))
  })
  ipcMain.handle('omnicog:open-plugin', event => {
    fromApp(event)
    if (!exportedMarketplace) throw new Error('Export a marketplace first.')
    return shell.openExternal(pluginDetailsUrl(exportedMarketplace)).catch(() => {
      throw new Error('Could not open ChatGPT Desktop. You can add the exported marketplace from the ChatGPT plugin directory.')
    })
  })
  void app.whenReady().then(async () => {
    protocol.handle(appScheme, request => mcpApps.handleProxy(request))
    await startDaemon()
    try { workbench = new WorkbenchSession(join(directory, 'workbench.sqlite')) }
    catch (error) {
      console.error('Could not open workspace history.', (error as Error).message)
      workbench = new WorkbenchSession(undefined, 'Workspace history could not be opened. New view changes will be kept until you quit.')
    }
    openWindow()
    void chatgpt.refresh().catch(() => undefined)
    setInterval(() => { void chatgpt.refresh().catch(() => undefined) }, 30_000).unref()
    app.on('activate', () => { if (!window) openWindow() })
  }).catch(error => {
    dialog.showErrorBox('Could not open Omnicog', error.message)
    app.quit()
  })
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
  app.on('before-quit', () => {
    quitting = true
    auditReviews.close()
    researchBrowser.close()
    for (const start of remoteWorkerStarts.values()) start.cancel.abort()
    for (const session of remoteWorkers.values()) session.close()
    remoteWorkers.clear()
    void providerTunnels.close()
    sshModelDiscovery.close()
    tunnels.close()
    observation.disconnect()
    chatgpt.cancel()
    worker?.kill()
  })
  app.on('will-quit', () => workbench?.close())
}
