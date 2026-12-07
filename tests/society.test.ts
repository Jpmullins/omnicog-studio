import assert from 'node:assert/strict'
import test from 'node:test'
import { Store } from '../src/daemon/store.js'
import { Societies } from '../src/daemon/society.js'
import { societySchema, societyOperation, prepareSocietyOperations, applySocietyOperations, compileSociety, effectivePolicy } from '../src/shared/society.js'
import type { Society } from '../src/shared/society.js'
import type { ModelRouter } from "@omnicog/core/runtime/org-runner"
import { hashJson } from "@omnicog/core/kernel/canonical"
import { zeroUsage } from "@omnicog/core/kernel/spec"
import { analyzeGame, analyzeKnowledge } from "@omnicog/core/shared/institution-analysis"
import { checkInitialResources } from "@omnicog/core/runtime/org-readiness"
import { modelRouter } from "@omnicog/core/runtime/org-models"

const budget = { inputTokens: 10000, outputTokens: 10000, costMicros: 0, inferenceCalls: 20, toolCalls: 4 }
function fixture(): Society {
  return societySchema.parse({ version: 1, id: 'city', name: 'Research community', revision: 0, links: [{ id: 'board', from: 'council', to: 'lab', kind: 'governs', description: '' }], nodes: [
    { id: 'city', name: 'Community', kind: 'community', budget: { ...budget, inferenceCalls: 60 } },
    { id: 'company', parentId: 'city', name: 'Company', kind: 'company' },
    { id: 'lab', parentId: 'company', name: 'Lab', kind: 'team', budget, policy: { communication: 'directed', rounds: 2, deliberation: 'anonymous', supportingEvidence: true } },
    { id: 'council', parentId: 'company', name: 'Review council', kind: 'council' },
    { id: 'author', parentId: 'lab', name: 'Author', kind: 'agent', agent: { role: 'author', providerId: 'local', family: 'lab', instruction: 'Check the total.' } },
    { id: 'reviewer', parentId: 'council', name: 'Reviewer', kind: 'agent', agent: { role: 'reviewer', providerId: 'local', family: 'independent', instruction: 'Verify evidence.' } },
  ] })
}
const providers = [{ id: 'local', model: 'test' }]
const wait = async (predicate: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 200; i++) { if (await predicate()) return; await new Promise(resolve => setTimeout(resolve, 5)) }
  throw new Error('Expected asynchronous state was not reached.')
}
test('Resource patches preserve unrelated agent fields and bulk edits respect containment', () => {
  const society = fixture()
  society.nodes.find(node => node.id === 'author')!.agent!.maxOutputTokens = 777
  society.nodes.find(node => node.id === 'author')!.agent!.inputMicrosPerMillion = 123
  const operation = societyOperation.parse({ type: 'setAgentLimits', target: 'lab', scope: 'subtree', limits: { maxInputTokens: 48000 } })
  assert.equal(operation.type, 'setAgentLimits')
  if (operation.type !== 'setAgentLimits') throw new Error('Unexpected operation')
  assert.deepEqual(operation.limits, { maxInputTokens: 48000 }, 'omitted default-valued fields must stay omitted')
  const result = prepareSocietyOperations(society, [operation])
  assert.deepEqual(result.nodeIds, ['author'])
  const expected = structuredClone(society.nodes.find(node => node.id === 'author')!)
  expected.agent!.maxInputTokens = 48000
  assert.deepEqual(result.society.nodes.find(node => node.id === 'author'), expected)
  assert.deepEqual(result.society.nodes.filter(node => node.id !== 'author'), society.nodes.filter(node => node.id !== 'author'))
  assert.deepEqual(result.society.links, society.links)
  assert.deepEqual(society.nodes.find(node => node.id === 'author')!.agent!.maxInputTokens, 32000)
  assert.equal(prepareSocietyOperations(result.society, [operation]).operations.length, 0)
  assert.deepEqual(applySocietyOperations(society, [{ type: 'setAgentLimits', target: 'author', scope: 'self', limits: { maxInputTokens: 48000, maxOutputTokens: undefined } }]).nodes.find(node => node.id === 'author'), expected)
  for (const bad of [
    { type: 'setAgentLimits', target: 'author', limits: {} },
    { type: 'setAgentLimits', target: 'author', limits: { providerId: 'other' } },
    { type: 'setAgentLimits', target: 'author', limits: { maxInputTokens: 1000001 } },
    { type: 'setAllocation', target: 'lab', allocation: {} },
  ]) assert.throws(() => societyOperation.parse(bad))
  assert.throws(() => applySocietyOperations(society, [societyOperation.parse({ type: 'setAgentLimits', target: 'lab', limits: { maxInputTokens: 48000 } })]), /Choose an agent/)
})

test('Allocation patches preserve inherited amounts and validate the final batch atomically', () => {
  const society = fixture()
  const patched = applySocietyOperations(society, [societyOperation.parse({ type: 'setAllocation', target: 'company', allocation: { inferenceCalls: 40 } })])
  assert.deepEqual(patched.nodes.find(node => node.id === 'company')!.budget, { ...society.nodes[0].budget, inferenceCalls: 40 })
  assert.deepEqual(patched.nodes.filter(node => node.id !== 'company'), society.nodes.filter(node => node.id !== 'company'))
  assert.throws(() => applySocietyOperations(society, [societyOperation.parse({ type: 'setAllocation', target: 'lab', allocation: { inputTokens: 10001 } })]), /enclosing allocation/)
  const changed = applySocietyOperations(society, [
    societyOperation.parse({ type: 'setAllocation', target: 'lab', allocation: { inputTokens: 12000 } }),
    societyOperation.parse({ type: 'setAllocation', target: 'city', allocation: { inputTokens: 12000 } }),
  ])
  assert.equal(changed.nodes.find(node => node.id === 'lab')!.budget!.inputTokens, 12000)
  assert.equal(society.nodes.find(node => node.id === 'lab')!.budget!.inputTokens, 10000)
})

test('Resource edits cannot rewrite captured work or allocations reserved by an unfinished execution', async () => {
  const store = new Store(':memory:')
  store.saveProvider({ id: 'local', kind: 'compatible', name: 'Local', model: 'test', baseUrl: 'http://127.0.0.1:1' })
  const models: ModelRouter = () => ({ requestHash: hashJson('waiting'), limit: { ...zeroUsage, inferenceCalls: 1, inputTokens: 100, outputTokens: 100 },
    async execute(signal) { await new Promise<void>(resolve => { if (signal.aborted) resolve(); else signal.addEventListener('abort', () => resolve(), { once: true }) }); signal.throwIfAborted(); throw new Error('Expected interruption') } })
  const service = new Societies(store, { reply: async () => '', models: () => models })
  try {
    await service.command({ type: 'create', society: fixture() })
    const result = await service.command({ type: 'launch', id: 'city', revision: 0, target: 'lab', objective: 'Wait', artifactText: 'Source', checks: [], concurrency: 2 })
    const run = result.executions![0].id
    const captured = () => String(store.db.prepare('SELECT data FROM society_jobs WHERE id = ?').get(run)!.data)
    const before = captured()
    const edited = await service.command({ type: 'edit', id: 'city', revision: 0, operations: [{ type: 'setAgentLimits', target: 'author', scope: 'self', limits: { maxInputTokens: 48000 } }] })
    assert.equal(edited.society!.nodes.find(node => node.id === 'author')!.agent!.maxInputTokens, 48000)
    assert.equal(captured(), before)
    await assert.rejects(service.command({ type: 'edit', id: 'city', revision: 1, operations: [{ type: 'setAllocation', target: 'city', allocation: { inputTokens: 12000 } }] }), /unfinished execution/)
    assert.equal((await service.command({ type: 'read', id: 'city' })).society!.revision, 1)
    assert.equal(captured(), before)
  } finally { await service.close(); store.db.close() }
})
test('Oversized source is rejected before admitting a job, journal or allocation', async () => {
  const store = new Store(':memory:')
  store.saveProvider({ id: 'local', kind: 'compatible', name: 'Local', model: 'test', baseUrl: 'http://127.0.0.1:1' })
  let executed = 0
  const models: ModelRouter = () => ({ requestHash: hashJson('unused'), limit: zeroUsage,
    async execute() { executed++; throw new Error('must not execute') } })
  const service = new Societies(store, { reply: async () => '', models: () => models,
    preflight: input => checkInitialResources(input, modelRouter([{ id: 'local', kind: 'compatible', endpoint: 'http://127.0.0.1:1/v1',
      maxInputTokens: 2048, maxOutputTokens: 100, inputMicrosPerMillion: 0, outputMicrosPerMillion: 0, timeoutMs: 1000 }], input.spec.roles, {})) })
  try {
    await service.command({ type: 'create', society: fixture() })
    await assert.rejects(service.command({ type: 'launch', id: 'city', revision: 0, target: 'lab',
      objective: 'Check the source.', artifactText: 'x'.repeat(5000), checks: [], concurrency: 2 }), /Author:.*2048.*did not call a model/)
    for (const table of ['society_jobs', 'society_job_heads', 'org_events']) {
      assert.equal(store.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n, 0)
    }
    assert.equal(executed, 0)
    assert.equal((await service.command({ type: 'read', id: 'city' })).society!.revision, 0)
  } finally { await service.close(); store.db.close() }
})
test('Organizational containment, inheritance, allocations and relationships are validated', () => {
  const society = fixture()
  assert.equal(effectivePolicy(society, 'author').rounds, 2)
  assert.equal(effectivePolicy(society, 'reviewer').rounds, 1)
  assert.throws(() => societySchema.parse({ ...society, nodes: [...society.nodes, society.nodes[0]] }), /unique/)
  assert.throws(() => applySocietyOperations(society, [{ type: 'putNode', node: { ...society.nodes[1], parentId: 'lab' } }]), /cycle/)
  assert.throws(() => applySocietyOperations(society, [{ type: 'putNode', node: { ...society.nodes[2], budget: { ...budget, inferenceCalls: 1000 } } }]), /allocation/)
  assert.throws(() => applySocietyOperations(society, [{ type: 'putLink', link: { id: 'invalid', from: 'author', to: 'lab', kind: 'governs', description: '' } }]), /council/)
  const removed = applySocietyOperations(society, [{ type: 'removeNode', id: 'lab' }])
  assert.ok(!removed.nodes.some(node => node.id === 'author')); assert.equal(removed.links.length, 0)
})
test('Governing councils, directed communication and coalition policies compile to kernel phases', () => {
  let society = fixture(); let spec = compileSociety(society, 'lab', providers)
  assert.deepEqual(spec.roles.map(role => role.id).sort(), ['author', 'reviewer'])
  assert.deepEqual(spec.phases[1].draftSources, { reviewer: [] })
  assert.deepEqual(spec.phases[2].discussionSources, { reviewer: [] })
  society = applySocietyOperations(society, [{ type: 'putLink', link: { id: 'share', from: 'author', to: 'reviewer', kind: 'communicates', description: '' } }])
  spec = compileSociety(society, 'lab', providers); assert.deepEqual(spec.phases[1].draftSources, { reviewer: ['author'] })
  society.nodes.find(node => node.id === 'reviewer')!.agent!.family = 'lab'
  assert.throws(() => compileSociety(society, 'lab', providers), /families/)
  society.nodes.find(node => node.id === 'lab')!.policy!.coalition = 'permitted'
  assert.doesNotThrow(() => compileSociety(society, 'lab', providers))
})
test('Real kernel execution enforces disclosure, metering, checks, decisions, shared allocations and durable revisions', async () => {
  const store = new Store(':memory:'); store.saveProvider({ id: 'local', kind: 'compatible', name: 'Local', model: 'test', baseUrl: 'http://127.0.0.1:1' })
  const seen: Parameters<ModelRouter>[1][] = []
  const models: ModelRouter = (role, input) => {
    seen.push(input)
    return { requestHash: hashJson({ role: role.id, input }), limit: { ...zeroUsage, inferenceCalls: 1, inputTokens: 1000, outputTokens: 1000 },
      execute: async () => ({ complete: true, usage: { ...zeroUsage, inferenceCalls: 1, inputTokens: 100, outputTokens: 20 }, text: JSON.stringify(role.kind === 'author'
        ? { kind: 'claim', text: 'The total is 42.', evidence: ['total'] }
        : { kind: 'assessment', verdict: 'approve', text: 'The checked total supports it.', evidence: ['total'] }) }) }
  }
  const service = new Societies(store, { models: () => models, reply: async () => '' })
  try {
    await service.command({ type: 'create', society: fixture() })
    const launch = { type: 'launch' as const, id: 'city', revision: 0, target: 'lab', objective: 'The amount total is 42.', artifactText: 'amount\n42', concurrency: 2,
      checks: [{ id: 'total', kind: 'csv-integer-total', column: 'amount', expected: '42' }] }
    const first = await service.command(launch); const run = first.executions![0]
    await assert.rejects(service.command(launch), /allocation/)
    await wait(async () => { const result = (await service.command({ type: 'read', id: 'city' })).executions![0]; if (result.error) throw new Error(result.error); return result.status === 'complete' })
    const finished = (await service.command({ type: 'read', id: 'city' })).executions![0]
    assert.equal(finished.decision?.verdict, 'approved'); assert.equal(finished.spent.inferenceCalls, 3)
    assert.equal(seen[1].claims.length, 0, 'no directed edge means no draft text is delivered')
    assert.equal(seen[1].evidence[0].id, 'total', 'public independently checked evidence is available')
    const head = service.ledger.load(run.id)!.head.hash
    await service.command({ type: 'edit', id: 'city', revision: 0, operations: [{ type: 'putNode', node: { ...fixture().nodes[4], name: 'Renamed agent' } }] })
    assert.equal(service.ledger.load(run.id)!.head.hash, head, 'editing the draft does not rewrite a run')
    await assert.rejects(service.command({ type: 'edit', id: 'city', revision: 0, operations: [{ type: 'rename', name: 'stale' }] }), /changed/)
    assert.equal(JSON.parse(String(store.db.prepare('SELECT data FROM society_jobs WHERE id = ?').get(run.id)!.data)).nodes.length, 2, 'captures only executed agent definitions')
    assert.ok(String(store.db.prepare('SELECT data FROM society_job_heads WHERE id = ?').get(run.id)!.data).length < 2000, 'history index excludes large role/source payloads')
    store.db.exec('DELETE FROM society_job_heads')
    const restored = new Societies(store, { models: () => models, reply: async () => '' })
    assert.equal((await restored.command({ type: 'read', id: 'city' })).executions![0].spent.inferenceCalls, 3)
    await restored.close()
  } finally { await service.close(); store.db.close() }
})
test('Assistant builds apply valid bounded batches live, preserve earlier changes on failure, and stop on request', async () => {
  const store = new Store(':memory:'); let calls = 0
  const service = new Societies(store, { models: () => { throw new Error('not used') }, reply: async () => {
    calls++
    if (calls === 1) return JSON.stringify({ summary: 'Added office', done: false, operations: [{ type: 'putNode', node: { id: 'new-office', parentId: 'lab', name: 'Office', kind: 'office' } }] })
    return JSON.stringify({ summary: 'Invalid cycle', done: true, operations: [{ type: 'putNode', node: { ...fixture().nodes[1], parentId: 'lab' } }] })
  } })
  try {
    await service.command({ type: 'create', society: fixture() })
    await service.command({ type: 'build', id: 'city', revision: 0, providerId: 'local', instruction: 'Add an office.' })
    await wait(async () => !(await service.command({ type: 'read', id: 'city' })).building)
    const saved = await service.command({ type: 'read', id: 'city' })
    assert.equal(saved.society!.revision, 1); assert.ok(saved.society!.nodes.some(node => node.id === 'new-office')); assert.match(saved.buildError!, /cycle/)
  } finally { await service.close(); store.db.close() }
})
test('Finite strategic models calculate pure equilibria, dominance and maximin without claiming a general solver', () => {
  const result = analyzeGame({ players: ['alice', 'bob'], strategies: [['cooperate', 'defect'], ['cooperate', 'defect']], payoffs: [[[3, 3], [0, 5]], [[5, 0], [1, 1]]] })
  assert.deepEqual(result.pureNashEquilibria[0].strategies, ['defect', 'defect']); assert.deepEqual(result.strictlyDominant, [['defect'], ['defect']])
  assert.equal(result.pureMaximin[0][0].minimumPayoff, 1); assert.equal(result.zeroSum, false)
  const matching = analyzeGame({ players: ['a', 'b'], strategies: [['h', 't'], ['h', 't']], payoffs: [[[1, -1], [-1, 1]], [[-1, 1], [1, -1]]] })
  assert.equal(matching.pureNashEquilibria.length, 0); assert.equal(matching.zeroSum, true)
})
test('Finite epistemic model checks knowledge and common knowledge over explicit accessibility', () => {
  const model = { worlds: [{ id: 'a', facts: ['p'] }, { id: 'b', facts: ['p'] }, { id: 'c', facts: [] }], actual: 'a', relations: { alice: [['a', 'a'], ['a', 'b']], bob: [['b', 'c']] } }
  assert.equal(analyzeKnowledge({ ...model, query: { op: 'knows', agent: 'alice', value: { op: 'atom', name: 'p' } } }).holds, true)
  assert.equal(analyzeKnowledge({ ...model, query: { op: 'common', agents: ['alice', 'bob'], value: { op: 'atom', name: 'p' } } }).holds, false)
  assert.throws(() => analyzeKnowledge({ ...model, query: { op: 'knows', agent: 'unknown', value: { op: 'atom', name: 'p' } } }), /explicit/)
})

test('A build can be stopped without committing the in-flight response', async () => {
  const store = new Store(':memory:')
  let started = false
  const service = new Societies(store, { models: () => { throw new Error('unused') }, reply: async (_id, _prompt, signal) => {
    started = true
    return new Promise<string>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
  } })
  try {
    await service.command({ type: 'create', society: fixture() })
    await service.command({ type: 'build', id: 'city', revision: 0, instruction: 'Add a company', providerId: 'local' })
    await wait(() => started)
    await service.command({ type: 'stopBuild', id: 'city' })
    await wait(async () => !(await service.command({ type: 'read', id: 'city' })).building)
    assert.equal(service.read('city').revision, 0)
  } finally { await service.close(); store.db.close() }
})
test('Paused institutional executions accept head-fenced guidance and resume from their saved kernel state', async () => {
  const store = new Store(':memory:'); store.saveProvider({ id: 'local', kind: 'compatible', name: 'Local', model: 'test', baseUrl: 'http://127.0.0.1:1' })
  let waiting = true; let started = false; const prompts: Parameters<ModelRouter>[1][] = []
  const models: ModelRouter = (role, input) => ({ requestHash: hashJson({ role, input }), limit: { ...zeroUsage, inferenceCalls: 1, inputTokens: 100, outputTokens: 100 },
    execute: async signal => {
      prompts.push(input)
      if (waiting) { started = true; await new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })) }
      return { complete: true, usage: { ...zeroUsage, inferenceCalls: 1, inputTokens: 10, outputTokens: 10 }, text: JSON.stringify(role.kind === 'author' ? { kind: 'claim', text: 'Result', evidence: [] } : { kind: 'assessment', verdict: 'approve', text: 'Agreed', evidence: [] }) }
    } })
  let service = new Societies(store, { models: () => models, reply: async () => '' })
  try {
    const society = fixture(); society.nodes.find(node => node.id === 'lab')!.policy!.supportingEvidence = false
    await service.command({ type: 'create', society })
    const result = await service.command({ type: 'launch', id: 'city', revision: 0, target: 'lab', objective: 'Check', artifactText: 'Source', concurrency: 2, checks: [] })
    const runId = result.executions![0].id
    await wait(() => started)
    assert.equal(service.usesProvider('local'), true)
    await service.command({ type: 'control', id: 'city', runId, action: 'pause' })
    let run = (await service.command({ type: 'read', id: 'city' })).executions![0]
    assert.equal(run.status, 'paused'); assert.equal(service.usesProvider('local'), false)
    await assert.rejects(service.command({ type: 'steer', id: 'city', runId, head: '0'.repeat(64), phase: run.futurePhases![0], operator: 'human', guidance: 'Focus on evidence' }))
    await service.command({ type: 'steer', id: 'city', runId, head: run.head!, phase: run.futurePhases![0], operator: 'human', guidance: 'Focus on evidence' })
    await assert.rejects(service.command({ type: 'edit', id: 'city', revision: 0, operations: [{ type: 'putNode', node: { ...society.nodes[0], budget: { ...budget, inferenceCalls: 1 } } }] }))
    await service.close(); service = new Societies(store, { models: () => models, reply: async () => '' }); waiting = false
    await service.command({ type: 'control', id: 'city', runId, action: 'resume' })
    await wait(async () => (await service.command({ type: 'read', id: 'city' })).executions![0].status === 'complete')
    assert.ok(prompts.some(input => input.operatorGuidance === 'Focus on evidence'))
    const journal = (await service.command({ type: 'journal', id: 'city', runId })).journal!
    assert.ok(journal.includes('run.steered')); assert.ok(journal.includes('run.resumed'))
  } finally { await service.close(); store.db.close() }
})

test('The hierarchy holds 10,000 real node definitions and bounds a single kernel execution separately', () => {
  const society = fixture(); society.links = []; society.nodes = [society.nodes[0], society.nodes[2]]
  society.nodes[1].parentId = 'city'
  for (let i = 0; i < 9998; i++) society.nodes.push({ ...fixture().nodes[4], id: 'member-' + i, parentId: 'lab', agent: { ...fixture().nodes[4].agent!, role: i % 2 ? 'author' : 'reviewer', family: i % 2 ? 'writers' : 'reviewers' } })
  assert.equal(societySchema.parse(society).nodes.length, 10000)
  assert.throws(() => compileSociety(society, 'lab', providers), /1,024/)
  assert.throws(() => societySchema.parse({ ...society, nodes: [...society.nodes, { id: 'one-too-many', parentId: 'city', kind: 'office', name: 'Too many' }] }), /10000/)
})

test('Council-local directed disclosure restricts an anonymous scope instead of widening it or preventing execution', () => {
  let society = fixture(); society.nodes.find(node => node.id === 'lab')!.policy!.communication = 'anonymous-claims'
  society.nodes.find(node => node.id === 'council')!.policy = { communication: 'directed' }
  let spec = compileSociety(society, 'lab', providers)
  assert.deepEqual(spec.phases[1].draftSources, { reviewer: [] })
  society = applySocietyOperations(society, [{ type: 'putLink', link: { id: 'allowed', from: 'author', to: 'reviewer', kind: 'communicates', description: '' } }])
  spec = compileSociety(society, 'lab', providers); assert.deepEqual(spec.phases[1].draftSources, { reviewer: ['author'] })
  society.nodes.find(node => node.id === 'lab')!.policy!.communication = 'evidence'
  spec = compileSociety(society, 'lab', providers); assert.equal(spec.phases[1].visibility, 'evidence-only'); assert.deepEqual(spec.phases[1].draftSources, { reviewer: ['author'] })
  society.nodes.find(node => node.id === 'lab')!.policy!.communication = 'isolated'
  spec = compileSociety(society, 'lab', providers); assert.equal(spec.phases[1].visibility, 'self-only'); assert.equal(spec.phases[1].draftSources, undefined)
})

test('Restoring an earlier organization creates a new revision without deleting history', async () => {
  const store = new Store(':memory:'); const service = new Societies(store, { models: () => { throw new Error('unused') }, reply: async () => '' })
  try {
    await service.command({ type: 'create', society: fixture() })
    await service.command({ type: 'edit', id: 'city', revision: 0, operations: [{ type: 'removeNode', id: 'lab' }] })
    assert.ok(!service.read('city').nodes.some(node => node.id === 'author'))
    const restored = await service.command({ type: 'restore', id: 'city', revision: 1, targetRevision: 0 })
    assert.equal(restored.society!.revision, 2); assert.ok(restored.society!.nodes.some(node => node.id === 'author')); assert.equal(restored.history!.length, 3)
    await assert.rejects(service.command({ type: 'restore', id: 'city', revision: 1, targetRevision: 0 }), /changed/)
  } finally { await service.close(); store.db.close() }
})


test('Communication grants on enclosing teams expand to their member agents', () => {
  const society = fixture()
  society.links.push({ id: 'team-channel', from: 'lab', to: 'council', kind: 'communicates', description: 'Share lab drafts with its council' })
  const spec = compileSociety(society, 'lab', providers)
  assert.deepEqual(spec.phases[1].draftSources, { reviewer: ['author'] })
})

test('Knowledge model edits reject dangling worlds and unknown agents even in unevaluated branches', () => {
  const society = fixture(); const node = society.nodes[2]
  const model: import("@omnicog/core/shared/institution-analysis").EpistemicModel = { worlds: [{ id: 'a', facts: [] }], actual: 'a', relations: { reviewer: [['a', 'a']] }, query: { op: 'and', values: [{ op: 'atom', name: 'absent' }, { op: 'knows', agent: 'missing', value: { op: 'atom', name: 'p' } }] } }
  assert.throws(() => applySocietyOperations(society, [{ type: 'putNode', node: { ...node, analysis: { knowledge: model } } }]), /explicit accessibility/)
  assert.throws(() => applySocietyOperations(society, [{ type: 'putNode', node: { ...node, analysis: { knowledge: { ...model, relations: { reviewer: [['a', 'missing']] }, query: { op: 'atom', name: 'p' } } } } }]), /existing worlds/)
  const valid = applySocietyOperations(society, [{ type: 'putNode', node: { ...node, analysis: { knowledge: { ...model, query: { op: 'knows', agent: 'reviewer', value: { op: 'atom', name: 'p' } } } } } }])
  assert.equal(analyzeKnowledge(valid.nodes.find(item => item.id === node.id)!.analysis!.knowledge).holds, false)
})

test('Saved character changes preserve the actual institutional kernel and reject remote or unknown assets', () => {
  const before = fixture(), agent = before.nodes.find(node => node.id === 'author')!
  const after = applySocietyOperations(before, [{ type: 'putNode', node: { ...agent, appearance: { character: 'formal-b', skinTone: 'deep', rotation: 0 } } }])
  assert.deepEqual(after.nodes.find(node => node.id === agent.id)!.agent, agent.agent)
  assert.deepEqual(compileSociety(after, 'lab', providers), compileSociety(before, 'lab', providers))
  assert.deepEqual(after.links, before.links)
  assert.equal(after.nodes.find(node => node.id === agent.id)!.appearance!.character, 'formal-b')
  assert.throws(() => societySchema.parse({ ...before, nodes: before.nodes.map(node => node.id === agent.id ? { ...node, appearance: { character: 'https://example.com/model.glb' } } : node) }))
})

test('Outdoor layouts replace one floor without changing the institution or authorizing unknown assets', () => {
  const before = fixture()
  const item = { id: 'power', asset: 'luma/field-power-bank' as const, x: -12, z: 47, rotation: 1 }
  const middle = applySocietyOperations(before, [{ type: 'arrangeSite', target: 'lab', site: { floor: 0, items: [item] } },
    { type: 'arrangeSite', target: 'lab', site: { floor: 1, items: [{ ...item, x: 4 }] } }])
  const after = applySocietyOperations(middle, [{ type: 'arrangeSite', target: 'lab', site: { floor: 0, items: [] } }])
  assert.deepEqual(after.nodes.find(node => node.id === 'lab')?.appearance?.sites, [{ floor: 1, items: [{ ...item, x: 4 }] }])
  assert.deepEqual(compileSociety(after, 'lab', providers), compileSociety(before, 'lab', providers))
  assert.deepEqual(after.links, before.links)
  assert.throws(() => applySocietyOperations(before, [{ type: 'arrangeSite', target: 'author', site: { floor: 0, items: [item] } }]))
  assert.throws(() => societySchema.parse({ ...before, nodes: before.nodes.map(node => node.id === 'lab' ? { ...node,
    appearance: { sites: [{ floor: 0, items: [{ ...item, asset: 'https://outside.example/file.glb' }] }] } } : node) }))
})

test('Agent inspection resolves captured participation beyond recent history without replaying unrelated jobs', async () => {
  const store = new Store(':memory:')
  store.saveProvider({ id: 'local', kind: 'compatible', name: 'Local', model: 'test', baseUrl: 'http://127.0.0.1:1' })
  const models: ModelRouter = () => ({ requestHash: hashJson('waiting'), limit: { ...zeroUsage, inferenceCalls: 1, inputTokens: 100, outputTokens: 100 },
    async execute(signal) { await new Promise<void>(resolve => { if (signal.aborted) resolve(); else signal.addEventListener('abort', () => resolve(), { once: true }) }); signal.throwIfAborted(); throw new Error('Expected interruption') } })
  let service = new Societies(store, { reply: async () => '', models: () => models })
  try {
    await service.command({ type: 'create', society: fixture() })
    const first = await service.command({ type: 'launch', id: 'city', revision: 0, target: 'lab', objective: 'Wait', artifactText: 'Source', checks: [], concurrency: 2 })
    const runId = first.executions![0].id
    await service.command({ type: 'control', id: 'city', runId, action: 'pause' })
    const captured = String(store.db.prepare('SELECT data FROM society_jobs WHERE id = ?').get(runId)!.data)
    const head = JSON.parse(String(store.db.prepare('SELECT data FROM society_job_heads WHERE id = ?').get(runId)!.data))
    // History-only fixtures exercise lookup bounds, not execution throughput.
    for (let i = 0; i < 100; i++) store.db.prepare('INSERT INTO society_job_heads VALUES (?, ?, ?)').run('history-' + i, 'city', JSON.stringify({ ...head, id: 'history-' + i, target: 'other' }))
    assert.equal((await service.command({ type: 'read', id: 'city' })).executions!.length, 50)
    let reads = 0
    const load = service.ledger.load.bind(service.ledger)
    service.ledger.load = id => { reads++; return load(id) }
    const selected = await service.command({ type: 'read', id: 'city', agentId: 'author' })
    assert.equal(selected.executions![0].id, runId)
    assert.equal(selected.executions!.length, 51)
    assert.ok(selected.executions![0].agents.some(agent => agent.id === 'author'))
    assert.equal(reads, 1, 'only selected journal details are cloned')
    assert.equal((await service.command({ type: 'read', id: 'city', runId })).executions![0].id, runId)
    assert.equal(String(store.db.prepare('SELECT data FROM society_jobs WHERE id = ?').get(runId)!.data), captured)
    await service.close()
    store.db.exec('DROP TABLE society_job_participants')
    service = new Societies(store, { reply: async () => '', models: () => models })
    assert.equal((await service.command({ type: 'read', id: 'city', agentId: 'author' })).executions![0].id, runId, 'legacy captured roles are indexed on upgrade')
  } finally { await service.close(); store.db.close() }
})

test('Concurrent teams remain visible beyond recent history with activity but without unrelated report bodies', async () => {
  const store = new Store(':memory:')
  store.saveProvider({ id: 'local', kind: 'compatible', name: 'Local', model: 'test', baseUrl: 'http://127.0.0.1:1' })
  const models: ModelRouter = () => ({ requestHash: hashJson('waiting'), limit: { ...zeroUsage, inferenceCalls: 1, inputTokens: 100, outputTokens: 100 },
    async execute(signal) { await new Promise<void>(resolve => { if (signal.aborted) resolve(); else signal.addEventListener('abort', () => resolve(), { once: true }) }); signal.throwIfAborted(); throw new Error('Expected interruption') } })
  const service = new Societies(store, { reply: async () => '', models: () => models })
  try {
    const graph = fixture()
    for (const original of graph.nodes.filter(node => ['lab', 'council', 'author', 'reviewer'].includes(node.id))) {
      const copy = structuredClone(original); copy.id += '-second'
      if (copy.parentId && copy.parentId !== 'company') copy.parentId += '-second'
      graph.nodes.push(copy)
    }
    graph.links.push({ ...graph.links[0], id: 'board-second', from: 'council-second', to: 'lab-second' })
    await service.command({ type: 'create', society: graph })
    const runIds: string[] = []
    for (const target of ['lab', 'lab-second']) {
      const launched = await service.command({ type: 'launch', id: 'city', revision: 0, target, objective: 'Wait', artifactText: 'Source', checks: [], concurrency: 2, budget: { inputTokens: 4000, outputTokens: 2000, costMicros: 0, inferenceCalls: 4, toolCalls: 0 } })
      runIds.push(launched.executions![0].id)
    }
    await wait(async () => { const result = await service.command({ type: 'read', id: 'city' }); for (const run of result.executions ?? []) if (run.error) throw new Error(run.error); return runIds.every(id => service.ledger.activity(id).some(agent => agent.state === 'running')) })
    const head = JSON.parse(String(store.db.prepare('SELECT data FROM society_job_heads WHERE id = ?').get(runIds[0])!.data))
    for (let i = 0; i < 60; i++) store.db.prepare('INSERT INTO society_job_heads VALUES (?, ?, ?)').run('old-' + i, 'city', JSON.stringify({ ...head, id: 'old-' + i }))
    let details = 0
    const load = service.ledger.load.bind(service.ledger); service.ledger.load = id => { details++; return load(id) }
    const state = await service.command({ type: 'read', id: 'city', runId: runIds[0] })
    assert.equal(state.executions!.length, 52)
    for (const id of runIds) assert(state.executions!.find(run => run.id === id)?.agents.some(agent => agent.state === 'running'))
    const background = state.executions!.find(run => run.id === runIds[1])!
    assert(background.agents.every(agent => agent.text === undefined))
    assert.equal(details, 1)
    for (const runId of runIds) await service.command({ type: 'control', id: 'city', runId, action: 'pause' })
    const paused = await service.command({ type: 'read', id: 'city', runId: runIds[0] })
    assert(!paused.executions!.some(run => run.id === runIds[1]), 'a stopped background kernel no longer bypasses the history bound')
    assert(!paused.executions!.find(run => run.id === runIds[0])!.agents.some(agent => agent.state === 'running'))
  } finally { await service.close(); store.db.close() }
})
