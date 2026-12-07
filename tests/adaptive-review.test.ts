import assert from 'node:assert/strict'
import test from 'node:test'
import { hashJson } from "@omnicog/core/kernel/canonical"
import { zeroUsage } from "@omnicog/core/kernel/spec"
import { inspectAdaptiveCharter } from "@omnicog/core/runtime/adaptive-review"
import { AdaptiveReviews } from "@omnicog/core/runtime/adaptive-reviews"
import { compileOrganization, compileRunSpecification } from "@omnicog/core/runtime/org-compiler"
import { Societies } from '../src/daemon/society.js'
import { Store } from '../src/daemon/store.js'
import { societyBuildReply } from '../src/shared/society.js'
import type { ModelRouter } from "@omnicog/core/runtime/org-runner"
import { adaptiveFixture } from './helpers/adaptive-fixture.js'

const fixtureInput = () => { const fixture = adaptiveFixture();return { ...fixture, request: { initial: fixture.initial, input: fixture.input, nodeId: 'lab', name: 'Lab', revision: 0 } } }
function setup(models: () => ModelRouter = () => { throw new Error('Inspection cannot execute agents') }, reply: () => Promise<string> = async () => { throw new Error('Inspection cannot call an assistant') }) {
  const fixture = adaptiveFixture(), store = new Store(':memory:')
  store.saveProvider({ id: 'local', name: 'Fixture', kind: 'compatible', model: 'fixture-model', baseUrl: 'http://127.0.0.1:1/v1' })
  return { ...fixture, store, service: new Societies(store, { models, reply }) }
}
test('Adaptive review uses the real compilation and names frozen work, future disclosure and supplied claims', () => {
  const { request } = fixtureInput(), result = inspectAdaptiveCharter(request)
  assert.equal(result.review.state, 'valid');assert.equal(result.review.maximumChanges, 1)
  assert.equal(result.review.initialSpecHash, hashJson(request.initial))
  const rule = result.review.rules[0]
  assert.equal(rule.frozenPhases, 2);assert.equal(rule.future[0].id, 'extra-review-0')
  assert.deepEqual(rule.frozenWork.map(item => item.kind), ['draft', 'review'])
  assert.equal(rule.after, 'overall phase 2 · Review phase 1')
  assert.match(rule.trigger, /1 approve and 1 reject/)
  assert.equal(rule.criteria.alpha, .025)
  assert(rule.calibration.falseApprovalUpper <= rule.criteria.falseApproval)
  assert.deepEqual(rule.calibration.clean, { count: 10000, errors: 0 })
  assert.match(result.review.limits, /does not authenticate an experiment/)
  const wrong = structuredClone(request);wrong.input.rules[0].compilation.planHash = '0'.repeat(64)
  assert.equal(inspectAdaptiveCharter(wrong).review.state, 'invalid')
})

test('Worker checks are bounded, close rejects pending work and completed results match pure verification', async () => {
  const { request } = fixtureInput(), checker = new AdaptiveReviews()
  try { assert.deepEqual(await checker.inspect(request), inspectAdaptiveCharter(request)) } finally { checker.close() }
  const closing = new AdaptiveReviews(), first = closing.inspect(request), second = closing.inspect(request)
  const settled = Promise.allSettled([first, second])
  assert.throws(() => closing.inspect(request), /Two adaptive plan checks/)
  closing.close()
  assert((await settled).every(result => result.status === 'rejected'))
  assert.throws(() => closing.inspect(request), /closed/)
})

test('Unqualified calibration exposes actual compiler reasons rather than promising zero risk', () => {
  const { request } = fixtureInput();request.input.rules[0].compilation.plan.maxFalseApproval = 0
  request.input.rules[0].compilation.planHash = hashJson(request.input.rules[0].compilation.plan)
  const { review } = inspectAdaptiveCharter(request)
  assert.equal(review.state, 'invalid');assert.equal(review.rejectionCount, 1)
  assert.deepEqual(review.rejections![0].reasons, ['false-approval'])
  assert(review.rejections![0].falseApprovalUpper! > 0)
})

test('Diagnostic consumers cannot mutate the compiler selection or its receipt', () => {
  const { input } = adaptiveFixture(), plan = input.rules[0].compilation.plan
  const result = compileRunSpecification(plan, hashJson(plan), 1, report => {
    if (report.selection) { report.selection.spec.budget.inferenceCalls = 0;report.selection.specHash = '0'.repeat(64) }
    report.result = 'no-qualified-candidate'
  })
  assert.equal(result.spec.budget.inferenceCalls, 8)
  assert.equal(result.compilation.specHash, hashJson(result.spec))
  assert.equal(result.compilation.reportHash, hashJson(compileOrganization(plan, 1)))
})

test('Inspected import is read-only until exact reviewed input is applied, preserves safety settings and can be disabled', async () => {
  const { store, service, society, input } = setup()
  try {
    await service.command({ type: 'create', society })
    const before = String(store.db.prepare('SELECT data FROM societies WHERE id = ?').get(society.id)!.data)
    const inspected = await service.command({ type: 'inspectAdaptive', id: society.id, target: 'lab', input })
    assert.equal(inspected.adaptive!.state, 'valid')
    assert.equal(String(store.db.prepare('SELECT data FROM societies WHERE id = ?').get(society.id)!.data), before)
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM society_jobs').get()!.n, 0)
    await assert.rejects(service.command({ type: 'configureAdaptive', id: society.id, target: 'lab', revision: 0, input, expectedHash: '0'.repeat(64) }), /differs from the inspected/)
    const applied = await service.command({ type: 'configureAdaptive', id: society.id, target: 'lab', revision: 0, input, expectedHash: inspected.adaptive!.inputHash })
    assert.equal(applied.society!.revision, 1)
    const node = applied.society!.nodes.find(node => node.id === 'lab')!
    assert.equal(node.kernel!.safetyGate, true);assert.deepEqual(node.kernel!.reorganization, input)
    assert.deepEqual(applied.society!.nodes.filter(node => node.id !== 'lab'), society.nodes.filter(node => node.id !== 'lab'))
    const unchanged = await service.command({ type: 'configureAdaptive', id: society.id, target: 'lab', revision: 1, input, expectedHash: inspected.adaptive!.inputHash })
    assert.equal(unchanged.society!.revision, 1)
    const analysis = await service.analyze(society.id, 'lab')
    assert.equal(JSON.parse(analysis.details).adaptive.state, 'valid')
    assert.match(analysis.summary, /Supplied calibration counts are not authenticated/)
    const disabled = await service.command({ type: 'disableAdaptive', id: society.id, target: 'lab', revision: 1, expectedHash: hashJson(input) })
    assert.equal(disabled.society!.nodes.find(node => node.id === 'lab')!.kernel!.safetyGate, true)
    assert.equal(disabled.society!.nodes.find(node => node.id === 'lab')!.kernel!.reorganization, undefined)
  } finally { await service.close();store.db.close() }
})

test('Import rechecks revisions and model bindings after worker inspection before saving', async () => {
  for (const change of ['revision', 'model']) {
    const { store, service, society, input } = setup()
    try {
      await service.command({ type: 'create', society })
      const pending = service.command({ type: 'configureAdaptive', id: society.id, target: 'lab', revision: 0, input, expectedHash: hashJson(input) })
      if (change === 'revision') await service.command({ type: 'edit', id: society.id, revision: 0, operations: [{ type: 'rename', name: 'Renamed during inspection' }] })
      else store.saveProvider({ id: 'local', name: 'Fixture', kind: 'compatible', model: 'changed-model', baseUrl: 'http://127.0.0.1:1/v1' })
      await assert.rejects(pending, change === 'revision' ? /organization changed during inspection/ : /model bindings changed during inspection/)
      assert.equal((await service.command({ type: 'read', id: society.id })).society!.nodes.find(node => node.id === 'lab')!.kernel!.reorganization, undefined)
    } finally { await service.close();store.db.close() }
  }
})

test('Builder cannot supply calibration artifacts and preserves an existing opaque plan during a node edit', async () => {
  const fixture = adaptiveFixture(), original = fixture.society.nodes.find(node => node.id === 'lab')!
  assert.equal(societyBuildReply.safeParse({ summary: 'Invented calibration', done: true, operations: [{ type: 'putNode', node: { ...original, kernel: { reorganization: fixture.input } } }] }).success, false)
  const store = new Store(':memory:');store.saveProvider({ id: 'local', name: 'Fixture', kind: 'compatible', model: 'fixture-model', baseUrl: 'http://127.0.0.1:1/v1' })
  let prompt = '', clear = false
  const service = new Societies(store, { models: () => { throw new Error('No execution') }, reply: async (_id, value) => {
    prompt = value;return JSON.stringify({ summary: 'Renamed the lab.', done: true, operations: [...(clear ? [{ type: 'clearAdaptive', target: 'lab' }] : []), { type: 'putNode', node: { ...original, name: 'Renamed lab', kernel: undefined } }] })
  } })
  try {
    await service.command({ type: 'create', society: fixture.society })
    await service.command({ type: 'configureAdaptive', id: fixture.society.id, target: 'lab', revision: 0, input: fixture.input, expectedHash: hashJson(fixture.input) })
    await service.command({ type: 'build', id: fixture.society.id, revision: 1, providerId: 'local', focusId: 'lab', instruction: 'Rename the lab without changing other settings.' })
    let result
    for (let i = 0; i < 100; i++) { result = await service.command({ type: 'read', id: fixture.society.id });if (!result.building) break;await new Promise(resolve => setTimeout(resolve, 5)) }
    assert.equal(result!.build!.state, 'complete', result!.build!.error)
    const node = result!.society!.nodes.find(node => node.id === 'lab')!
    assert.equal(node.name, 'Renamed lab');assert.deepEqual(node.kernel, { safetyGate: true, reorganization: fixture.input })
    assert(!prompt.includes('synthetic-adaptive-calibration'), 'opaque candidate/calibration payloads do not inflate model context')
    const context = service.context(fixture.society.id, 'lab')
    assert.equal(context.adaptivePlan.configured, true);assert(context.selected.kernel && !('reorganization' in context.selected.kernel))
    clear = true
    await service.command({ type: 'build', id: fixture.society.id, revision: 2, providerId: 'local', focusId: 'lab', instruction: 'Turn off adaptive changes and preserve the lab name.' })
    for (let i = 0; i < 100; i++) { result = await service.command({ type: 'read', id: fixture.society.id });if (!result.building) break;await new Promise(resolve => setTimeout(resolve, 5)) }
    assert.equal(result!.build!.state, 'complete', result!.build!.error)
    assert.deepEqual(result!.society!.nodes.find(node => node.id === 'lab')!.kernel, { safetyGate: true })

  } finally { await service.close();store.db.close() }
})

test('Imported adaptive rules actually change the future phase on disagreement and preserve real journals', async () => {
  const called: string[] = []
  const models: ModelRouter = (role, input) => ({ requestHash: hashJson({ role, input }), limit: { ...zeroUsage, inputTokens: 100, outputTokens: 100, inferenceCalls: 1 },
    async execute() {
      called.push(input.phase)
      return { complete: true, usage: { ...zeroUsage, inputTokens: 10, outputTokens: 10, inferenceCalls: 1 }, text: JSON.stringify(role.kind === 'author'
        ? { kind: 'claim', text: 'Draft.', evidence: [] }
        : { kind: 'assessment', verdict: role.id === 'review-b' && input.phase.startsWith('review-1') ? 'reject' : 'approve', text: 'Synthetic fixture assessment.', evidence: [] }) }
    } })
  const { store, service, society, input } = setup(() => models)
  try {
    await service.command({ type: 'create', society })
    await service.command({ type: 'configureAdaptive', id: society.id, target: 'lab', revision: 0, input, expectedHash: hashJson(input) })
    const launched = await service.command({ type: 'launch', id: society.id, target: 'lab', revision: 1, objective: 'Evaluate the source.', artifactText: 'Synthetic source', checks: [], concurrency: 1 })
    let result
    for (let i = 0; i < 200; i++) { result = await service.command({ type: 'read', id: society.id });if (result.executions![0].status === 'complete') break;await new Promise(resolve => setTimeout(resolve, 5)) }
    assert.equal(result!.executions![0].status, 'complete')
    assert.equal(result!.executions![0].reorganizations!.length, 1)
    assert.equal(called.filter(phase => phase === 'extra-review-0').length, 2)
    assert.equal(service.ledger.load(launched.executions![0].id)!.state.reorganizationHistory[0].rule, 'split-review')
  } finally { await service.close();store.db.close() }
})
