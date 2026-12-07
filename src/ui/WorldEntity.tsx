import { useState } from 'react'
import { Check, MessageSquare, Settings2 } from 'lucide-react'
import { ancestry, descendants, effectivePolicy } from '../shared/society.js'
import type { EntityChanges, Society, SocietyNode } from '../shared/society.js'
import { institutionModelIssue } from "@omnicog/core/shared/institution-models"
import type { Provider } from '../shared/protocol.js'

export type WorldFocus = { id: string; name: string; focusId: string; focusName: string }

const visibility = { isolated: 'Private submissions', 'anonymous-claims': 'Anonymous claims', evidence: 'Evidence only', 'evidence-packets': 'Checked evidence packets', directed: 'Named senders on allowed routes' } as const
const decisions = { quorum: 'Minimum approvals', majority: 'Majority vote', unanimity: 'Unanimous approval' } as const

export function WorldEntity({ world, node, providers, onUse, attached, onSelect, onSave, onAdvanced, onWiki }: {
  world: Society; node: SocietyNode; providers: Provider[]; onUse?: (focus: WorldFocus) => void; attached?: boolean; onSelect: (id: string) => void;
  onWiki?: () => void
  onSave: (changes: EntityChanges, revision: number) => Promise<boolean>; onAdvanced: () => void;
}) {
  const [revision, setRevision] = useState<number>(); const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const policy = effectivePolicy(world, node.id)
  const path = ancestry(world, node.id)
  const agents = node.agent ? [] : descendants(world, node.id).filter(item => item.agent)
  const links = world.links.filter(link => link.from === node.id || link.to === node.id)
  const nameFor = (id: string) => world.nodes.find(item => item.id === id)?.name ?? id
  return <section className="world-entity panel" aria-label="Selected entity">
    <header><div><small>{path.slice(0, -1).map(place => place.name).join(' / ') || 'World'} · {node.kind}</small><h2>{node.name}</h2></div>
      {attached ? <span className="world-entity-attached"><Check size={15} /> In conversation</span> : onUse && <button className="quiet" type="button" onClick={() => onUse({ id: world.id, name: world.name, focusId: node.id, focusName: node.name })}><MessageSquare size={15} /> Use in conversation</button>}</header>
    {node.purpose && <p>{node.purpose}</p>}
    <dl><div><dt>Decisions</dt><dd>{decisions[policy.decision]}{policy.decision === 'quorum' ? ` · ${policy.approvals} required` : ''}</dd></div>
      <div><dt>Disclosure</dt><dd>{visibility[policy.communication]}</dd></div>
      <div><dt>Shared pool demand</dt><dd>{node.resources?.demand ?? 0} units</dd></div>
      {node.agent && <div><dt>Agent model</dt><dd>{providers.find(item => item.id === node.agent!.providerId)?.model ?? node.agent.providerId}</dd></div>}</dl>
    {!!links.length && <details><summary>Relationships · {links.length}</summary><ul>{links.slice(0, 40).map(link => <li key={link.id}>
      {nameFor(link.from)} → {nameFor(link.to)} · {link.kind}{link.description && ` · ${link.description}`}
      <button type="button" className="quiet" onClick={() => onSelect(link.from === node.id ? link.to : link.from)}>Inspect {nameFor(link.from === node.id ? link.to : link.from)}</button>
    </li>)}</ul></details>}
    {revision === undefined ? <div className="world-entity-actions"><button type="button" className="quiet" onClick={() => { setRevision(world.revision); setError('') }}><Settings2 size={15} /> Configure {node.kind}</button>
      {onWiki && <button type="button" className="quiet" onClick={onWiki}>Open wiki page</button>}
      <button type="button" className="quiet" onClick={onAdvanced}>More rules and settings</button></div> : <form className="world-entity-form" key={revision} onSubmit={event => {
        event.preventDefault(); if (busy) return
        const form = new FormData(event.currentTarget)
        const demand = Number(form.get('demand') || 0), representative = String(form.get('representative') ?? ''), savings = Number(form.get('savings') || 0)
        const communication = String(form.get('communication')) as keyof typeof visibility, decision = String(form.get('decision')) as keyof typeof decisions
        const changes: EntityChanges = { name: String(form.get('name')), purpose: String(form.get('purpose')) }
        if (demand !== (node.resources?.demand ?? 0) || representative !== (node.resources?.representative ?? '') || savings !== (node.resources?.specialistSavings ?? 0)) {
          changes.resources = { demand, representative: representative || null, specialistSavings: savings || null }
        }
        if (communication !== (node.policy?.communication ?? '') || decision !== (node.policy?.decision ?? '')) changes.policy = { communication: communication || null, decision: decision || null }
        if (node.agent) changes.agent = { providerId: String(form.get('provider')), instruction: String(form.get('instruction')) }
        setBusy(true); setError('')
        void onSave(changes, revision).then(saved => { if (saved) setRevision(undefined); else setError('Review the world message and try again.') }).catch(cause => setError(String((cause as Error).message))).finally(() => setBusy(false))
      }}>
        <label>Name<input name="name" defaultValue={node.name} required maxLength={160} /></label>
        <label>Purpose<textarea name="purpose" defaultValue={node.purpose} rows={2} maxLength={4000} /></label>
        {node.agent && <><label>Instructions<textarea name="instruction" defaultValue={node.agent.instruction} required maxLength={4000} rows={3} /></label>
          <label>Model<select name="provider" defaultValue={node.agent.providerId}>
            {!providers.some(item => item.id === node.agent!.providerId) && <option value={node.agent.providerId}>Current model · {node.agent.providerId}</option>}
            {providers.map(item => <option key={item.id} value={item.id} disabled={item.id !== node.agent!.providerId && !!institutionModelIssue(item)}>{item.name} · {item.model}</option>)}
          </select></label></>}
        <label>Resource demand<input name="demand" type="number" min={0} max={100000} defaultValue={node.resources?.demand ?? 0} required /></label>
        {!!agents.length && <label>Representative<select name="representative" defaultValue={node.resources?.representative ?? ''}><option value="">Choose from the group automatically</option>
          {agents.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
        </select></label>}
        {node.agent && <label>Resource savings when appointed<input name="savings" type="number" min={0} max={100000} defaultValue={node.resources?.specialistSavings ?? 0} />
          <small>A positive value makes an independent agent available for temporary appointments.</small></label>}
        <label>Disclosure<select name="communication" defaultValue={node.policy?.communication ?? ''}><option value="">Inherit from parent</option>{Object.entries(visibility).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        <label>Decision procedure<select name="decision" defaultValue={node.policy?.decision ?? ''}><option value="">Inherit from parent</option>{Object.entries(decisions).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        {world.revision !== revision && <p role="alert">This world changed while you were editing. Reopen the form to review the latest settings.</p>}
        {error && <p role="alert">{error}</p>}
        <div className="world-entity-actions"><button type="submit" disabled={busy || world.revision !== revision}>Save changes</button><button type="button" className="quiet" onClick={() => setRevision(undefined)}>Cancel</button></div>
      </form>}
  </section>
}
