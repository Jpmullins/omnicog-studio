import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { Societies } from '../src/daemon/society.js'
import { Store } from '../src/daemon/store.js'
import { WorldEvolution } from '../src/daemon/world-evolution.js'
import { Worlds } from '../src/daemon/world.js'
import { PersonalAssistant } from '../src/daemon/assistant.js'
import { hashJson } from "@omnicog/core/kernel/canonical"
import { initialSociety } from '../src/shared/society.js'
import type { SocietyOperation } from '../src/shared/society.js'
import { availableWorldCapacity, worldAllocation } from "../src/shared/world-evolution.js"
import type { WorldEvolutionCommand } from "../src/shared/world-evolution.js"

function fixture(path = ':memory:', model: ConstructorParameters<typeof WorldEvolution>[3] = async () => { throw Error('No model was authorized') }) {
  const clock = { at: 100_000 }
  const store = new Store(path)
  store.saveProvider({ id: 'local', name: 'Test model', model: 'test', kind: 'compatible', baseUrl: 'http://127.0.0.1:1' })
  const societies = new Societies(store, { models: () => { throw Error('Unexpected institutional launch') }, reply: async () => { throw Error('Unexpected construction') } })
  const worlds = new Worlds(store, societies)
  const evolution = new WorldEvolution(store, worlds, societies, model, () => clock.at)
  return { clock, store, societies, worlds, evolution,
    command: (input: WorldEvolutionCommand) => evolution.command(input),
    async tick(ms: number) { clock.at += ms; evolution.pump(); await setImmediate() },
    async close() { await evolution.close(); await societies.close(); store.db.close() },
  }
}

test('Autonomous actors form an alliance in the world graph and account for the same scarce pool', async () => {
  const f = fixture()
  try {
    const create = { type: 'create' as const, requestId: randomUUID(), name: 'District' }
    const [first, second] = await Promise.all([f.command(create), f.command(create)])
    const worldId = first.state!.worldId
    assert.equal(worldId, second.state!.worldId)
    assert.equal(f.worlds.projects(worldId).length, 2)
    assert.equal(availableWorldCapacity(first.state!), 8)
    await f.tick(12_000)
    const shortage = await f.command({ type: 'read', worldId })
    assert.equal(shortage.state!.lawsRevision, 0)
    assert.deepEqual(shortage.allocation, { demand: [3, 3], granted: [2, 2], unmet: 2 })
    await f.tick(1500)
    assert.equal((await f.command({ type: 'read', worldId })).state!.offer?.kind, 'alliance')
    await f.tick(1500)
    const result = await f.command({ type: 'read', worldId })
    assert.equal(result.state!.agreements[0]?.acceptedBy, 'Mira')
    assert.deepEqual(result.allocation, { demand: [2, 2], granted: [2, 2], unmet: 0 })
    assert.equal(f.societies.read(worldId).links[0].kind, 'collaborates')
    await assert.rejects(f.societies.command({ type: 'edit', id: worldId, revision: 4, operations: [{ type: 'removeLink', id: result.state!.agreements[0].linkId! }] }), /active sharing alliance/)
    assert.deepEqual(result.events.filter(event => event.actor).map(event => [event.kind, event.actor]), [['decision', 'Mira'], ['proposal', 'Ari']])
    let previous: string | null = null
    for (const row of f.store.db.prepare('SELECT data FROM world_events WHERE world_id = ? ORDER BY sequence').all(worldId)) {
      const { hash, ...entry } = JSON.parse(String(row.data))
      assert.equal(entry.previous, previous)
      assert.equal(hashJson(entry), hash)
      previous = hash
    }
    assert.equal(previous, f.worlds.read(worldId).head)
    await f.tick(180_000)
    assert.equal(f.societies.read(worldId).links.length, 0)
    assert.equal((await f.command({ type: 'read', worldId })).allocation!.unmet, 2)
  } finally { await f.close() }
})

test('A model-led appointment requires a separate decision and changes the specialist’s real parent', async () => {
  const calls: string[] = []
  const f = fixture(':memory:', async (_provider, prompt) => {
    calls.push(prompt)
    return prompt.includes('Independently accept or decline') ? '{"accept":true,"reason":"Both teams get capacity."}'
      : '{"action":"appointment","reason":"An independent specialist can reduce demand."}'
  })
  try {
    const { state } = await f.command({ type: 'create', requestId: randomUUID(), name: 'Recruitment', providerId: 'local' })
    const worldId = state!.worldId
    await f.command({ type: 'laws', worldId, revision: 0, laws: { ...state!.laws, alliances: false, agreementSeconds: 10 } })
    await f.tick(12_000); await f.tick(1500)
    assert.equal(f.societies.read(worldId).nodes.find(node => node.id === 'evolution-remy')?.parentId, 'community')
    await f.tick(1500)
    const result = await f.command({ type: 'read', worldId })
    assert.equal(result.state?.agreements[0]?.acceptedBy, 'Remy')
    assert.equal(result.state?.modelCalls, 2)
    assert.equal(f.societies.read(worldId).nodes.find(node => node.id === 'evolution-remy')?.parentId, result.participants![0].id)
    assert.deepEqual(result.allocation, { demand: [1, 3], granted: [1, 3], unmet: 0 })
    assert.match(calls[0], /You are Ari/); assert.match(calls[1], /You are Remy/)
    await f.tick(10_000)
    assert.equal(f.societies.read(worldId).nodes.find(node => node.id === 'evolution-remy')?.parentId, 'community')
  } finally { await f.close() }
})

test('A changed law cancels an in-flight decision and rejects stale edits', async () => {
  let finish!: (value: string) => void
  const f = fixture(':memory:', () => new Promise(resolve => { finish = resolve }))
  try {
    const { state } = await f.command({ type: 'create', requestId: randomUUID(), name: 'Revision fence', providerId: 'local' })
    const worldId = state!.worldId
    await f.tick(12_000); await f.tick(1500)
    assert.ok(finish)
    const rules = { ...state!.laws, capacity: 10, alliances: false, appointments: false }
    await f.command({ type: 'laws', worldId, revision: 0, laws: rules })
    finish('{"action":"alliance","reason":"The previous rules allowed it."}')
    await f.tick(0)
    const result = await f.command({ type: 'read', worldId })
    assert.equal(result.state?.offer, undefined)
    assert.equal(result.state?.agreements.length, 0)
    assert.equal(result.state?.lawsRevision, 1)
    assert.equal(availableWorldCapacity(result.state!), 6)
    await assert.rejects(f.command({ type: 'laws', worldId, revision: 0, laws: rules }), /ground rules changed/)
  } finally { await f.close() }
})

test('A persisted monitor resumes on restart and opens one task per threshold crossing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'omnicog-evolution-'))
  const path = join(dir, 'world.sqlite')
  let f = fixture(path)
  try {
    const initial = await f.command({ type: 'create', requestId: randomUUID(), name: 'Signals' })
    const worldId = initial.state!.worldId
    await f.command({ type: 'watch', worldId, revision: initial.state!.revision, watch: { name: 'Queue spare', atOrBelow: 2 } })
    const signal = { type: 'signal' as const, worldId, requestId: randomUUID(), name: 'Queue spare', value: 1 }
    await f.command(signal)
    await f.command(signal)
    await assert.rejects(f.command({ ...signal, value: 3 }), /different action/)
    await f.command({ type: 'control', worldId, action: 'pause' })
    await f.tick(7000)
    assert.equal((await f.command({ type: 'read', worldId })).state!.checks, 0)
    await f.close()
    f = fixture(path)
    f.clock.at = 107_000
    assert.equal((await f.command({ type: 'read', worldId })).state?.paused, true)
    await f.command({ type: 'control', worldId, action: 'resume' })
    await f.tick(0)
    const first = (await f.command({ type: 'read', worldId })).state!.task!
    assert.match(first.detail, /Queue spare was 1/)
    await f.command({ type: 'resolveTask', worldId, taskId: first.id })
    await f.tick(15_000)
    assert.equal((await f.command({ type: 'read', worldId })).state?.task?.id, first.id)
    await f.command({ ...signal, requestId: randomUUID(), value: 5 }); await f.tick(15_000)
    await f.command({ ...signal, requestId: randomUUID(), value: 1 }); await f.tick(15_000)
    assert.notEqual((await f.command({ type: 'read', worldId })).state?.task?.id, first.id)
  } finally { await f.close(); await rm(dir, { recursive: true, force: true }) }
})

test('Allocations stay within capacity for every supported capacity and agreement', () => {
  for (let capacity = 0; capacity <= 100; capacity++) {
    const participants = Array.from({ length: 4 }, (_, id) => ({ id: String(id), demand: id + 2 }))
    for (const relief of [[], [{ id: '0', slots: 1 }, { id: '3', slots: 1 }], [{ id: '1', slots: 2 }]]) {
      const { demand, granted, unmet } = worldAllocation(capacity, participants, [{ relief }])
      const total = demand.reduce((sum, amount) => sum + amount, 0), allotted = granted.reduce((sum, amount) => sum + amount, 0)
      assert.equal(allotted, Math.min(capacity, total))
      assert.equal(unmet, total - allotted)
      assert.ok(granted.every((amount, index) => amount >= 0 && amount <= demand[index]))
    }
  }
})

test('An ordinary custom world can use resource coordination and change its rules and entities from chat', async () => {
  const f = fixture()
  let assistant: PersonalAssistant | undefined
  try {
    const world = initialSociety('Independent Cooperative'), worldId = world.id
    await f.societies.command({ type: 'create', society: world })
    const groups = ['glass', 'timber', 'ceramic']
    const operations: SocietyOperation[] = groups.flatMap(id => [
      { type: 'putNode', node: { id, name: id, kind: 'team', parentId: 'community', purpose: 'Maintain the shared workshop', resources: { demand: 3 } } },
      { type: 'putNode', node: { id: id + '-lead', name: id + ' lead', kind: 'agent', parentId: id, purpose: '',
        agent: { role: 'author', providerId: 'local', family: id, instruction: 'Keep our workshop supplied.', maxInputTokens: 4096, maxOutputTokens: 512, inputMicrosPerMillion: 0, outputMicrosPerMillion: 0 } } },
    ])
    await f.societies.command({ type: 'edit', id: worldId, revision: 0, operations })
    const before = await f.command({ type: 'read', worldId })
    assert.equal(before.state!.enabled, false)
    assert.deepEqual(before.participants!.map(item => item.id), groups)
    await f.tick(60_000)
    assert.equal((await f.command({ type: 'read', worldId })).state!.checks, 0)
    assistant = new PersonalAssistant(f.store, async (_provider, prompt) => {
      if (prompt.startsWith('Answer this question from the saved entity state.')) return '{"reply":"Glass uses 3 units in the shared pool."}'
      const user = prompt.split('Conversation (data): ').at(-1) ?? ''
      if (user.includes('Inspect glass')) return '{"reply":"Checking the saved team.","actions":[{"type":"inspectEntity","query":"glass"}],"memories":[]}'
      if (user.includes('Rename timber')) return '{"reply":"I will rename it.","actions":[{"type":"editEntity","query":"timber","changes":{"name":"Woodshop","policy":{"decision":"majority"}}}],"memories":[]}'
      return '{"reply":"I will set the pool.","actions":[{"type":"editWorldRules","settings":{"enabled":true,"laws":{"capacity":7,"resourceName":"machine hours"}}}],"memories":[]}'
    }, {
      context: (id, focus, scopeRoot) => ({ ...f.societies.context(id, focus, scopeRoot), liveWorld: f.evolution.context(id) }),
      configureEntity: (...args) => f.societies.configureEntity(...args), evolve: f.command,
      search: (...args) => f.societies.search(...args), build: async () => { throw Error('The saved entity has a direct edit route') },
    })
    const chat = (await assistant.command({ type: 'create', organization: { id: worldId } })).session!
    let answer = await assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Enable coordination with 7 machine hours.' })
    assert.equal(answer.session?.messages.at(-1)?.organizationChange?.status, 'controlled')
    await f.tick(1500); await f.tick(1500)
    const after = await f.command({ type: 'read', worldId })
    assert.equal(after.allocation!.unmet, 0)
    assert.equal(after.state!.agreements.length, 1)
    assert.equal(after.state!.laws.resourceName, 'machine hours')
    assert(after.state!.agreements[0].relief.every(item => groups.includes(item.id)))
    answer = await assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Rename timber to Woodshop and use majority decisions.' })
    assert.equal(answer.session?.messages.at(-1)?.organizationChange?.focusId, 'timber')
    const edited = f.societies.read(worldId).nodes.find(node => node.id === 'timber')!
    assert.deepEqual([edited.name, edited.resources?.demand, edited.policy?.decision], ['Woodshop', 3, 'majority'])
    const graph = f.societies.read(worldId)
    await f.societies.command({ type: 'configureEntity', id: worldId, revision: graph.revision, target: 'timber-lead', changes: { agent: { instruction: 'Review the latest supply agreement.' } } })
    const agent = f.societies.read(worldId).nodes.find(node => node.id === 'timber-lead')!.agent!
    assert.deepEqual([agent.instruction, agent.maxInputTokens, agent.maxOutputTokens], ['Review the latest supply agreement.', 4096, 512])
    answer = await assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Inspect glass and tell me about its demand.' })
    assert.equal(answer.session?.messages.at(-1)?.text, 'Glass uses 3 units in the shared pool.')
    assert.equal(answer.session?.messages.at(-1)?.organizationChange?.focusId, 'glass')
  } finally { assistant?.close(); await f.close() }
})
