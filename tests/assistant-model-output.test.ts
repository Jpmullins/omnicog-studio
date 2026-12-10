import assert from 'node:assert/strict'
import test from 'node:test'
import { z } from 'zod'
import { localGrammarSchema } from '../src/daemon/model-output-schema.js'
import { Store } from '../src/daemon/store.js'
import { Engine } from '../src/daemon/engine.js'
import { collectiveDeploymentDraftGrammar, collectiveRoleDraftGrammar } from '../src/shared/collective-authoring.js'
import type { Manifest } from "@merocosm/core/sdk/collective"

test('Local grammar projection retains structural validation and literal propertyNames data', () => {
  const schema = z.record(z.string().regex(/^[a-z]+$/), z.object({ count: z.number().int().max(3) }))
  const original = z.toJSONSchema(schema, { target: 'draft-7' }); const before = structuredClone(original)
  const projected = localGrammarSchema(original) as Record<string, unknown>
  assert.equal(projected.propertyNames, undefined); assert.deepEqual(projected.additionalProperties, original.additionalProperties); assert.deepEqual(original, before)
  assert.equal(schema.safeParse({ 'INVALID KEY': { count: 2 } }).success, false, 'original key validation remains authoritative')
  const literal = { type: 'object', properties: { data: { const: { propertyNames: 'literal user data' }, default: { propertyNames: 'keep me' } } } }
  assert.deepEqual(localGrammarSchema(literal), { ...literal, $schema: 'https://json-schema.org/draft/2020-12/schema' })
})
test('Unsupported local grammars fall back with the same output bound and reject truncated assistant responses', async context => {
  const store = new Store(':memory:');store.saveProvider({ id: 'local', name: 'Local', kind: 'compatible', model: 'test', baseUrl: 'http://127.0.0.1:1/v1', thinking: 'disabled' });const engine = new Engine(store)
  const calls: Record<string, any>[] = []; let truncated = false
  context.mock.method(globalThis, 'fetch', async (_url: unknown, options: RequestInit) => {
    const body = JSON.parse(String(options.body)); calls.push(body)
    if (body.response_format || body.structured_outputs) return Response.json({ error: { message: 'Grammar unsupported' } }, { status: 400 })
    return Response.json({ choices: [{ message: { content: '{"reply":"Ready"}' }, finish_reason: truncated ? 'length' : 'stop' }] })
  })
  try {
    assert.equal(await engine.assistantReply('local', 'Return a response', AbortSignal.timeout(5000), { type: 'object', propertyNames: { pattern: 'a' } }), '{"reply":"Ready"}')
    assert.equal(calls.length, 3)
    assert.equal(calls[0].response_format.type, 'json_schema')
    assert.equal(calls[0].response_format.json_schema.strict, true)
    assert.equal(calls[0].response_format.json_schema.schema.propertyNames, undefined)
    assert.equal(calls[0].structured_outputs, undefined)
    assert.deepEqual(calls[1].structured_outputs.json, calls[0].response_format.json_schema.schema)
    assert.equal(calls[1].response_format, undefined)
    assert.equal(calls[2].structured_outputs, undefined)
    assert.equal(calls[2].response_format, undefined)
    for (const body of calls) { assert.equal(body.max_tokens, 8192); assert.deepEqual(body.chat_template_kwargs, { enable_thinking: false }) }
    truncated = true
    await assert.rejects(engine.assistantReply('local', 'Return a response', AbortSignal.timeout(5000), { type: 'object' }), /output limit/)
  } finally { await engine.close(); store.db.close() }
})

 test('Legacy tuple schemas are converted before reaching the local grammar compiler', () => {
  const tuple = z.tuple([z.string(), z.number()]); const original = z.toJSONSchema(z.object({ tuple }), { target: 'draft-7' })
  const projected = localGrammarSchema(original) as any; const shape = projected.properties.tuple
  assert.ok(Array.isArray(shape.prefixItems)); assert.equal(Array.isArray(shape.items), false)
  assert.deepEqual(shape.prefixItems, (original.properties!.tuple as any).items)
  assert.equal(shape.minItems, 2); assert.equal(shape.maxItems, 2)
  assert.equal(tuple.safeParse([1, 'bad']).success, false)
})

test('Roster tool schemas require the actual amendment and bind identity/revision to the supplied snapshot', async () => {
  const { assistantOutputSchema } = await import('../src/shared/assistant.js')
  const schema = assistantOutputSchema({ id: 'factory', revision: 1 });assert.deepEqual(schema.required, ['reply', 'actions', 'memories'])
  const found: Record<string, any>[] = []
  function visit(value: any) { if (!value || typeof value !== 'object') return;if(value.properties?.edits && value.properties?.recruits) found.push(value);Object.values(value).forEach(visit) }
  visit(schema);assert.equal(found.length, 1)
  assert.equal(Object.keys(found[0].properties)[0], 'type');assert.ok(found[0].required.includes('edits'));assert.ok(found[0].required.includes('recruits'))
  assert.deepEqual(found[0].properties.runId, { type: 'string', const: 'factory' });assert.deepEqual(found[0].properties.revision, { type: 'integer', const: 1 })
})

test('Deployment drafts bind matching appointments to a matching gate in the authored graph', () => {
  const manifest: Manifest = { version: 1, id: 'team', actors: { lead: { capabilities: [] } }, graph: {
    output: 'appoint', nodes: {
      candidate: { action: { kind: 'input' } },
      roster: { action: { kind: 'constant', value: {
        proposers: { candidate: { capacity: 1, preferences: ['office'] } },
        receivers: { office: { capacity: 1, preferences: ['candidate'] } },
      } } },
      allocation: { action: { kind: 'matchingCheck', problem: 'roster' }, dependencies: ['roster'] },
      pair: { action: { kind: 'constant', value: { proposer: 'candidate', receiver: 'office' } } },
      selected: { action: { kind: 'requireMatch', assessment: 'allocation', pair: 'pair' }, dependencies: ['allocation', 'pair'] },
      appoint: { action: { kind: 'appointMember', policy: 'select-lead', nomination: 'candidate' }, dependencies: ['candidate', 'selected'] },
    },
  } }
  const roles = collectiveRoleDraftGrammar(manifest)
  assert.ok(roles.safeParse({ actorRoles: { lead: ['lead'] }, roles: [{ id: 'lead', appointmentEffects: { 'select-lead': 'add' } },
    { id: 'applicant', initialMembers: ['river'], appointmentEffects: { 'select-lead': 'remove' } }] }).success)
  assert.equal(roles.safeParse({ actorRoles: { absent: ['lead'] }, roles: [{ id: 'lead' }] }).success, false)
  const draft = collectiveDeploymentDraftGrammar(manifest, ['lead', 'applicant'], ['river'])
  const valid = { deployment: { appointments: [{ id: 'select-lead', node: 'appoint',
    candidates: { kind: 'not', selector: { kind: 'role', role: 'lead' } },
    authority: { kind: 'matching', gate: 'selected', candidateSide: 'proposer', counterparty: 'office' } }] },
    fixture: { workers: [{ actor: 'lead', participant: 'river' }] } }
  assert.ok(draft.safeParse(valid).success)
  const wrongGate = structuredClone(valid)
  wrongGate.deployment.appointments[0].authority.gate = 'allocation'
  assert.equal(draft.safeParse(wrongGate).success, false)
  const wrongRole = structuredClone(valid)
  wrongRole.deployment.appointments[0].candidates.selector.role = 'absent'
  assert.equal(draft.safeParse(wrongRole).success, false)
  const wrongMember = structuredClone(valid)
  wrongMember.fixture.workers[0].participant = 'absent'
  assert.equal(draft.safeParse(wrongMember).success, false)
  const extra = { ...valid, deployment: { ...valid.deployment, additionalPolicies: { procurements: {} } } }
  assert.equal(draft.safeParse(extra).success, false)
  assert.ok(collectiveDeploymentDraftGrammar(manifest, ['lead', 'applicant'], ['river'], ['procurements']).safeParse(extra).success)
})
