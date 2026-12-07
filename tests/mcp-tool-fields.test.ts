import assert from 'node:assert/strict'
import test from 'node:test'
import { toolFields, toolFormValues } from '../src/shared/mcp-tool-fields.js'

test('Tool forms preserve scalar types and keep advanced arguments editable as JSON', () => {
  const schema = {
    properties: {
      issueId: { type: 'string', description: 'The issue identifier.' },
      includeArchived: { type: 'boolean' },
      offset: { type: 'integer', minimum: -10, maximum: 10 },
      order: { enum: ['newest', 'oldest', 0] },
      labels: { type: 'array', items: { type: 'string' } },
    },
    required: ['issueId'],
  }
  const fields = toolFields(schema)
  assert.deepEqual(fields?.map(({ name, label, type, required }) => ({ name, label, type, required })), [
    { name: 'issueId', label: 'Issue Id', type: 'string', required: true },
    { name: 'includeArchived', label: 'Include Archived', type: 'boolean', required: false },
    { name: 'offset', label: 'Offset', type: 'integer', required: false },
    { name: 'order', label: 'Order', type: 'choice', required: false },
  ])
  const args = { issueId: 'QA-17', includeArchived: false, offset: -2, order: 0 }
  assert.deepEqual(toolFormValues(JSON.stringify(args), fields), args)
  assert.equal(toolFormValues(JSON.stringify({ ...args, labels: ['bug'] }), fields), undefined)
  assert.equal(toolFormValues(JSON.stringify({ ...args, offset: 1.5 }), fields), undefined)
  assert.equal(toolFields({ ...schema, required: ['labels'] }), undefined)
  assert.deepEqual(toolFormValues('{}', toolFields({})), {})
})
