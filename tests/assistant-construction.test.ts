import assert from 'node:assert/strict'
import test from 'node:test'
import { Store } from '../src/daemon/store.js'
import { Societies } from '../src/daemon/society.js'
import { PersonalAssistant } from '../src/daemon/assistant.js'
import { initialSociety } from '../src/shared/society.js'
import { constructionMessage, summarizeConstruction } from '../src/shared/construction-receipt.js'
import type { SocietyBuild } from '../src/shared/society.js'
async function wait(check: () => boolean | Promise<boolean>) { for (let i = 0; i < 300; i++) { if (await check()) return;await new Promise(resolve => setTimeout(resolve, 5)) } throw Error('Construction did not reach expected state') }

test('Chat resolves the exact saved construction through progress, completion, later failure and restart without inference on reads', async () => {
  const store = new Store(':memory:');store.saveProvider({ id: 'local', name: 'Local', kind: 'compatible', model: 'fixture', baseUrl: 'http://127.0.0.1:1' })
  let release!: () => void, builderCalls = 0, planningCalls = 0, fail = false, resume = false
  const gate = new Promise<void>(resolve => { release = resolve })
  let service = new Societies(store, { models: () => { throw Error('No agent execution') }, reply: async () => {
    builderCalls++;if (fail) throw Error('Fixture builder unavailable')
    if (builderCalls === 1) return JSON.stringify({ summary: 'Added the lab.', done: false, operations: [{ type: 'putNode', node: { id: 'lab', parentId: 'community', name: 'Lab', kind: 'team' } }] })
    await gate;return JSON.stringify({ summary: 'The requested lab is saved.', done: true, operations: [] })
  } })
  const architecture = () => ({ control: async (id: string, action: 'stopBuild' | 'resumeBuild') => { const result = await service.command({ type: action, id });return action === 'resumeBuild' ? { buildId: result.build!.id } : undefined }, context: (id: string, focus?: string) => service.context(id, focus), construction: (id: string, buildId: string) => service.constructionReceipt(id, buildId), build: async (input: { id: string; providerId: string; instruction: string }) => {
    const result = await service.command({ type: 'build', ...input, revision: service.read(input.id).revision });return { buildId: result.build!.id }
  } })
  let assistant = new PersonalAssistant(store, async () => { planningCalls++;return JSON.stringify({ reply: 'I will build the lab.', actions: resume ? [{ type: 'controlOrganization', action: 'resumeBuild' }] : [{ type: 'buildInstitution', societyId: 'world', instruction: 'Build a lab' }] }) }, architecture())
  try {
    await service.command({ type: 'create', society: initialSociety('World', 'world') })
    const chat = (await assistant.command({ type: 'create', organization: { id: 'world' } })).session!
    await assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Build a lab.' })
    await wait(() => service.read('world').revision === 1)
    let read = (await assistant.command({ type: 'read', id: chat.id })).session!, change = read.messages.at(-1)!.organizationChange!
    assert.equal(change.status, 'building');assert.equal(change.construction!.batches, 1);assert.equal(change.construction!.definitionUpdates, 1)
    const firstId = change.construction!.id, raw = String(store.db.prepare('SELECT data FROM assistant_sessions WHERE id = ?').get(chat.id)!.data)
    release();await wait(() => service.latestBuild('world')?.state === 'complete')
    read = (await assistant.command({ type: 'read', id: chat.id })).session!;change = read.messages.at(-1)!.organizationChange!
    assert.equal(change.status, 'built');assert.equal(change.construction!.id, firstId);assert.equal(change.construction!.revision, 1);assert.match(change.message, /Construction finished/)
    assert.equal(String(store.db.prepare('SELECT data FROM assistant_sessions WHERE id = ?').get(chat.id)!.data), raw, 'reading projects current saved status without rewriting conversation history')
    assert.equal(planningCalls, 1);assert.equal(builderCalls, 2)
    fail = true
    await assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Make another change.' })
    await wait(() => service.latestBuild('world')?.state === 'failed')
    read = (await assistant.command({ type: 'read', id: chat.id })).session!
    assert.equal(read.messages[1].organizationChange!.status, 'built');assert.equal(read.messages[1].organizationChange!.construction!.id, firstId)
    assert.equal(read.messages.at(-1)!.organizationChange!.status, 'failed');assert.match(read.messages.at(-1)!.organizationChange!.construction!.error!, /Fixture builder unavailable/)
    assert.notEqual(read.messages.at(-1)!.organizationChange!.construction!.id, firstId)
    const failedId = read.messages.at(-1)!.organizationChange!.construction!.id
    resume = true;fail = false
    await assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Continue the saved construction.' })
    await wait(() => service.latestBuild('world')?.state === 'complete')
    read = (await assistant.command({ type: 'read', id: chat.id })).session!
    assert.equal(read.messages[3].organizationChange!.status, 'failed');assert.equal(read.messages.at(-1)!.organizationChange!.status, 'built')
    assert.notEqual(read.messages.at(-1)!.organizationChange!.construction!.id, failedId)
    assistant.close();await service.close()
    service = new Societies(store, { reply: async () => { throw Error('Restart must not infer') }, models: () => { throw Error('Restart must not execute') } })
    assistant = new PersonalAssistant(store, async () => { throw Error('Read must not infer') }, architecture())
    read = (await assistant.command({ type: 'read', id: chat.id })).session!
    assert.equal(read.messages[1].organizationChange!.status, 'built');assert.equal(read.messages[3].organizationChange!.status, 'failed');assert.equal(read.messages.at(-1)!.organizationChange!.status, 'built')
    assert.equal(service.constructionReceipt('another-world', firstId), undefined)
  } finally { release();assistant.close();await service.close();store.db.close() }
})

test('Construction summaries distinguish stopped, interrupted and model-blocked work without claiming new agents or completion', () => {
  const base: SocietyBuild = { id: 'build', state: 'running', instruction: 'Build', providerId: 'local', startedAt: '2026-12-05', batches: 2,
    changes: [{ revision: 1, summary: 'Updated twice', nodeIds: ['a'], nodeCount: 1000, relationshipCount: 8, at: '' }, { revision: 2, summary: 'Renamed', nodeIds: ['a'], nodeCount: 1, relationshipCount: 0, at: '' }] }
  const receipt = summarizeConstruction(base);assert.equal(receipt.definitionUpdates, 1001);assert.equal(receipt.relationshipUpdates, 8)
  for (const state of ['stopped', 'interrupted', 'needs-model'] as const) {
    const message = constructionMessage(summarizeConstruction({ ...base, state }))
    assert.doesNotMatch(message, /Construction finished|new agents/)
    assert.match(message, /1001 place or agent changes/)
  }
})

test('Startup interruption is reflected in its linked chat receipt without restarting construction', async () => {
  const store = new Store(':memory:')
  let service = new Societies(store, { models: () => { throw Error('No execution') }, reply: async () => { throw Error('No inference') } })
  await service.command({ type: 'create', society: initialSociety('World', 'world') });await service.close()
  const build: SocietyBuild = { id: 'crash-build', state: 'running', instruction: 'Build', providerId: 'local', startedAt: '2026-12-05', batches: 0, changes: [] }
  store.db.prepare('INSERT INTO society_builds VALUES (?, ?, ?)').run(build.id, 'world', JSON.stringify(build))
  service = new Societies(store, { models: () => { throw Error('No execution') }, reply: async () => { throw Error('No inference') } })
  const assistant = new PersonalAssistant(store, async () => { throw Error('No inference') }, { context: (id, focus) => service.context(id, focus), construction: (id, buildId) => service.constructionReceipt(id, buildId), build: async () => { throw Error('No new build') } })
  try {
    const chat = (await assistant.command({ type: 'create', organization: { id: 'world' } })).session!
    chat.messages.push({ id: '00000000-0000-4000-8000-000000000001', role: 'assistant', text: 'Construction requested.', at: '', organizationChange: { id: 'world', status: 'building', message: 'Started', construction: summarizeConstruction(build) } })
    store.db.prepare('UPDATE assistant_sessions SET data = ? WHERE id = ?').run(JSON.stringify(chat), chat.id)
    const result = await assistant.command({ type: 'read', id: chat.id })
    assert.equal(result.session!.messages[0].organizationChange!.status, 'interrupted');assert.match(result.session!.messages[0].organizationChange!.message, /app restart/)
    assert.equal((await service.command({ type: 'read', id: 'world' })).building, false)
  } finally { assistant.close();await service.close();store.db.close() }
})
