import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Cpu, Network, Plus, Terminal, Trash2 } from 'lucide-react'
import type { Command, DesktopBridge, Result } from '../shared/protocol.js'
import { readWorkerPairingCode, sshWorkerCommand, workerPairingCodeLimit } from "@omnicog/core/shared/workers"
import type { WorkerConfig, WorkerStatus } from "@omnicog/core/shared/workers"
import { Modal } from './Editor.js'

export function WorkerConnections({ workers, connect, startSsh, command, sshHosts }: {
  workers: WorkerStatus[]; connect?: DesktopBridge['connectWorker']; sshHosts?: DesktopBridge['sshHosts'];
  startSsh?: DesktopBridge['sshWorker'];
  command: (value: Command) => Promise<Result>;
}) {
  const [editing, setEditing] = useState<WorkerStatus | 'new'>()
  const [starting, setStarting] = useState<WorkerStatus | 'new'>()
  const [removing, setRemoving] = useState<string>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  async function remove(worker: WorkerStatus) {
    setError('')
    setRemoving(worker.id)
    try { await command({ type: 'removeWorker', id: worker.id }) }
    catch (cause) { setError(workerError(cause)) }
    finally { setRemoving(undefined) }
  }
  return <section className="panel" aria-label="Swarm workers">
    <div className="panel-title"><span><Network size={17} /> Swarm workers</span><div className="provider-actions">
      <button className="quiet" disabled={!startSsh} onClick={() => setStarting('new')}><Terminal size={15} /> Start over SSH</button>
      <button className="quiet" disabled={!connect} onClick={() => setEditing('new')}><Plus size={15} /> Pair worker</button>
    </div></div>
    {workers.length ? workers.map(worker => <div className="connected-row" key={worker.id}>
      <span className="provider-symbol"><Cpu size={17} /></span>
      <div><strong>{worker.name}</strong><small>{worker.model} · {worker.launch && worker.launch.host + ' · '}{worker.online ? `${worker.active} of ${worker.slots} slots in use` : worker.error ?? 'Disconnected'}</small></div>
      <button className="quiet" disabled={!(worker.launch ? startSsh : connect) || Boolean(removing)}
        onClick={() => worker.launch ? setStarting(worker) : setEditing(worker)}>{worker.online ? 'Settings' : 'Reconnect'}</button>
      <button className="icon-button" disabled={Boolean(removing)} aria-label={'Remove ' + worker.name} onClick={() => void remove(worker)}><Trash2 size={16} /></button>
    </div>) : <p className="empty">Start a worker on an SSH host or pair a worker that is already running.</p>}
    {error && <p className="callout warning" role="alert">{error}</p>}
    {notice && <p className="callout" role="status">{notice}</p>}
    {editing && connect && <PairForm worker={editing === 'new' ? undefined : editing} connect={async (config, token) => {
      const result = await connect(config, token)
      setNotice(result.message ?? '')
      setError('')
      return result
    }} sshHosts={sshHosts} close={() => setEditing(undefined)} />}
    {starting && startSsh && <SshWorkerForm worker={starting === 'new' ? undefined : starting} start={startSsh} sshHosts={sshHosts}
      done={text => { setNotice(text); setError(''); setStarting(undefined) }} close={() => setStarting(undefined)} />}
  </section>
}

function workerError(cause: unknown) {
  return (cause as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

function SshWorkerForm({ worker, start, sshHosts, done, close }: {
  worker?: WorkerStatus; start: DesktopBridge['sshWorker']; sshHosts?: DesktopBridge['sshHosts']; done: (message: string) => void; close: () => void
}) {
  const saved = worker?.launch
  const [host, setHost] = useState(saved?.host ?? '')
  const [hosts, setHosts] = useState<string[]>([])
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef<string>(undefined)
  useEffect(() => {
    let active = true
    void sshHosts?.().then(aliases => {
      if (!active) return
      setHosts(aliases)
      if (aliases.length === 1) setHost(current => current || aliases[0])
    }, () => undefined)
    return () => {
      active = false
      if (pending.current) {
        void start({ type: 'cancel', attempt: pending.current }).catch(() => undefined)
        pending.current = undefined
      }
    }
  }, [sshHosts, start])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const value = (name: string) => String(form.get(name) ?? '').trim()
    const url = value('endpoint')
    const model = value('model')
    const key = value('key')
    if (Boolean(url) !== Boolean(model) || (key && !url)) { setError('Enter both the model endpoint and model ID, or leave the model options blank.'); return }
    const attempt = crypto.randomUUID()
    const request = sshWorkerCommand.safeParse({ type: 'start', attempt, id: worker?.id, key: key || undefined, launch: {
      host, name: value('name') || undefined, slots: Number(value('slots')),
      provider: url ? { url, model, requiresKey: Boolean(key || saved?.provider?.url === url && saved?.provider?.requiresKey) } : undefined,
    } })
    if (!request.success) { setError('Check the SSH host, slot count, and model options.'); return }
    setError('')
    setWorking(true)
    pending.current = attempt
    try {
      const result = await start(request.data)
      if (pending.current !== attempt) return
      pending.current = undefined
      done(result.message ?? 'SSH worker is ready.')
    } catch (cause) {
      if (pending.current === attempt) setError(workerError(cause))
    } finally {
      if (pending.current === attempt) { pending.current = undefined; setWorking(false) }
    }
  }

  return <Modal title={worker ? 'SSH worker settings' : 'Start a worker over SSH'} close={close}>
    <form onSubmit={submit}>
      <div className="provider-form">
        <label>SSH host<input name="host" list="start-worker-hosts" value={host} onChange={event => setHost(event.target.value)}
          placeholder="Host from SSH config" required disabled={working} /></label>
        <datalist id="start-worker-hosts">{hosts.map(alias => <option key={alias} value={alias} />)}</datalist>
        <p className="muted">Omnicog starts the worker with your SSH identity and detects a compatible model on the host. It reconnects when you reopen the app.</p>
        <details open={saved?.provider ? true : undefined}>
          <summary>Worker options</summary>
          <label>Name<input name="name" defaultValue={saved?.name} maxLength={100} placeholder="Use the remote hostname" disabled={working} /></label>
          <label>Slots<input name="slots" type="number" min={1} max={32} defaultValue={saved?.slots ?? 2} required disabled={working} /></label>
          <label>Model endpoint on the SSH host<input name="endpoint" type="url" defaultValue={saved?.provider?.url}
            placeholder="http://127.0.0.1:8000/v1" disabled={working} /></label>
          <label>Model ID<input name="model" defaultValue={saved?.provider?.model} maxLength={200} disabled={working} /></label>
          <label>Model API key<input name="key" type="password" autoComplete="off" maxLength={8192}
            placeholder={saved?.provider?.requiresKey ? 'Use saved key' : 'Optional'} disabled={working} /></label>
        </details>
        {working && <p role="status">Checking SSH access and starting the worker. First use may download a Node.js runtime.</p>}
        {error && <p role="alert" className="callout warning">{error}</p>}
      </div>
      <footer className="modal-footer">
        <button type="button" className="quiet" onClick={close}>Cancel</button>
        <button className="primary" disabled={working}>{working ? 'Starting…' : 'Start worker'}</button>
      </footer>
    </form>
  </Modal>
}

function PairForm({ worker, connect, sshHosts, close }: {
  worker?: WorkerStatus; connect: DesktopBridge['connectWorker']; sshHosts?: DesktopBridge['sshHosts']; close: () => void;
}) {
  const [overSsh, setOverSsh] = useState(Boolean(worker?.ssh))
  const [manual, setManual] = useState(Boolean(worker))
  const [code, setCode] = useState('')
  const [aliases, setAliases] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const pairing = manual ? undefined : readWorkerPairingCode(code)
  const sshCode = pairing && pairing.url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(pairing.url.hostname)
    && pairing.url.pathname === '/'
  useEffect(() => { if (overSsh) void sshHosts?.().then(setAliases, () => undefined) }, [sshHosts, overSsh])
  async function pair(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!manual && !pairing) { setError('Paste the complete pairing code from the worker terminal.'); return }
    if (overSsh && pairing && !sshCode) { setError('Use a pairing code from a worker listening on HTTP at 127.0.0.1 for an SSH tunnel.'); return }
    const data = new FormData(event.currentTarget)
    const config: WorkerConfig = {
      id: worker?.id ?? crypto.randomUUID(),
      baseUrl: overSsh ? 'http://127.0.0.1' : pairing?.url.href ?? String(data.get('endpoint')).trim(),
      ssh: overSsh ? { host: String(data.get('host')).trim(), destinationPort: pairing ? Number(pairing.url.port || 80) : Number(data.get('port')) } : undefined,
    }
    setSaving(true)
    setError('')
    try { await connect(config, pairing?.token ?? String(data.get('token') ?? '').trim()); close() }
    catch (cause) { setError(workerError(cause)) }
    finally { setSaving(false) }
  }
  return <Modal title={worker ? worker.name : 'Pair a swarm worker'} close={close}>
    <form onSubmit={pair}>
      <div className="provider-form">
        {!manual && <label>Pairing code<input type="password" autoComplete="off" spellCheck={false} maxLength={workerPairingCodeLimit}
          value={code} placeholder="omnicog-worker:v1:…" required onChange={event => { setCode(event.target.value); setError('') }} /></label>}
        <label>Connection<select disabled={saving} value={overSsh ? 'ssh' : 'direct'} onChange={event => { setOverSsh(event.target.value === 'ssh'); setError('') }}><option value="direct">Worker URL</option><option value="ssh">SSH tunnel</option></select></label>
        {overSsh ? <>
          <label>SSH host<input name="host" list="worker-ssh-hosts" defaultValue={worker?.ssh?.host} placeholder="Host from SSH config" required /></label>
          <datalist id="worker-ssh-hosts">{aliases.map(alias => <option key={alias} value={alias} />)}</datalist>
          {manual ? <label>Worker port<input name="port" type="number" min={1} max={65535} defaultValue={worker?.ssh?.destinationPort} required /></label>
            : pairing && sshCode && <small className="muted">Worker port {pairing.url.port || '80'} from the pairing code</small>}
        </> : manual ? <label>Worker URL<input name="endpoint" type="url" placeholder="http://127.0.0.1:7420" defaultValue={worker?.ssh ? undefined : worker?.baseUrl} required /></label>
          : pairing && <small className="muted">{pairing.url.href}</small>}
        {manual && <label>Pairing token<input name="token" type="password" autoComplete="off" placeholder={worker ? 'Use saved token' : undefined} required={!worker} /></label>}
        {!worker && <div><button type="button" className="plain-link" disabled={saving} onClick={() => { setManual(value => !value); setCode(''); setError('') }}>
          {manual ? 'Use a pairing code' : 'Enter details manually'}</button></div>}
        {error && <p className="callout warning" role="alert">{error}</p>}
      </div>
      <footer className="modal-footer"><button type="button" className="quiet" onClick={close}>Cancel</button><button className="primary" disabled={saving}>{saving ? 'Connecting…' : worker ? 'Connect' : 'Pair worker'}</button></footer>
    </form>
  </Modal>
}
