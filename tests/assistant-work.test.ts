import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { Store } from '../src/daemon/store.js'
import { AssistantWorkQueue } from '../src/daemon/assistant-work.js'
import type { WorkArchitecture } from '../src/daemon/assistant-work.js'
import type { WorkExecution } from '../src/shared/assistant-work.js'
import type { ConstructionReceipt } from '../src/shared/construction-receipt.js'
import { hashJson, contentHash } from "@omnicog/core/kernel/canonical"

function fixture() {
  const store = new Store(':memory:'), builds = new Map<string, ConstructionReceipt>(), executions = new Map<string, WorkExecution>(), launches: { id: string; revision: number; source: string }[] = [], controls: string[] = []
  let revision = 0, failAfterAdmission = false
  const input = { id: randomUUID(), title: 'Configure and run', sessionId: randomUUID(), societyId: 'world', providerId: 'local', instruction: 'Configure the lab.', launch: { kind: 'workflow' as const, target: 'lab' }, artifactText: 'value\n42' }
  const architecture: WorkArchitecture = {
    revision: () => revision,
    build: async value => { if (!builds.has(value.requestId)) builds.set(value.requestId, { id: value.requestId, state: 'running', batches: 0, definitionUpdates: 0, relationshipUpdates: 0, initialRevision: revision });return { buildId: value.requestId, initialRevision: builds.get(value.requestId)!.initialRevision! } },
    construction: (_id, id) => builds.get(id),
    controlConstruction: async (_id, id, action, requestId) => {
      controls.push('build:' + action)
      if (action === 'pause') { builds.get(id)!.state = 'stopped';return }
      builds.set(requestId, { id: requestId, state: 'running', initialRevision: revision, batches: 0, definitionUpdates: 0, relationshipUpdates: 0 });return { buildId: requestId, initialRevision: revision }
    },
    launch: async (_id, definition, source, requestId, expected) => {
      assert.equal(expected, revision)
      launches.push({ id: requestId, revision: expected, source })
      executions.set(requestId, { state: 'running', revision: expected, bindingHash: hashJson({ kind: definition.kind, target: definition.target, revision: expected, sourceHash: contentHash(source) }) })
      if (failAfterAdmission) throw Error('Lost admission response')
    },
    execution: (_id, _definition, id) => executions.get(id),
    controlExecution: async (_id, _definition, id, action) => { controls.push('execution:' + action);executions.get(id)!.state = action === 'pause' ? 'paused' : action === 'cancel' ? 'canceled' : 'running' },
  }
  return { store, architecture, input, builds, executions, launches, controls, revise: () => ++revision, failAfterAdmission: () => { failAfterAdmission = true } }
}
test('Saved work waits for its exact completed build and dispatches once with pinned input and revision', async () => {
  const f = fixture(), queue = new AssistantWorkQueue(f.store, f.architecture)
  try {
    await queue.create(f.input);await queue.create(f.input);await queue.create({ ...f.input, originalRequest: f.input.instruction, instruction: 'Rephrased planning notes' });await queue.pump();assert.equal(f.builds.size, 1);assert.equal(f.launches.length, 0)
    const receipt = f.builds.get(f.input.id)!;receipt.state = 'complete';receipt.revision = f.revise()
    await queue.pump();await queue.pump();assert.equal(f.launches.length, 1);assert.equal(f.launches[0].source, f.input.artifactText);assert.equal(f.launches[0].revision, 1)
    assert.equal(queue.summaries(f.input.sessionId)[0].state, 'executing')
    f.executions.get(f.input.id)!.state = 'complete';await queue.pump();assert.equal(queue.summaries(f.input.sessionId)[0].state, 'complete')
    assert.equal(f.launches.length, 1)
    assert(!JSON.stringify(queue.summaries(f.input.sessionId)).includes('value\\n42'), 'public request summaries omit captured source bodies')
  } finally { await queue.close();f.store.db.close() }
})
test('Construction failure and later unrelated configuration changes cannot silently trigger execution', async () => {
  const f = fixture(), queue = new AssistantWorkQueue(f.store, f.architecture)
  try {
    await queue.create(f.input);f.builds.get(f.input.id)!.state = 'failed';await queue.pump();assert.equal(f.launches.length, 0);assert.equal(queue.summaries(f.input.sessionId)[0].state, 'blocked')
    f.builds.get(f.input.id)!.state = 'complete';f.builds.get(f.input.id)!.revision = f.revise();f.revise()
    await queue.control(f.input.sessionId, f.input.id, 'resume');assert.equal(f.launches.length, 0)
    assert.match(queue.summaries(f.input.sessionId)[0].error!, /configuration changed/)
    await queue.control(f.input.sessionId, f.input.id, 'resume');assert.equal(f.launches.length, 1);assert.equal(f.launches[0].revision, 2)
  } finally { await queue.close();f.store.db.close() }
})
test('Pause and cancellation fence automatic launch; ownership and intent checks reject unrelated requests', async () => {
  const f = fixture(), queue = new AssistantWorkQueue(f.store, f.architecture)
  try {
    await queue.create(f.input)
    await assert.rejects(queue.control(randomUUID(), f.input.id, 'cancel'), /conversation/)
    await assert.rejects(queue.create({ ...f.input, artifactText: 'different' }), /different instructions or source/)
    await queue.control(f.input.sessionId, f.input.id, 'pause');assert.deepEqual(f.controls, ['build:pause'])
    f.builds.get(f.input.id)!.state = 'complete';await queue.pump();assert.equal(f.launches.length, 0)
    await queue.control(f.input.sessionId, f.input.id, 'cancel');await queue.pump();assert.equal(f.launches.length, 0);assert.equal(queue.summaries(f.input.sessionId)[0].state, 'canceled')
  } finally { await queue.close();f.store.db.close() }
})
test('Restart pauses pending admission and an admitted response loss never duplicates execution', async () => {
  const f = fixture();let queue = new AssistantWorkQueue(f.store, f.architecture)
  try {
    await queue.create(f.input);f.builds.get(f.input.id)!.state = 'complete';f.builds.get(f.input.id)!.revision = f.revise()
    await queue.close();queue = new AssistantWorkQueue(f.store, f.architecture);await queue.pump();assert.equal(f.launches.length, 0);assert.equal(queue.summaries(f.input.sessionId)[0].state, 'interrupted')
    f.failAfterAdmission();await queue.control(f.input.sessionId, f.input.id, 'resume');assert.equal(f.launches.length, 1);assert.equal(queue.summaries(f.input.sessionId)[0].state, 'executing');assert.equal(queue.summaries(f.input.sessionId)[0].checkpoint, 'execution')
    await queue.pump();assert.equal(f.launches.length, 1);assert.equal(queue.summaries(f.input.sessionId)[0].state, 'executing')
    await queue.control(f.input.sessionId, f.input.id, 'pause');assert.equal(f.executions.get(f.input.id)!.state, 'paused')
    await queue.control(f.input.sessionId, f.input.id, 'resume');assert.equal(f.executions.get(f.input.id)!.state, 'running')
    await queue.control(f.input.sessionId, f.input.id, 'cancel');assert.equal(f.executions.get(f.input.id)!.state, 'canceled')
  } finally { await queue.close();f.store.db.close() }
})
test('An existing execution with mismatched source or input bindings cannot be adopted', async () => {
  const f = fixture(), queue = new AssistantWorkQueue(f.store, f.architecture)
  try {
    await queue.create(f.input);f.builds.get(f.input.id)!.state = 'complete';f.builds.get(f.input.id)!.revision = f.revise()
    f.executions.set(f.input.id, { state: 'running', revision: 1, bindingHash: '0'.repeat(64) })
    await queue.pump();assert.equal(f.launches.length, 0);assert.match(queue.summaries(f.input.sessionId)[0].error!, /different captured rules/)
  } finally { await queue.close();f.store.db.close() }
})

test('Lost construction-continuation responses recover the recorded build ID without repeating construction', async () => {
  const f = fixture(), original = f.architecture.controlConstruction
  let lose = true
  f.architecture.controlConstruction = async (...args) => { const result = await original(...args);if (args[2] === 'resume' && lose) { lose = false;throw Error('Lost continuation response') }return result }
  const queue = new AssistantWorkQueue(f.store, f.architecture)
  try {
    await queue.create(f.input);await queue.control(f.input.sessionId, f.input.id, 'pause')
    await queue.control(f.input.sessionId, f.input.id, 'resume');assert.equal(queue.summaries(f.input.sessionId)[0].state, 'blocked')
    assert.equal(f.builds.size, 2)
    await queue.control(f.input.sessionId, f.input.id, 'resume');assert.equal(f.builds.size, 2);assert.equal(f.controls.filter(value => value === 'build:resume').length, 1)
    const current = queue.summaries(f.input.sessionId)[0].buildId!;assert.notEqual(current, f.input.id)
    f.builds.get(current)!.state = 'complete';f.builds.get(current)!.revision = f.revise();await queue.pump();assert.equal(f.launches.length, 1)
  } finally { await queue.close();f.store.db.close() }
})
test('Pausing during admission waits for that boundary and pauses the admitted execution', async () => {
  const f = fixture(), original = f.architecture.launch
  let release!: () => void, reached!: () => void
  const gate = new Promise<void>(resolve => { release = resolve }), boundary = new Promise<void>(resolve => { reached = resolve })
  f.architecture.launch = async (...args) => { reached();await gate;await original(...args) }
  const queue = new AssistantWorkQueue(f.store, f.architecture)
  try {
    await queue.create(f.input);f.builds.get(f.input.id)!.state = 'complete';f.builds.get(f.input.id)!.revision = f.revise()
    const pumping = queue.pump();await boundary;const stopping = queue.control(f.input.sessionId, f.input.id, 'pause');release();await Promise.all([pumping, stopping])
    assert.equal(f.executions.get(f.input.id)!.state, 'paused');assert.equal(queue.summaries(f.input.sessionId)[0].state, 'paused')
    await queue.pump();assert.equal(f.launches.length, 1)
  } finally { release();await queue.close();f.store.db.close() }
})
test('Source tampering blocks dispatch, and unchanged execution observations do not rewrite saved work', async () => {
  const f = fixture(), queue = new AssistantWorkQueue(f.store, f.architecture)
  try {
    await queue.create(f.input);f.builds.get(f.input.id)!.state = 'complete';f.builds.get(f.input.id)!.revision = f.revise()
    const row = JSON.parse(String(f.store.db.prepare('SELECT data FROM assistant_work WHERE id = ?').get(f.input.id)!.data));row.artifactText = 'changed source'
    f.store.db.prepare('UPDATE assistant_work SET data = ? WHERE id = ?').run(JSON.stringify(row), f.input.id)
    await queue.pump();assert.equal(f.launches.length, 0);assert.match(queue.summaries(f.input.sessionId)[0].error!, /differs from its pin/)
    row.artifactText = f.input.artifactText;row.state = 'dispatching';row.checkpoint = 'launch';row.expectedRevision = 1
    f.store.db.prepare('UPDATE assistant_work SET data = ? WHERE id = ?').run(JSON.stringify(row), f.input.id)
    await queue.pump();const before = String(f.store.db.prepare('SELECT data FROM assistant_work WHERE id = ?').get(f.input.id)!.data)
    await queue.pump();assert.equal(String(f.store.db.prepare('SELECT data FROM assistant_work WHERE id = ?').get(f.input.id)!.data), before)
  } finally { await queue.close();f.store.db.close() }
})
test('Long configuration instructions are rejected instead of being silently truncated', async () => {
  const f = fixture(), queue = new AssistantWorkQueue(f.store, f.architecture)
  try {
    const result = await queue.create({ ...f.input, instruction: 'x'.repeat(12000) })
    assert.equal(result.state, 'blocked');assert.match(result.error!, /without truncating/);assert.equal(f.builds.size, 0);assert.equal(f.launches.length, 0)
  } finally { await queue.close();f.store.db.close() }
})

test('A stale multi-request pump snapshot cannot restart a request paused while another admission was pending', async () => {
  const f = fixture(), original = f.architecture.launch
  let release!: () => void, reached!: () => void
  const gate = new Promise<void>(resolve => { release = resolve }), boundary = new Promise<void>(resolve => { reached = resolve })
  const secondId = randomUUID(), secondSession = randomUUID()
  f.architecture.launch = async (...args) => { if (args[3] === f.input.id) { reached();await gate }await original(...args) }
  const queue = new AssistantWorkQueue(f.store, f.architecture)
  try {
    await queue.create(f.input);await queue.create({ ...f.input, id: secondId, sessionId: secondSession, societyId: 'other-world' })
    f.builds.get(f.input.id)!.state = 'complete';f.builds.get(f.input.id)!.revision = 1
    f.builds.get(secondId)!.state = 'complete';f.builds.get(secondId)!.revision = f.revise()
    const pumping = queue.pump();await boundary
    await queue.control(secondSession, secondId, 'pause');release();await pumping
    assert(!f.launches.some(launch => launch.id === secondId));assert.equal(queue.summaries(secondSession).find(work => work.id === secondId)!.state, 'paused')
  } finally { release();await queue.close();f.store.db.close() }
})

test('Construction capacity queues work without model calls and gives older completed builds their admission turn first', async () => {
  const f = fixture();let ready = false
  f.architecture.canBuild = () => ready && ![...f.builds.values()].some(build => build.state === 'running')
  const queue = new AssistantWorkQueue(f.store, f.architecture), second = randomUUID()
  try {
    await queue.create(f.input);await queue.create({ ...f.input, id: second });await queue.pump()
    assert.equal(f.builds.size, 0);assert(queue.summaries(f.input.sessionId).every(work => work.state === 'creating'))
    ready = true;await queue.pump();assert.equal(f.builds.size, 1);assert(f.builds.has(f.input.id))
    f.builds.get(f.input.id)!.state = 'complete';f.builds.get(f.input.id)!.revision = f.revise()
    await queue.pump();assert.equal(f.launches[0].id, f.input.id);assert.equal(f.builds.size, 2)
    assert.equal(queue.summaries(f.input.sessionId).find(work => work.id === second)!.state, 'constructing')
  } finally { await queue.close();f.store.db.close() }
})
