import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from '@modelcontextprotocol/ext-apps'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { Maximize, Minimize, RefreshCw } from 'lucide-react'
import { swarmAppData, swarmAppRefresh } from "@omnicog/core/shared/mcp-swarm"
import type { SwarmViewData, SwarmViewUpdate } from "@omnicog/core/shared/mcp-swarm"
import { observationAt } from "@omnicog/core/shared/observation"
import { workspaceSchema } from "@omnicog/core/shared/workspace"
import { Observe } from '../ui/Observe.js'
import { WorkspaceSurface } from '../ui/WorkspaceSurface.js'
import '../ui/styles.css'
import './swarm.css'

const host = new App({ name: 'Omnicog swarm viewer', version: '0.1.0' }, { availableDisplayModes: ['inline', 'fullscreen'] })
type HostContext = NonNullable<ReturnType<App['getHostContext']>>
const status = { running: 'Running', paused: 'Paused', complete: 'Complete', canceled: 'Canceled' }

function readUpdate(result: CallToolResult): SwarmViewUpdate {
  if (result.isError) {
    const message = result.content.find(item => item.type === 'text')
    throw new Error(message?.type === 'text' ? message.text : 'The host could not open this swarm.')
  }
  const update = result._meta?.[swarmAppData] as SwarmViewUpdate | undefined
  if (!update || typeof update.id !== 'string' || typeof update.fingerprint !== 'string' ||
    (update.data && update.data.observation?.id !== update.id)) {
    throw new Error('The host did not return the shared swarm data.')
  }
  if (update.data?.workspace) workspaceSchema.parse(update.data.workspace)
  return update
}

function Viewer() {
  const [connected, setConnected] = useState(false)
  const [hostContext, setHostContext] = useState<HostContext>()
  const [data, setData] = useState<SwarmViewData>()
  const [view, setView] = useState<'observe' | 'custom'>('observe')
  const [cursor, setCursor] = useState<number | null>(null)
  const [agent, setAgent] = useState<string>()
  const [following, setFollowing] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const active = useRef(false)
  const latest = useRef<SwarmViewUpdate>(undefined)
  const controller = useRef<AbortController>(undefined)
  const canRefresh = connected && Boolean(host.getHostCapabilities()?.serverTools)
  const live = Boolean(data?.observation.live)

  const refresh = useCallback(async () => {
    const open = latest.current
    if (!open || controller.current || !active.current) return
    const request = new AbortController()
    controller.current = request
    setBusy(true)
    try {
      const result = readUpdate(await host.callServerTool({
        name: swarmAppRefresh, arguments: { id: open.id, fingerprint: open.fingerprint },
      }, { signal: request.signal, timeout: 10_000 }))
      if (!active.current || request.signal.aborted || latest.current !== open || result.id !== open.id) return
      latest.current = result
      if (result.data) setData(result.data)
      setError('')
    } catch (cause) {
      if (!active.current || request.signal.aborted) return
      setError((cause as Error).message)
      setFollowing(false)
    } finally {
      if (controller.current === request) {
        controller.current = undefined
        if (active.current) setBusy(false)
      }
    }
  }, [])

  useEffect(() => {
    active.current = true
    host.ontoolresult = result => {
      if (!active.current) return
      try {
        const open = readUpdate(result)
        if (!open.data) throw new Error('The shared swarm is unavailable.')
        controller.current?.abort()
        latest.current = open
        setData(open.data)
        setView(open.data.workspace ? 'custom' : 'observe')
        setCursor(null)
        setAgent(undefined)
        setFollowing(true)
        setError('')
      } catch (cause) { setError((cause as Error).message) }
    }
    host.onhostcontextchanged = () => { if (active.current) setHostContext(host.getHostContext()) }
    host.onteardown = async () => {
      active.current = false
      controller.current?.abort()
      setConnected(false)
      return {}
    }
    void host.connect().then(() => {
      if (!active.current) return
      setConnected(true)
      setHostContext(host.getHostContext())
    }, cause => { if (active.current) setError((cause as Error).message) })
    return () => {
      active.current = false
      controller.current?.abort()
      void host.close().catch(() => undefined)
    }
  }, [])

  useEffect(() => { document.documentElement.dataset.hostTheme = hostContext?.theme ?? 'light' }, [hostContext?.theme])
  useEffect(() => {
    if (!canRefresh || !following || !live) return
    const timer = setInterval(() => { if (!document.hidden) void refresh() }, 2300)
    return () => clearInterval(timer)
  }, [canRefresh, following, live, refresh])

  async function resize() {
    try {
      await host.requestDisplayMode({ mode: hostContext?.displayMode === 'fullscreen' ? 'inline' : 'fullscreen' })
      setHostContext(host.getHostContext())
    } catch (cause) { setError((cause as Error).message) }
  }

  return <main className="swarm-embed">
    {error && <p className="callout warning" role="alert">{error}</p>}
    {data ? <>
      <header>
        <h1>{data.observation.title}</h1>
        <span className="swarm-embed-status" role="status">{status[data.status]}</span>
        <div className="swarm-embed-tools">
          {data.workspace && <>
            <button className="quiet" aria-pressed={view === 'observe'} onClick={() => setView('observe')}>Observe and replay</button>
            <button className="quiet" aria-pressed={view === 'custom'} onClick={() => setView('custom')}>{data.workspace.name}</button>
          </>}
          {canRefresh && <button className="quiet" disabled={busy} onClick={() => void refresh()}><RefreshCw size={14} /> Refresh</button>}
          {canRefresh && live && <button className="quiet" aria-pressed={following} onClick={() => setFollowing(value => !value)}>Follow live</button>}
          {hostContext?.availableDisplayModes?.includes('fullscreen') && <button className="quiet" onClick={() => void resize()}>
            {hostContext.displayMode === 'fullscreen' ? <><Minimize size={14} /> Inline</> : <><Maximize size={14} /> Fullscreen</>}
          </button>}
        </div>
      </header>
      {view === 'custom' && data.workspace
        ? <div className="workspace-views">
          <WorkspaceSurface key={JSON.stringify(data.workspace)} workspace={data.workspace}
            observation={cursor === null ? data.observation : observationAt(data.observation, cursor)}
            stale={Boolean(error)} selection={{ agent, select: setAgent }}
            timeline={{ history: data.observation, cursor, seek: setCursor }} />
        </div>
        : <Observe key={data.observation.id} data={data.observation} stale={Boolean(error)} position={{ cursor, seek: setCursor, agent, select: setAgent }} />}
    </> : !error && <p className="empty" role="status">Opening the shared swarm…</p>}
  </main>
}

createRoot(document.querySelector('#root')!).render(<Viewer />)
