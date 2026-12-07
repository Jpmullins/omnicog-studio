import { useId, useState } from 'react'
import type { AppTool } from "@omnicog/core/shared/mcp-apps"
import { toolFields, toolFormValues } from '../shared/mcp-tool-fields.js'
import type { ToolField } from '../shared/mcp-tool-fields.js'

function EditorField({ field, value, disabled, update }: {
  field: ToolField; value: unknown; disabled: boolean; update: (value: unknown) => void
}) {
  const id = useId()
  const control = { id, disabled, required: field.required, 'aria-describedby': field.description ? id + '-description' : undefined }
  return <div className="mcp-input-field">
    <label htmlFor={id}>{field.label}</label>
    {field.type === 'choice' || field.type === 'boolean'
      ? <select {...control} value={value === undefined ? '' : JSON.stringify(value)} onChange={event => {
        const next = event.target.value
        update(next ? JSON.parse(next) : undefined)
      }}>
        <option value="">{field.required ? 'Choose a value' : 'Server default'}</option>
        {field.type === 'boolean' ? <><option value="true">Yes</option><option value="false">No</option></>
          : field.values.map((choice, index) => <option key={index} value={JSON.stringify(choice)}>{String(choice)}</option>)}
      </select>
      : field.type === 'string'
        ? <input {...control} type="text" value={String(value ?? '')} minLength={field.minLength} maxLength={field.maxLength}
          onChange={event => update(event.target.value || undefined)} />
        : <input {...control} type="number" defaultValue={String(value ?? '')} min={field.min} max={field.max}
          step={field.type === 'integer' ? 1 : 'any'} onChange={event => {
            update(Number.isFinite(event.target.valueAsNumber) ? event.target.valueAsNumber : undefined)
          }} />}
    {field.description && <small id={id + '-description'} className="muted">{field.description}</small>}
  </div>
}

export function ToolArguments({ draft, setDraft, tool, busy }: {
  draft: string; setDraft: (input: string) => void; tool: AppTool; busy: boolean
}) {
  const [advanced, setAdvanced] = useState(false)
  const fields = toolFields(tool.input)
  const values = toolFormValues(draft, fields)
  const form = !advanced && fields && values

  return <>
    {form ? <>
      {!fields.length && <p className="muted">This tool takes no arguments.</p>}
      {fields.map(field => <EditorField key={field.name} field={field} value={Object.hasOwn(values, field.name) ? values[field.name] : undefined} disabled={busy} update={value => {
        const next = { ...values, [field.name]: value }
        if (value === undefined) delete next[field.name]
        setDraft(JSON.stringify(next, null, 2))
      }} />)}
    </> : <label>Tool arguments (JSON)<textarea aria-label="Tool arguments" rows={5} value={draft} maxLength={24_000} spellCheck={false}
      disabled={busy} onChange={event => setDraft(event.target.value)} /></label>}
    {fields && values && <button className="plain-link" type="button" disabled={busy}
      onClick={() => setAdvanced(!advanced)}>{form ? 'Edit JSON' : 'Use form'}</button>}
    {!form && <details><summary>Input schema</summary><pre className="mcp-schema">{JSON.stringify({ type: 'object', ...tool.input }, null, 2)}</pre></details>}
  </>
}
