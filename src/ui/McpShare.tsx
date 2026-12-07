import { useEffect, useId, useState } from 'react'
import type { FormEvent } from 'react'
import { Copy, Radio } from 'lucide-react'
import { mcpShareGrant, swarmRunId } from "@omnicog/core/shared/mcp-swarm"
import type { McpShareCommand, McpShareConnection } from "@omnicog/core/shared/mcp-swarm"
import type { DesktopBridge, Run } from '../shared/protocol.js'

export function McpSharePanel({ send, runs, runId, workspaceId, acceptDrafts }: {
  send?: DesktopBridge['mcpShare']; runs: Run[]; runId: string; workspaceId?: string; acceptDrafts: boolean
}) {
  const [connection, setConnection] = useState<McpShareConnection>()
  const [busy, setBusy] = useState(false)
  const [oauth, setOAuth] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const id = useId()
  const sharing = connection && runs.find(run => run.id === connection.runId)

  useEffect(() => {
    if (!send) return
    let mounted = true
    void send({ type: 'status' }).then(result => { if (mounted) setConnection(result.connection) }, () => {
      if (mounted) setError('Could not check the MCP share.')
    })
    return () => { mounted = false }
  }, [send])

  async function act(command: McpShareCommand) {
    if (!send) return
    setBusy(true)
    setError('')
    setNotice('')
    try { setConnection((await send(command)).connection) }
    catch (cause) { setError((cause as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')) }
    finally { setBusy(false) }
  }

  function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const grant = mcpShareGrant.safeParse({ runId, workspaceId, acceptDrafts: acceptDrafts || undefined, oauth: oauth ? {
      issuer: form.get('issuer'), resource: form.get('resource'), subject: form.get('subject'), port: Number(form.get('port')),
    } : undefined })
    if (!grant.success) { setError(grant.error.issues[0].message); return }
    void act({ type: 'start', grant: grant.data })
  }

  async function copy(value: string, label: string) {
    setNotice('')
    setError('')
    try { await navigator.clipboard.writeText(value); setNotice(label + ' copied.') }
    catch { setError('Clipboard access was unavailable.') }
  }

  return <section className="ag-ui-fields mcp-share" aria-labelledby={id}>
    <div className="mcp-share-heading">
      <h3 id={id}>MCP endpoint</h3>
      {connection && <button className="quiet" disabled={busy} onClick={() => void act({ type: 'stop' })}>Stop MCP sharing</button>}
    </div>
    {connection ? <>
      <p className="muted">Sharing a read-only view of {sharing?.definition.name ?? 'the selected swarm'}.</p>
      {connection.acceptDrafts && <p className="muted">Accepting swarm drafts for review in Run history.</p>}
      <div className="ag-ui-field"><label htmlFor={id + '-local'}>Local MCP endpoint</label><span>
        <input id={id + '-local'} value={connection.url} readOnly />
        <button className="icon-button" aria-label="Copy local MCP endpoint" onClick={() => void copy(connection.url, 'Local endpoint')}><Copy size={15} /></button>
      </span></div>
      {connection.resource && <div className="ag-ui-field"><label htmlFor={id + '-public'}>Public MCP endpoint</label><span>
        <input id={id + '-public'} value={connection.resource} readOnly />
        <button className="icon-button" aria-label="Copy public MCP endpoint" onClick={() => void copy(connection.resource!, 'Public endpoint')}><Copy size={15} /></button>
      </span></div>}
      {connection.token && <div className="ag-ui-field"><label htmlFor={id + '-token'}>MCP bearer token</label><span>
        <input id={id + '-token'} value={connection.token} type="password" autoComplete="off" readOnly />
        <button className="icon-button" aria-label="Copy MCP bearer token" onClick={() => void copy(connection.token!, 'Bearer token')}><Copy size={15} /></button>
      </span></div>}
    </> : <form onSubmit={start}>
      <div className="ag-ui-grant">
        <label>Authentication<select aria-label="MCP authentication" disabled={busy || !send} value={oauth ? 'oauth' : 'local'} onChange={event => { setOAuth(event.target.value === 'oauth'); setError('') }}>
          <option value="local">Local bearer token</option><option value="oauth">OAuth through HTTPS</option>
        </select></label>
        {!oauth && <button className="quiet" disabled={busy || !send || !swarmRunId.safeParse(runId).success}><Radio size={15} /> Start MCP sharing</button>}
      </div>
      {oauth && <div className="mcp-share-oauth">
        <div className="ag-ui-grant">
          <label>Public MCP endpoint<input type="url" name="resource" placeholder="https://example.com/mcp" maxLength={512} required disabled={busy} /></label>
          <label>OAuth issuer<input type="url" name="issuer" placeholder="https://auth.example.com" maxLength={512} required disabled={busy} /></label>
        </div>
        <div className="ag-ui-grant">
          <label>Authorized subject<input name="subject" maxLength={512} required disabled={busy} /></label>
          <label>Local port<input type="number" name="port" min={1024} max={65535} defaultValue={7421} required disabled={busy} /></label>
        </div>
        <p className="muted">Forward <code>/mcp</code> and <code>/.well-known/oauth-protected-resource/mcp</code> from your HTTPS proxy to the local port.</p>
        <button className="quiet" disabled={busy || !send}><Radio size={15} /> Start MCP sharing</button>
      </div>}
    </form>}
    {notice && <p className="callout" role="status">{notice}</p>}
    {error && <p className="callout warning" role="alert">{error}</p>}
  </section>
}
