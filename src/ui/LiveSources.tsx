import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ArrowRight, Plug, Radio } from 'lucide-react'
import { observationAt, withThreadMessages } from "@omnicog/core/shared/observation"
import type { ObserverCommand, ObserverResult } from "@omnicog/core/shared/observation"
import type { Command, DesktopBridge, Provider, Result } from '../shared/protocol.js'
import type { SavedWorkspace } from "@omnicog/core/shared/workspace"
import type { LiveWorkbenchView } from '../shared/workbench-session.js'
import { Modal } from './Editor.js'
import { Observe } from './Observe.js'
import { Workspaces } from './Workspaces.js'

export function useLiveSources(desktop: DesktopBridge | undefined, visible: boolean, restored?: LiveWorkbenchView) {
  const [result, setResult] = useState<ObserverResult>({ sources: [] })
  const [dialog, setDialog] = useState(false)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  const [pollError, setPollError] = useState('')
  const [location, setLocation] = useState(restored)
  const { custom = false, customOpened = false, board = false, cursor = null, agent, lane = '', layout } = location ?? {}
  const sequence = useRef(0)
  const pending = useRef(false)
  const connected = Boolean(result.connected)
  const follow = visible || connected || Boolean(location)
  const observed = useMemo(() => result.observation && (result.thread?.messages.length
    ? withThreadMessages(result.observation, result.thread.messages) : result.observation), [result.observation, result.thread])
  const displayed = useMemo(() => observed && (cursor === null ? observed : observationAt(observed, cursor)), [observed, cursor])

  const changeView = useCallback((next: Partial<Omit<LiveWorkbenchView, 'attachmentId'>>) => {
    setLocation(current => current && { ...current, ...next })
  }, [])
  const setCursor = useCallback((next: number | null) => changeView({ cursor: next }), [changeView])
  const setAgent = useCallback((next?: string) => changeView({ agent: next }), [changeView])
  const setLane = useCallback((next: string) => changeView({ lane: next }), [changeView])
  const setLayout = useCallback((next: string | null) => changeView({ layout: next }), [changeView])

  const update = useCallback((data: ObserverResult) => {
    setLocation(current => {
      if (!data.attachmentId) return undefined
      if (current?.attachmentId === data.attachmentId) return current
      return { attachmentId: data.attachmentId, cursor: null, lane: '', board: false, custom: false, customOpened: false }
    })
    setResult(data)
  }, [])

  useEffect(() => {
    if (!desktop || !follow) return
    let ended = false
    let timer: ReturnType<typeof setTimeout> | undefined
    async function poll() {
      const revision = sequence.current
      if (desktop && !ended) {
        try {
          const data = await desktop.observe({ type: 'poll' })
          if (ended) return
          if (!pending.current && revision === sequence.current) {
            update(data)
            setPollError('')
          }
          timer = setTimeout(() => { void poll() }, data.nextPollMs ?? 3000)
        } catch (cause) {
          if (ended) return
          if (!pending.current && revision === sequence.current) setPollError((cause as Error).message)
          timer = setTimeout(() => { void poll() }, 5000)
        }
      }
    }
    void poll()
    return () => { ended = true; clearTimeout(timer) }
  }, [desktop, follow, update])

  const submit = useCallback(async (request: ObserverCommand): Promise<boolean> => {
    if (!desktop) return false
    const revision = ++sequence.current
    pending.current = true
    setWorking(true)
    setError('')
    try {
      const data = await desktop.observe(request)
      if (revision !== sequence.current) return false
      update(data)
      if (data.error && request.type === 'connect' && !data.observation) {
        setError(data.error)
        return false
      }
      setPollError('')
      return true
    } catch (cause) {
      if (revision === sequence.current) setError((cause as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
      return false
    } finally {
      if (revision === sequence.current) {
        pending.current = false
        setWorking(false)
      }
    }
  }, [desktop, update])

  return {
    result, observed, displayed, connected, working, error, pollError, dialog, custom, customOpened, location,
    agent, setAgent, cursor, setCursor, lane, setLane, layout, setLayout, board,
    openBoard: () => changeView({ board: true }), closeBoard: () => changeView({ board: false }), submit,
    showObservatory: () => changeView({ custom: false }),
    showCustom: () => changeView({ customOpened: true, custom: true }),
    showBoard: () => setLocation(current => current && { ...current, custom: false, board: current.custom || !current.board }),
    openConnection: () => { setError(''); setDialog(true) },
    closeConnection: () => { setDialog(false); setError('') },
  }
}

export function LiveSources({ live, visible, desktop, providers, saved, command, connect }: {
  live: ReturnType<typeof useLiveSources>; visible: boolean; desktop?: DesktopBridge; providers: Provider[]; saved: SavedWorkspace[]
  command: (input: Command) => Promise<Result>; connect: () => void
}) {
  const { result, observed, displayed, working, connected, dialog, error, pollError, cursor, setCursor, agent, setAgent,
    custom, customOpened, location, lane, setLane, layout, setLayout, board, openBoard, closeBoard, submit, openConnection, closeConnection } = live
  const stale = !result.ended && (result.error || pollError)
  const thread = result.thread && cursor !== null
    ? { ...result.thread, messages: result.thread.messages.filter(message => message.at <= cursor) }
    : result.thread
  const chooseChannel = useCallback((id: string) => { void submit({ type: 'channel', id }) }, [submit])
  const chooseThread = useCallback((id?: string) => { void submit({ type: 'thread', id }) }, [submit])
  const channel = result.observation?.currentChannel
  const hasEarlier = result.thread ? result.thread.earlierMessages : result.earlierMessages
  const earlierMessages = channel && hasEarlier
    ? { pending: working, load: () => { void submit({ type: 'earlier', channel, thread: result.thread?.id }) } } : undefined

  return <section hidden={!visible} className={'live-source' + (observed && !custom ? ' external-observatory' : ' page-stack')}>
    {(result.ended || stale || (!dialog && error)) && <div className="live-connection-alert">
      {result.ended && <p className="callout" role="status">The controller stopped reporting this swarm. Replay or save its last capture.</p>}
      {(stale || (!dialog && error)) && <p className="callout warning" role="alert">{error || stale}{stale && observed && !result.ended ? ' Showing the last observation.' : ''}</p>}
    </div>}
    {!observed && <div className="live-empty panel">
      <span className="provider-symbol"><Radio size={22} /></span>
      <h2>{connected && !stale ? 'Waiting for a swarm' : 'Watch a running swarm'}</h2>
      <p>{!desktop ? 'Open the desktop app to connect.' : connected && !stale
        ? 'The controller hasn’t returned any swarms yet.'
        : 'Attach to a Legion controller. Add its Msgboard to follow channels and threads.'}</p>
      <button className="primary" disabled={!desktop || working} onClick={openConnection}><Plug size={16} /> {connected ? 'Change connection' : 'Connect live swarm'}</button>
    </div>}
    {observed && displayed && <div key={location?.attachmentId} className="live-stage">
      <div className="observatory-canvas" hidden={custom}>
        <Observe data={observed} active={visible && !custom} boardError={result.boardError || (!dialog ? error : undefined)} stale={Boolean(stale)}
          loadedThread={result.thread} earlierMessages={earlierMessages} onThread={chooseThread} onChannel={chooseChannel}
          laneFilter={{ lane, select: setLane }} observatory={{ cursor, seek: setCursor, agent, select: setAgent, board, openBoard, closeBoard }} />
      </div>
      {customOpened && <div hidden={!custom}>
        <Workspaces observation={displayed} providers={providers} saved={saved} command={command} connect={connect}
          initialWorkspaceId={layout} onWorkspaceSelection={setLayout}
          selection={{ agent, select: setAgent }} timeline={{ history: observed, cursor, seek: setCursor, active: visible && custom }}
          boardError={result.boardError || (!dialog ? error : undefined)} stale={Boolean(stale)} loadedThread={thread} earlierMessages={earlierMessages}
          onThread={chooseThread} onChannel={visible && custom ? chooseChannel : undefined} />
      </div>}
    </div>}
    {visible && dialog && <Modal title="Connect a live swarm" close={closeConnection}>
      <form onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        const fields = new FormData(event.currentTarget)
        const boardUrl = String(fields.get('board') ?? '').trim()
        const optional = (field: string) => String(fields.get(field) ?? '').trim() || undefined
        void submit({ type: 'connect', url: String(fields.get('controller')), token: optional('token'), proxyToken: optional('proxy'),
          board: boardUrl ? { url: boardUrl, token: optional('boardToken') } : undefined,
        }).then(success => { if (success) closeConnection() })
      }}>
        <div className="provider-form">
          <label>Legion controller URL<input name="controller" type="url" placeholder="http://127.0.0.1:7860" required /></label>
          <label>Legion token <span className="muted">(if required)</span><input name="token" type="password" autoComplete="off" /></label>
          <label>Msgboard URL <span className="muted">(optional)</span><input name="board" type="url" placeholder="https://your-board.hf.space" /></label>
          <label>Msgboard viewer token <span className="muted">(if required)</span><input name="boardToken" type="password" autoComplete="off" /></label>
          <details><summary>Hugging Face Jobs proxy</summary><label>HF proxy token<input name="proxy" type="password" autoComplete="off" /></label></details>
          <p className="muted">Read-only observation. Credentials are kept for this desktop session.</p>
          {error && <p className="callout warning" role="alert">{error}</p>}
        </div>
        <footer className="modal-footer"><button type="button" className="quiet" onClick={closeConnection}>Close</button><button className="primary" disabled={working}>{working ? 'Connecting…' : 'Connect'}<ArrowRight size={15} /></button></footer>
      </form>
    </Modal>}
  </section>
}
