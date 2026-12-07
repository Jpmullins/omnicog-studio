import assert from 'node:assert/strict'
import { test } from 'node:test'
import { societySchema, societyOperation, compileSociety, applySocietyOperations, prepareSocietyOperations } from '../src/shared/society.js'
import { hashJson } from "@omnicog/core/kernel/canonical"
import { zeroUsage } from "@omnicog/core/kernel/spec"
import { Store } from '../src/daemon/store.js'
import { Societies } from '../src/daemon/society.js'
import type { ModelRouter } from "@omnicog/core/runtime/org-runner"
const providers = [{ id: 'local', kind: 'compatible', model: 'fixture' }]
function fixture(reach?: 'place' | 'subtree') {
  return societySchema.parse({ version: 1, id: 'reach-world', name: 'Governance reach', revision: 0,
    nodes: [
      { id: 'root', kind: 'community', name: 'Community', budget: { inputTokens: 100000, outputTokens: 100000, inferenceCalls: 100, toolCalls: 0, costMicros: 0 } },
      { id: 'company', parentId: 'root', kind: 'company', name: 'Company' },
      { id: 'team', parentId: 'company', kind: 'team', name: 'Team' },
      { id: 'author', parentId: 'team', kind: 'agent', name: 'Author', agent: { role: 'author', family: 'authors', providerId: 'local', instruction: 'Draft from the pinned source.' } },
      { id: 'local-reviewer', parentId: 'team', kind: 'agent', name: 'Local reviewer', agent: { role: 'reviewer', family: 'review', providerId: 'local', instruction: 'Review evidence.' } },
      { id: 'board', parentId: 'root', kind: 'council', name: 'Company board' },
      { id: 'board-reviewer', parentId: 'board', kind: 'agent', name: 'Board reviewer', agent: { role: 'reviewer', family: 'board', providerId: 'local', instruction: 'Review independently.' } },
      { id: 'unrelated', parentId: 'root', kind: 'agent', name: 'Unrelated person', agent: { role: 'author', family: 'unrelated', providerId: 'local', instruction: 'Unrelated work.' } },
    ], links: [{ id: 'company-authority', kind: 'governs', from: 'board', to: 'company', reach }] })
}
test('Existing authority retains its exact compiled meaning; subtree authority follows nested independent decisions', () => {
  const legacy = compileSociety(fixture(), 'team', providers)
  assert.equal(hashJson(legacy), hashJson(compileSociety(fixture('place'), 'team', providers)))
  assert.deepEqual(legacy.roles.map(role => role.id), ['author', 'local-reviewer'])
  assert.equal(legacy.adjudication.bodies, undefined)
  const nested = compileSociety(fixture('subtree'), 'team', providers)
  assert.deepEqual(nested.roles.map(role => role.id), ['author', 'local-reviewer', 'board-reviewer'])
  assert.deepEqual(nested.adjudication.bodies?.[0].members, ['board-reviewer'])
  assert(!nested.roles.some(role => role.id === 'unrelated'))
  assert.equal(hashJson(compileSociety(fixture(), 'company', providers)), hashJson(compileSociety(fixture('subtree'), 'company', providers)))
})
test('Inherited authority closes over external council ancestors without duplicating cyclic governing bodies', () => {
  let society = fixture('subtree')
  society = applySocietyOperations(society, [
    { type: 'putNode', node: { ...society.nodes.find(node => node.id === 'board')!, parentId: 'oversight-office' } },
    { type: 'putNode', node: { id: 'oversight-office', parentId: 'root', kind: 'department', name: 'Oversight office', purpose: '' } },
    { type: 'putNode', node: { id: 'oversight', parentId: 'root', kind: 'council', name: 'Oversight council', purpose: '' } },
    { type: 'putNode', node: { ...society.nodes.find(node => node.id === 'board-reviewer')!, id: 'oversight-reviewer', parentId: 'oversight', name: 'Oversight reviewer' } },
    { type: 'putLink', link: { id: 'oversight-authority', kind: 'governs', from: 'oversight', to: 'oversight-office', reach: 'subtree', description: '' } },
    { type: 'putLink', link: { id: 'cycle', kind: 'governs', from: 'board', to: 'oversight', description: '' } },
  ])
  const spec = compileSociety(society, 'team', providers)
  assert.deepEqual(spec.adjudication.bodies?.map(body => body.id), ['board', 'oversight'])
  assert.equal(spec.roles.filter(role => role.id === 'board-reviewer').length, 1)
  assert.equal(spec.roles.filter(role => role.id === 'oversight-reviewer').length, 1)
})
test('Authority reach is a real validated governing setting, not a communication permission', () => {
  const society = fixture('subtree')
  society.nodes.find(node => node.id === 'team')!.policy = { communication: 'directed' }
  const spec = compileSociety(society, 'team', providers)
  assert.deepEqual(spec.phases[1].draftSources, { 'local-reviewer': [], 'board-reviewer': [] })
  assert.equal(societyOperation.safeParse({ type: 'putLink', link: { id: 'bad', kind: 'communicates', from: 'author', to: 'local-reviewer', reach: 'subtree' } }).success, false)
})
test('The real kernel requires inherited council votes and human review during a nested team decision', async () => {
  const store = new Store(':memory:')
  store.saveProvider({ ...providers[0], kind: 'compatible', name: 'Fixture', baseUrl: 'http://127.0.0.1:1' })
  const called: string[] = []
  const models: ModelRouter = (role, input) => ({ requestHash: hashJson({ role: role.id, input }), limit: { ...zeroUsage, inferenceCalls: 1, inputTokens: 1000, outputTokens: 1000 }, execute: async () => {
    called.push(role.id)
    return { complete: true, usage: { ...zeroUsage, inferenceCalls: 1, inputTokens: 100, outputTokens: 20 }, text: JSON.stringify(role.kind === 'author' ? { kind: 'claim', text: 'The source supports the claim.', evidence: [] }
      : { kind: 'assessment', verdict: role.id === 'board-reviewer' ? 'reject' : 'approve', text: 'Independent review.', evidence: [] }) }
  } })
  const worlds = new Societies(store, { models: () => models, reply: async () => { throw new Error('No planning call expected') } })
  try {
    const society = fixture('subtree');society.nodes.find(node => node.id === 'board')!.policy = { humanReview: 'nonapproval' }
    await worlds.command({ type: 'create', society })
    const launched = await worlds.command({ type: 'launch', id: society.id, revision: 0, target: 'team', objective: 'Check the claim.', artifactText: 'Pinned source.', concurrency: 3, checks: [] })
    const id = launched.executions![0].id
    let execution
    for (let attempt = 0; attempt < 200; attempt++) {
      execution = (await worlds.command({ type: 'read', id: society.id })).executions!.find(run => run.id === id)!
      if (execution.error) throw new Error(execution.error)
      if (execution.status === 'awaiting-adjudication') break
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    assert.equal(execution!.status, 'awaiting-adjudication')
    const state = worlds.ledger.load(id)!.state
    assert.equal(state.docket!.proposed.verdict, 'inconclusive')
    assert.equal(state.docket!.proposed.approvals, 1)
    assert.deepEqual(called.sort(), ['author', 'board-reviewer', 'local-reviewer'])
    assert.deepEqual(state.spec.adjudication.bodies![0].members, ['board-reviewer'])
    const head = worlds.ledger.load(id)!.head.hash
    await worlds.command({ type: 'edit', id: society.id, revision: 0, operations: [{ type: 'putLink', link: { ...society.links[0], reach: 'place' } }] })
    assert.equal(worlds.ledger.load(id)!.head.hash, head)
    assert.deepEqual(worlds.ledger.load(id)!.state.spec.adjudication.bodies![0].members, ['board-reviewer'])
    assert.equal(compileSociety(worlds.read(society.id), 'team', providers).adjudication.bodies, undefined)
  } finally { await worlds.close();store.db.close() }
})

test('The live assistant builder saves requested subtree authority without executing agents', async () => {
  const store = new Store(':memory:')
  store.saveProvider({ ...providers[0], kind: 'compatible', name: 'Fixture', baseUrl: 'http://127.0.0.1:1' })
  let calls = 0
  const worlds = new Societies(store, { models: () => { throw new Error('No execution authorized') }, reply: async (_id, prompt) => {
    calls++;assert(prompt.includes('reach:"subtree"'))
    return JSON.stringify({ summary: 'The company board also governs nested team decisions.', done: true, operations: [{ type: 'setAuthorityReach', linkId: 'company-authority', reach: 'subtree' }] })
  } })
  try {
    const society = fixture()
    await worlds.command({ type: 'create', society })
    await worlds.command({ type: 'build', id: society.id, revision: 0, focusId: 'company', providerId: 'local', instruction: 'Require the board to approve decisions in every company team.' })
    let result
    for (let attempt = 0; attempt < 200; attempt++) { result = await worlds.command({ type: 'read', id: society.id });if (!result.building) break;await new Promise(resolve => setTimeout(resolve, 5)) }
    assert.equal(result!.build!.state, 'complete')
    assert.equal(result!.society!.links[0].reach, 'subtree')
    assert.equal(compileSociety(result!.society!, 'team', providers).adjudication.bodies![0].id, 'board')
    assert.equal(result!.executions!.length, 0)
    assert.equal(calls, 1)
  } finally { await worlds.close();store.db.close() }
})
test('Repeated institutional templates preserve authority reach without leaking a sibling company board', () => {
  const society = fixture('subtree')
  const rootOnly = societySchema.parse({ ...society, nodes: [society.nodes[0]], links: [] })
  const nodes = society.nodes.filter(node => !['root', 'unrelated'].includes(node.id)).map(node => ({ ...node, parentId: node.id === 'company' ? undefined : node.id === 'board' ? 'company' : node.parentId }))
  const operation = societyOperation.parse({ type: 'instantiate', parentId: 'root', prefix: 'batch', count: 2, nodes, links: society.links })
  const repeated = applySocietyOperations(rootOnly, [operation])
  const spec = compileSociety(repeated, 'batch-2-team', providers)
  assert.deepEqual(spec.adjudication.bodies!.map(body => body.id), ['batch-2-board'])
  assert(spec.roles.some(role => role.id === 'batch-2-board-reviewer'))
  assert(!spec.roles.some(role => role.id.startsWith('batch-1-')))
})
test('Inherited council allocations constrain a nested launch before any agent executes', async () => {
  const store = new Store(':memory:')
  store.saveProvider({ ...providers[0], kind: 'compatible', name: 'Fixture', baseUrl: 'http://127.0.0.1:1' })
  let executions = 0
  const worlds = new Societies(store, { models: () => () => { executions++;throw new Error('No execution expected') }, reply: async () => { throw new Error('No planning expected') } })
  try {
    const society = fixture('subtree');society.nodes.find(node => node.id === 'board')!.budget = { ...society.nodes[0].budget!, inferenceCalls: 2 }
    await worlds.command({ type: 'create', society })
    await assert.rejects(worlds.command({ type: 'launch', id: society.id, revision: 0, target: 'team', objective: 'Check a claim.', artifactText: 'Source.', checks: [], concurrency: 3 }), /Insufficient remaining allocation/)
    assert.equal((await worlds.command({ type: 'read', id: society.id })).executions!.length, 0)
    assert.equal(executions, 0)
  } finally { await worlds.close();store.db.close() }
})

test('A reach-only edit preserves all other link fields, treats an unchanged choice as a no-op, and rejects non-authority targets', () => {
  const society = fixture()
  const plan = prepareSocietyOperations(society, [{ type: 'setAuthorityReach', linkId: 'company-authority', reach: 'subtree' }])
  assert.deepEqual(plan.society.links, [{ ...society.links[0], reach: 'subtree' }])
  assert.deepEqual(plan.society.nodes, society.nodes)
  assert.equal(plan.operations.length, 1)
  assert.equal(prepareSocietyOperations(plan.society, [{ type: 'setAuthorityReach', linkId: 'company-authority', reach: 'subtree' }]).operations.length, 0)
  assert.equal(prepareSocietyOperations(society, [{ type: 'setAuthorityReach', linkId: 'company-authority', reach: 'place' }]).operations.length, 0)
  assert.throws(() => prepareSocietyOperations(society, [{ type: 'setAuthorityReach', linkId: 'missing', reach: 'subtree' }]), /existing governing/)
  const withChannel = applySocietyOperations(society, [{ type: 'putLink', link: { id: 'channel', kind: 'communicates', from: 'author', to: 'local-reviewer', description: '' } }])
  assert.throws(() => prepareSocietyOperations(withChannel, [{ type: 'setAuthorityReach', linkId: 'channel', reach: 'subtree' }]), /existing governing/)
})
