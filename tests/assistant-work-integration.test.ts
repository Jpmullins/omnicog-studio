import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { Store } from '../src/daemon/store.js'
import { Societies } from '../src/daemon/society.js'
import { AssistantWorkQueue } from '../src/daemon/assistant-work.js'
import { societyWorkArchitecture } from '../src/daemon/society-work.js'
import { PersonalAssistant } from '../src/daemon/assistant.js'
import { initialSociety } from '../src/shared/society.js'
import { hashJson } from "@omnicog/core/kernel/canonical"
import { zeroUsage } from "@omnicog/core/kernel/spec"
import { verifyInstitutionAudit } from "@omnicog/core/runtime/institution-audit"
import type { ModelRouter } from "@omnicog/core/runtime/org-runner"

const source = 'value\n42'
const budget = { inputTokens: 20000, outputTokens: 10000, inferenceCalls: 16, toolCalls: 4, costMicros: 0 }
function operations() {
  return [
    { type: 'putNode', node: { id: 'company', parentId: 'community', name: 'Research company', kind: 'company', budget, program: { name: 'Checked research', parallelUnits: 1, callsPerUnit: 1, steps: [
      { id: 'research', target: 'lab', objective: 'Compute the total', checks: [{ id: 'total', kind: 'csv-integer-total', column: 'value', expected: '42' }] },
      { id: 'publish', target: 'office', objective: 'Review findings', after: [{ step: 'research', require: 'approved', share: 'reports' }] }
    ] } } },
    ...['lab', 'office'].flatMap(target => [{ type: 'putNode', node: { id: target, parentId: 'company', name: target, kind: 'team', budget: { ...budget, inferenceCalls: 8, toolCalls: 2, inputTokens: 10000, outputTokens: 5000 } } },
      ...['author', 'reviewer'].map(role => ({ type: 'putNode', node: { id: target + '-' + role, parentId: target, name: role, kind: 'agent', agent: { role, providerId: 'local', family: role, instruction: 'Evaluate the checked source' } } }))]),
    { type: 'putLink', link: { id: 'handoff', from: 'lab', to: 'office', kind: 'communicates' } }
  ]
}
async function wait(check: () => Promise<boolean>) { for (let i = 0; i < 500; i++) { if (await check()) return;await new Promise(resolve => setTimeout(resolve, 5)) } throw Error('Expected queued request state') }
function setup(extraOperations: unknown[] = []) {
  const store = new Store(':memory:');store.saveProvider({ id: 'local', name: 'Local', kind: 'compatible', model: 'fixture', baseUrl: 'http://127.0.0.1:1' })
  const calls: string[] = [];let builderCalls = 0, failPreflight = false, lastBuilderPrompt = ''
  const models: ModelRouter = (role, input) => ({ requestHash: hashJson({ role, input }), limit: { ...zeroUsage, inputTokens: 100, outputTokens: 100, inferenceCalls: 1 }, async execute() {
    calls.push(role.id);return { complete: true, usage: { ...zeroUsage, inputTokens: 10, outputTokens: 10, inferenceCalls: 1 }, text: JSON.stringify(role.kind === 'author' ? { kind: 'claim', text: 'Checked total 42', evidence: [] } : { kind: 'assessment', verdict: 'approve', text: 'Checked', evidence: [] }) }
  } })
  const societies = new Societies(store, { models: () => models, reply: async (_id, prompt) => { builderCalls++;lastBuilderPrompt = prompt;return JSON.stringify({ summary: 'Saved the research company and workflow.', done: true, operations: [...operations(), ...extraOperations] }) }, preflight: () => { if (failPreflight) throw Error('Input allowance needs attention') } })
  const queue = new AssistantWorkQueue(store, societyWorkArchitecture(societies))
  const architecture = { context: (id: string, focus?: string) => societies.context(id, focus), construction: (id: string, buildId: string) => societies.constructionReceipt(id, buildId),
    open: async ({ id, name }: { id: string; name: string }) => { const result = await societies.command({ type: 'create', ifMissing: true, society: initialSociety(name, id) });return { id: result.society!.id, focusId: 'community' } },
    build: async () => { throw Error('Two-step requests must use the saved queue') } }
  return { store, societies, queue, architecture, calls, builderCalls: () => builderCalls, builderPrompt: () => lastBuilderPrompt, failPreflight: () => { failPreflight = true } }
}
test('One user request opens a world, builds it, then runs its actual gated workflow with the pinned attachment', async () => {
  const f = setup(), requestId = randomUUID();let planningCalls = 0
  const assistant = new PersonalAssistant(f.store, async () => { planningCalls++;return JSON.stringify({ reply: 'I will configure the company, then run its workflow on the attached source.', actions: [
    { type: 'buildInstitution', name: 'Queued community', instruction: 'Build the research company and its checked workflow on company.' },
    { type: 'launchWorkflow', target: 'company', sourceMessageId: requestId, sourceIndex: 0 }
  ] }) }, f.architecture, f.queue)
  try {
    const chat = (await assistant.command({ type: 'create' })).session!
    const command = { type: 'send' as const, id: chat.id, requestId, providerId: 'local', text: 'Build a research company and run its workflow on this CSV.', sources: [{ name: 'values.csv', text: source }] }
    await assistant.command(command);await assistant.command(command)
    await wait(async () => { await f.queue.pump();return f.queue.summaries(chat.id)[0]?.state === 'complete' })
    const result = await assistant.command({ type: 'read', id: chat.id }), world = await f.societies.command({ type: 'read', id: result.session!.organization!.id })
    assert.equal(result.work!.length, 1);assert.equal(result.work![0].state, 'complete');assert.equal(planningCalls, 1);assert.equal(f.builderCalls(), 1)
    assert.equal(world.programs!.length, 1);assert.equal(world.programs![0].revision, 1);assert.equal(world.programs![0].state, 'complete');assert.equal(f.calls.length, 4)
    const audit = (await f.societies.command({ type: 'exportProgramAudit', id: world.society!.id, programId: requestId })).auditBundle!
    assert.equal(verifyInstitutionAudit(audit).units.length, 2);assert.equal(JSON.parse(audit).payload.workflow.sourceText, source)
    const captured = JSON.parse(String(f.store.db.prepare('SELECT data FROM assistant_work WHERE id = ?').get(requestId)!.data))
    assert.equal(captured.artifactText, source);assert.equal(captured.expectedRevision, 1);assert.equal(captured.originalRequest, command.text);assert(f.builderPrompt().includes(command.text));assert(f.builderPrompt().includes('Original user request (primary)'))
    assert.equal(result.session!.messages.length, 2);assert.equal(result.session!.messages[1].organizationChange!.workId, requestId)
  } finally { assistant.close();await f.queue.close();await f.societies.close();f.store.db.close() }
})
test('Missing source is rejected before opening a world or starting a build', async () => {
  const f = setup(), requestId = randomUUID()
  const assistant = new PersonalAssistant(f.store, async () => JSON.stringify({ reply: 'Configure and run', actions: [{ type: 'buildInstitution', instruction: 'Build company' }, { type: 'launchWorkflow', target: 'company', sourceMessageId: randomUUID(), sourceIndex: 0 }] }), f.architecture, f.queue)
  try {
    const chat = (await assistant.command({ type: 'create' })).session!
    const result = await assistant.command({ type: 'send', id: chat.id, requestId, providerId: 'local', text: 'Build and run on my report.' })
    assert.equal(result.session!.organization, undefined);assert.equal(result.session!.messages.at(-1)!.organizationChange!.status, 'failed')
    assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM societies').get()!.n, 0);assert.equal(f.builderCalls(), 0);assert.equal(f.calls.length, 0)
  } finally { assistant.close();await f.queue.close();await f.societies.close();f.store.db.close() }
})
test('An execution preflight failure preserves the completed construction and admits no kernel jobs', async () => {
  const f = setup()
  try {
    const world = (await f.societies.command({ type: 'create', society: initialSociety('World', 'world') })).society!
    f.failPreflight()
    const input = { id: randomUUID(), title: 'Build then run', sessionId: randomUUID(), societyId: world.id, providerId: 'local', instruction: 'Build company', launch: { kind: 'workflow' as const, target: 'company' }, artifactText: source }
    await f.queue.create(input)
    await wait(async () => { await f.queue.pump();return f.queue.summaries(input.sessionId)[0]?.state === 'blocked' })
    assert.equal(f.societies.read('world').revision, 1);assert.equal(f.calls.length, 0);assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM society_jobs').get()!.n, 0)
    assert.match(f.queue.summaries(input.sessionId)[0].error!, /Input allowance/)
  } finally { await f.queue.close();await f.societies.close();f.store.db.close() }
})

test('Construction request identity survives a lost response and refuses reuse for different work', async () => {
  const f = setup()
  try {
    await f.societies.command({ type: 'create', society: initialSociety('World', 'world') })
    const requestId = randomUUID(), command = { type: 'build' as const, id: 'world', revision: 0, providerId: 'local', instruction: 'Build company', requestId }
    await f.societies.command(command)
    await wait(async () => f.societies.latestBuild('world')?.state === 'complete')
    const repeated = await f.societies.command(command)
    assert.equal(repeated.build!.id, requestId);assert.equal(repeated.build!.initialRevision, 0);assert.equal(f.builderCalls(), 1);assert.equal(f.societies.read('world').revision, 1)
    await assert.rejects(f.societies.command({ ...command, instruction: 'Different request' }), /already used for different work/)
    assert.equal(f.builderCalls(), 1)
  } finally { await f.queue.close();await f.societies.close();f.store.db.close() }
})

test('Queued decisions retain their objective and recomputed CSV check through the normal kernel admission', async () => {
  const f = setup()
  try {
    await f.societies.command({ type: 'create', society: initialSociety('World', 'world') })
    const input = { id: randomUUID(), title: 'Build and check the lab', sessionId: randomUUID(), societyId: 'world', providerId: 'local', instruction: 'Build company', launch: { kind: 'decision' as const, target: 'lab', objective: 'Compute the checked total', csvTotal: { column: 'value', expected: '42' } }, artifactText: source }
    await f.queue.create(input)
    await wait(async () => { await f.queue.pump();return f.queue.summaries(input.sessionId)[0]?.state === 'complete' })
    const stored = JSON.parse(String(f.store.db.prepare('SELECT data FROM society_jobs WHERE id = ?').get(input.id)!.data))
    assert.equal(stored.artifactText, source);assert.equal(stored.objective, input.launch.objective);assert.equal(stored.revision, 1)
    assert.deepEqual(stored.checkDefinitions, [{ id: 'assistant-csv-total', kind: 'csv-integer-total', column: 'value', expected: '42' }])
    assert.equal(f.calls.length, 2);assert.equal(f.queue.summaries(input.sessionId)[0].execution!.verdict, 'approved')
  } finally { await f.queue.close();await f.societies.close();f.store.db.close() }
})
test('A queued workflow cannot bypass an inherited losing safety-game admission gate', async () => {
  const root = initialSociety('World', 'world').nodes[0]
  const f = setup([{ type: 'putNode', node: { ...root, kernel: { safetyGate: true }, analysis: { safety: { initial: 'start', states: [
    { id: 'start', name: 'Start', owner: 'environment', unsafe: false, next: ['bad'] }, { id: 'bad', name: 'Unsafe', owner: 'institution', unsafe: true, next: ['bad'] }
  ] } } } }])
  try {
    await f.societies.command({ type: 'create', society: initialSociety('World', 'world') })
    const input = { id: randomUUID(), title: 'Build and execute', sessionId: randomUUID(), societyId: 'world', providerId: 'local', instruction: 'Build company', launch: { kind: 'workflow' as const, target: 'company' }, artifactText: source }
    await f.queue.create(input)
    await wait(async () => { await f.queue.pump();return f.queue.summaries(input.sessionId)[0]?.state === 'blocked' })
    const summary = f.queue.summaries(input.sessionId)[0]
    assert.equal(summary.construction!.state, 'complete');assert.match(summary.error!, /safety|winning/i)
    assert.equal(f.calls.length, 0);assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM society_jobs').get()!.n, 0)
    assert.equal(f.societies.read('world').nodes[0].kernel!.safetyGate, true)
  } finally { await f.queue.close();await f.societies.close();f.store.db.close() }
})

test('Unsupported institutional action sequences cannot silently apply just their first step', async () => {
  const f = setup();let replies = 0
  const assistant = new PersonalAssistant(f.store, async () => { replies++;return JSON.stringify({ reply: 'I will do all three steps.', actions: [{ type: 'buildInstitution', instruction: 'Build company' }, { type: 'analyzeInstitution', nodeId: 'company' }, { type: 'launchWorkflow', target: 'company', sourceMessageId: randomUUID() }] }) }, f.architecture, f.queue)
  try {
    const chat = (await assistant.command({ type: 'create' })).session!
    const result = await assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Build, separately analyze and execute.' })
    assert.equal(replies, 3);assert.equal(result.session!.organization, undefined)
    assert.match(result.session!.messages.at(-1)!.text, /no changes were made/i)
    assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM societies').get()!.n, 0);assert.equal(f.builderCalls(), 0);assert.equal(f.calls.length, 0)
  } finally { assistant.close();await f.queue.close();await f.societies.close();f.store.db.close() }
})
