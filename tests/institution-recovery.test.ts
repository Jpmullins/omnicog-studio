import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { Store } from '../src/daemon/store.js'
import { PersonalAssistant } from '../src/daemon/assistant.js'
import { Societies } from '../src/daemon/society.js'
import { societySchema } from '../src/shared/society.js'
import { zeroUsage } from "@omnicog/core/kernel/spec"
import { hashJson } from "@omnicog/core/kernel/canonical"
import { verifyInstitutionAudit } from "@omnicog/core/runtime/institution-audit"
import type { ModelRouter } from "@omnicog/core/runtime/org-runner"

const source = 'value\n42', checks = [{ id: 'total', kind: 'csv-integer-total', column: 'value', expected: '42' }]
const budget = { inputTokens: 10000, outputTokens: 10000, inferenceCalls: 12, toolCalls: 4, costMicros: 0 }
function fixture() {
  return societySchema.parse({ version: 1, id: 'recovery', name: 'Recovery', revision: 0, links: [{ id: 'handoff', from: 'lab', to: 'office', kind: 'communicates' }], nodes: [
    { id: 'root', name: 'Company', kind: 'company', budget: { ...budget, inputTokens: 100000, outputTokens: 100000, inferenceCalls: 60, toolCalls: 20 },
      program: { name: 'Checked handoff', parallelUnits: 1, callsPerUnit: 1, steps: [{ id: 'research', target: 'lab', objective: 'Research', checks }, { id: 'publish', target: 'office', objective: 'Publish', after: [{ step: 'research', require: 'approved', share: 'reports' }] }] } },
    ...['lab', 'office'].flatMap(target => [{ id: target, parentId: 'root', name: target, kind: 'team', budget }, ...['author', 'reviewer'].map(role => ({ id: target + '-' + role, parentId: target, name: role, kind: 'agent', agent: { role, providerId: 'local', family: role, instruction: 'Original instruction' } }))])
  ] })
}
async function wait(predicate: () => Promise<boolean>) { for (let i = 0; i < 300; i++) { if (await predicate()) return;await new Promise(resolve => setTimeout(resolve, 5)) } throw Error('Expected execution state') }
function setup(preflight?: () => void) {
  const store = new Store(':memory:');store.saveProvider({ id: 'local', name: 'Local', kind: 'compatible', model: 'fixture', baseUrl: 'http://127.0.0.1:1/v1' })
  const calls: { instruction: string; artifact: string }[] = []
  const models: ModelRouter = (role, input) => ({ requestHash: hashJson({ role, input }), limit: { ...zeroUsage, inferenceCalls: 1, inputTokens: 100, outputTokens: 100 }, async execute() {
    calls.push({ instruction: role.instruction, artifact: input.artifactText })
    return { complete: true, usage: { ...zeroUsage, inferenceCalls: 1, inputTokens: 10, outputTokens: 10 }, text: JSON.stringify(role.kind === 'author' ? { kind: 'claim', text: '42', evidence: ['total'] } : { kind: 'assessment', verdict: 'approve', text: 'Checked', evidence: ['total'] }) }
  } })
  const service = new Societies(store, { models: () => models, preflight: () => preflight?.(), reply: async () => { throw Error('No assistant inference') } })
  return { store, service, calls }
}
test('A fresh decision uses saved changed instructions and original checked source without altering earlier journals', async () => {
  const { store, service, calls } = setup()
  try {
    await service.command({ type: 'create', society: fixture() })
    const first = (await service.command({ type: 'launch', id: 'recovery', target: 'lab', revision: 0, objective: 'Compute 42', artifactText: source, checks, concurrency: 1 })).executions![0]
    await wait(async () => (await service.command({ type: 'read', id: 'recovery' })).executions![0].status === 'complete')
    const old = String(store.db.prepare('SELECT data FROM society_jobs WHERE id = ?').get(first.id)!.data), head = service.ledger.load(first.id)!.head.hash, previousCalls = calls.length
    await service.command({ type: 'edit', id: 'recovery', revision: 0, operations: [{ type: 'putNode', node: { ...fixture().nodes.find(n => n.id === 'lab-author')!, agent: { ...fixture().nodes.find(n => n.id === 'lab-author')!.agent!, instruction: 'Changed instruction' } } }] })
    const command = { type: 'rerunDecision' as const, id: 'recovery', runId: first.id, revision: 1, requestId: randomUUID() }
    await service.command(command);await service.command(command)
    await wait(async () => (await service.command({ type: 'read', id: 'recovery' })).executions!.find(r => r.id === command.requestId)!.status === 'complete')
    const result = await service.command({ type: 'read', id: 'recovery', runId: command.requestId })
    assert.equal(result.executions!.length, 2);assert.equal(result.executions![0].previousRunId, first.id);assert.equal(result.executions![0].revision, 1)
    assert(calls.slice(previousCalls).some(call => call.instruction.startsWith('Changed instruction\nPurpose:')));assert(calls.every(call => call.artifact === source))
    const fresh = JSON.parse(String(store.db.prepare('SELECT data FROM society_jobs WHERE id = ?').get(command.requestId)!.data))
    assert.equal(fresh.spec.budget.inferenceCalls, budget.inferenceCalls - service.ledger.load(first.id)!.state.spent.inferenceCalls)
    assert.deepEqual(fresh.checkDefinitions, checks);assert.deepEqual(fresh.checks, JSON.parse(old).checks)
    assert.equal(service.ledger.load(first.id)!.head.hash, head);assert.equal(String(store.db.prepare('SELECT data FROM society_jobs WHERE id = ?').get(first.id)!.data), old)
    assert.equal(service.ledger.load(command.requestId)!.state.spent.inferenceCalls, calls.length - previousCalls)
  } finally { await service.close();store.db.close() }
})
test('Fresh workflows retain the source, run current definitions and preserve old audits and gates', async () => {
  const { store, service, calls } = setup()
  try {
    await service.command({ type: 'create', society: fixture() })
    const originalId = randomUUID();await service.command({ type: 'launchProgram', id: 'recovery', target: 'root', revision: 0, artifactText: source, requestId: originalId })
    await wait(async () => (await service.command({ type: 'read', id: 'recovery' })).programs![0].state === 'complete')
    const oldAudit = (await service.command({ type: 'exportProgramAudit', id: 'recovery', programId: originalId })).auditBundle!
    const root = fixture().nodes[0];root.program!.steps[0].objective = 'Changed research objective'
    await service.command({ type: 'edit', id: 'recovery', revision: 0, operations: [{ type: 'putNode', node: root }] })
    const command = { type: 'rerunWorkflow' as const, id: 'recovery', programId: originalId, revision: 1, requestId: randomUUID() }
    await service.command(command);await service.command(command)
    await wait(async () => (await service.command({ type: 'read', id: 'recovery' })).programs!.find(p => p.id === command.requestId)!.state === 'complete')
    const result = await service.command({ type: 'read', id: 'recovery' }), fresh = result.programs!.find(p => p.id === command.requestId)!
    assert.equal(result.programs!.length, 2);assert.equal(fresh.previousRunId, originalId);assert.equal(fresh.definition.steps[0].objective, 'Changed research objective')
    assert.deepEqual(fresh.definition.steps[1].after, root.program!.steps[1].after)
    assert.equal((await service.command({ type: 'exportProgramAudit', id: 'recovery', programId: originalId })).auditBundle, oldAudit)
    const audit = (await service.command({ type: 'exportProgramAudit', id: 'recovery', programId: command.requestId })).auditBundle!
    assert.equal(verifyInstitutionAudit(audit).units.length, 2);assert.equal(JSON.parse(audit).payload.workflow.sourceText, source)
    assert(calls.some(call => call.artifact.includes('handoff')) || calls.some(call => call.artifact !== source))
    await assert.rejects(service.command({ type: 'rerunDecision', id: 'recovery', runId: fresh.steps[0].runId, revision: 1, requestId: randomUUID() }), /enclosing workflow/)
  } finally { await service.close();store.db.close() }
})
test('Missing legacy or inconsistent input checks are never silently omitted during recovery', async () => {
  const { store, service } = setup()
  try {
    await service.command({ type: 'create', society: fixture() })
    const original = (await service.command({ type: 'launch', id: 'recovery', target: 'lab', revision: 0, objective: 'Compute', artifactText: source, checks, concurrency: 1 })).executions![0]
    await wait(async () => (await service.command({ type: 'read', id: 'recovery' })).executions![0].status === 'complete')
    const row = JSON.parse(String(store.db.prepare('SELECT data FROM society_jobs WHERE id = ?').get(original.id)!.data));delete row.checkDefinitions
    store.db.prepare('UPDATE society_jobs SET data = ? WHERE id = ?').run(JSON.stringify(row), original.id)
    const command = { type: 'rerunDecision' as const, id: 'recovery', runId: original.id, revision: 0, requestId: randomUUID() }
    await assert.rejects(service.command(command), /older execution/)
    row.checkDefinitions = [];store.db.prepare('UPDATE society_jobs SET data = ? WHERE id = ?').run(JSON.stringify(row), original.id)
    await assert.rejects(service.command(command), /no longer reproduce/)
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM society_jobs').get()!.n, 1)
    await assert.rejects(service.command({ ...command, revision: 99 }), /reload/)
  } finally { await service.close();store.db.close() }
})

test('Rejected recovery leaves earlier evidence intact and does not admit new work', async () => {
  let fail = false
  const { store, service, calls } = setup(() => { if (fail) throw Error('Repaired route still needs a larger input allowance') })
  try {
    await service.command({ type: 'create', society: fixture() })
    const original = (await service.command({ type: 'launch', id: 'recovery', target: 'lab', revision: 0, objective: 'Compute', artifactText: source, checks, concurrency: 1 })).executions![0]
    await wait(async () => (await service.command({ type: 'read', id: 'recovery' })).executions![0].status === 'complete')
    const head = service.ledger.load(original.id)!.head.hash, count = calls.length
    fail = true
    await assert.rejects(service.command({ type: 'rerunDecision', id: 'recovery', runId: original.id, revision: 0, requestId: randomUUID() }), /larger input allowance/)
    assert.equal(service.ledger.load(original.id)!.head.hash, head);assert.equal(calls.length, count)
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM society_jobs').get()!.n, 1)
  } finally { await service.close();store.db.close() }
})
test('A paused workflow must finish or be canceled before recovery and request IDs cannot target another origin', async () => {
  const { store, service } = setup()
  try {
    await service.command({ type: 'create', society: fixture() })
    const id = randomUUID();await service.command({ type: 'launchProgram', id: 'recovery', target: 'root', revision: 0, requestId: id, artifactText: source })
    await service.command({ type: 'controlProgram', id: 'recovery', programId: id, action: 'pause' })
    const command = { type: 'rerunWorkflow' as const, id: 'recovery', programId: id, revision: 0, requestId: randomUUID() }
    await assert.rejects(service.command(command), /Finish or cancel/)
    assert.equal((await service.command({ type: 'read', id: 'recovery' })).programs!.length, 1)
    await service.command({ type: 'controlProgram', id: 'recovery', programId: id, action: 'cancel' })
    await service.command(command)
    await wait(async () => (await service.command({ type: 'read', id: 'recovery' })).programs!.find(p => p.id === command.requestId)!.state === 'complete')
    await assert.rejects(service.command({ ...command, programId: command.requestId }), /another workflow/)
    const old = (await service.command({ type: 'exportProgramAudit', id: 'recovery', programId: id })).auditBundle!
    assert.equal(verifyInstitutionAudit(old).controllerState, 'canceled')
  } finally { await service.close();store.db.close() }
})

test('The complete assistant handler dispatches a rerun action instead of filtering it out', async () => {
  const { store, service } = setup();let assistant: PersonalAssistant | undefined
  try {
    await service.command({ type: 'create', society: fixture() })
    const original = (await service.command({ type: 'launch', id: 'recovery', target: 'lab', revision: 0, objective: 'Compute', artifactText: source, checks, concurrency: 1 })).executions![0]
    await wait(async () => (await service.command({ type: 'read', id: 'recovery' })).executions![0].status === 'complete')
    const dispatched: string[] = []
    assistant = new PersonalAssistant(store, async () => JSON.stringify({ reply: 'I will run the earlier decision again.', actions: [{ type: 'rerunDecision', runId: original.id }], memories: [] }), {
      context: (id, focus) => service.context(id, focus), build: async () => { throw Error('No construction') },
      rerun: async (id, kind, previousId, requestId) => {
        assert.equal(kind, 'decision');dispatched.push(previousId)
        await service.command({ type: 'rerunDecision', id, runId: previousId, revision: service.read(id).revision, requestId });return requestId
      }
    })
    const chat = (await assistant.command({ type: 'create', organization: { id: 'recovery', focusId: 'lab' } })).session!
    const result = await assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Run the earlier completed decision again with current rules.' })
    assert.equal(result.session!.messages.at(-1)!.organizationChange!.status, 'launched');assert.deepEqual(dispatched, [original.id])
    assert.deepEqual(result.session!.messages.at(-1)!.actions, [])
    await wait(async () => (await service.command({ type: 'read', id: 'recovery' })).executions!.some(run => run.previousRunId === original.id && run.status === 'complete'))
  } finally { assistant?.close();await service.close();store.db.close() }
})

test('Recovery retains an explicitly requested per-run budget instead of expanding it to the organization allocation', async () => {
  const { store, service } = setup()
  try {
    await service.command({ type: 'create', society: fixture() })
    const cap = { inputTokens: 1000, outputTokens: 1000, inferenceCalls: 3, toolCalls: 1, costMicros: 0 }
    const original = (await service.command({ type: 'launch', id: 'recovery', target: 'lab', revision: 0, objective: 'Compute', artifactText: source, checks, concurrency: 1, budget: cap })).executions![0]
    await wait(async () => (await service.command({ type: 'read', id: 'recovery' })).executions![0].status === 'complete')
    const requestId = randomUUID();await service.command({ type: 'rerunDecision', id: 'recovery', runId: original.id, revision: 0, requestId })
    const captured = JSON.parse(String(store.db.prepare('SELECT data FROM society_jobs WHERE id = ?').get(requestId)!.data))
    assert.deepEqual(captured.spec.budget, cap);assert.deepEqual(captured.requestedBudget, cap)
    await wait(async () => (await service.command({ type: 'read', id: 'recovery' })).executions!.find(run => run.id === requestId)!.status === 'complete')
  } finally { await service.close();store.db.close() }
})
