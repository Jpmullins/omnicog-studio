import assert from 'node:assert/strict'
import { test } from 'node:test'
import { institutionControls } from '../src/shared/institution-controls.js'
import { compileSociety, societySchema, applySocietyOperations } from '../src/shared/society.js'
import { hashJson } from "@omnicog/core/kernel/canonical"
import { Store } from '../src/daemon/store.js'
import { Societies } from '../src/daemon/society.js'
const providers = [{ id: 'local', kind: 'compatible', model: 'fixture' }]
function fixture() {
  return societySchema.parse({ version: 1, id: 'city', name: 'City', revision: 3,
    nodes: [
      { id: 'root', kind: 'community', name: 'City', budget: { inputTokens: 10000, outputTokens: 10000, inferenceCalls: 2, toolCalls: 0, costMicros: 0 } },
      { id: 'lab', parentId: 'root', kind: 'team', name: 'Lab', policy: { communication: 'directed', rounds: 2, deliberation: 'anonymous' } },
      { id: 'council', parentId: 'root', kind: 'council', name: 'Council' },
      { id: 'author', parentId: 'lab', kind: 'agent', name: 'Author', agent: { role: 'author', family: 'authors', providerId: 'local', instruction: 'Draft from sources.' } },
      { id: 'reviewer', parentId: 'council', kind: 'agent', name: 'Reviewer', agent: { role: 'reviewer', family: 'reviewers', providerId: 'local', instruction: 'Check sources.' } },
    ], links: [{ id: 'authority', kind: 'governs', from: 'council', to: 'lab' }] })
}
test('Control summaries use the exact compiled spec, including external governing reviewers and inherited limits', () => {
  const society = fixture(), report = institutionControls(society, 'lab', providers)
  assert.equal(report.compiled, true)
  if (!report.compiled) return
  assert.equal(report.specHash, hashJson(compileSociety(society, 'lab', providers)))
  assert.equal(report.externalParticipants, 1)
  assert.equal(report.reviewers, 1)
  assert.deepEqual(report.governingBodies, [{ id: 'council', name: 'Council', reviewers: 1, approvals: 1, families: 1, supportingEvidence: false }])
  assert.equal(report.scheduledCalls, 3)
  assert.equal(report.budget.inferenceCalls, 2)
  assert.equal(report.warnings.length, 2)
  assert.equal(report.phases[1].recipientsWithoutClaimText, 1)
  const shared = applySocietyOperations(society, [{ type: 'putLink', link: { id: 'sharing', kind: 'communicates', from: 'author', to: 'reviewer', description: '' } }])
  const changed = institutionControls(shared, 'lab', providers)
  assert(changed.compiled)
  assert.equal(changed.phases[1].recipientsWithoutClaimText, 0)
  assert.equal(changed.warnings.length, 1)
  assert.notEqual(changed.specHash, report.specHash)
})
test('A selected person reports the enclosing decision, and evidence-only phases do not imply visible claim text', () => {
  const society = fixture();society.nodes.find(node => node.id === 'lab')!.policy!.communication = 'evidence'
  const report = institutionControls(society, 'author', providers)
  assert(report.compiled)
  assert.equal(report.targetId, 'lab')
  assert.equal(report.phases[1].visibility, 'evidence-only')
  assert.equal(report.phases[1].recipientsWithoutClaimText, 1)
})
test('Invalid review boundaries and unavailable execution routes are explained without pretending the configuration compiles', () => {
  const society = fixture();society.nodes.find(node => node.id === 'reviewer')!.agent!.family = 'authors'
  const invalid = institutionControls(society, 'lab', providers)
  assert.equal(invalid.compiled, false)
  assert.match(invalid.problem!, /families/)
  const disconnected = institutionControls(fixture(), 'lab', [])
  assert.equal(disconnected.compiled, false)
  assert.match(disconnected.problem!, /Connect the model/)
})
test('The assistant receives saved compiled controls without changing the organization or executing agents', async testContext => {
  const store = new Store(':memory:')
  store.saveProvider({ ...providers[0], kind: 'compatible', name: 'Fixture', baseUrl: 'http://127.0.0.1:1' })
  let calls = 0
  const worlds = new Societies(store, { reply: async () => { calls++;throw new Error('Unexpected inference') }, models: () => { calls++;throw new Error('Unexpected execution') } })
  try {
    const society = fixture()
    await worlds.command({ type: 'create', society })
    testContext.mock.method(store, 'snapshot', () => { throw new Error('Do not load unrelated run histories for a rules summary.') })
    const before = worlds.read(society.id)
    const context = worlds.context(society.id, 'lab')
    assert(context.controls.compiled)
    assert.equal(context.controls.externalParticipants, 1)
    assert.deepEqual(worlds.read(society.id), before)
    assert.equal(calls, 0)
  } finally { await worlds.close();store.db.close() }
})
test('Disclosure notices count distinct recipients across multiple groups and rounds', () => {
  const society = fixture()
  const reviewer = society.nodes.find(node => node.id === 'reviewer')!
  reviewer.policy = { communication: 'isolated' }
  society.nodes.push({ ...structuredClone(reviewer), id: 'other-reviewer', name: 'Other reviewer', policy: { communication: 'directed' } })
  const report = institutionControls(society, 'lab', providers)
  assert(report.compiled)
  assert.match(report.warnings[0], /^2 review/)
  assert.equal(report.reviewers, 2)
})
