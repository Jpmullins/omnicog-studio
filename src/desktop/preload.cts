const { contextBridge, ipcRenderer } = require('electron') as typeof import('electron')

contextBridge.exposeInMainWorld('merocosm', {
  auditReview: (command: unknown) => ipcRenderer.invoke('merocosm:audit-review', command),
  society: (command: unknown) => ipcRenderer.invoke('merocosm:society', command),
  world: (command: unknown) => ipcRenderer.invoke('merocosm:world', command),
  worldWork: (command: unknown) => ipcRenderer.invoke('merocosm:world-work', command),
  worldEvolution: (command: unknown) => ipcRenderer.invoke('merocosm:world-evolution', command),
  assistant: (command: unknown) => ipcRenderer.invoke('merocosm:assistant', command),
  snapshot: () => ipcRenderer.invoke('merocosm:snapshot'),
  workbench: (command: unknown) => ipcRenderer.invoke('merocosm:workbench', command),
  institutionControl: (command: unknown) => ipcRenderer.invoke('merocosm:institution-control', command),
  command: (command: unknown, researchTab?: unknown) => ipcRenderer.invoke('merocosm:command', command, researchTab),
  connect: (provider: unknown, key: string) => ipcRenderer.invoke('merocosm:connect', provider, key),
  providerModels: (route: unknown, key: string) => ipcRenderer.invoke('merocosm:provider-models', route, key),
  savedProvider: (command: unknown) => ipcRenderer.invoke('merocosm:saved-provider', command),
  connectWorker: (worker: unknown, token: string) => ipcRenderer.invoke('merocosm:connect-worker', worker, token),
  sshWorker: (command: unknown) => ipcRenderer.invoke('merocosm:ssh-worker', command),
  browser: (command?: unknown) => ipcRenderer.invoke('merocosm:browser', command),
  git: (command: unknown) => ipcRenderer.invoke('merocosm:git', command),
  sshModelEndpoints: (host: string) => ipcRenderer.invoke('merocosm:ssh-model-endpoints', host),
  sshHosts: () => ipcRenderer.invoke('merocosm:ssh-hosts'),
  chatgpt: (command: unknown) => ipcRenderer.invoke('merocosm:chatgpt', command),
  exportPlugin: (grant?: unknown) => ipcRenderer.invoke('merocosm:export-plugin', grant),
  openPlugin: () => ipcRenderer.invoke('merocosm:open-plugin'),
  observe: (command: unknown) => ipcRenderer.invoke('merocosm:observe', command),
  mcpApps: (command: unknown) => ipcRenderer.invoke('merocosm:mcp-apps', command),
  mcpShare: (command: unknown) => ipcRenderer.invoke('merocosm:mcp-share', command),
  onMcpApps: (listener: (servers: unknown) => void) => {
    const handler = (_event: unknown, servers: unknown) => listener(servers)
    ipcRenderer.on('merocosm:mcp-apps-state', handler)
    return () => ipcRenderer.removeListener('merocosm:mcp-apps-state', handler)
  },
  agUi: (command: unknown) => ipcRenderer.invoke('merocosm:ag-ui', command),
  chooseCodingRepository: () => ipcRenderer.invoke('merocosm:choose-coding-repository'),
  watchState: (listener: () => void) => {
    const wrapped = () => listener()
    ipcRenderer.on('merocosm:state', wrapped)
    return () => ipcRenderer.removeListener('merocosm:state', wrapped)
  },
  onBrowser: (listener: (state: unknown) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, state: unknown) => listener(state)
    ipcRenderer.on('merocosm:browser-update', wrapped)
    return () => ipcRenderer.removeListener('merocosm:browser-update', wrapped)
  },
})
