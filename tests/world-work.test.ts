import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { WorldWork } from '../src/daemon/world-work.js'
import { Worlds } from '../src/daemon/world.js'
import { Societies } from '../src/daemon/society.js'
import { Store } from '../src/daemon/store.js'
import { hashJson } from "@omnicog/core/kernel/canonical"
import type { ModelRouter } from "@omnicog/core/runtime/org-runner"
import { zeroUsage } from "@omnicog/core/kernel/spec"

test('A governed commission journals both courier routes with their project endpoints', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'omnicog-courier-'))
  const store = new Store(':memory:')
  store.saveProvider({ id: 'local', kind: 'compatible', name: 'Fixture', baseUrl: 'http://127.0.0.1:1', model: 'test' })
  const usage = { ...zeroUsage, inferenceCalls: 1, inputTokens: 10, outputTokens: 10 }
  const evidence = ['played-in-browser']
  const models: ModelRouter = (role, input) => ({
    requestHash: hashJson({ role: role.id, input }), limit: usage,
    execute: async () => ({ complete: true, usage, text: JSON.stringify(role.kind === 'author'
      ? { kind: 'claim', text: 'The test report identifies the exact candidate.', evidence }
      : { kind: 'assessment', verdict: 'approve', text: 'The candidate passed the four required tests.', evidence }) }),
  })
  const societies = new Societies(store, { models: () => models, reply: async () => '' })
  const worlds = new Worlds(store, societies)
  const work = new WorldWork(store, worlds, societies, directory, async (_id, prompt) => ({
    complete: true,
    text: JSON.stringify(prompt.includes('You are the studio game developer') ? {
      title: 'Harbor supply', notes: 'Use a small fuel reserve to supply the harbor three times.',
      markup: '<main><h1>Harbor supply</h1><p id="status">Ready to depart</p><div id="game"></div><button id="restart">Restart</button></main>',
      css: 'body { color: #123; }',
      script: 'const board = document.querySelector("#game"); board.textContent = "Three rounds of fuel remain. Deliver cargo before running out.";',
      win: ['deliver', 'deliver', 'deliver'], lose: ['explore'],
    } : {
      title: 'Harbor supply',
      findings: 'The harbor needs three shipments. Players should balance the cost of exploration with a three-turn fuel budget.',
      request: 'Build a turn-based harbor game that can be won by delivering three shipments before the ferry runs out of fuel.',
    }),
  }), async () => ['Board', 'Win', 'Restart', 'Loss'].map(name => ({ name, passed: true, detail: 'Fixture result.' })))
  try {
    const { commission } = await work.command({ type: 'start', id: randomUUID(), world: 'Courier fixture',
      requester: 'Requesting lab', studio: 'Build studio', providerId: 'local', brief: 'Build a resource strategy game for the harbor.' })
    const { id, worldId, from, to } = commission!
    let read = await work.command({ type: 'read', id })
    for (let i = 0; i < 250 && ['research', 'building', 'reviewing'].includes(read.commission!.status); i++) {
      await delay(20)
      read = await work.command({ type: 'read', id })
    }
    assert.equal(read.commission!.status, 'delivered', read.commission!.error)
    const messages = read.events!.filter(event => event.handoff)
    assert.deepEqual(messages.map(event => event.handoff), [
      { fromPlaceId: from.rootId, toPlaceId: to.rootId, kind: 'brief' },
      { fromPlaceId: to.rootId, toPlaceId: from.rootId, kind: 'delivery' },
    ])
    for (const message of messages) {
      assert.equal(message.kernel, 'communication')
      const row = store.db.prepare('SELECT data FROM world_events WHERE world_id = ? AND sequence = ?')
        .get(worldId, message.worldSequence!)
      const journal = JSON.parse(String(row?.data))
      assert.equal(journal.hash, message.worldHash)
      assert.deepEqual(journal.activity.handoff, message.handoff)
    }
  } finally {
    await work.close()
    await societies.close()
    store.db.close()
    await rm(directory, { force: true, recursive: true })
  }
})

test('Revoking the commission channel blocks a pending cross-project request and preserves the journal', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'omnicog-world-work-'))
  const store = new Store(':memory:')
  store.saveProvider({ id: 'local', kind: 'compatible', name: 'Fixture', baseUrl: 'http://127.0.0.1:1', model: 'test' })
  const societies = new Societies(store, {
    models: () => { throw new Error('A revoked commission must never run a release decision.') },
    reply: async () => { throw new Error('This commission does not use the construction model.') },
  })
  let entered!: () => void, respond!: () => void
  const modelStarted = new Promise<void>(resolve => { entered = resolve })
  const modelReleased = new Promise<void>(resolve => { respond = resolve })
  const worlds = new Worlds(store, societies)
  let modelCalls = 0
  const work = new WorldWork(store, worlds, societies, directory, async () => {
    ++modelCalls
    entered()
    await modelReleased
    return { complete: true, text: JSON.stringify({ title: 'Prototype request',
      findings: 'The research team has a concrete design and wants the studio to explore the cost of different strategic choices.',
      request: 'Build a playable turn-based game in which each action spends a scarce resource and can affect the ending.' }) }
  }, async () => { throw new Error('A revoked commission must never reach the browser.') })

  try {
    const request = { type: 'start' as const, id: randomUUID(), world: 'Fresh shared world', requester: 'Requesting team',
      studio: 'Studio', providerId: 'local', brief: 'Research and commission a resource strategy game.' }
    const [first, replay] = await Promise.all([work.command(request), work.command(request)])
    assert.equal(first.commission?.id, replay.commission?.id)
    await assert.rejects(work.command({ ...request, brief: 'This would be a different game.' }), /different work/)
    await modelStarted
    const commission = first.commission!
    assert.deepEqual(worlds.read(commission.worldId).projects.map(project => project.access), ['isolated', 'isolated'])
    const state = societies.read(commission.worldId)
    assert.equal(state.nodes.find(node => !node.parentId)?.appearance?.landscape, 'garden')
    assert.deepEqual(state.nodes.filter(node => node.kind === 'agent').map(node => node.appearance?.character),
      ['luma-field', 'luma-studio', 'luma-review'])
    assert.equal(state.nodes.find(node => node.id === commission.from.rootId)?.appearance?.asset, 'luma/research-hall')
    assert.equal(state.nodes.find(node => node.id === commission.to.rootId)?.appearance?.roomStyle, 'habitat')
    const channel = state.links.find(link => link.kind === 'communicates')!
    societies.commitEdit(state.id, state.revision, [{ type: 'removeLink', id: channel.id }], 'Revoked the commission grant.')
    respond()
    let read = await work.command({ type: 'read', id: commission.id })
    for (let i = 0; i < 100 && read.commission?.status !== 'failed'; ++i) {
      await delay(5)
      read = await work.command({ type: 'read', id: commission.id })
    }
    assert.equal(read.commission?.status, 'failed')
    assert.match(read.commission?.error ?? '', /revoked/)
    assert.equal(modelCalls, 1)
    assert.equal(read.events?.some(event => event.kernel === 'communication'), false)
    assert.deepEqual(await readdir(directory), [])
    await assert.rejects(work.command({ type: 'play', id: commission.id }), /approved build/)

    let previous: string | null = null
    for (const row of store.db.prepare('SELECT data FROM world_events WHERE world_id = ? ORDER BY sequence').all(commission.worldId)) {
      const { hash, ...event } = JSON.parse(String(row.data))
      assert.equal(event.previous, previous)
      assert.equal(hashJson(event), hash)
      previous = hash
    }
    assert.equal(previous, worlds.read(commission.worldId).head)
    for (const event of read.events ?? []) {
      const row = store.db.prepare('SELECT hash FROM world_events WHERE world_id = ? AND sequence = ?')
        .get(commission.worldId, event.worldSequence!)
      assert.equal(row?.hash, event.worldHash)
    }
  } finally {
    respond()
    await work.close()
    await societies.close()
    store.db.close()
    await rm(directory, { force: true, recursive: true })
  }
})
