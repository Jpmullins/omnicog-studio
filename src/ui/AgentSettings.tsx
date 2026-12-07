import { useState } from 'react'
import type { Command, Provider, Result, Run, TaskDefinition } from '../shared/protocol.js'
import type { WorkerStatus } from "@omnicog/core/shared/workers"
import { codingRuntimeNames } from "@omnicog/core/shared/coding"
import { Modal } from "@omnicog/worlds/ui/Modal"

export function AgentSettings({ run, task, providers, workers, command, close }: {
  run: Run; task: TaskDefinition; providers: Provider[]; workers: WorkerStatus[]; command: (value: Command) => Promise<Result>; close: () => void
}) {
  const [providerId, setProviderId] = useState(task.providerId ?? '')
  const [workerId, setWorkerId] = useState(task.workerId ?? '')
  const [name, setName] = useState(task.agent ?? task.title)
  const [brief, setBrief] = useState(task.brief)
  const [retiring, setRetiring] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const paused = run.status === 'paused' || run.status === 'complete'
  async function apply() {
    setBusy(true); setError('')
    try {
      await command(retiring ? { type: 'agentControl', runId: run.id, taskId: task.id, action: 'retire' }
        : { type: 'agentControl', runId: run.id, taskId: task.id, action: 'configure', providerId: !run.repository && !run.execution ? providerId || undefined : undefined, workerId: run.execution ? workerId || undefined : undefined,
          agent: name.trim(), brief: brief.trim(), revision: run.revision })
      close()
    } catch (cause) { setError((cause as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')) }
    finally { setBusy(false) }
  }
  return <Modal title={'Edit ' + (task.agent ?? task.title)} close={() => { if (!busy) close() }}>
    <form onSubmit={event => { event.preventDefault(); void apply() }}>
      <div className="provider-form">
        {run.status === 'complete' && <p>Saving prepares a new attempt and leaves the swarm paused. Earlier reports stay in history.</p>}
        {!paused && <div className="callout">Pause the swarm to safely edit this agent. <button className="quiet" type="button" disabled={busy} onClick={async () => {
          setBusy(true); setError('')
          try { await command({ type: 'control', runId: run.id, action: 'pause' }) }
          catch (cause) { setError((cause as Error).message) }
          finally { setBusy(false) }
        }}>Pause to edit</button></div>}
        {run.tasks[task.id].error && <p className="callout warning">Last attempt: {run.tasks[task.id].error}</p>}
        {retiring ? <p>Retire this worker? Its messages and previous attempts stay in the run history.</p> : <>
          <label>Agent name<input value={name} onChange={event => setName(event.target.value)} maxLength={80} required disabled={!paused || busy} /></label>
          <label>What this agent should do<textarea value={brief} onChange={event => setBrief(event.target.value)} maxLength={8000} rows={5} required disabled={!paused || busy} /></label>
          {run.repository ? <p>Runs through {codingRuntimeNames[run.repository.runtime ?? 'codex']}. Coding model settings belong to that runtime.</p>
            : run.execution ? <label>Executor<select value={workerId} onChange={event => setWorkerId(event.target.value)} disabled={!paused || busy}><option value="">Use swarm defaults</option>{workers.map(worker => <option key={worker.id} value={worker.id} disabled={!worker.online}>{worker.name} · {worker.model}</option>)}</select></label>
            : <label>AI model<select value={providerId} onChange={event => setProviderId(event.target.value)} disabled={!paused || busy}><option value="">Use swarm defaults</option>{providers.map(provider => <option key={provider.id} value={provider.id} disabled={provider.available === false}>{provider.name} · {provider.model}</option>)}</select></label>}
          <p className="muted">Saving queues a fresh attempt for this agent and affected downstream work. Previous attempts remain in history. Resume the swarm when ready.</p>
        </>}
        {error && <p className="callout warning" role="alert">{error}</p>}
      </div><footer className="modal-footer"><button className="quiet" type="button" disabled={busy} onClick={close}>Cancel</button>
        {run.status !== 'complete' && task.role === 'worker' && !task.purpose && <button className="quiet" type="button" disabled={!paused || busy} onClick={() => setRetiring(!retiring)}>{retiring ? 'Keep worker' : 'Retire worker'}</button>}
        <button className="primary" disabled={!paused || busy}>{busy ? 'Saving…' : retiring ? 'Confirm retirement' : 'Save and queue retry'}</button></footer>
    </form>
  </Modal>
}
