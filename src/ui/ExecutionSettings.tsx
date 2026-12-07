import { useState } from 'react'
import type { FormEvent } from 'react'
import type { RemoteExecution, WorkerStatus } from "@omnicog/core/shared/workers"
import { Modal } from "@omnicog/worlds/ui/Modal"

export function ExecutionSettings({ workers, execution, save, close }: {
  workers: WorkerStatus[]; execution?: RemoteExecution; save: (pool?: RemoteExecution) => void; close: () => void
}) {
  const [selected, setSelected] = useState(execution?.workers ?? workers.filter(worker => worker.online).map(worker => worker.id).slice(0, 32))
  const [concurrency, setConcurrency] = useState(execution?.concurrency.toString() ?? '')
  const workerSlots = Math.min(64, workers.reduce((sum, worker) => sum + (selected.includes(worker.id) ? worker.slots : 0), 0))
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    save({ workers: selected, concurrency: Number(concurrency || workerSlots) })
  }
  return <Modal title="Execution pool" close={close}>
    <form onSubmit={submit}>
      <div className="provider-form">
        <p>Paired workers execute assignments with their own models.</p>
        <div className="worker-pool-options">{workers.map(worker => {
          const checked = selected.includes(worker.id)
          return <label key={worker.id}><input type="checkbox" checked={checked} disabled={!checked && (!worker.online || selected.length >= 32)} onChange={() => setSelected(current => checked ? current.filter(id => id !== worker.id) : [...current, worker.id])} /><span><strong>{worker.name}</strong><small>{worker.model} · {worker.online ? `${worker.slots} slots` : 'Disconnected'}</small></span></label>
        })}{selected.filter(id => !workers.some(worker => worker.id === id)).map(id => <label key={id}>
          <input type="checkbox" checked onChange={() => setSelected(current => current.filter(workerId => workerId !== id))} /><span><strong>Unavailable worker</strong><small>Remove from this pool to continue</small></span>
        </label>)}</div>
        <label>Max concurrent assignments<input type="number" min={1} max={64} placeholder={String(workerSlots || 1)} value={concurrency} onChange={event => setConcurrency(event.target.value)} /></label>
      </div>
      <footer className="modal-footer"><button className="quiet" type="button" onClick={() => save()}>Run locally</button><button className="primary" disabled={!selected.length || selected.some(id => !workers.some(worker => worker.id === id && worker.online))}>Use selected workers</button></footer>
    </form>
  </Modal>
}
