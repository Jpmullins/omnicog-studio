import assert from 'node:assert/strict'
import test from 'node:test'
import { Store } from '../src/daemon/store.js'
import { Societies } from '../src/daemon/society.js'
import { hashJson } from "@omnicog/core/kernel/canonical"
import { zeroUsage } from "@omnicog/core/kernel/spec"
import { societySchema, societyOperation, applySocietyOperations, prepareSocietyOperations } from '../src/shared/society.js'
import { compileInstitutionWorkflow } from "@omnicog/core/shared/institution-workflow"
import { verifyInstitutionAudit } from "@omnicog/core/runtime/institution-audit"
import { AuditDocument } from "@omnicog/core/runtime/audit-document"
import type { ModelRouter, RoleInput } from "@omnicog/core/runtime/org-runner"

const budget = { inputTokens: 1000, outputTokens: 1000, inferenceCalls: 8, toolCalls: 0, costMicros: 0 }
const source = 'Original evidence'
function organization(parallel = false) {
  return societySchema.parse({ version: 1, id: 'nested', revision: 0, name: 'Company', nodes: [
    { id: 'root', name: 'Company', kind: 'company', budget: { ...budget, inputTokens: 100000, outputTokens: 100000, inferenceCalls: 100 },
      program: { name: 'Company publication', parallelUnits: 1, callsPerUnit: 3, steps: [
        { id: 'research', target: 'department', invoke: 'workflow', objective: 'Research the supplied evidence.', budget: { ...budget, inputTokens: 2000, outputTokens: 2000, inferenceCalls: 16 } },
        { id: 'publish', target: 'publication', objective: 'Publish the approved research.', after: [{ step: 'research', require: 'approved', share: 'reports' }] },
      ] } },
    { id: 'department', parentId: 'root', kind: 'department', name: 'Research department', program: { name: 'Research process', parallelUnits: 2, callsPerUnit: 1,
      steps: [{ id: 'draft', target: 'lab', objective: 'Draft privately.' },
        { id: 'finish', target: 'review', objective: 'Produce the terminal research decision.', after: parallel ? [] : [{ step: 'draft', require: 'complete', share: 'none' }] }] } },
    ...['lab', 'review', 'publication'].flatMap(id => [
      { id, parentId: id === 'publication' ? 'root' : 'department', kind: 'team', name: id, budget },
      ...['author', 'reviewer'].map(role => ({ id: id + '-' + role, parentId: id, kind: 'agent', name: id + ' ' + role,
        agent: { role, providerId: 'local', family: role, instruction: 'Use the supplied evidence only.' } })),
    ]),
    { id: 'council', parentId: 'root', kind: 'council', name: 'Independent council' },
    { id: 'council-reviewer', parentId: 'council', kind: 'agent', name: 'Council reviewer', agent: { role: 'reviewer', providerId: 'local', family: 'council', instruction: 'Check the department work independently.' } },
  ], links: [
    { id: 'oversight', kind: 'governs', from: 'council', to: 'department', reach: 'subtree' },
    { id: 'publish-channel', kind: 'communicates', from: 'department', to: 'publication' },
  ] })
}
function setup() {
  const store = new Store(':memory:')
  store.saveProvider({ id: 'local', name: 'Fixture', kind: 'compatible', model: 'fixture', baseUrl: 'http://127.0.0.1:1/v1' })
  return store
}
async function wait(predicate: () => Promise<boolean>) {
  for (let i = 0; i < 300; i++) { if (await predicate()) return; await new Promise(resolve => setTimeout(resolve, 5)) }
  throw new Error('Nested workflow did not reach the expected state.')
}
function router(seen: { role: string; input: RoleInput }[], gate?: (signal: AbortSignal) => Promise<void>): ModelRouter {
  return (role, input) => ({ requestHash: hashJson({ role, input }), limit: { ...zeroUsage, inputTokens: 100, outputTokens: 100, inferenceCalls: 1 },
    async execute(signal) {
      seen.push({ role: role.id, input });await gate?.(signal);signal.throwIfAborted()
      return { complete: true, usage: { ...zeroUsage, inputTokens: 10, outputTokens: 10, inferenceCalls: 1 },
        text: JSON.stringify(role.kind === 'author' ? { kind: 'claim', text: 'Report from ' + role.id, evidence: [] }
          : { kind: 'assessment', verdict: 'approve', text: 'Reviewed by ' + role.id, evidence: [] }) }
    } })
}

test('Workflow-specific edits preserve all other place settings and definitions', () => {
  const before = organization(), program = { ...before.nodes[0].program!, name: 'Updated process' }
  const result = prepareSocietyOperations(before, [{ type: 'setWorkflow', target: 'root', program }])
  assert.deepEqual(result.nodeIds, ['root'])
  assert.deepEqual(result.society.nodes[0], { ...before.nodes[0], program })
  assert.deepEqual(result.society.nodes.slice(1), before.nodes.slice(1))
  assert.deepEqual(result.society.links, before.links)
  assert.equal(prepareSocietyOperations(result.society, [{ type: 'setWorkflow', target: 'root', program }]).operations.length, 0)
  assert.equal(applySocietyOperations(before, [{ type: 'setWorkflow', target: 'root', program: null }]).nodes[0].program, undefined)
  assert.throws(() => applySocietyOperations(before, [{ type: 'setWorkflow', target: 'lab-author', program }]), /existing place/)
  assert.throws(() => societyOperation.parse({ type: 'setWorkflow', target: 'root', program }), /execution/)
  const input = { ...program, steps: program.steps.map(({ invoke, ...step }) => ({ ...step, execution: invoke === 'workflow' ? 'workflow' : 'decision' })) }
  const parsed = societyOperation.parse({ type: 'setWorkflow', target: 'root', program: input })
  assert.equal(parsed.type, 'setWorkflow')
  if (parsed.type === 'setWorkflow') assert.deepEqual(parsed.program, program)
})

test('Ordered workflow configuration constructs actual gates and handoffs from sequence order', () => {
  const operation = societyOperation.parse({ type: 'setWorkflowSequence', target: 'root', program: {
    name: 'Research then publish', callsPerUnit: 2, require: 'approved', share: 'reports', steps: [
      { id: 'research', target: 'department', execution: 'workflow', objective: 'Research.' },
      { id: 'publish', target: 'publication', execution: 'decision', objective: 'Publish.' },
    ],
  } })
  const changed = applySocietyOperations(organization(), [operation]), program = changed.nodes[0].program!
  assert.equal(program.steps[0].invoke, 'workflow')
  assert.deepEqual(program.steps[0].after, [])
  assert.deepEqual(program.steps[1].after, [{ step: 'research', require: 'approved', share: 'reports' }])
  assert.equal(program.parallelUnits, 1)
  assert.equal(program.steps[1].invoke, undefined)
  assert.equal(compileInstitutionWorkflow(changed, 'root').composition!.groups.length, 2)
})

test('Nested workflow compilation preserves flat definitions and rejects cycles, missing plans and unauthorized boundaries', () => {
  const society = organization(), compiled = compileInstitutionWorkflow(society, 'root')
  assert.equal(compiled.definition.steps.length, 3)
  assert.equal(compiled.composition!.groups.length, 2)
  const child = compileInstitutionWorkflow(society, 'department')
  assert.deepEqual(child.definition, society.nodes.find(node => node.id === 'department')!.program)
  assert.equal(child.composition, undefined)
  const publish = compiled.definition.steps.find(step => step.target === 'publication')!
  assert.equal(publish.after.length, 1)
  assert.equal(compiled.definition.steps.find(step => step.id === publish.after[0].step)!.target, 'review')
  assert.match(compiled.definition.steps.find(step => step.target === 'lab')!.objective, /Research the supplied evidence.*\n\nUnit objective: Draft privately/)
  const cycle = organization();cycle.nodes[0].program!.steps[0].target = 'root'
  assert.throws(() => compileInstitutionWorkflow(cycle, 'root'), /cycle/)
  const missing = organization();delete missing.nodes.find(node => node.id === 'department')!.program
  assert.throws(() => compileInstitutionWorkflow(missing, 'root'), /needs a configured workflow/)
  const unauthorized = organization();unauthorized.links = unauthorized.links.filter(link => link.kind !== 'communicates')
  assert.throws(() => compileInstitutionWorkflow(unauthorized, 'root'), /explicit communication/)
  const deeper = organization()
  deeper.nodes.find(node => node.id === 'lab')!.program = { name: 'Lab process', parallelUnits: 1, callsPerUnit: 1,
    steps: [{ id: 'evaluate', target: 'lab', objective: 'Evaluate locally.', checks: [], after: [] }] }
  deeper.nodes.find(node => node.id === 'department')!.program!.steps[0].invoke = 'workflow'
  assert.equal(compileInstitutionWorkflow(deeper, 'root').composition!.units.find(unit => unit.path.length === 3)!.path.length, 3)
})

test('Incoming parent gates reach every nested entry and repeated invocations keep distinct identities', () => {
  const society = organization(true), program = society.nodes[0].program!
  const invocation = program.steps[0]
  program.steps = [{ id: 'seed', target: 'publication', objective: 'Prepare the source.', checks: [], after: [] },
    { ...invocation, id: 'first', after: [{ step: 'seed', require: 'approved', share: 'decision' }] },
    { ...invocation, id: 'second', after: [] }]
  society.links.push({ id: 'incoming', kind: 'communicates', from: 'publication', to: 'department', description: '' })
  const { definition, composition } = compileInstitutionWorkflow(society, 'root')
  assert.equal(definition.steps.length, 5)
  assert.equal(new Set(definition.steps.map(step => step.id)).size, 5)
  const first = composition!.units.filter(unit => unit.path[0].branch === 'first')
  const second = composition!.units.filter(unit => unit.path[0].branch === 'second')
  assert.equal(first.length, 2);assert.equal(second.length, 2)
  for (const unit of first) {
    const leaf = definition.steps.find(step => step.id === unit.id)!
    assert.equal(leaf.after.length, 1)
    assert.equal(definition.steps.find(step => step.id === leaf.after[0].step)!.target, 'publication')
    assert.equal(leaf.after[0].share, 'decision')
  }
  for (const unit of second) assert.equal(definition.steps.find(step => step.id === unit.id)!.after.length, 0)
})

test('A nested terminal frontier can gate over 64 decisions without dropping dependencies', () => {
  const society = organization(true), child = society.nodes.find(node => node.id === 'department')!.program!
  child.steps = Array.from({ length: 128 }, (_, index) => ({ ...child.steps[0], id: 'entry-' + index }))
  const compiled = compileInstitutionWorkflow(society, 'root')
  assert.equal(compiled.definition.steps.length, 129)
  const publication = compiled.definition.steps.find(step => step.target === 'publication')!
  assert.equal(publication.after.length, 128)
  assert.equal(new Set(publication.after.map(edge => edge.step)).size, 128)
  child.steps = Array.from({ length: 256 }, (_, index) => ({ ...child.steps[0], id: 'entry-' + index }))
  assert.throws(() => compileInstitutionWorkflow(society, 'root'), /at most 256 unit decisions/)
})

test('Nested decisions retain council kernels and audit proof while only terminal reports cross the parent boundary', async () => {
  const store = setup(), seen: { role: string; input: RoleInput }[] = []
  const service = new Societies(store, { reply: async () => '', models: () => router(seen) })
  try {
    await service.command({ type: 'create', society: organization() })
    await service.command({ type: 'launchProgram', id: 'nested', target: 'root', revision: 0, artifactText: source })
    await wait(async () => (await service.command({ type: 'read', id: 'nested' })).programs![0].state === 'complete')
    const result = await service.command({ type: 'read', id: 'nested' }), program = result.programs![0]
    assert.equal(program.groups!.length, 2);assert(program.groups!.every(group => group.status === 'complete'))
    assert.equal(program.steps.length, 3)
    const publication = seen.find(call => call.role === 'publication-author')!
    const received = JSON.parse(publication.input.artifactText)
    assert.equal(received.source.text, source)
    assert.equal(received.handoffs.length, 1)
    assert(received.handoffs[0].reports.some((report: { role: string }) => report.role === 'review-author'))
    assert(!publication.input.artifactText.includes('Report from lab-author'))
    assert.equal(seen.filter(call => call.role === 'council-reviewer').length, 2)
    const jobs = store.db.prepare('SELECT data FROM society_jobs').all().map(row => JSON.parse(String(row.data)))
    assert(jobs.filter(job => job.target !== 'publication').every(job => job.concurrency === 1))
    assert.equal(jobs.find(job => job.target === 'publication').concurrency, 3)
    const exported = await service.command({ type: 'exportProgramAudit', id: 'nested', programId: program.id })
    const verified = verifyInstitutionAudit(exported.auditBundle!, exported.auditHash!)
    assert.equal(verified.units.length, 3)
    assert(new AuditDocument(exported.auditBundle!).summary().units.every(unit => unit.path?.[0] === 'Company publication'))
    const forged = JSON.parse(exported.auditBundle!)
    forged.payload.workflow.composition.groups[1].parallelUnits = 8
    forged.hash = hashJson(forged.payload)
    assert.throws(() => verifyInstitutionAudit(JSON.stringify(forged)), /hierarchy differs/)
  } finally { await service.close();store.db.close() }
})

test('Invocation budget failure admits no partial jobs, programs or journals', async () => {
  const store = setup(), service = new Societies(store, { reply: async () => '', models: () => router([]) })
  try {
    const society = organization();society.nodes[0].program!.steps[0].budget!.inputTokens = 1999
    await service.command({ type: 'create', society })
    await assert.rejects(service.command({ type: 'launchProgram', id: 'nested', target: 'root', revision: 0, artifactText: source }), /invocation budget/)
    for (const table of ['society_jobs', 'society_programs', 'org_events']) assert.equal(store.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n, 0)
  } finally { await service.close();store.db.close() }
})

test('Large launch captures stop at the memory admission bound before any jobs or programs are saved', async () => {
  const store = setup(), service = new Societies(store, { reply: async () => '', models: () => router([]) })
  try {
    const huge = { inputTokens: 100000000000, outputTokens: 100000000000, inferenceCalls: 100000, toolCalls: 0, costMicros: 0 }
    const society = societySchema.parse({ version: 1, id: 'bounded', name: 'Bounded company', revision: 0, links: [], nodes: [
      { id: 'root', kind: 'company', name: 'Company', budget: huge, program: { name: 'Repeated evaluation', steps: Array.from({ length: 256 }, (_, index) => ({
        id: 'step-' + index, target: 'unit', objective: 'Evaluate.', budget: { ...budget, inferenceCalls: 8 },
      })) } },
      { id: 'unit', parentId: 'root', kind: 'team', name: 'Unit', budget: huge },
      ...Array.from({ length: 8 }, (_, index) => ({ id: 'agent-' + index, parentId: 'unit', name: 'Agent ' + index, kind: 'agent',
        agent: { providerId: 'local', role: index < 4 ? 'author' : 'reviewer', family: 'family-' + index, instruction: 'x'.repeat(4000) } })),
    ] })
    await service.command({ type: 'create', society })
    await assert.rejects(service.command({ type: 'launchProgram', id: 'bounded', target: 'root', revision: 0, artifactText: 'x'.repeat(200000) }), /captures exceed 64 MiB/)
    for (const table of ['society_jobs', 'society_programs', 'org_events']) assert.equal(store.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n, 0)
  } finally { await service.close();store.db.close() }
})

test('Parent branch limits permit child concurrency and pause/restart/continue settle all nested work', async () => {
  const store = setup(), seen: { role: string; input: RoleInput }[] = []
  let waiting = true
  const models = router(seen, async signal => {
    if (waiting) await new Promise<void>(resolve => { if (signal.aborted) resolve();else signal.addEventListener('abort', () => resolve(), { once: true }) })
  })
  let service = new Societies(store, { reply: async () => '', models: () => models })
  try {
    await service.command({ type: 'create', society: organization(true) })
    const launched = await service.command({ type: 'launchProgram', id: 'nested', target: 'root', revision: 0, artifactText: source })
    const id = launched.programs![0].id
    await wait(async () => seen.length === 2)
    assert.deepEqual(seen.map(call => call.role).sort(), ['lab-author', 'review-author'])
    await service.command({ type: 'controlProgram', id: 'nested', programId: id, action: 'pause' })
    for (const step of (await service.command({ type: 'read', id: 'nested' })).programs![0].steps) {
      const snapshot = service.ledger.load(step.runId)
      if (snapshot) { assert.equal(snapshot.state.status, 'paused');assert.deepEqual(snapshot.state.reserved, zeroUsage) }
    }
    const pausedCalls = seen.length;await service.close();waiting = false
    service = new Societies(store, { reply: async () => '', models: () => models })
    assert.equal(seen.length, pausedCalls, 'restoring the controller does not restart personal work')
    await service.command({ type: 'controlProgram', id: 'nested', programId: id, action: 'resume' })
    await wait(async () => (await service.command({ type: 'read', id: 'nested' })).programs![0].state === 'complete')
    assert.equal(JSON.parse(seen.find(call => call.role === 'publication-author')!.input.artifactText).handoffs.length, 2)
  } finally { await service.close();store.db.close() }
})

test('A parent with one branch slot does not concurrently start a second nested invocation, and cancellation covers queued children', async () => {
  const store = setup(), seen: { role: string; input: RoleInput }[] = []
  const models = router(seen, signal => new Promise<void>(resolve => { if (signal.aborted) resolve();else signal.addEventListener('abort', () => resolve(), { once: true }) }))
  const service = new Societies(store, { reply: async () => '', models: () => models })
  try {
    const society = organization(true), root = society.nodes[0].program!, child = society.nodes.find(node => node.id === 'department')!.program!
    child.steps.forEach(step => { step.budget = { ...budget } })
    for (const id of ['lab', 'review']) society.nodes.find(node => node.id === id)!.budget = { ...budget, inputTokens: 2000, outputTokens: 2000, inferenceCalls: 16 }
    root.steps = [{ ...root.steps[0], objective: 'First invocation.' }, { ...root.steps[0], id: 'second', objective: 'Second invocation.' }]
    await service.command({ type: 'create', society })
    const launched = await service.command({ type: 'launchProgram', id: 'nested', target: 'root', revision: 0, artifactText: source })
    await wait(async () => seen.length === 2)
    assert(seen.every(call => call.input.objective.includes('First invocation.')))
    assert.equal((await service.command({ type: 'read', id: 'nested' })).programs![0].steps.filter(step => step.status === 'running').length, 2)
    await service.command({ type: 'controlProgram', id: 'nested', programId: launched.programs![0].id, action: 'cancel' })
    const canceled = (await service.command({ type: 'read', id: 'nested' })).programs![0]
    assert.equal(canceled.state, 'canceled');assert(canceled.steps.every(step => step.status === 'canceled'))
    assert.equal(seen.length, 2)
    for (const step of canceled.steps) { const snapshot = service.ledger.load(step.runId);if (snapshot) assert.deepEqual(snapshot.state.reserved, zeroUsage) }
  } finally { await service.close();store.db.close() }
})
