import { useMemo, useState } from 'react'
import { analyzeSafety, defaultSafetyGame } from "@omnicog/core/shared/safety-game"
import type { SafetyGame } from "@omnicog/core/shared/safety-game"

export function SafetyGameEditor({ value, gate, change }: { value?: SafetyGame; gate: boolean; change: (value: SafetyGame | undefined, gate: boolean) => void }) {
  const [editing, setEditing] = useState('')
  const state = value?.states.find(state => state.id === editing) ?? value?.states[0]
  const result = useMemo(() => { try { return value && { report: analyzeSafety(value) } } catch (cause) { return { error: (cause as Error).message } } }, [value])
  function update(patch: Partial<SafetyGame['states'][number]>) { if (value && state) change({ ...value, states: value.states.map(item => item.id === state.id ? { ...item, ...patch } : item) }, gate) }
  return <details><summary>Safety strategies and permitted choices</summary>
    <p>Describe a finite situation: which choices the institution controls, which choices its environment controls, and which outcomes are unsafe. The checker finds a strategy to avoid every unsafe state, or a counterstrategy showing why none exists in this model.</p>
    <label><input type="checkbox" checked={!!value} onChange={event => change(event.target.checked ? defaultSafetyGame() : undefined, event.target.checked && gate)} /> Configure a safety game here</label>
    {value && <>
      <label>Starting state<select value={value.initial} onChange={event => change({ ...value, initial: event.target.value }, gate)}>{value.states.map(state => <option value={state.id} key={state.id}>{state.name}</option>)}</select></label>
      <label>State to edit<select value={state?.id ?? ''} onChange={event => setEditing(event.target.value)}>{value.states.map(state => <option value={state.id} key={state.id}>{state.name}{state.unsafe ? ' · unsafe' : ''}</option>)}</select></label>
      {state && <fieldset><legend>State configuration</legend><label>State name<input required maxLength={120} value={state.name} onChange={event => update({ name: event.target.value })} /></label>
        <label>Who chooses the next move?<select value={state.owner} onChange={event => update({ owner: event.target.value as typeof state.owner })}><option value="institution">The institution</option><option value="environment">The environment or an adversary</option></select></label>
        <label><input type="checkbox" checked={state.unsafe} onChange={event => update({ unsafe: event.target.checked })} /> Reaching this state is unsafe</label>
        <fieldset><legend>Permitted next states</legend>{value.states.map(next => <label key={next.id}><input type="checkbox" checked={state.next.includes(next.id)} onChange={event => update({ next: event.target.checked ? [...state.next, next.id] : state.next.filter(id => id !== next.id) })} />{next.name}{next.id === state.id ? ' · stay here' : ''}</label>)}</fieldset>
        <button type="button" className="quiet" disabled={value.states.length < 2 || value.initial === state.id || value.states.some(item => item.id !== state.id && item.next.includes(state.id))} onClick={() => { change({ ...value, states: value.states.filter(item => item.id !== state.id) }, gate); setEditing('') }}>Remove state</button><small>To remove a state, first choose a different starting state and remove incoming moves from other states.</small>
      </fieldset>}
      <button type="button" className="quiet" disabled={value.states.length >= 256} onClick={() => { const id = 'state-' + crypto.randomUUID(); change({ ...value, states: [...value.states, { id, name: 'New state', owner: 'institution', unsafe: false, next: [id] }] }, gate); setEditing(id) }}>Add state</button>
      {result?.error && <p className="callout warning" role="alert">{result.error}</p>}
      {result?.report && <div className={result.report.winning ? "assistant-memory-note" : "callout warning"} role="status"><strong>{result.report.winning ? 'A winning safety strategy exists in this draft model.' : 'No winning safety strategy exists from this starting state.'}</strong><p>{result.report.winningStates.length} of {value.states.length} states are in the winning region. The strategy/counterstrategy certificate passed an independent closure and rank check.</p><details><summary>Strategy and counterstrategy certificate</summary><pre>{JSON.stringify(result.report, null, 2)}</pre></details></div>}
      {!value.states.some(state => state.unsafe) && <p>No state is marked unsafe. The model currently imposes no unsafe outcome to avoid.</p>}
      <label><input type="checkbox" checked={gate} onChange={event => change(value, event.target.checked)} /> Require a winning strategy before this component, its descendants or its governed units can execute</label>
      <p>Save the component to apply this gate. Each run checks the saved model again. The gate does not make modelled moves into agent tools or prove that the model describes reality.</p>
    </>}
  </details>
}
