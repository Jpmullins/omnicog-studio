import { useState } from 'react'
import type { FormEvent } from 'react'
import { ArrowRight, Pencil, Trash2, UsersRound } from 'lucide-react'
import type { Command, Provider, Result } from '../shared/protocol.js'
import type { SwarmSetup } from "@omnicog/core/shared/swarm-setup"
import { swarmTopologies } from "@omnicog/core/shared/topology"
import { Modal } from "@omnicog/worlds/ui/Modal"

export type SetupAction = { type: 'save'; runId: string; name: string } | { type: 'rename' | 'remove'; setup: SwarmSetup }

export function SwarmSetups({ setups, providers, useSetup, edit }: {
  setups: SwarmSetup[]
  providers: Provider[]
  useSetup: (setup: SwarmSetup) => void
  edit: (action: SetupAction) => void
}) {
  return <section className="page-stack" aria-label="Team setups">
    <h2 className="section-heading">Team setups</h2>
    {setups.length ? <div className="card-grid team-setup-grid">{setups.map(setup => {
      const { topology, teamSize, providerId, laneModels, execution } = setup.settings
      const provider = providers.find(candidate => candidate.id === providerId)
      return <article className="panel template-card team-setup-card" key={setup.id}>
        <span className="provider-symbol"><UsersRound size={20} /></span>
        <h3>{setup.name}</h3>
        <p>{[topology ? swarmTopologies[topology].name : 'Automatic topology',
          teamSize ? teamSize + (teamSize === 1 ? ' worker' : ' workers') : 'Automatic team size',
          provider && provider.available !== false ? provider.name : 'Coordinator unavailable',
          execution ? execution.workers.length + (execution.workers.length === 1 ? ' paired executor' : ' paired executors') : '',
          laneModels?.length ? laneModels.length + (laneModels.length === 1 ? ' lane model' : ' lane models') : '',
        ].filter(Boolean).join(' · ')}</p>
        <div className="team-setup-actions">
          <button className="quiet" onClick={() => useSetup(setup)}>Use setup <ArrowRight size={15} /></button>
          <button className="icon-button" aria-label={'Rename ' + setup.name} onClick={() => edit({ type: 'rename', setup })}><Pencil size={15} /></button>
          <button className="icon-button" aria-label={'Remove ' + setup.name} onClick={() => edit({ type: 'remove', setup })}><Trash2 size={15} /></button>
        </div>
      </article>
    })}</div> : <p className="muted">Open a local swarm and choose Tools → Save team setup.</p>}
  </section>
}

export function SwarmSetupDialog({ action, command, close, saved }: {
  action: SetupAction
  command: (input: Command) => Promise<Result>
  close: () => void
  saved: () => void
}) {
  const [name, setName] = useState(action.type === 'save' ? action.name : action.setup.name)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const removing = action.type === 'remove'
  const title = action.type === 'save' ? 'Save team setup' : removing ? 'Remove team setup?' : 'Rename team setup'
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || (!removing && !name.trim())) return
    setBusy(true)
    setError('')
    try {
      await command(action.type === 'save' ? { type: 'saveSwarmSetup', runId: action.runId, name }
        : removing ? { type: 'removeSwarmSetup', id: action.setup.id } : { type: 'renameSwarmSetup', id: action.setup.id, name })
      saved()
    } catch (cause) { setError((cause as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')) }
    finally { setBusy(false) }
  }
  return <Modal title={title} close={() => { if (!busy) close() }}>
    <form onSubmit={event => void submit(event)}>
      <div className="provider-form">
        {removing ? <p>Remove {action.setup.name} from Team setups.</p>
          : <label>Setup name<input autoFocus value={name} required maxLength={100} disabled={busy} onChange={event => setName(event.target.value)} /></label>}
        {action.type === 'save' && <p className="muted">Reuse the team size, topology, lane layout, and model routes with a new objective.</p>}
        {error && <p className="callout warning" role="alert">{error}</p>}
      </div>
      <footer className="modal-footer">
        <button type="button" className="quiet" disabled={busy} onClick={close}>Cancel</button>
        <button className="primary" disabled={busy || (!removing && !name.trim())}>{removing ? 'Remove setup' : 'Save setup'}</button>
      </footer>
    </form>
  </Modal>
}
