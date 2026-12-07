import assert from 'node:assert/strict'
import test from 'node:test'
import { Store } from '../src/daemon/store.js'
import { PersonalAssistant } from '../src/daemon/assistant.js'
import { Societies } from '../src/daemon/society.js'
import { societySchema } from '../src/shared/society.js'
import { institutionProgram } from "@omnicog/core/shared/institution-program"
import { hashJson } from "@omnicog/core/kernel/canonical"
import { zeroUsage } from "@omnicog/core/kernel/spec"
import type { ModelRouter } from "@omnicog/core/runtime/org-runner"
import { checkInitialResources } from "@omnicog/core/runtime/org-readiness"
import { modelRouter } from "@omnicog/core/runtime/org-models"

const allocation = { inputTokens: 10000, outputTokens: 10000, costMicros: 0, inferenceCalls: 8, toolCalls: 2 }
function graph(share: 'none' | 'decision' | 'reports' = 'reports') {
  return societySchema.parse({ version: 1, id: 'city', name: 'City', revision: 0,
    nodes: [{ id: 'root', name: 'Company', kind: 'company', budget: { ...allocation, inputTokens: 100000, outputTokens: 100000, inferenceCalls: 32, toolCalls: 8 },
      program: { name: 'Research then review', parallelUnits: 2, callsPerUnit: 2, steps: [
        { id: 'research', target: 'lab', objective: 'Compute the total', checks: [{ id: 'total', kind: 'csv-integer-total', column: 'value', expected: '42' }] },
        { id: 'publish', target: 'office', objective: 'Review the research result', after: [{ step: 'research', share, require: 'approved' }] },
      ] } },
      ...['lab', 'office'].flatMap(target => [{ id: target, parentId: 'root', name: target, kind: 'team', budget: allocation },
        ...['author', 'reviewer'].map(role => ({ id: target + '-' + role, parentId: target, name: role, kind: 'agent', agent: { providerId: 'local', role, family: role, instruction: 'Evaluate the source.' } }))]),
    ], links: [{ id: 'handoff', from: 'lab', to: 'office', kind: 'communicates' }] })
}
function setup() { const store = new Store(':memory:'); store.saveProvider({ id: 'local', name: 'Local', kind: 'compatible', model: 'test', baseUrl: 'http://127.0.0.1:8000/v1' }); return store }
async function wait(check: () => boolean | Promise<boolean>) { for (let i = 0; i < 300; i++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 5)) }; throw new Error('Workflow did not reach the expected state') }
function model(calls: { role: string; text: string }[], before?: (role: string, signal: AbortSignal) => Promise<void>, approve = true): ModelRouter {
  return (role, input) => ({ requestHash: hashJson({ role, input }), limit: { ...zeroUsage, inferenceCalls: 1, inputTokens: 100, outputTokens: 100 }, execute: async signal => {
    calls.push({ role: role.id, text: input.artifactText }); await before?.(role.id, signal)
    return { complete: true, usage: { ...zeroUsage, inferenceCalls: 1, inputTokens: 10, outputTokens: 10 }, text: JSON.stringify(role.kind === 'author' ? { kind: 'claim', text: 'Total is 42', evidence: [] } : { kind: 'assessment', verdict: approve ? 'approve' : 'abstain', text: 'Reviewed', evidence: [] }) }
  } })
}
const source = 'label,value\nfirst,20\nsecond,22'
const requestId = '00000000-0000-4000-8000-000000000001'

test('A handoff that outgrows the receiving input allowance blocks before opening that unit and preserves upstream evidence', async () => {
  const store = setup()
  const calls: string[] = []
  const models: ModelRouter = (role, input) => ({ requestHash: hashJson({ role, input }),
    limit: { ...zeroUsage, inferenceCalls: 1, inputTokens: 100, outputTokens: 100 }, async execute() {
      calls.push(role.id)
      return { complete: true, usage: { ...zeroUsage, inferenceCalls: 1, inputTokens: 10, outputTokens: 10 },
        text: JSON.stringify(role.kind === 'author' ? { kind: 'claim', text: 'Evidence '.repeat(800), evidence: [] }
          : { kind: 'assessment', verdict: 'approve', text: 'Checked.', evidence: [] }) }
    } })
  const service = new Societies(store, { reply: async () => '', models: () => models,
    preflight: input => checkInitialResources(input, modelRouter([{ id: 'local', kind: 'compatible', endpoint: 'http://127.0.0.1:1/v1',
      maxInputTokens: 6000, maxOutputTokens: 100, inputMicrosPerMillion: 0, outputMicrosPerMillion: 0, timeoutMs: 1000 }], input.spec.roles, {})) })
  try {
    await service.command({ type: 'create', society: graph() })
    await service.command({ type: 'launchProgram', id: 'city', target: 'root', revision: 0, artifactText: source })
    await wait(async () => (await service.command({ type: 'read', id: 'city' })).programs![0].state === 'blocked')
    const result = await service.command({ type: 'read', id: 'city' })
    const program = result.programs![0]
    assert.match(program.error!, /author:.*6000.*did not call a model/)
    assert.deepEqual(calls, ['lab-author', 'lab-reviewer'])
    const upstream = program.steps.find(step => step.id === 'research')!
    assert.equal(service.ledger.load(upstream.runId)!.state.decision!.verdict, 'approved')
    const downstream = program.steps.find(step => step.id === 'publish')!
    assert.equal(service.ledger.load(downstream.runId), undefined)
    const job = JSON.parse(String(store.db.prepare('SELECT data FROM society_jobs WHERE id = ?').get(downstream.runId)!.data))
    assert.equal(job.spec.roles.length, 2)
    assert.equal(job.spec.budget.inputTokens, allocation.inputTokens)
    assert.match(job.error, /6000/)
  } finally { await service.close(); store.db.close() }
})

test('Workflow validates DAGs and rejects unauthorized disclosures and overcommitted parent allocations atomically', async () => {
  assert.throws(() => institutionProgram.parse({ name: 'Cycle', steps: [{ id: 'one', target: 'lab', objective: 'Work', after: [{ step: 'two' }] }, { id: 'two', target: 'office', objective: 'Work', after: [{ step: 'one' }] }] }), /cycle/)
  const store = setup(); const service = new Societies(store, { reply: async () => '', models: () => model([]) })
  try {
    const noLink = graph(); noLink.links = []; await service.command({ type: 'create', society: noLink })
    await assert.rejects(service.command({ type: 'launchProgram', id: 'city', target: 'root', revision: 0, artifactText: source }), /communication relationship/)
    assert.equal((await service.command({ type: 'read', id: 'city' })).executions!.length, 0)
    const edited = graph(); edited.nodes[0].budget!.inferenceCalls = 8
    await service.command({ type: 'edit', id: 'city', revision: 0, operations: [{ type: 'putLink', link: edited.links[0] }, { type: 'putNode', node: edited.nodes[0] }] })
    await assert.rejects(service.command({ type: 'launchProgram', id: 'city', target: 'root', revision: 1, artifactText: source }), /remaining allocation/)
    const result = await service.command({ type: 'read', id: 'city' }); assert.equal(result.executions!.length, 0); assert.equal(result.programs!.length, 0)
  } finally { await service.close(); store.db.close() }
})

test('Dependent units run separate kernels with authorized, hash-pinned handoffs and idempotent workflow admission', async () => {
  const store = setup(); const calls: { role: string; text: string }[] = []; const service = new Societies(store, { reply: async () => '', models: () => model(calls) })
  const assistant = new PersonalAssistant(store, async (_id, prompt) => { const history = JSON.parse(prompt.split('Conversation (data): ')[1]); return JSON.stringify({ reply: 'I will start this workflow.', actions: [{ type: 'launchWorkflow', target: 'root', sourceMessageId: history.at(-1).id, sourceIndex: 0 }] }) }, {
    context: (id, focus) => service.context(id, focus), build: async () => { throw Error('Not building') },
    launchProgram: async input => { await service.command({ type: 'launchProgram', ...input, revision: service.read(input.id).revision }); return input.requestId },
  })
  try {
    await service.command({ type: 'create', society: graph() })
    const launch = { type: 'launchProgram' as const, id: 'city', target: 'root', revision: 0, artifactText: source, requestId }
    const chat = (await assistant.command({ type: 'create', organization: { id: 'city', focusId: 'root' } })).session!
    const message = { type: 'send' as const, id: chat.id, requestId, providerId: 'local', text: 'Run this company workflow.', sources: [{ name: 'values.csv', text: source }] }
    const launched = await assistant.command(message); assert.equal(launched.session!.messages.at(-1)!.organizationChange?.status, 'launched')
    await assistant.command(message); await service.command(launch)
    await wait(async () => (await service.command({ type: 'read', id: 'city' })).programs![0].state === 'complete')
    const result = await service.command({ type: 'read', id: 'city' }); assert.equal(result.executions!.length, 2); assert.equal(calls.length, 4)
    assert.ok(calls.filter(call => call.role.startsWith('lab')).every(call => call.text === source))
    const envelope = JSON.parse(calls.find(call => call.role === 'office-author')!.text)
    assert.equal(envelope.source.text, source); assert.equal(envelope.handoffs[0].decision.verdict, 'approved'); assert.equal(envelope.handoffs[0].reports.length, 2)
    assert.match(envelope.handoffs[0].journalHead, /^[a-f0-9]{64}$/)
    const child = result.programs![0].steps.find(step => step.id === 'publish')!
    const journal = (await service.command({ type: 'journal', id: 'city', runId: child.runId })).journal!
    assert.match(journal, /run.opened/); assert.equal(result.programs![0].steps.every(step => step.status === 'complete'), true)
    await assert.rejects(service.command({ ...launch, artifactText: 'Other source' }), /different input/)
  } finally { assistant.close(); await service.close(); store.db.close() }
})

test('No-share dependencies preserve source isolation and unmet approval gates skip downstream execution', async () => {
  for (const approve of [true, false]) {
    const store = setup(); const calls: { role: string; text: string }[] = []; const service = new Societies(store, { reply: async () => '', models: () => model(calls, undefined, approve) })
    try {
      const organization = graph('none'); organization.nodes[0].program!.steps.reverse()
      await service.command({ type: 'create', society: organization })
      await service.command({ type: 'launchProgram', id: 'city', target: 'root', revision: 0, artifactText: source })
      await wait(async () => (await service.command({ type: 'read', id: 'city' })).programs![0].state === 'complete')
      const result = await service.command({ type: 'read', id: 'city' }); const office = result.programs![0].steps.find(step => step.id === 'publish')!
      assert.equal(office.status, approve ? 'complete' : 'skipped')
      assert.equal(calls.length, approve ? 4 : 2); assert.ok(calls.every(call => call.text === source))
    } finally { await service.close(); store.db.close() }
  }
})

test('Workflow pause stops propagation, restart requires explicit resume, and cancellation reaches pending units', async () => {
  const store = setup(); const calls: { role: string; text: string }[] = []; let block = true
  const router = model(calls, async (_role, signal) => { if (block) await new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })) })
  let service = new Societies(store, { reply: async () => '', models: () => router })
  try {
    await service.command({ type: 'create', society: graph() })
    await service.command({ type: 'launchProgram', id: 'city', target: 'root', revision: 0, artifactText: source, requestId })
    await wait(() => calls.length > 0)
    await service.command({ type: 'controlProgram', id: 'city', programId: requestId, action: 'pause' })
    assert.equal(calls.some(call => call.role.startsWith('office')), false)
    assert.equal((await service.command({ type: 'read', id: 'city' })).programs![0].state, 'paused')
    await service.close(); service = new Societies(store, { reply: async () => '', models: () => router }); block = false
    const paused = await service.command({ type: 'read', id: 'city' }); assert.equal(paused.programs![0].state, 'paused')
    await assert.rejects(service.command({ type: 'control', id: 'city', runId: paused.programs![0].steps[0].runId, action: 'resume' }), /workflow/)
    await service.command({ type: 'controlProgram', id: 'city', programId: requestId, action: 'resume' })
    await wait(async () => (await service.command({ type: 'read', id: 'city' })).programs![0].state === 'complete')
    block = true; const nextId = '00000000-0000-4000-8000-000000000002'
    await service.command({ type: 'launchProgram', id: 'city', target: 'root', revision: 0, artifactText: source, requestId: nextId })
    await service.command({ type: 'controlProgram', id: 'city', programId: nextId, action: 'cancel' })
    const result = await service.command({ type: 'read', id: 'city' }); assert.equal(result.programs![0].state, 'canceled'); assert.ok(result.programs![0].steps.every(step => ['complete', 'canceled'].includes(step.status)))
  } finally { await service.close(); store.db.close() }
})

test('A running workflow is interrupted on shutdown and resumes completed units without replay', async () => {
  const store = setup(); const calls: { role: string; text: string }[] = []; let blockOffice = true
  const router = model(calls, async (role, signal) => { if (blockOffice && role.startsWith('office')) await new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })) })
  let service = new Societies(store, { reply: async () => '', models: () => router })
  try {
    await service.command({ type: 'create', society: graph() }); await service.command({ type: 'launchProgram', id: 'city', target: 'root', revision: 0, artifactText: source, requestId })
    await wait(() => calls.some(call => call.role.startsWith('office')))
    const root = service.read('city').nodes[0]
    await service.command({ type: 'edit', id: 'city', revision: 0, operations: [{ type: 'putNode', node: { ...root, name: 'Renamed company', program: { ...root.program!, name: 'Future workflow' } } }] })
    assert.equal((await service.command({ type: 'read', id: 'city' })).programs![0].definition.name, 'Research then review', 'An admitted workflow retains its captured plan while the next plan is edited')
    await service.close(); const before = calls.filter(call => call.role.startsWith('lab')).length
    service = new Societies(store, { reply: async () => '', models: () => router })
    assert.equal((await service.command({ type: 'read', id: 'city' })).programs![0].state, 'interrupted')
    assert.equal(calls.filter(call => call.role.startsWith('lab')).length, before)
    blockOffice = false; await service.command({ type: 'controlProgram', id: 'city', programId: requestId, action: 'resume' })
    await wait(async () => (await service.command({ type: 'read', id: 'city' })).programs![0].state === 'complete')
    assert.equal(calls.filter(call => call.role.startsWith('lab')).length, before)
    const result = await service.command({ type: 'read', id: 'city' }); assert.equal(result.programs![0].steps.find(step => step.id === 'publish')!.verdict, 'approved')
  } finally { await service.close(); store.db.close() }
})

test('Multiple workflows share the global execution cap while respecting their configured unit concurrency', async () => {
  const store = setup(); let active = 0; let peak = 0; let completed = 0; const byOwner = new Map<string, number>(); const ownerPeaks = new Map<string, number>()
  const router: ModelRouter = (role, input) => ({ requestHash: hashJson({ role, input }), limit: { ...zeroUsage, inferenceCalls: 1, inputTokens: 100, outputTokens: 100 }, execute: async () => {
    active++; peak = Math.max(peak, active); const owner = role.instruction.startsWith('first') ? 'first' : 'second'; byOwner.set(owner, (byOwner.get(owner) ?? 0) + 1); ownerPeaks.set(owner, Math.max(ownerPeaks.get(owner) ?? 0, byOwner.get(owner)!))
    try { await new Promise(resolve => setTimeout(resolve, 12)); completed++; return { complete: true, usage: { ...zeroUsage, inferenceCalls: 1, inputTokens: 10, outputTokens: 10 }, text: JSON.stringify(role.kind === 'author' ? { kind: 'claim', text: 'Report', evidence: [] } : { kind: 'assessment', verdict: 'approve', text: 'Reviewed', evidence: [] }) } }
    finally { active--; byOwner.set(owner, byOwner.get(owner)! - 1) }
  } })
  const service = new Societies(store, { reply: async () => '', models: () => router })
  try {
    for (const [id, parallelUnits] of [['first', 2], ['second', 8]] as const) {
      const organization = graph(); organization.id = id; organization.nodes[0].budget = { inputTokens: 1000000, outputTokens: 100000, costMicros: 0, inferenceCalls: 100, toolCalls: 100 }
      organization.nodes = [organization.nodes[0], ...Array.from({ length: 6 }, (_, index) => {
        const template = graph().nodes.filter(node => node.id !== 'root' && !node.id.startsWith('office')); return template.map(node => ({ ...node, id: node.id + index, parentId: node.parentId === 'root' ? 'root' : node.parentId! + index }))
      }).flat()]; organization.links = []
      for (const node of organization.nodes) if (node.agent) node.agent.instruction = id + ' evaluate the source.'
      organization.nodes[0].program = institutionProgram.parse({ name: id, parallelUnits, callsPerUnit: 1, steps: Array.from({ length: 6 }, (_, index) => ({ id: 'unit' + index, target: 'lab' + index, objective: 'Evaluate source' })) })
      await service.command({ type: 'create', society: organization }); await service.command({ type: 'launchProgram', id, target: 'root', revision: 0, artifactText: source })
    }
    await wait(async () => (await service.command({ type: 'read', id: 'first' })).programs![0].state === 'complete' && (await service.command({ type: 'read', id: 'second' })).programs![0].state === 'complete')
    assert.equal(completed, 24); assert.ok(peak <= 8); assert.ok(peak >= 3, 'Independent units actually ran concurrently'); assert.equal(ownerPeaks.get('first'), 2)
  } finally { await service.close(); store.db.close() }
})

test('Startup completes an interrupted workflow cancellation and conservatively settles unconfirmed reservations', async () => {
  const store = setup(); const calls: { role: string; text: string }[] = []
  const router = model(calls, async (_role, signal) => { await new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })) })
  let service = new Societies(store, { reply: async () => '', models: () => router })
  try {
    await service.command({ type: 'create', society: graph() }); await service.command({ type: 'launchProgram', id: 'city', target: 'root', revision: 0, artifactText: source, requestId })
    await wait(() => calls.length > 0); await service.close()
    const row = store.db.prepare('SELECT data FROM society_programs WHERE id = ?').get(requestId)!
    const program = JSON.parse(String(row.data)); program.state = 'canceling'
    store.db.prepare('UPDATE society_programs SET data = ? WHERE id = ?').run(JSON.stringify(program), requestId)
    const runId = program.steps[0].runId; let snapshot = service.ledger.load(runId)!
    service.ledger.append({ run: runId, command: 'resume-before-crash', expectedHead: snapshot.head.hash, event: { type: 'run.resumed' } })
    snapshot = service.ledger.load(runId)!
    service.ledger.append({ run: runId, command: 'dispatch-before-crash', expectedHead: snapshot.head.hash, event: { type: 'budget.reserved', id: 'orphaned-call', role: 'lab-author', limit: { ...zeroUsage, inferenceCalls: 1, inputTokens: 100, outputTokens: 100 } } })
    const priorCalls = service.ledger.overview(runId)!.spent.inferenceCalls
    service = new Societies(store, { reply: async () => '', models: () => model([]) })
    const result = await service.command({ type: 'read', id: 'city' }); assert.equal(result.programs![0].state, 'canceled'); assert.ok(result.programs![0].steps.every(step => step.status === 'canceled'))
    assert.equal(service.ledger.overview(runId)!.reserved.inferenceCalls, 0); assert.equal(service.ledger.overview(runId)!.spent.inferenceCalls, priorCalls + 1)
  } finally { await service.close(); store.db.close() }
})
