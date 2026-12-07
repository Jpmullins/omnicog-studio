import { useEffect, useRef, useState } from 'react'
import type { DesktopBridge, Provider } from '../shared/protocol.js'
import { availableWorldCapacity } from "../shared/world-evolution.js"
import type { WorldEvolutionCommand, WorldEvolutionEvent, WorldEvolutionResult, WorldEvolutionSettings, WorldEvolutionState, WorldLaws } from "../shared/world-evolution.js"

type Send = NonNullable<DesktopBridge['worldEvolution']>
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' })
const eventLabels = { world: 'World', law: 'Ground rules', proposal: 'Proposal', decision: 'Decision', monitor: 'Monitor', task: 'Task request' }
const lawLabels: Record<keyof WorldLaws, string> = { capacity: 'Capacity', resourceName: 'Resource', alliances: 'Shared capacity', allianceSavings: 'Savings per group', appointments: 'Specialist appointments', agreementSeconds: 'Duration in seconds', monitorSeconds: 'Monitor interval in seconds' }

export function WorldEvolutionPanel({ send, worldId, watch, onPlace, active, providers = [] }: {
  send: Send; worldId: string; watch: DesktopBridge['watchState']; active: boolean; onPlace: (id: string) => void; providers?: Provider[]
}) {
  const [data, setData] = useState<WorldEvolutionResult>()
  const [older, setOlder] = useState<WorldEvolutionEvent[]>([])
  const [hasEarlier, setHasEarlier] = useState<boolean>()
  const [busy, setBusy] = useState(false)
  const [rulesOpen, setRulesOpen] = useState(false)
  const [monitorOpen, setMonitorOpen] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef(false)
  const alive = useRef(true)
  const apply = (news: WorldEvolutionResult) => setData(previous => (news.state?.revision ?? 0) >= (previous?.state?.revision ?? 0) ? news : previous)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  useEffect(() => {
    if (!active) return
    let canceled = false, inFlight = false, rerun = false
    const refresh = async () => {
      if (inFlight) { rerun = true; return }
      do {
        rerun = false
        inFlight = true
        try { const result = await send({ type: 'read', worldId }); if (!canceled) apply(result) }
        catch (cause) { if (!canceled) setError(String((cause as Error).message)) }
        finally { inFlight = false }
      } while (rerun && !canceled)
    }
    const unsubscribe = watch(() => void refresh())
    void refresh()
    return () => { canceled = true; unsubscribe() }
  }, [worldId, send, watch, active])

  async function act(command: WorldEvolutionCommand) {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError('')
    try {
      const result = await send(command)
      if (alive.current) { apply(result); if (command.type === 'laws' || command.type === 'configure') setRulesOpen(false) }
    }
    catch (cause) { if (alive.current) setError((cause as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')) }
    finally { pending.current = false; if (alive.current) setBusy(false) }
  }

  if (!data?.state || !data.allocation) return error ? <p role="alert" className="error">{error}</p> : null
  const { state, allocation, participants = [] } = data
  const activeMonitor = state.enabled || !!state.watch || state.agreements.length > 0
  const units = state.laws.resourceName ?? 'build slots'
  const events = [...new Map([...data.events, ...older].map(event => [event.sequence, event])).values()].sort((a, b) => b.sequence - a.sequence)
  const more = older.length ? hasEarlier : data.hasEarlier
  async function earlier() {
    const before = events.at(-1)?.sequence
    if (!before || pending.current) return
    pending.current = true
    setBusy(true)
    try {
      const page = await send({ type: 'read', worldId, before })
      if (alive.current) { setOlder(previous => [...previous, ...page.events]); setHasEarlier(page.hasEarlier) }
    } catch (cause) { if (alive.current) setError((cause as Error).message) }
    finally { pending.current = false; if (alive.current) setBusy(false) }
  }
  return <section className="panel evolution-panel" aria-label="Live world">
    <header className="evolution-header">
      <div><h2>Live world</h2><p>{!activeMonitor ? 'Ready to configure' : state.paused ? 'Paused' : state.offer ? 'Offer awaiting a decision' : state.agreements.length ? 'Agreement active' : state.enabled && allocation.unmet ? 'Capacity shortfall' : 'Monitoring'}{state.enabled && (state.providerId ? ' · Model decisions' : ' · Rule-based agents')}</p></div>
      {activeMonitor && <button type="button" className="quiet" disabled={busy} onClick={() => void act({ type: 'control', worldId, action: state.paused ? 'resume' : 'pause' })}>{state.paused ? 'Resume world' : 'Pause world'}</button>}
    </header>
    {state.enabled && <div className="evolution-supply">
      <strong>{availableWorldCapacity(state)} of {state.laws.capacity} {units} available</strong>
      <span>{!participants.length ? 'Set resource demand on a place or agent to join the pool.' : allocation.unmet ? `${allocation.unmet} units of unmet demand` : 'All configured demand is covered'}</span>
      <button type="button" className="quiet" disabled={busy || !state.supplyLoss && state.laws.capacity === 0} onClick={() => void act({ type: state.supplyLoss ? 'restoreSupply' : 'shortage', worldId })}>{state.supplyLoss ? 'Restore supply' : 'Simulate shortage'}</button>
    </div>}
    {state.enabled && !!participants.length && <details open={participants.length <= 8 || undefined}><summary>Resource allocation · {participants.length} participants</summary>
      <div className="evolution-allocations">{participants.map((team, index) => <button key={team.id} type="button" className="quiet" onClick={() => onPlace(team.id)}>
        <strong>{team.name}</strong><span>{allocation.granted[index]} / {allocation.demand[index]} {units}</span>
      </button>)}</div></details>}
    {state.enabled && state.shortageAt !== undefined && <p className="muted">A simulated outage is scheduled for {time.format(state.shortageAt)}.</p>}
    {state.agreements.map(agreement => <p key={agreement.id}>{agreement.kind === 'alliance' ? 'Shared capacity alliance' : 'Temporary appointment'} accepted by {agreement.acceptedBy}. Ends at {time.format(agreement.expiresAt)}.</p>)}
    {error && <p role="alert" className="error">{error}</p>}
    <details className="evolution-rules" open={rulesOpen} onToggle={event => setRulesOpen(event.currentTarget.open)}><summary>Ground rules · revision {state.lawsRevision}</summary>
      <WorldLawsEditor key={state.lawsRevision} state={state} providers={providers} disabled={busy} onSave={settings => act({ type: 'configure', worldId, revision: state.lawsRevision, settings })} />
    </details>
    <details className="evolution-monitor" open={monitorOpen} onToggle={event => setMonitorOpen(event.currentTarget.open)}><summary>Ongoing monitor{state.task && !state.task.resolved ? ' · follow-up requested' : ''}</summary>
      <Monitor key={state.watch?.name + ':' + state.watch?.atOrBelow} state={state} disabled={busy} send={act} />
    </details>
    <section aria-label="World activity">
      <h3>Activity</h3>
      <ol className="evolution-feed">{events.map(event => <li key={event.sequence}>
        <div><strong>{event.actor ?? eventLabels[event.kind]}</strong><time>{time.format(event.at)}</time></div>
        <p>{event.text}</p><small>World event {event.worldSequence} · rules revision {event.lawsRevision}</small>
        {event.laws && <details><summary>What changed</summary><ul>{(Object.keys(lawLabels) as (keyof WorldLaws)[]).filter(key => event.laws!.before[key] !== event.laws!.after[key])
          .map(key => <li key={key}>{lawLabels[key]} · {String(event.laws!.before[key])} → {String(event.laws!.after[key])}</li>)}</ul></details>}
      </li>)}</ol>
      {more && <button className="quiet" type="button" disabled={busy} onClick={() => void earlier()}>Earlier activity</button>}
    </section>
  </section>
}

function WorldLawsEditor({ state, providers, onSave, disabled }: { state: WorldEvolutionState; providers: Provider[]; onSave: (settings: WorldEvolutionSettings) => Promise<void>; disabled: boolean }) {
  const [draft, setDraft] = useState(state.laws)
  const [enabled, setEnabled] = useState(state.enabled)
  const [providerId, setProvider] = useState(state.providerId ?? '')
  return <form className="evolution-form" onSubmit={event => { event.preventDefault(); void onSave({ laws: { ...draft, resourceName: draft.resourceName?.trim() || null }, enabled, providerId: providerId || null }) }}>
    <label><input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} /> Run resource coordination in this world</label>
    <label>Resource name<input maxLength={60} value={draft.resourceName ?? ''} placeholder="Build slots" onChange={event => setDraft({ ...draft, resourceName: event.target.value })} /></label>
    <label>World capacity<input name="capacity" type="number" min={0} max={100000} value={Number.isNaN(draft.capacity) ? '' : draft.capacity} required onChange={event => setDraft({ ...draft, capacity: event.target.valueAsNumber })} /></label>
    <p className="muted">Resource demand is set on each participating place or agent. The runtime shares available capacity up to that demand.</p>
    <label>Autonomous decisions<select value={providerId} onChange={event => setProvider(event.target.value)}><option value="">Rule-based · no model calls</option>
      {providerId && !providers.some(item => item.id === providerId) && <option value={providerId}>Saved model · reconnect needed</option>}
      {providers.filter(item => item.kind === 'compatible').map(item => <option key={item.id} value={item.id} disabled={item.available === false}>{item.name} · {item.model}</option>)}
    </select></label>
    <label><input name="alliances" type="checkbox" checked={draft.alliances} onChange={event => setDraft({ ...draft, alliances: event.target.checked })} /> Allow participants to share capacity by agreement</label>
    {draft.alliances && <label>Savings per participant in an alliance<input type="number" min={1} max={100000} required value={Number.isNaN(draft.allianceSavings) ? '' : draft.allianceSavings ?? 1} onChange={event => setDraft({ ...draft, allianceSavings: event.target.valueAsNumber })} /></label>}
    <label><input type="checkbox" checked={draft.appointments} onChange={event => setDraft({ ...draft, appointments: event.target.checked })} /> Allow temporary specialist appointments</label>
    <label>New agreements last (seconds)<input type="number" min={10} max={86400} required value={Number.isNaN(draft.agreementSeconds) ? '' : draft.agreementSeconds} onChange={event => setDraft({ ...draft, agreementSeconds: event.target.valueAsNumber })} /></label>
    <label>Monitor checks every (seconds)<input name="monitorSeconds" type="number" min={5} max={86400} required value={Number.isNaN(draft.monitorSeconds) ? '' : draft.monitorSeconds} onChange={event => setDraft({ ...draft, monitorSeconds: event.target.valueAsNumber })} /></label>
    <p className="muted">New offers use the saved rules. Accepted agreements keep their terms until expiry.</p>
    <button type="submit" disabled={disabled || enabled === state.enabled && providerId === (state.providerId ?? '') && JSON.stringify(draft) === JSON.stringify(state.laws)}>Save ground rules</button>
  </form>
}

function Monitor({ state, disabled, send }: { state: WorldEvolutionState; disabled: boolean; send: (command: WorldEvolutionCommand) => Promise<void> }) {
  const [name, setName] = useState(state.watch?.name ?? '')
  const [threshold, setThreshold] = useState(String(state.watch?.atOrBelow ?? ''))
  const worldId = state.worldId
  return <div className="evolution-form">
    <p>{state.checks} checks saved. {state.paused ? 'Paused' : state.enabled || state.watch ? `Next check at ${time.format(state.nextCheck)}` : 'Starts when resource coordination or a signal watch is enabled'}. The schedule is restored when the runtime restarts.</p>
    {state.task && !state.task.resolved && <div className="evolution-task"><strong>{state.task.subject}</strong><p>{state.task.detail}</p>
      <button type="button" className="quiet" disabled={disabled} onClick={() => void send({ type: 'resolveTask', worldId, taskId: state.task!.id })}>Close request</button>
    </div>}
    <form className="evolution-form" onSubmit={event => { event.preventDefault(); void send({ type: 'watch', worldId, revision: state.revision, watch: { name, atOrBelow: Number(threshold) } }) }}>
      <p className="muted">A connected process can publish a numeric signal through the local World API. The monitor asks for a follow-up when it crosses your threshold.</p>
      <label>Signal name<input maxLength={60} required value={name} onChange={event => setName(event.target.value)} placeholder="For example, queue capacity" /></label>
      <label>Request review at or below<input type="number" step="any" required value={threshold} onChange={event => setThreshold(event.target.value)} /></label>
      {state.signal && <p>Most recent value {state.signal.value} at {time.format(state.signal.at)}</p>}
      <div className="evolution-buttons"><button type="submit" disabled={disabled || !name.trim() || !threshold}>Save signal watch</button>
        {state.watch && <button type="button" className="quiet" disabled={disabled} onClick={() => void send({ type: 'watch', worldId, revision: state.revision, watch: null })}>Clear watch</button>}</div>
    </form>
  </div>
}
