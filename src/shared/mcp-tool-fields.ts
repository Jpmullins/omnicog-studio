import type { AppTool } from "@omnicog/core/shared/mcp-apps"

type Scalar = string | number | boolean
type FieldBase = { name: string; label: string; description?: string; required: boolean }
export type ToolField = FieldBase & (
  | { type: 'string'; minLength?: number; maxLength?: number }
  | { type: 'boolean' }
  | { type: 'integer' | 'number'; min?: number; max?: number }
  | { type: 'choice'; values: Scalar[] }
)

const asRecord = (value: unknown) => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
const scalar = (value: unknown): value is Scalar => typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)
const bound = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : undefined
const length = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined

export function toolFields(input: AppTool['input']): ToolField[] | undefined {
  const required = new Set(input.required ?? [])
  const properties = Object.entries(input.properties ?? {})
  const fields = properties.flatMap(([name, value]): ToolField[] => {
    const schema = asRecord(value)
    if (!schema || schema.oneOf || schema.anyOf || schema.allOf || schema.$ref || schema.const !== undefined) return []
    const readable = name.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ')
    const base = {
      name, required: required.has(name),
      label: typeof schema.title === 'string' && schema.title.trim() ? schema.title.trim() : readable.charAt(0).toUpperCase() + readable.slice(1),
      description: typeof schema.description === 'string' ? schema.description : undefined,
    }
    if (Array.isArray(schema.enum)) return schema.enum.length && schema.enum.every(scalar) ? [{ ...base, type: 'choice', values: schema.enum }] : []
    if (schema.type === 'boolean') return [{ ...base, type: schema.type }]
    if (schema.type === 'string') return [{ ...base, type: schema.type, minLength: length(schema.minLength), maxLength: length(schema.maxLength) }]
    if (schema.type === 'number' || schema.type === 'integer') return [{ ...base, type: schema.type, min: bound(schema.minimum), max: bound(schema.maximum) }]
    return []
  })
  if ((properties.length && !fields.length) || [...required].some(name => !fields.some(field => field.name === name))) return
  return fields
}

export function toolFormValues(draft: string, fields: ToolField[] | undefined): Record<string, unknown> | undefined {
  if (!fields) return
  let values: Record<string, unknown> | undefined
  try { values = asRecord(JSON.parse(draft)) } catch { return }
  const byName = new Map(fields.map(field => [field.name, field]))
  if (Object.entries(values ?? {}).some(([name, value]) => {
    const field = byName.get(name)
    return !field || (field.type === 'choice' ? !field.values.includes(value as Scalar) : field.type === 'integer'
      ? !Number.isInteger(value) : field.type === 'number' ? !Number.isFinite(value) : typeof value !== field.type)
  })) return
  return values
}
