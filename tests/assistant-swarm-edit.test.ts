import test from 'node:test'
import assert from 'node:assert/strict'
import { Store } from '../src/daemon/store.js'
import { Engine } from '../src/daemon/engine.js'
import { PersonalAssistant } from '../src/daemon/assistant.js'
import { editSwarmAgent } from '../src/daemon/assistant-swarm.js'
import { sample } from '../src/shared/templates.js'
import { hashJson } from "@omnicog/core/kernel/canonical"

for (const status of ['paused', 'complete'] as const) test(`Conversational agent edits preserve bindings and reports and never execute a ${status} swarm`, async () => {
  const store = new Store(':memory:'); const engine = new Engine(store)
  for (const id of ['local', 'explicit']) store.saveProvider({ id, name: id, kind: 'compatible', model: 'fixture', baseUrl: 'http://127.0.0.1:1' })
  const run = { ...structuredClone(sample), id: 'editable', sample: undefined, status, pauseReason: 'waiting' as const, providerId: 'local' }
  const task = run.definition.tasks[0]; task.agent = 'Ada'; task.providerId = 'explicit'; run.tasks[task.id].output = 'Preserve this earlier report.'
  store.saveRun(run); let replies = 0; let edits = 0
  const assistant = new PersonalAssistant(store, async (_id, prompt) => {
    replies++; assert.match(prompt, /Ada/); assert.match(prompt, /explicit/)
    return JSON.stringify({ reply: 'I will update Ada’s instructions.', actions: [{ type: 'editSwarmAgent', runId: run.id, taskId: task.id, revision: run.revision, changes: { brief: 'Review the evidence carefully.' } }] })
  }, { context: () => ({}), build: async () => { throw Error('Do not create an institution') }, editSwarmAgent: async action => { edits++; await editSwarmAgent(store, engine, action) } })
  try {
    const chat = (await assistant.command({ type: 'create', runId: run.id })).session!
    const command = { type: 'send' as const, id: chat.id, requestId: crypto.randomUUID(), providerId: 'local', text: 'Change Ada’s instructions to review the evidence carefully.' }
    const result = await assistant.command(command); const changed = store.getRun(run.id)!
    assert.equal(result.session!.messages.at(-1)!.swarmChange!.status, 'updated', result.session!.messages.at(-1)!.swarmChange!.message)
    assert.equal(changed.status, 'paused'); assert.equal(changed.pauseReason, 'user')
    assert.equal(changed.definition.tasks[0].brief, 'Review the evidence carefully.'); assert.equal(changed.definition.tasks[0].providerId, 'explicit'); assert.equal(changed.definition.tasks[0].agent, 'Ada')
    assert.equal(changed.tasks[task.id].output, 'Preserve this earlier report.')
    assert.equal(hashJson(changed.definition.tasks.slice(1)), hashJson(run.definition.tasks.slice(1)))
    await assistant.command(command); assert.equal(replies, 1); assert.equal(edits, 1)
    await editSwarmAgent(store, engine, { type: 'editSwarmAgent', runId: run.id, taskId: task.id, revision: changed.revision, changes: { providerId: null } })
    assert.equal(store.getRun(run.id)!.definition.tasks[0].providerId, undefined, 'Explicitly restoring swarm defaults clears the override')
    assert.equal(store.getRun(run.id)!.status, 'paused')
  } finally { assistant.close(); await engine.close(); store.db.close() }
})

test('An assistant cannot edit another run or apply a stale agent configuration', async () => {
  const store = new Store(':memory:'); let invoked = false; let target = 'other'
  const run = { ...structuredClone(sample), id: 'selected', sample: undefined, status: 'paused' as const }; store.saveRun(run)
  store.saveProvider({ id: 'local', name: 'Local', kind: 'compatible', model: 'test', baseUrl: 'http://127.0.0.1:1' })
  const assistant = new PersonalAssistant(store, async () => JSON.stringify({ reply: 'I will change it.', actions: [{ type: 'editSwarmAgent', runId: target, taskId: run.definition.tasks[0].id, revision: 0, changes: { agent: 'Replacement' } }] }), { context: () => ({}), build: async () => {}, editSwarmAgent: async () => { invoked = true } })
  try {
    const chat = (await assistant.command({ type: 'create', runId: run.id })).session!
    for (target of ['other', 'selected']) {
      const result = await assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Update this agent.' })
      assert.equal(result.session!.messages.at(-1)!.swarmChange!.status, 'failed'); assert.equal(invoked, false)
    }
    assert.equal(hashJson(store.getRun(run.id)), hashJson(run))
  } finally { assistant.close(); store.db.close() }
})

test('Text edits preserve a disconnected binding, while invalid new routes and running edits fail atomically', async () => {
  const store = new Store(':memory:'); const engine = new Engine(store)
  const run = { ...structuredClone(sample), id: 'offline-edit', sample: undefined, status: 'complete' as const, providerId: 'offline' }; const task = run.definition.tasks[0]
  task.providerId = 'offline'; store.saveRun(run)
  try {
    const revision = run.revision
    await assert.rejects(editSwarmAgent(store, engine, { type: 'editSwarmAgent', runId: run.id, taskId: task.id, revision, changes: { providerId: 'invented', brief: 'Do not save this.' } }))
    assert.equal(hashJson(store.getRun(run.id)), hashJson(run))
    await editSwarmAgent(store, engine, { type: 'editSwarmAgent', runId: run.id, taskId: task.id, revision, changes: { brief: 'Saved while the model is disconnected.' } })
    assert.equal(store.getRun(run.id)!.definition.tasks[0].providerId, 'offline'); assert.equal(store.getRun(run.id)!.status, 'paused')
    const running = { ...store.getRun(run.id)!, status: 'running' as const }; store.saveRun(running)
    await assert.rejects(editSwarmAgent(store, engine, { type: 'editSwarmAgent', runId: run.id, taskId: task.id, revision: running.revision, changes: { agent: 'Do not rename' } }), /Pause/)
    assert.equal(hashJson(store.getRun(run.id)), hashJson(running))
  } finally { await engine.close(); store.db.close() }
})
