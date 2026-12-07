import test from 'node:test'
import assert from 'node:assert/strict'
import { prepareSwarmAmendment } from '../src/daemon/swarm-amendment.js'
import { Store } from '../src/daemon/store.js'
import { Engine } from '../src/daemon/engine.js'
import { makeTeam } from '../src/daemon/swarm.js'
import type { Run } from '../src/shared/protocol.js'
import { hashJson } from "@omnicog/core/kernel/canonical"

function fixture(): Run {
  const definition = makeTeam('Produce a checked report', { name: 'Factory', briefing: 'Review evidence', workers: Array.from({ length: 5 }, (_, i) => ({ agent: 'Pair ' + i, title: 'Worker ' + i, brief: 'Check the supplied source.' })), deliverable: { title: 'Report', brief: 'Assemble the checked findings.', wordLimit: 500 } }, 'mesh')
  return { id: 'factory', revision: 1, mode: 'swarm', status: 'paused', pauseReason: 'failed', createdAt: new Date().toISOString(), providerId: 'local', definition, messages: [], tasks: Object.fromEntries(definition.tasks.map(task => [task.id, { status: task.role === 'verifier' ? 'blocked' : 'complete', attempt: task.role === 'verifier' ? 3 : 1, output: 'Original report for ' + task.id, error: task.role === 'verifier' ? 'Not approved' : undefined }])) }
}
const amendment = { edits: Array.from({ length: 5 }, (_, i) => ({ taskId: 'agent-' + (i + 1), agent: 'Person ' + (i + 1) })), recruits: Array.from({ length: 5 }, (_, i) => ({ agent: 'New person ' + (i + 1), title: 'New role ' + i, brief: 'Independently examine the bounded evidence.' })) }

test('An atomic roster amendment creates ten real workers and requeues every affected delivery/review exactly once', () => {
  const original = fixture(); const originalHash = hashJson(original); const { run, added, affected } = prepareSwarmAmendment(original, amendment)
  assert.equal(hashJson(original), originalHash); assert.equal(run.status, 'paused'); assert.equal(run.pauseReason, 'user'); assert.equal(run.revision, 2)
  const workers = run.definition.tasks.filter(task => task.role === 'worker' && !task.purpose)
  assert.equal(workers.length, 10); assert.equal(new Set(workers.map(task => task.id)).size, 10); assert.equal(added.length, 5)
  for (const old of original.definition.tasks.filter(task => !task.purpose && task.role === 'worker')) assert.deepEqual(run.tasks[old.id], original.tasks[old.id], 'renaming does not invent or repeat work')
  for (const task of run.definition.tasks.filter(task => task.purpose === 'deliverable' || task.role === 'verifier')) {
    assert.ok(added.every(id => task.dependsOn.includes(id))); assert.equal(run.tasks[task.id].status, 'queued')
    assert.equal(run.tasks[task.id].previousAttempts!.length, 1); assert.equal(run.tasks[task.id].previousAttempts![0].output, original.tasks[task.id].output)
  }
  assert.equal(new Set(affected).size, 2)
  for (const id of added) assert.deepEqual(run.tasks[id], { status: 'queued', attempt: 0 })
})
test('Semantic edits invalidate downstream work, while duplicate, missing and oversized amendments are rejected without mutation', () => {
  const original = fixture(), before = hashJson(original)
  const plan = prepareSwarmAmendment(original, { edits: [{ taskId: 'agent-1', brief: 'A revised evidence check.' }], recruits: [] })
  assert.ok(plan.affected.includes('agent-1')); assert.equal(plan.run.tasks['agent-1'].previousAttempts![0].output, original.tasks['agent-1'].output)
  assert.throws(() => prepareSwarmAmendment(original, { edits: [{ taskId: 'absent', agent: 'No' }], recruits: [] }), /existing/)
  assert.throws(() => prepareSwarmAmendment(original, { edits: [amendment.edits[0], amendment.edits[0]], recruits: [] }), /once/)
  assert.throws(() => prepareSwarmAmendment(original, { edits: [], recruits: Array.from({ length: 28 }, () => amendment.recruits[0]) }), /32 workers/)
  assert.throws(() => prepareSwarmAmendment({ ...original, status: 'running' }, amendment), /Pause/)
  assert.equal(hashJson(original), before)
})
test('The engine rejects stale or invalid routes atomically and saves a paused roster without inference', async () => {
  const store = new Store(':memory:'); const engine = new Engine(store); store.saveProvider({ id: 'local', name: 'Local', kind: 'compatible', model: 'test', baseUrl: 'http://127.0.0.1:1' });const original = fixture();store.saveRun(original)
  try {
    await assert.rejects(engine.command({ type: 'amendSwarm', runId: original.id, revision: 0, ...amendment }), /changed/)
    await assert.rejects(engine.command({ type: 'amendSwarm', runId: original.id, revision: 1, edits: [{ taskId: 'agent-1', providerId: 'invented' }], recruits: amendment.recruits }), /provider|model|connected/i)
    assert.equal(hashJson(store.getRun(original.id)), hashJson(original))
    await engine.command({ type: 'amendSwarm', runId: original.id, revision: 1, ...amendment })
    assert.equal(store.getRun(original.id)!.definition.tasks.length, 12); assert.equal(store.getRun(original.id)!.status, 'paused')
  } finally { await engine.close();store.db.close() }
})

test('The assistant applies a multi-agent roster request as one fenced amendment without inference execution', async context => {
  const { PersonalAssistant } = await import('../src/daemon/assistant.js');const store = new Store(':memory:');const engine = new Engine(store)
  store.saveProvider({ id: 'local', name: 'Local', kind: 'compatible', model: 'test', baseUrl: 'http://127.0.0.1:1' });const original = fixture();store.saveRun(original);let operations = 0, inference = 0
  context.mock.method(globalThis, 'fetch', async () => { inference++; throw new Error('No agent execution is authorized') })
  const assistant = new PersonalAssistant(store, async () => JSON.stringify({ reply: 'I will repair the existing roster.', actions: [{ type: 'amendSwarm', runId: original.id, revision: original.revision, ...amendment }] }), { context: () => ({}), build: async () => { throw Error('Do not create another institution') }, amendSwarm: async action => { operations++;return (await engine.command(action)).message! } })
  try {
    const chat = (await assistant.command({ type: 'create', runId: original.id })).session!
    const request = { type: 'send' as const, id: chat.id, providerId: 'local', text: 'Repair the existing roster to ten actual workers.', requestId: crypto.randomUUID() }
    const result = await assistant.command(request);assert.equal(result.session!.messages.at(-1)!.swarmChange!.status, 'updated');assert.match(result.session!.messages.at(-1)!.swarmChange!.message, /10 actual workers/)
    await assistant.command(request);assert.equal(operations, 1);assert.equal(inference, 0);assert.equal(store.getRun(original.id)!.revision, 2)
  } finally { assistant.close();await engine.close();store.db.close() }
})
test('The assistant cannot guess a newer revision after another editor changes the supplied snapshot', async () => {
  const { PersonalAssistant } = await import('../src/daemon/assistant.js');const store = new Store(':memory:');const original = fixture();store.saveRun(original);let invoked = false
  store.saveProvider({ id: 'local', name: 'Local', kind: 'compatible', model: 'test', baseUrl: 'http://127.0.0.1:1' })
  const assistant = new PersonalAssistant(store, async () => { const changed = store.getRun(original.id)!;changed.revision++;store.saveRun(changed);return JSON.stringify({ reply: 'I will amend it.', actions: [{ type: 'amendSwarm', runId: original.id, revision: changed.revision, ...amendment }] }) }, { context: () => ({}), build: async () => {}, amendSwarm: async () => { invoked = true;return '' } })
  try {
    const chat = (await assistant.command({ type: 'create', runId: original.id })).session!;const result = await assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Repair this roster.' })
    assert.equal(result.session!.messages.at(-1)!.swarmChange!.status, 'failed');assert.equal(invoked, false);assert.equal(store.getRun(original.id)!.definition.tasks.length, 7)
  } finally { assistant.close();store.db.close() }
})

test('Invalid action batches are repaired before any operation is applied, rather than silently discarded', async () => {
  const { PersonalAssistant } = await import('../src/daemon/assistant.js');const store = new Store(':memory:');const engine = new Engine(store);const original = fixture();store.saveRun(original)
  store.saveProvider({ id: 'local', name: 'Local', kind: 'compatible', model: 'test', baseUrl: 'http://127.0.0.1:1' });let calls = 0, applied = 0
  const assistant = new PersonalAssistant(store, async (_id, prompt) => { calls++;if (calls === 1) return JSON.stringify({ reply: 'I updated everything.', actions: [{ type: 'amendSwarm', runId: original.id, revision: 1, edits: [{ taskId: 'agent-1' }], recruits: amendment.recruits }] });assert.match(prompt, /NO ACTIONS WERE APPLIED/);assert.equal(store.getRun(original.id)!.revision, 1);return JSON.stringify({ reply: 'I will apply the corrected amendment.', actions: [{ type: 'amendSwarm', runId: original.id, revision: 1, ...amendment }] }) }, { context: () => ({}), build: async () => {}, amendSwarm: async action => { applied++;return (await engine.command(action)).message! } })
  try { const chat = (await assistant.command({ type: 'create', runId: original.id })).session!;const result = await assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Repair this roster.' });assert.equal(calls, 2);assert.equal(applied, 1);assert.equal(result.session!.messages.length, 2);assert.equal(result.session!.messages.at(-1)!.swarmChange!.status, 'updated') }
  finally { assistant.close();await engine.close();store.db.close() }
})
test('Repeated invalid actions produce an explicit no-change response without persisting a completion claim', async () => {
  const { PersonalAssistant } = await import('../src/daemon/assistant.js');const store = new Store(':memory:');const original = fixture();store.saveRun(original)
  store.saveProvider({ id: 'local', name: 'Local', kind: 'compatible', model: 'test', baseUrl: 'http://127.0.0.1:1' });let calls = 0
  const assistant = new PersonalAssistant(store, async () => { calls++;return JSON.stringify({ reply: 'I already changed it.', actions: [{ type: 'editSwarmAgent', runId: original.id, taskId: 'agent-1', revision: 1, changes: {} }] }) }, { context: () => ({}), build: async () => {}, editSwarmAgent: async () => { throw Error('Must not apply invalid actions') } })
  try { const chat = (await assistant.command({ type: 'create', runId: original.id })).session!;const result = await assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Edit this agent.' });assert.equal(calls, 3);assert.match(result.session!.messages.at(-1)!.text, /no changes were made/);assert.equal(hashJson(store.getRun(original.id)), hashJson(original)) }
  finally { assistant.close();store.db.close() }
})


test('Explicit worker inputs support forward references and preserve the configuration behind archived reports', () => {
  const original = fixture()
  const { run } = prepareSwarmAmendment(original, { edits: [], recruits: [
    { id: 'auditor', agent: 'Auditor', title: 'Check findings', brief: 'Audit the case designer and existing rubric.', dependsOn: ['designer', 'agent-3'] },
    { id: 'designer', agent: 'Designer', title: 'Design cases', brief: 'Extend the existing cases.', dependsOn: ['agent-1'] },
  ] })
  assert.deepEqual(run.definition.tasks.find(task => task.id === 'auditor')!.dependsOn, ['designer', 'agent-3'])
  for (const task of original.definition.tasks.filter(task => task.purpose === 'deliverable' || task.role === 'verifier')) {
    const archived = run.tasks[task.id].previousAttempts!.at(-1)!
    assert.deepEqual(archived.definition, task); assert.equal(archived.definitionRevision, original.revision)
  }
  const recruit = { id: 'new-worker', agent: 'New', title: 'Check', brief: 'Check supplied evidence.' }
  assert.throws(() => prepareSwarmAmendment(original, { edits: [], recruits: [{ ...recruit, id: 'agent-1' }] }), /already exists/)
  assert.throws(() => prepareSwarmAmendment(original, { edits: [], recruits: [{ ...recruit, dependsOn: ['missing'] }] }))
  assert.throws(() => prepareSwarmAmendment(original, { edits: [], recruits: [{ ...recruit, dependsOn: ['verifier'] }] }))
  const delivery = original.definition.tasks.find(task => task.purpose === 'deliverable')!
  assert.throws(() => prepareSwarmAmendment(original, { edits: [{ taskId: delivery.id, dependsOn: [] }], recruits: [] }), /cannot remove/)
})

test('Resuming an amended swarm supplies actual dependency reports without rerunning preserved workers', async context => {
  const store = new Store(':memory:'), engine = new Engine(store), original = fixture(), calls = new Map<string, string>()
  store.saveProvider({ id: 'local', name: 'Local', kind: 'compatible', model: 'test', baseUrl: 'http://127.0.0.1:1/v1' });store.saveRun(original)
  context.mock.method(globalThis, 'fetch', async (_url: unknown, options: RequestInit) => {
    const prompt: string = JSON.parse(String(options.body)).messages[0].content
    const id = prompt.match(/Your agent ID is ([\w-]+)\./)![1];calls.set(id, prompt)
    const result = id === 'verifier' ? { passed: true, report: 'Evidence checked.' } : id === 'swarm-deliverable' ? 'A checked report.' : { action: 'report', report: 'Evaluated supplied cases against the original rubric.' }
    return Response.json({ choices: [{ message: { content: typeof result === 'string' ? result : JSON.stringify(result) } }] })
  })
  try {
    await engine.command({ type: 'amendSwarm', runId: original.id, revision: 1, edits: [], recruits: [{ id: 'evaluator', agent: 'Evaluator', title: 'Evaluate evidence', brief: 'Apply the supplied rubric.', dependsOn: ['agent-3'] }] })
    assert.equal(calls.size, 0)
    await engine.command({ type: 'control', runId: original.id, action: 'resume' })
    for (const until = Date.now() + 5000; Date.now() < until && store.getRun(original.id)!.status !== 'complete';) await new Promise(resolve => setTimeout(resolve, 15))
    const done = store.getRun(original.id)!
    assert.equal(done.status, 'complete');assert.deepEqual([...calls.keys()].sort(), ['evaluator', 'swarm-deliverable', 'verifier'])
    assert.match(calls.get('evaluator')!, /Original report for agent-3/)
    assert.match(calls.get('swarm-deliverable')!, /Evaluated supplied cases against the original rubric/)
    for (let i = 1; i <= 5; i++) assert.equal(hashJson(done.tasks['agent-' + i]), hashJson(original.tasks['agent-' + i]))
  } finally { await engine.close();store.db.close() }
})
