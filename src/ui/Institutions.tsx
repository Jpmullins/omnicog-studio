import { useEffect, useRef, useState } from 'react'
import { Plus, Radio, ShieldCheck } from 'lucide-react'
import type { InstitutionControlCommand, InstitutionPermission, InstitutionRun, InstitutionRunPage } from "@omnicog/core/shared/institution-control"
import { observationAt } from "@omnicog/core/shared/observation"
import type { Observation } from "@omnicog/core/shared/observation"
import type { DesktopBridge } from '../shared/protocol.js'
import { Institution } from './Institution.js'
import { Modal } from "@omnicog/worlds/ui/Modal"
import { Observe } from './Observe.js'

type Send = DesktopBridge['institutionControl']
type View = { run: InstitutionRun; observation?: Observation }
type Pending = { type: 'launch'; key: string } | { type: 'cancel' | 'steer' | 'rule'; run: InstitutionRun; key: string }
const statuses: Record<InstitutionRun['status'], string> = {
  queued: 'Queued', running: 'Running', paused: 'Paused', 'awaiting-adjudication': 'Awaiting ruling',
  complete: 'Complete', canceled: 'Canceled', 'budget-breached': 'Budget breached', failed: 'Failed',
}

export function Institutions({ send, active, sameOrigin = false }: {
  send?: Send; active: boolean; sameOrigin?: boolean
}) {
  const [port, setPort] = useState('7450')
  const [token, setToken] = useState('')
  const [page, setPage] = useState<InstitutionRunPage>()
  const [selected, setSelected] = useState('')
  const [view, setView] = useState<View>()
  const [cursor, setCursor] = useState<number | null>(null)
  const [observing, setObserving] = useState(false)
  const [agent, setAgent] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [pollProblem, setPollProblem] = useState('')
  const [pending, setPending] = useState<Pending>()

  function select(id: string) {
    setSelected(id)
    setView(undefined)
    setCursor(null)
    setObserving(false)
    setAgent(undefined)
    setPollProblem('')
  }

  const connected = Boolean(page)
  useEffect(() => {
    if (!send || !active || !connected || !selected || busy) return
    let stopped = false
    let knownHead: string | undefined
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const result = await send!({ type: 'read', id: selected, knownHead })
        if (stopped || !result.run) return
        const { run, observation } = result
        knownHead = run.head
        setView(previous => ({ run, observation: observation ?? (previous?.run.head === run.head ? previous?.observation : undefined) }))
        setPollProblem('')
      } catch (error) {
        if (!stopped) setPollProblem((error as Error).message)
      } finally { if (!stopped) timer = setTimeout(() => void poll(), 2000) }
    }
    void poll()
    return () => { stopped = true; clearTimeout(timer) }
  }, [send, active, connected, selected, busy])

  async function submit(command: InstitutionControlCommand) {
    if (!send) return false
    setBusy(true)
    setProblem('')
    try {
      const result = await send(command)
      if (result.page) {
        const before = command.type === 'list' && command.before
        const existing = before ? page?.runs ?? [] : command.type === 'list' && view ? [view.run] : []
        const runs = [...new Map([...existing, ...result.page.runs].map(run => [run.id, run])).values()]
        setPage({ ...result.page, runs })
        if (command.type === 'connect') {
          setToken('')
          select(runs[0]?.id ?? '')
        }
      }
      if (command.type === 'disconnect') {
        setPage(undefined)
        select('')
      }
      if (command.type === 'launch' && result.run) {
        const run = result.run
        setPage(previous => ({ ...previous, runs: [run, ...(previous?.runs.filter(item => item.id !== run.id) ?? [])], next: previous?.next ?? null }))
        select(run.id)
      }
      if ((command.type === 'control' || command.type === 'rule' || command.type === 'steer') && result.run) {
        const run = result.run
        setView(previous => ({ run, observation: previous?.run.head === run.head ? previous?.observation : undefined }))
      }
      return true
    } catch (error) {
      setProblem((error as Error).message)
      return false
    } finally { setBusy(false) }
  }

  const run = view?.run
  const observation = view?.observation
  const current = observation && { ...observation, live: run?.status === 'running' && !pollProblem }
  const actionable = run && !busy && !pollProblem && cursor === null && !run.pendingAction
  const verified = run?.head && current?.institution?.journalHead === run.head
  const canSteer = verified && run.status === 'paused' && run.futurePhases?.length
  const allowed = (permission: InstitutionPermission) => !page?.permissions || page.permissions.includes(permission)
  const open = (type: 'cancel' | 'steer' | 'rule', run: InstitutionRun) => {
    setProblem('')
    setPending({ type, run, key: crypto.randomUUID() })
  }
  return <div className="page-stack institution-view">
    {!send ? <p className="callout">Start the institution service with <code>org serve --web</code> and open the URL it prints to connect to live runs.</p>
      : !page ? <form className="panel institution-connect" onSubmit={event => {
      event.preventDefault()
      void submit({ type: 'connect', port: sameOrigin ? undefined : Number(port), token })
    }}>
      {!sameOrigin && <label>Control port<input required type="number" min={1} max={65535} value={port} onChange={event => setPort(event.target.value)} /></label>}
      <label>Control token<input required type="password" minLength={32} maxLength={1024} value={token} onChange={event => setToken(event.target.value)} /></label>
      <button className="primary" disabled={busy}><Radio size={16} /> Connect</button>
    </form> : <>
      <div className="panel institution-connect">
        <label>Run<select value={selected} disabled={busy || !page.runs.length} onChange={event => select(event.target.value)}>
          <option value="" disabled>Choose an institution run</option>
          {page.runs.map(item => {
            const name = (run?.id === item.id ? run.name : undefined) ?? item.name
            return <option key={item.id} value={item.id}>{name ? name + ' · ' + item.id.slice(-8) : item.id}</option>
          })}
        </select></label>
        {page.next && <button className="quiet" disabled={busy} onClick={() => void submit({ type: 'list', before: page.next! })}>Load older runs</button>}
        <button className="quiet" disabled={busy} onClick={() => void submit({ type: 'list' })}>Refresh runs</button>
        {allowed('submit') && <button className="primary" disabled={busy} onClick={() => { setProblem(''); setPending({ type: 'launch', key: crypto.randomUUID() }) }}><Plus size={16} /> Launch</button>}
        {page.operator && <small>Signed in as {page.operator}</small>}
        <button className="quiet" disabled={busy} onClick={() => void submit({ type: 'disconnect' })}>Disconnect</button>
      </div>
      {!page.runs.length && <p className="callout">No institution runs yet.</p>}
      {pollProblem && <p className="callout warning" role="alert">{pollProblem}</p>}
      {run && <section className="panel institution-connect" aria-label="Run controls">
        <div aria-live="polite"><strong>{statuses[run.status]}</strong>{run.phase && <span> · {run.phase}</span>}
          {run.pendingAction && <span> · {run.pendingAction === 'pause' ? 'Pausing' : 'Canceling'}</span>}</div>
        {allowed('operate') && <>
          {['queued', 'running'].includes(run.status) && <button className="quiet" disabled={!actionable} onClick={() => void submit({ type: 'control', id: run.id, action: 'pause' })}>Pause</button>}
          {['paused', 'failed'].includes(run.status) && <button className="quiet" disabled={!actionable || run.calibration?.blocked} onClick={() => void submit({ type: 'control', id: run.id, action: 'resume' })}>Resume</button>}
          {Boolean(canSteer) && <button className="quiet" disabled={!actionable} onClick={() => open('steer', run)}>Steer</button>}
          {['queued', 'running', 'paused', 'failed', 'awaiting-adjudication'].includes(run.status) && <button className="quiet" disabled={!actionable} onClick={() => open('cancel', run)}>Cancel run</button>}
        </>}
        {allowed('rule') && run.status === 'awaiting-adjudication' && verified && run.docket && <button className="quiet" disabled={!actionable} onClick={() => open('rule', run)}>Rule</button>}
        {current && <>
          <button className="quiet" onClick={() => setObserving(value => !value)}>{observing ? 'Decision and evidence' : 'Observe agents'}</button>
        </>}
      </section>}
      {run?.error && <p className="callout warning" role="alert">{run.error}</p>}
      {run?.calibration && cursor === null && <CalibrationStatus calibration={run.calibration} />}
      {current && (observing
        ? <Observe key={current.id} data={current} active={active} stale={Boolean(pollProblem)} position={{ cursor, seek: setCursor, agent, select: setAgent }} />
        : <Institution history={current} displayed={cursor === null ? current : observationAt(current, cursor)} position={{ cursor, seek: setCursor }} />)}
    </>}
    {problem && !pending && <p className="callout warning" role="alert">{problem}</p>}
    {pending && <InstitutionAction pending={pending} identity={page?.operator} busy={busy} problem={problem} close={() => { if (!busy) setPending(undefined) }}
      submit={async command => { if (await submit(command)) setPending(undefined) }} />}
  </div>
}

function CalibrationStatus({ calibration }: { calibration: NonNullable<InstitutionRun['calibration']> }) {
  const { state, blocked, profile, groups, windowSize } = calibration
  const status = blocked ? 'Admissions and resumes paused'
    : state === 'drifted' ? 'Drift detected' : state === 'clear' ? 'No drift detected' : 'Collecting audited outcomes'
  return <section className="panel" aria-label="Live calibration monitor">
    <div className="institution-connect"><strong>Calibration · {profile}</strong><span aria-live="polite">{status}</span></div>
    <dl className="institution-resources">
      {(['clean', 'flawed'] as const).map(truth => {
        const group = groups[truth]
        const window = group.firstAlert ?? group.latest
        return <div key={truth}>
          <dt>{truth === 'clean' ? 'Clean case errors' : 'False approvals'}</dt>
          <dd>{window ? `${window.current.errors} of ${window.current.count}` : `${group.pending} of ${windowSize} audited`}</dd>
          {window && <small>{group.firstAlert ? 'Alert window' : 'Latest window'} {window.window} · Reference {window.previous.errors} of {window.previous.count}</small>}
        </div>
      })}
    </dl>
  </section>
}

function InstitutionAction({ pending, identity, busy, problem, close, submit }: {
  pending: Pending; identity?: string; busy: boolean; problem: string; close: () => void; submit: (command: InstitutionControlCommand) => Promise<void>
}) {
  const [configuration, setConfiguration] = useState('')
  const [fileProblem, setFileProblem] = useState('')
  const selectedFile = useRef(0)
  const [operator, setOperator] = useState(identity ?? '')
  const [message, setMessage] = useState('')
  const [phase, setPhase] = useState(pending.type === 'steer' ? pending.run.futurePhases?.[0] ?? '' : '')
  const [ruling, setRuling] = useState<'uphold' | 'inconclusive' | 'dismiss-counterexample'>('uphold')
  const title = { launch: 'Launch institution', cancel: 'Cancel institution run', steer: 'Steer institution', rule: 'Record a ruling' }[pending.type]
  return <Modal title={title} close={close}>
    <form className="inspector institution-action" onSubmit={event => {
      event.preventDefault()
      if (pending.type === 'launch') void submit({ type: 'launch', key: pending.key, configuration })
      else if (pending.type === 'cancel') void submit({ type: 'control', id: pending.run.id, action: 'cancel' })
      else {
        const { id, head, docket } = pending.run
        if (pending.type === 'steer') void submit({ type: 'steer', id, head: head!, key: pending.key, operator, phase, guidance: message })
        if (pending.type === 'rule') void submit({ type: 'rule', id, head: head!, key: pending.key, docket: docket!.id, operator, ruling, rationale: message })
      }
    }}>
      {pending.type === 'launch' && <label>Run configuration<input type="file" accept=".json,application/json" disabled={busy} onChange={async event => {
        const revision = ++selectedFile.current
        const file = event.target.files?.[0]
        setConfiguration('')
        setFileProblem('')
        if (!file) return
        if (file.size > 1_000_000) { setFileProblem('Choose a JSON configuration under 1 MB.'); return }
        try {
          const text = await file.text()
          if (revision === selectedFile.current) setConfiguration(text)
        } catch { if (revision === selectedFile.current) setFileProblem('The configuration could not be read.') }
      }} /></label>}
      {pending.type === 'cancel' && <p>Cancel {pending.run.id}? The journal will keep the settled work.</p>}
      {(pending.type === 'steer' || pending.type === 'rule') && <>
        <label>Operator ID<input required readOnly={Boolean(identity)} maxLength={96} pattern="[a-z0-9][a-z0-9._\-]*" value={operator} onChange={event => setOperator(event.target.value)} /></label>
        {pending.type === 'steer' && <label>Future phase<select value={phase} onChange={event => setPhase(event.target.value)}>
          {pending.run.futurePhases?.map(id => <option key={id} value={id}>{id}</option>)}
        </select></label>}
        {pending.type === 'rule' && <label>Ruling<select value={ruling} onChange={event => {
          const value = event.target.value
          if (value === 'uphold' || value === 'inconclusive' || value === 'dismiss-counterexample') setRuling(value)
        }}><option value="uphold">Uphold proposed verdict</option><option value="inconclusive">Mark inconclusive</option><option value="dismiss-counterexample">Dismiss model counterexample</option></select></label>}
        <label>{pending.type === 'steer' ? 'Guidance' : 'Rationale'}<textarea required maxLength={pending.type === 'steer' ? 1024 : 16384}
          value={message} onChange={event => setMessage(event.target.value)} /></label>
      </>}
      {(problem || fileProblem) && <p className="callout warning" role="alert">{fileProblem || problem}</p>}
      <button className="primary" disabled={busy || (pending.type === 'launch' && configuration.length < 2)}><ShieldCheck size={16} />
        {{ launch: 'Launch', cancel: 'Cancel run', steer: 'Record guidance', rule: 'Record ruling' }[pending.type]}</button>
    </form>
  </Modal>
}
