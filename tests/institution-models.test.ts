import assert from 'node:assert/strict'
import test from 'node:test'
import { Store } from '../src/daemon/store.js'
import { Societies } from '../src/daemon/society.js'
import { compileSociety, societySchema } from '../src/shared/society.js'
import { institutionModelIssue, preferredInstitutionModel } from "@omnicog/core/shared/institution-models"
import { minimumSwarmWorkers } from '../src/shared/swarm-count.js'

test('Institutional routing distinguishes subscription planning, missing/unavailable models and metered local execution', () => {
  assert.match(institutionModelIssue({ kind: 'openai-plan' })!, /subscriptions/)
  assert.match(institutionModelIssue({ kind: 'compatible', available: false })!, /Reconnect/)
  assert.equal(institutionModelIssue({ kind: 'compatible' }), undefined, 'Undefined availability is the supported local-model convention')
  assert.ok(institutionModelIssue())
  assert.equal(preferredInstitutionModel([{ id: 'chat', kind: 'openai-plan' }, { id: 'spark', kind: 'compatible' }], 'chat')?.id, 'spark')
  assert.equal(preferredInstitutionModel([{ id: 'chat', kind: 'openai-plan' }]), undefined)
  assert.equal(minimumSwarmWorkers('Build a swarm of at least 10 distinct agents.'), 10)
  assert.equal(minimumSwarmWorkers('Recruit no fewer than 12 workers.'), 12)
  assert.equal(minimumSwarmWorkers('Do not recruit at least 10 agents.'), undefined)
  assert.equal(minimumSwarmWorkers('I said at least 10 agents but actually use 4.'), undefined)
})

test('Builder repairs an unusable subscription assignment before saving an agent', async () => {
  const store = new Store(':memory:'); store.saveProvider({ id: 'subscription', name: 'ChatGPT', kind: 'openai-plan', model: 'test', baseUrl: 'http://127.0.0.1:1/v1' }); store.saveProvider({ id: 'local', name: 'Local', kind: 'compatible', model: 'test', baseUrl: 'http://127.0.0.1:1/v1' })
  const prompts: string[] = []; let calls = 0
  const service = new Societies(store, { models: () => { throw Error('Construction does not execute agents') }, reply: async (_id, prompt) => {
    prompts.push(prompt); calls++
    return JSON.stringify({ summary: 'Created an author on the local model', done: true, operations: [{ type: 'putNode', node: { id: 'author', parentId: 'root', name: 'Ada', kind: 'agent', agent: { providerId: calls === 1 ? 'subscription' : 'local', role: 'author', family: 'authors', instruction: 'Evaluate source' } } }] })
  } })
  try {
    await service.command({ type: 'create', society: societySchema.parse({ version: 1, id: 'community', name: 'Community', revision: 0, nodes: [{ id: 'root', name: 'Community', kind: 'community', budget: { inputTokens: 100000, outputTokens: 10000, inferenceCalls: 10, toolCalls: 1, costMicros: 0 } }], links: [] }) })
    await service.command({ type: 'build', id: 'community', revision: 0, providerId: 'subscription', instruction: 'Create Ada with a model that can execute institutional work.' })
    for (let i = 0; i < 100 && (await service.command({ type: 'read', id: 'community' })).building; i++) await new Promise(resolve => setTimeout(resolve, 5))
    const result = await service.command({ type: 'read', id: 'community' })
    assert.equal(result.build?.state, 'complete'); assert.equal(result.society!.revision, 1); assert.equal(result.society!.nodes.find(node => node.agent)?.agent?.providerId, 'local')
    assert.equal(calls, 2); assert.match(prompts[1], /Institutional agents need a local model/)
    const graph = service.read('community'); graph.nodes.push({ ...graph.nodes[1], id: 'reviewer', name: 'Reviewer', agent: { ...graph.nodes[1].agent!, role: 'reviewer', family: 'reviewers', providerId: 'subscription' } })
    assert.throws(() => compileSociety(graph, 'root', store.snapshot().providers), /subscriptions/)
  } finally { await service.close(); store.db.close() }
})

test('A builder connection request remains visible and can continue after an agent model is connected', async () => {
  const store = new Store(':memory:'); store.saveProvider({ id: 'subscription', name: 'ChatGPT', kind: 'openai-plan', model: 'test', baseUrl: 'http://127.0.0.1:1/v1' })
  const service = new Societies(store, { models: () => { throw Error('No execution authorized') }, reply: async () => JSON.stringify(store.getProvider('local') ? {
    summary: 'Ada is now configured on the local model.', done: true, operations: [{ type: 'putNode', node: { id: 'ada', parentId: 'root', name: 'Ada', kind: 'agent', agent: { providerId: 'local', role: 'author', family: 'authors', instruction: 'Evaluate source' } } }],
  } : { summary: 'Connect a local model or API for Ada; your ChatGPT assistant can stay as it is.', needsConnection: true, done: false, operations: [] }) })
  const settled = async () => { for (let i = 0; i < 100; i++) { const result = await service.command({ type: 'read', id: 'community' }); if (!result.building) return result; await new Promise(resolve => setTimeout(resolve, 5)) }; throw Error('Construction did not settle') }
  try {
    await service.command({ type: 'create', society: societySchema.parse({ version: 1, id: 'community', name: 'Community', revision: 0, nodes: [{ id: 'root', name: 'Community', kind: 'community', budget: { inputTokens: 100000, outputTokens: 10000, inferenceCalls: 10, toolCalls: 1, costMicros: 0 } }], links: [] }) })
    await service.command({ type: 'build', id: 'community', revision: 0, providerId: 'subscription', instruction: 'Create Ada.' })
    const waiting = await settled(); assert.equal(waiting.build?.state, 'needs-model'); assert.match(waiting.build!.message!, /Connect a local/); assert.equal(waiting.society!.revision, 0)
    store.saveProvider({ id: 'local', name: 'Local', kind: 'compatible', model: 'test', baseUrl: 'http://127.0.0.1:1/v1' })
    await service.command({ type: 'resumeBuild', id: 'community' }); const complete = await settled(); assert.equal(complete.build?.state, 'complete'); assert.equal(complete.society!.nodes.find(node => node.agent)?.agent?.providerId, 'local')
  } finally { await service.close(); store.db.close() }
})
