import { useEffect, useId, useState } from 'react'
import { Cable, Copy, Eye, EyeOff, Radio } from 'lucide-react'
import type { AgUiCommand, AgUiConnection } from '../shared/ag-ui.js'
import type { DesktopBridge, Provider, Run } from '../shared/protocol.js'
import type { SavedWorkspace } from "@omnicog/core/shared/workspace"

export function AgUiConnectionPanel({ send, providers, runs, workspaces }: {
  send?: DesktopBridge['agUi']; providers: Provider[]; runs: Run[]; workspaces: SavedWorkspace[]
}) {
  const [connection, setConnection] = useState<AgUiConnection>()
  const [mode, setMode] = useState<'run' | 'observe'>('run')
  const [a2ui, setA2ui] = useState(true)
  const [providerId, setProviderId] = useState('')
  const [runId, setRunId] = useState('')
  const [workspaceId, setWorkspaceId] = useState('')
  const [busy, setBusy] = useState(false)
  const [visible, setVisible] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const id = useId()
  const provider = providers.find(item => item.id === providerId) ?? providers[0]
  const run = runs.find(item => item.id === runId) ?? runs[0]
  const workspace = workspaces.find(item => item.id === workspaceId)

  useEffect(() => {
    if (!send) return
    let mounted = true
    void send({ type: 'status' }).then(result => { if (mounted) setConnection(result.connection) }, cause => {
      if (mounted) setError((cause as Error).message)
    })
    return () => { mounted = false }
  }, [send])

  async function act(command: AgUiCommand) {
    if (!send) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      setConnection((await send(command)).connection)
      setVisible(false)
    } catch (cause) { setError((cause as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')) }
    finally { setBusy(false) }
  }

  function enable() {
    const view = { a2ui, workspaceId: a2ui ? workspace?.id : undefined }
    if (mode === 'run' && provider) void act({ type: 'start', grant: { access: 'run', providerId: provider.id, ...view } })
    if (mode === 'observe' && run) void act({ type: 'start', grant: { access: 'observe', runId: run.id, ...view } })
  }

  async function copy(value: string, label: string) {
    setNotice('')
    setError('')
    try {
      await navigator.clipboard.writeText(value)
      setNotice(label + ' copied.')
    } catch { setError('Clipboard access was unavailable. Select the value and copy it directly.') }
  }

  const grant = connection?.grant
  return <section className="panel ag-ui-connection">
    <div className="panel-title"><span><Cable size={17} /> AG-UI connection</span>
      {connection && <button className="quiet" disabled={busy} onClick={() => void act({ type: 'stop' })}>Stop sharing</button>}
    </div>
    {connection ? <div className="ag-ui-fields">
      <p className="muted">{grant?.access === 'run' ? 'Clients with this token can start swarms using ' + (providers.find(item => item.id === grant.providerId)?.name ?? 'the selected provider') + '.' :
        'Clients with this token can follow ' + (runs.find(item => item.id === grant?.runId)?.definition.name ?? 'the selected swarm') + '.'}</p>
      {grant?.access === 'run' && <p className="muted">In the client chat, enter <code>/view</code> followed by a description to create or revise the swarm view.</p>}
      <div className="ag-ui-field"><label htmlFor={id + '-endpoint'}>Local endpoint</label><span><input id={id + '-endpoint'} readOnly value={connection.url} /><button className="icon-button" aria-label="Copy endpoint" title="Copy endpoint" onClick={() => void copy(connection.url, 'Endpoint')}><Copy size={15} /></button></span></div>
      <div className="ag-ui-field"><label htmlFor={id + '-token'}>Bearer token</label><span><input id={id + '-token'} type={visible ? 'text' : 'password'} autoComplete="off" readOnly value={connection.token} />
        <button className="icon-button" aria-label={visible ? 'Hide token' : 'Show token'} onClick={() => setVisible(current => !current)}>{visible ? <EyeOff size={15} /> : <Eye size={15} />}</button>
        <button className="icon-button" aria-label="Copy token" title="Copy token" onClick={() => void copy(connection.token, 'Bearer token')}><Copy size={15} /></button></span></div>
    </div> : <div className="ag-ui-fields">
      <p className="muted">Give a compatible client access to run or observe swarms through this machine.</p>
      <div className="ag-ui-grant">
        <label>Access<select aria-label="Access" disabled={!send || busy} value={mode} onChange={event => setMode(event.target.value as 'run' | 'observe')}>
          <option value="run">Start swarms</option><option value="observe">Follow one swarm</option>
        </select></label>
        {mode === 'run' ? <label>Model provider<select aria-label="Model provider" disabled={!provider || busy} value={provider?.id ?? ''} onChange={event => setProviderId(event.target.value)}>
          {!provider && <option value="">Connect a provider to start swarms</option>}{providers.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label> : <label>Swarm<select aria-label="Swarm" disabled={!run || busy} value={run?.id ?? ''} onChange={event => setRunId(event.target.value)}>
          {runs.map(item => <option key={item.id} value={item.id}>{item.definition.name}</option>)}
        </select></label>}
        <button className="quiet" disabled={!send || busy || (mode === 'run' ? !provider : !run)} onClick={enable}><Radio size={15} /> Start sharing</button>
      </div>
      <div className="ag-ui-grant">
        <label className="ag-ui-render"><input type="checkbox" checked={a2ui} disabled={!send || busy} onChange={event => setA2ui(event.target.checked)} /> Share a live A2UI view</label>
        {a2ui && workspaces.length > 0 && <label>Shared view<select value={workspace?.id ?? ''} disabled={!send || busy} onChange={event => setWorkspaceId(event.target.value)}>
          <option value="">Swarm summary</option>
          {workspaces.map(item => <option key={item.id} value={item.id}>{item.workspace.name}</option>)}
        </select></label>}
      </div>
    </div>}
    {notice && <p className="callout" role="status">{notice}</p>}
    {error && <p className="callout warning" role="alert">{error}</p>}
  </section>
}
