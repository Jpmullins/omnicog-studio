const { contextBridge, ipcRenderer } = require('electron') as typeof import('electron')

contextBridge.exposeInMainWorld('omnicog', {
  auditReview: (command: unknown) => ipcRenderer.invoke('omnicog:audit-review', command),
  society: (command: unknown) => ipcRenderer.invoke('omnicog:society', command),
  world: (command: unknown) => ipcRenderer.invoke('omnicog:world', command),
  worldWork: (command: unknown) => ipcRenderer.invoke('omnicog:world-work', command),
  worldEvolution: (command: unknown) => ipcRenderer.invoke('omnicog:world-evolution', command),
  assistant: (command: unknown) => ipcRenderer.invoke('omnicog:assistant', command),
  snapshot: () => ipcRenderer.invoke('omnicog:snapshot'),
  workbench: (command: unknown) => ipcRenderer.invoke('omnicog:workbench', command),
  institutionControl: (command: unknown) => ipcRenderer.invoke('omnicog:institution-control', command),
  command: (command: unknown, researchTab?: unknown) => ipcRenderer.invoke('omnicog:command', command, researchTab),
  connect: (provider: unknown, key: string) => ipcRenderer.invoke('omnicog:connect', provider, key),
  providerModels: (route: unknown, key: string) => ipcRenderer.invoke('omnicog:provider-models', route, key),
  savedProvider: (command: unknown) => ipcRenderer.invoke('omnicog:saved-provider', command),
  connectWorker: (worker: unknown, token: string) => ipcRenderer.invoke('omnicog:connect-worker', worker, token),
  sshWorker: (command: unknown) => ipcRenderer.invoke('omnicog:ssh-worker', command),
  browser: (command?: unknown) => ipcRenderer.invoke('omnicog:browser', command),
  git: (command: unknown) => ipcRenderer.invoke('omnicog:git', command),
  sshModelEndpoints: (host: string) => ipcRenderer.invoke('omnicog:ssh-model-endpoints', host),
  sshHosts: () => ipcRenderer.invoke('omnicog:ssh-hosts'),
  chatgpt: (command: unknown) => ipcRenderer.invoke('omnicog:chatgpt', command),
  exportPlugin: (grant?: unknown) => ipcRenderer.invoke('omnicog:export-plugin', grant),
  openPlugin: () => ipcRenderer.invoke('omnicog:open-plugin'),
  observe: (command: unknown) => ipcRenderer.invoke('omnicog:observe', command),
  mcpApps: (command: unknown) => ipcRenderer.invoke('omnicog:mcp-apps', command),
  mcpShare: (command: unknown) => ipcRenderer.invoke('omnicog:mcp-share', command),
  onMcpApps: (listener: (servers: unknown) => void) => {
    const handler = (_event: unknown, servers: unknown) => listener(servers)
    ipcRenderer.on('omnicog:mcp-apps-state', handler)
    return () => ipcRenderer.removeListener('omnicog:mcp-apps-state', handler)
  },
  agUi: (command: unknown) => ipcRenderer.invoke('omnicog:ag-ui', command),
  chooseCodingRepository: () => ipcRenderer.invoke('omnicog:choose-coding-repository'),
  watchState: (listener: () => void) => {
    const wrapped = () => listener()
    ipcRenderer.on('omnicog:state', wrapped)
    return () => ipcRenderer.removeListener('omnicog:state', wrapped)
  },
  onBrowser: (listener: (state: unknown) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, state: unknown) => listener(state)
    ipcRenderer.on('omnicog:browser-update', wrapped)
    return () => ipcRenderer.removeListener('omnicog:browser-update', wrapped)
  },
})
