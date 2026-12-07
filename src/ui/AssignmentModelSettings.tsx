import { useState } from 'react'
import type { FormEvent } from 'react'
import type { AssignmentModels } from "@omnicog/core/shared/assignment-models"
import type { Provider } from '../shared/protocol.js'
import type { RemoteExecution, WorkerStatus } from "@omnicog/core/shared/workers"
import { Modal } from "@omnicog/worlds/ui/Modal"

export function AssignmentModelSettings({ providers, workers, execution, models, reviewOnly, save, close }: {
  providers: Provider[]; workers: WorkerStatus[]; execution?: RemoteExecution; models?: AssignmentModels
  reviewOnly?: boolean; save: (models?: AssignmentModels) => void | Promise<void>; close: () => void
}) {
  const configured = models?.reviewer
  const [work, setWork] = useState(models?.workerProviderId ?? '')
  const [review, setReview] = useState(configured?.kind === 'provider' ? 'provider:' + configured.providerId
    : configured?.kind === 'worker' ? 'worker:' + configured.workerId : '')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const missingWorkerModel = work && !providers.some(provider => provider.id === work)
  const missingReviewer = review && !providers.some(provider => 'provider:' + provider.id === review)
    && !workers.some(worker => 'worker:' + worker.id === review)
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    const reviewer: AssignmentModels['reviewer'] = review.startsWith('worker:') ? { kind: 'worker', workerId: review.slice(7) }
      : review.startsWith('provider:') ? { kind: 'provider', providerId: review.slice(9) } : undefined
    if (reviewer?.kind === 'worker' && execution?.workers.length === 1 && execution.workers[0] === reviewer.workerId) {
      setError('Choose a different review executor or add another worker to the work pool.')
      return
    }
    setError('')
    setSaving(true)
    try { await save(work || reviewer ? { workerProviderId: work || undefined, reviewer } : undefined) }
    catch (cause) { setError((cause as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')) }
    finally { setSaving(false) }
  }

  return <Modal title={reviewOnly ? 'Review model' : 'Assignment models'} close={close}>
    <form onSubmit={event => { void submit(event) }}>
      <div className="provider-form">
        {reviewOnly && <p className="muted">Pending reviews and future retries will send their evidence to this selection when the swarm resumes.</p>}
        {!reviewOnly && <label>Worker model<select value={execution ? '' : work} disabled={Boolean(execution) || saving} onChange={event => setWork(event.target.value)}>
          <option value="">{execution ? 'Models from the execution pool' : 'Use coordinator model'}</option>
          {missingWorkerModel && <option disabled value={work}>Previous worker model unavailable</option>}
          {providers.map(provider => <option disabled={provider.available === false} key={provider.id} value={provider.id}>{provider.name} · {provider.model}</option>)}
        </select></label>}
        <label>Review model<select value={review} disabled={saving} onChange={event => { setReview(event.target.value); setError('') }}>
          <option value="">{execution ? 'Use the execution pool' : 'Use coordinator model'}</option>
          {missingReviewer && <option disabled value={review}>Previous review connection unavailable</option>}
          <optgroup label="Model connections">{providers.map(provider => <option disabled={provider.available === false}
            key={provider.id} value={'provider:' + provider.id}>{provider.name} · {provider.model}</option>)}</optgroup>
          {workers.length > 0 && <optgroup label="Paired executors">{workers.map(worker => <option disabled={!worker.online}
            key={worker.id} value={'worker:' + worker.id}>{worker.name} · {worker.model}</option>)}</optgroup>}
        </select></label>
        {review.startsWith('worker:') && <p className="muted">The selected executor is reserved for reviews.</p>}
        {error && <p className="callout warning" role="alert">{error}</p>}
      </div>
      <footer className="modal-footer"><button className="quiet" type="button" disabled={saving} onClick={close}>Cancel</button><button className="primary" disabled={saving}>Apply</button></footer>
    </form>
  </Modal>
}
