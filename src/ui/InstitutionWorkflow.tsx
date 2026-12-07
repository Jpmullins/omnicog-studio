import type { InstitutionProgram } from "@omnicog/core/shared/institution-program"
import type { SocietyNode } from '../shared/society.js'
import { usageKeys } from "@omnicog/core/kernel/spec"

export function InstitutionWorkflow({ value, places, change }: { value?: InstitutionProgram; places: SocietyNode[]; change: (value?: InstitutionProgram) => void }) {
  const update = (index: number, patch: Partial<InstitutionProgram['steps'][number]>) => {
    if (value) change({ ...value, steps: value.steps.map((step, offset) => offset === index ? { ...step, ...patch } : step) })
  }
  return <details><summary>Work across teams</summary><p>A workflow can run unit decisions or invoke workflows configured on departments and teams. Each decision keeps its own kernel. Dependencies control order; sharing decisions or reports requires communication authorization. Nested workflow outputs contain its terminal decisions, not every internal report.</p>
    <label><input type="checkbox" checked={!!value} onChange={event => change(event.target.checked ? { name: 'Team workflow', parallelUnits: 2, callsPerUnit: 4, steps: [] } : undefined)} /> Configure a workflow here</label>
    {value && <>
      <label>Workflow name<input value={value.name} maxLength={160} onChange={event => change({ ...value, name: event.target.value })} /></label>
      <div className="organization-fields"><label>Units working at once<input type="number" min={1} max={8} value={value.parallelUnits} onChange={event => change({ ...value, parallelUnits: Number(event.target.value) })} /></label><label>Concurrent model calls per unit<input type="number" min={1} max={64} value={value.callsPerUnit} onChange={event => change({ ...value, callsPerUnit: Number(event.target.value) })} /></label></div>
      {value.steps.map((step, index) => <fieldset key={step.id}><legend>Step {index + 1}</legend>
        <label>Unit<select value={step.target} onChange={event => update(index, { target: event.target.value })}><option value="" disabled>Choose a place</option>{places.map(place => <option key={place.id} value={place.id}>{place.name}</option>)}</select></label>
        <label>Work to run<select value={step.invoke ?? 'decision'} onChange={event => update(index, { invoke: event.target.value === 'workflow' ? 'workflow' : undefined })}><option value="decision">This unit’s decision kernel</option><option value="workflow" disabled={!places.find(place => place.id === step.target)?.program}>The workflow configured on this place</option></select></label>
        <label>{step.invoke ? 'Objective passed into the nested workflow' : 'What should this unit decide?'}<textarea value={step.objective} maxLength={12000} rows={2} onChange={event => update(index, { objective: event.target.value })} /></label>
        <details><summary>Dependencies and information sharing</summary>
          {value.steps.filter(other => other.id !== step.id).map(other => { const edge = step.after.find(edge => edge.step === other.id); return <div key={other.id} className="organization-workflow-edge">
            <label><input type="checkbox" checked={!!edge} onChange={event => update(index, { after: event.target.checked ? [...step.after, { step: other.id, require: 'approved', share: 'none' }] : step.after.filter(edge => edge.step !== other.id) })} /> Wait for step {value.steps.indexOf(other) + 1} · {places.find(place => place.id === other.target)?.name ?? 'Choose a unit'}</label>
            {edge && <div className="organization-fields"><label>Continue when<select value={edge.require} onChange={event => update(index, { after: step.after.map(item => item.step === other.id ? { ...item, require: event.target.value as typeof edge.require } : item) })}><option value="approved">Its decision is approved</option><option value="complete">Its decision is complete</option></select></label><label>Share with this unit<select value={edge.share} onChange={event => update(index, { after: step.after.map(item => item.step === other.id ? { ...item, share: event.target.value as typeof edge.share } : item) })}><option value="none">Nothing · order only</option><option value="decision">Recorded decision</option><option value="reports">Decision and agent reports</option></select></label></div>}
          </div> })}
          {value.steps.length < 2 && <p>Add another step to configure dependencies.</p>}
        </details>
        <details><summary>Step resource limit</summary><p>All steps reserve resources before starting. Give repeated uses of one unit separate limits inside that unit’s remaining allocation.</p>
          <label><input type="checkbox" checked={!!step.budget} onChange={event => update(index, { budget: event.target.checked ? { inputTokens: 100000, outputTokens: 10000, inferenceCalls: 10, costMicros: 0, toolCalls: 0 } : undefined })} /> Set a limit for this step</label>
          {step.budget && usageKeys.map(key => <label key={key}>{({ inputTokens: 'Input tokens', outputTokens: 'Output tokens', inferenceCalls: 'Model calls', costMicros: 'Cost in microdollars', toolCalls: 'Deterministic checks' })[key]}<input type="number" min={0} max={100000000000} value={step.budget![key]} onChange={event => update(index, { budget: { ...step.budget!, [key]: Number(event.target.value) } })} /></label>)}
        </details>
        <button type="button" className="quiet" onClick={() => change({ ...value, steps: value.steps.filter(item => item.id !== step.id).map(item => ({ ...item, after: item.after.filter(edge => edge.step !== step.id) })) })}>Remove step</button>
      </fieldset>)}
      <button type="button" className="quiet" disabled={value.steps.length >= 256} onClick={() => change({ ...value, steps: [...value.steps, { id: 'step-' + crypto.randomUUID(), target: places[0]?.id ?? '', objective: '', checks: [], after: [] }] })}>Add unit step</button>
      <p>Save the component configuration, then ask the assistant to run this workflow with pinned source material. Creating or editing this plan does not start model calls.</p>
    </>}
  </details>
}
