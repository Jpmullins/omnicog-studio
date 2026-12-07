import { AuditDocument } from "@omnicog/core/runtime/audit-document"
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { Store } from '../src/daemon/store.js'
import { Societies } from '../src/daemon/society.js'
import { societySchema } from '../src/shared/society.js'
import { verifyInstitutionAudit } from "@omnicog/core/runtime/institution-audit"
import { contentHash, hashJson } from "@omnicog/core/kernel/canonical"
import { makeRecord } from "@omnicog/core/kernel/journal"
import { zeroUsage } from "@omnicog/core/kernel/spec"
import type { ModelRouter } from "@omnicog/core/runtime/org-runner"

const requestId = '00000000-0000-4000-8000-000000000077'
function fixture() {
  const budget = { inputTokens: 10000, outputTokens: 10000, inferenceCalls: 4, toolCalls: 1, costMicros: 0 }
  const agent = (id: string, parentId: string, role: 'author' | 'reviewer') => ({ id, parentId, name: id, kind: 'agent', agent: { role, providerId: 'local', family: role, instruction: 'Use the supplied evidence.' } })
  return societySchema.parse({ version: 1, id: 'audit-world', name: 'Audit world', revision: 0,
    nodes: [{ id: 'root', kind: 'company', name: 'Company', budget: { inputTokens: 100000, outputTokens: 100000, inferenceCalls: 20, toolCalls: 10, costMicros: 0 }, program: { name: 'Research and publish', steps: [
      { id: 'research', target: 'lab', objective: 'Check the total.', checks: [{ id: 'total', kind: 'csv-integer-total', column: 'value', expected: '42' }] },
      { id: 'publish', target: 'office', objective: 'Review the research.', after: [{ step: 'research', require: 'approved', share: 'reports' }] },
    ] } }, { id: 'lab', parentId: 'root', kind: 'team', name: 'Research', budget }, { id: 'office', parentId: 'root', kind: 'office', name: 'Publication', budget },
    agent('author', 'lab', 'author'), agent('reviewer', 'lab', 'reviewer'), agent('publisher', 'office', 'author'), agent('editor', 'office', 'reviewer')],
    links: [{ id: 'handoff', from: 'lab', to: 'office', kind: 'communicates' }] })
}
async function setup(approve = true, gate?: (signal: AbortSignal) => Promise<void>) {
  const store = new Store(':memory:');store.saveProvider({ id: 'local', kind: 'compatible', name: 'Fixture', model: 'fixture', baseUrl: 'http://127.0.0.1:1' })
  let calls = 0
  const models: ModelRouter = (role, input) => ({ requestHash: hashJson({ role, input }), limit: { ...zeroUsage, inferenceCalls: 1, inputTokens: 100, outputTokens: 100 }, execute: async signal => {
    calls++;await gate?.(signal)
    return { complete: true, usage: { ...zeroUsage, inferenceCalls: 1, inputTokens: 10, outputTokens: 10 }, text: JSON.stringify(role.kind === 'author' ? { kind: 'claim', text: 'The total is 42.', evidence: [] }
      : { kind: 'assessment', verdict: approve ? 'approve' : 'abstain', text: 'Review complete.', evidence: [] }) }
  } })
  const worlds = new Societies(store, { models: () => models, reply: async () => { throw new Error('No planning expected') } })
  await worlds.command({ type: 'create', society: fixture() })
  await worlds.command({ type: 'launchProgram', id: 'audit-world', revision: 0, target: 'root', requestId, artifactText: 'value\n20\n22' })
  return { worlds, store, calls: () => calls, close: async () => { await worlds.close();store.db.close() } }
}
async function wait(check: () => boolean | Promise<boolean>) { for (let i = 0; i < 400; i++) { if (await check()) return;await new Promise(resolve => setTimeout(resolve, 5)) };throw new Error('Workflow did not settle') }
async function finish(test: Awaited<ReturnType<typeof setup>>) { await wait(async () => (await test.worlds.command({ type: 'read', id: 'audit-world' })).programs![0].state === 'complete') }
async function audit(test: Awaited<ReturnType<typeof setup>>) { const result = await test.worlds.command({ type: 'exportProgramAudit', id: 'audit-world', programId: requestId });return { text: result.auditBundle!, hash: result.auditHash! } }
function mutate(text: string, change: (value: any) => void) { const value = JSON.parse(text);change(value.payload);value.hash = hashJson(value.payload);return JSON.stringify(value) }

test('A workflow export independently reproduces checks and authorized handoffs after graph/provider changes, without execution or mutation', async () => {
  const runtime = await setup()
  try {
    await finish(runtime)
    const before = runtime.store.db.prepare('SELECT * FROM society_jobs ORDER BY id').all(), count = runtime.calls()
    await runtime.worlds.command({ type: 'edit', id: 'audit-world', revision: 0, operations: [{ type: 'rename', name: 'New draft name' }, { type: 'removeLink', id: 'handoff' }] })
    runtime.store.deleteProvider('local')
    const exported = await audit(runtime), report = verifyInstitutionAudit(exported.text, exported.hash)
    assert.equal(report.externallyPinned, true);assert.equal(report.organization, 'Audit world')
    assert.equal(report.units.length, 2);assert(report.units.every(unit => unit.status === 'complete' && unit.stepBinding === 'journal'))
    assert.equal(verifyInstitutionAudit(exported.text).externallyPinned, false)
    assert.equal(runtime.calls(), count);assert.deepEqual(runtime.store.db.prepare('SELECT * FROM society_jobs ORDER BY id').all(), before)
    assert.throws(() => verifyInstitutionAudit(exported.text, '0'.repeat(64)), /separately pinned/)
    const directory = await mkdtemp(join(tmpdir(), 'omnicog-audit-cli-'))
    try {
      const path = join(directory, 'workflow.json');await writeFile(path, exported.text)
      const result = await promisify(execFile)(process.execPath, ['build/src/daemon/cli.js', 'org', 'verify-workflow-bundle', '--bundle', path, '--hash', exported.hash], { env: { ...process.env, OMNICOG_DATA_DIR: join(directory, 'absent-profile') } })
      assert.equal(JSON.parse(result.stdout).externallyPinned, true)
    } finally { await rm(directory, { recursive: true, force: true }) }
  } finally { await runtime.close() }
})
test('Offline verification rejects removed units, unauthorized channels, altered models, receipt tampering and changed step bindings even after rehashing the envelope', async () => {
  const runtime = await setup()
  try {
    await finish(runtime);const exported = await audit(runtime)
    const corruptions = [
      (data: any) => { data.units.pop() },
      (data: any) => { data.organization.links = [] },
      (data: any) => { data.units[0].spec.roles[0].instruction = 'Different instructions' },
      (data: any) => { data.units[0].checks[0].finding = 'contradicts' },
      (data: any) => { data.units[0].programStepId = 'publish' },
      (data: any) => { data.units[1].artifactText += '\nAltered source' },
    ]
    for (const corrupt of corruptions) assert.throws(() => verifyInstitutionAudit(mutate(exported.text, corrupt)))
    const forged = mutate(exported.text, data => {
      const unit = data.units[1], input = JSON.parse(unit.artifactText);input.handoffs[0].reports[0].outcome.text = 'Forged upstream report';unit.artifactText = JSON.stringify(input)
      let previous: string | null = null
      unit.records = unit.records.map((record: any) => { const { hash: _hash, ...payload } = record;if (payload.event.type === 'run.opened') payload.event.artifact.sha256 = contentHash(unit.artifactText);const next = makeRecord({ ...payload, previous });previous = next.hash;return next })
      unit.head = previous
    })
    assert.throws(() => verifyInstitutionAudit(forged), /altered, or unauthorized handoff/)
  } finally { await runtime.close() }
})
test('Skipped and not-started workflow units stay distinguishable from executed decisions', async () => {
  const runtime = await setup(false)
  try { await finish(runtime);const exported = await audit(runtime), report = verifyInstitutionAudit(exported.text, exported.hash);assert.equal(report.units[0].status, 'complete');assert.equal(report.units[1].status, 'not-started');assert(report.units[1].skipped);assert.equal(runtime.calls(), 2);const detail = new AuditDocument(exported.text).detail('publish', 0, '');assert.equal(detail.head, null);assert.match(detail.stepBinding, /no execution journal/);assert.equal(detail.entries.length, 0) }
  finally { await runtime.close() }
})
test('A paused workflow exports unsettled progress without resuming work, and missing launch history is never replaced by the latest graph', async () => {
  const runtime = await setup(true, signal => new Promise((resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }) }))
  try {
    await wait(() => runtime.calls() > 0)
    await runtime.worlds.command({ type: 'controlProgram', id: 'audit-world', programId: requestId, action: 'pause' })
    const calls = runtime.calls(), exported = await audit(runtime), report = verifyInstitutionAudit(exported.text)
    assert.equal(report.controllerState, 'paused');assert.equal(runtime.calls(), calls);assert(report.units.some(unit => unit.status === 'not-started'))
    runtime.store.db.prepare('DELETE FROM society_history WHERE society_id = ? AND revision = 0').run('audit-world')
    await assert.rejects(audit(runtime), /launch-time organization is missing/)
  } finally { await runtime.close() }
})
