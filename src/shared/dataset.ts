import { parse } from 'csv-parse/browser/esm/sync'
import { z } from 'zod'

export const datasetLimits = { bytes: 225_000, rows: 960, columns: 40, recordSize: 1600, batchSize: 16 } as const
export const csvInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(240),
  text: z.string().min(1).max(datasetLimits.bytes),
})
export type CsvInput = z.infer<typeof csvInputSchema>
export type Dataset = { name: string; columns: string[]; rows: string[][] }
export type DatasetRun = Dataset & { assignments: Record<string, number> }

export function readDataset(input: CsvInput): Dataset {
  if (new TextEncoder().encode(input.text).byteLength > datasetLimits.bytes) throw new Error('Choose a CSV under 225 KB.')
  let records: string[][]
  try {
    records = parse(input.text, { bom: true, skip_empty_lines: true, max_record_size: datasetLimits.recordSize,
      to: datasetLimits.rows + 2 })
  } catch {
    throw new Error('Use a comma-separated file with consistent columns and rows under 1,600 characters.')
  }
  const [header = [], ...rows] = records
  const columns = header.map(name => name.trim())
  if (!columns.length || columns.length > datasetLimits.columns || new Set(columns).size !== columns.length ||
    columns.some(name => !name || name.length > 120 || /[\r\n]/.test(name))) {
    throw new Error('Use a header with distinct column names and at most 40 columns.')
  }
  if (!rows.length || rows.length > datasetLimits.rows) throw new Error('Choose a CSV with 1 to 960 data rows.')
  return { name: input.name, columns, rows }
}

export function datasetRecord(dataset: DatasetRun, taskId: string) {
  const row = dataset.assignments[taskId]
  if (!Number.isInteger(row)) return undefined
  return { row: row + 1, fields: Object.fromEntries(dataset.columns.map((column, index) => [column, dataset.rows[row][index]])) }
}
