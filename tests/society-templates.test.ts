import assert from 'node:assert/strict'
import test from 'node:test'
import { initialSociety, societyOperation, prepareSocietyOperations, applySocietyOperations, compileSociety } from '../src/shared/society.js'
import { hashJson } from "@omnicog/core/kernel/canonical"
import { Store } from '../src/daemon/store.js'
import { Societies } from '../src/daemon/society.js'

function template(count = 2) {
  return societyOperation.parse({ type: 'instantiate', parentId: 'community', prefix: 'lab', count,
    nodes: [
      { id: 'unit', name: 'Research {n}', kind: 'company', appearance: { asset: 'suburban/building-type-a', layout: 'building' } },
      { id: 'team', parentId: 'unit', name: 'Team {n}', kind: 'team', policy: { communication: 'directed', rounds: 2 } },
      { id: 'board', parentId: 'unit', name: 'Board {n}', kind: 'council' },
      { id: 'author', parentId: 'team', name: 'Author {n}', kind: 'agent', agent: { role: 'author', providerId: 'local', family: 'research', instruction: 'Research case {n}.' } },
      { id: 'reviewer', parentId: 'board', name: 'Reviewer {n}', kind: 'agent', agent: { role: 'reviewer', providerId: 'local', family: 'review', instruction: 'Check case {n}.' } },
    ], links: [
      { id: 'govern', from: 'board', to: 'team', kind: 'governs' },
      { id: 'disclose', from: 'author', to: 'reviewer', kind: 'communicates' },
    ] })
}

test('Institution templates create real governed units and directed kernel disclosure', () => {
  const op = template(); const base = initialSociety('City', 'city')
  const result = prepareSocietyOperations(base, [op]); const city = result.society
  assert.equal(city.nodes.length, 11); assert.equal(city.links.length, 4)
  assert.equal(result.nodeIds.length, 10); assert.equal(result.linkIds.length, 4)
  const spec = compileSociety(city, 'lab-2-team', [{ id: 'local', model: 'test' }])
  assert.deepEqual(spec.roles.map(role => role.id).sort(), ['lab-2-author', 'lab-2-reviewer'])
  assert.deepEqual(spec.phases[1].draftSources, { 'lab-2-reviewer': ['lab-2-author'] })
  assert.equal(city.nodes.find(n => n.id === 'lab-2-author')!.agent!.instruction, 'Research case 2.')
  assert.equal(city.nodes.find(n => n.id === 'lab-2-unit')!.position!.x, 22)
  assert.equal(city.nodes.find(n => n.id === 'lab-2-unit')!.appearance!.layout, 'building')
  const replay = prepareSocietyOperations(city, [op])
  assert.equal(replay.operations.length, 0); assert.deepEqual(replay.nodeIds, [])
  const customized = applySocietyOperations(city, [{ type: 'putNode', node: { ...city.nodes.find(n => n.id === 'lab-1-author')!, name: 'Ada' } }])
  const before = hashJson(customized)
  assert.throws(() => prepareSocietyOperations(customized, [op]), /customized/)
  assert.equal(hashJson(customized), before)
})

test('Templates preserve shared families unless a declared per-unit partition is requested', () => {
  const op = template(); assert.equal(op.type, 'instantiate'); if (op.type !== 'instantiate') return
  const shared = applySocietyOperations(initialSociety('City'), [op])
  assert.equal(shared.nodes.find(n => n.id === 'lab-2-author')!.agent!.family, 'research')
  const partitioned = applySocietyOperations(initialSociety('City'), [{ ...op, families: 'per-instance' }])
  assert.equal(partitioned.nodes.find(n => n.id === 'lab-2-author')!.agent!.family, 'lab-2-research')
})

test('One template creates 9,001 persisted definitions without per-agent model calls', async () => {
  const op = template(1000); if (op.type !== 'instantiate') return
  for (let i = 0; i < 4; i++) op.nodes.push({ ...structuredClone(op.nodes[3]), id: 'assistant-' + i, name: 'Assistant ' + i })
  const store = new Store(':memory:'); store.saveProvider({ id: 'local', kind: 'compatible', name: 'Local', model: 'test', baseUrl: 'http://localhost:1' })
  let calls = 0
  const service = new Societies(store, { models: () => { throw new Error('Building must not execute agents') }, reply: async () => { calls++; return JSON.stringify({ summary: 'Built research community', operations: [op], done: true }) } })
  try {
    await service.command({ type: 'create', society: initialSociety('City', 'city') })
    await service.command({ type: 'build', id: 'city', revision: 0, providerId: 'local', instruction: 'Build 1000 research units.' })
    let state = await service.command({ type: 'read', id: 'city' })
    for (let i = 0; i < 200 && state.building; i++) { await new Promise(r => setTimeout(r, 5)); state = await service.command({ type: 'read', id: 'city' }) }
    assert.equal(state.buildError, undefined); assert.equal(state.building, false)
    assert.equal(state.society!.nodes.length, 9001); assert.equal(state.society!.links.length, 2000)
    assert.equal(calls, 1); assert.equal(state.executions!.length, 0)
    assert.equal(state.build!.changes[0].nodeCount, 9000); assert.equal(state.build!.changes[0].nodeIds.length, 64)
    assert.equal(state.build!.changes[0].relationshipCount, 2000)
    assert.equal(service.read('city').nodes.find(n => n.id === 'lab-1000-author')!.agent!.instruction, 'Research case 1000.')
  } finally { await service.close(); store.db.close() }
})

test('Template rejection is atomic for collisions, external links, allocations and identity-bound charters', () => {
  const base = initialSociety('City'); const before = hashJson(base); const op = template()
  if (op.type !== 'instantiate') return
  const invalid = [
    { ...op, parentId: 'absent' },
    { ...op, links: [{ ...op.links[0], to: 'community' }] },
    { ...op, nodes: op.nodes.map(n => n.id === 'unit' ? { ...n, kernel: { reorganization: {} } } : n) },
    { ...op, nodes: op.nodes.map(n => n.id === 'unit' ? { ...n, budget: { ...base.nodes[0].budget!, inferenceCalls: 1001 } } : n) },
  ]
  for (const bad of invalid) assert.throws(() => prepareSocietyOperations(base, [{ type: 'rename', name: 'Do not save' }, bad]))
  assert.equal(hashJson(base), before)
  const city = applySocietyOperations(base, [op])
  const partial = applySocietyOperations(city, [{ type: 'removeLink', id: 'lab-1-govern' }])
  assert.throws(() => prepareSocietyOperations(partial, [op]), /collides/)
  assert.throws(() => prepareSocietyOperations(city, [{ ...op, prefix: 'more', count: 1000, nodes: [...op.nodes, ...op.nodes, ...op.nodes] }]), /limit/)
})

test('Template workflows remap node targets while preserving local dependency identities', () => {
  const op = template(); if (op.type !== 'instantiate') return
  op.nodes[0].program = { name: 'Study {n}', parallelUnits: 2, callsPerUnit: 4, steps: [
    { id: 'research', target: 'team', objective: 'Research case {n}', checks: [], after: [] },
    { id: 'review', target: 'board', objective: 'Review case {n}', checks: [], after: [{ step: 'research', require: 'approved', share: 'decision' }] },
  ] }
  const city = applySocietyOperations(initialSociety('City'), [op])
  const program = city.nodes.find(n => n.id === 'lab-2-unit')!.program!
  assert.equal(program.steps[0].target, 'lab-2-team'); assert.equal(program.steps[1].target, 'lab-2-board')
  assert.equal(program.steps[1].after[0].step, 'research'); assert.equal(program.steps[0].objective, 'Research case 2')
  op.nodes[0].program.steps[0].target = 'community'
  assert.throws(() => prepareSocietyOperations(initialSociety('City'), [op]), /workflow targets/)
})

test('Expanded template agents must pass model eligibility before any batch is persisted', async () => {
  for (const provider of [undefined, { id: 'local', kind: 'openai-plan' as const, name: 'Subscription', model: 'test', baseUrl: 'https://chatgpt.com' }, { id: 'local', kind: 'compatible' as const, name: 'Disconnected', model: 'test', baseUrl: 'http://localhost:1', available: false }]) {
    const store = new Store(':memory:'); if (provider) store.saveProvider(provider)
    let calls = 0
    const service = new Societies(store, { models: () => { throw new Error('No execution') }, reply: async () => { calls++; return JSON.stringify({ summary: 'Build teams', operations: [{ type: 'rename', name: 'Must remain unsaved' }, template()], done: true }) } })
    try {
      const original = initialSociety('City', 'city')
      await service.command({ type: 'create', society: original })
      await service.command({ type: 'build', id: 'city', revision: 0, providerId: 'planner', instruction: 'Build research teams.' })
      let state = await service.command({ type: 'read', id: 'city' })
      for (let i = 0; i < 100 && state.building; i++) { await new Promise(r => setTimeout(r, 5)); state = await service.command({ type: 'read', id: 'city' }) }
      assert.equal(calls, 3); assert.match(state.buildError!, /Connect a model|subscriptions|Reconnect/)
      assert.equal(hashJson(service.read('city')), hashJson(original))
      assert.equal(state.history!.length, 1); assert.equal(state.executions!.length, 0)
    } finally { await service.close(); store.db.close() }
  }
})

test('Conditional world reads omit unchanged definitions but continue returning live construction and execution state', async () => {
  const store = new Store(':memory:')
  const service = new Societies(store, { models: () => { throw new Error('unused') }, reply: async () => '' })
  try {
    await service.command({ type: 'create', society: initialSociety('City', 'city') })
    const initial = await service.command({ type: 'read', id: 'city' })
    assert.equal(initial.society!.revision, 0); assert.equal(initial.unchanged, undefined)
    const same = await service.command({ type: 'read', id: 'city', sinceRevision: 0 })
    assert.equal(same.society, undefined); assert.deepEqual(same.unchanged, { id: 'city', revision: 0 })
    assert.deepEqual(same.executions, []); assert.equal(same.building, false); assert.equal(same.history!.length, 1)
    await service.command({ type: 'edit', id: 'city', revision: 0, operations: [template()] })
    const changed = await service.command({ type: 'read', id: 'city', sinceRevision: 0 })
    assert.equal(changed.society!.nodes.length, 11); assert.equal(changed.society!.revision, 1); assert.equal(changed.unchanged, undefined)
    const next = await service.command({ type: 'read', id: 'city', sinceRevision: 1 })
    assert.equal(next.society, undefined); assert.equal(next.history!.length, 2)
  } finally { await service.close(); store.db.close() }
})
