import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import { LiveObserver } from '../src/desktop/observer.js'
import { agentsAt, observationAt, observeRun, researchAt } from "@omnicog/core/shared/observation"
import type { ResearchRun } from "@omnicog/core/shared/research"
import { readSwarmRecording, swarmRecording } from "@omnicog/core/shared/recording"
import { sample } from '../src/shared/templates.js'
import { Store } from '../src/daemon/store.js'

test('Recorded state is derived from the observations available at that moment', () => {
  const replay = observeRun(sample)
  const scout = replay.agents.find(agent => agent.id === 'scout')!
  const events = replay.states.filter(event => event.agent === scout.id)
  assert.equal(agentsAt([scout], events, events[0].at)[0].state, 'queued')
  assert.equal(agentsAt([scout], events, events[1].at)[0].state, 'running')
  assert.equal(agentsAt([scout], events, events.at(-1)!.at)[0].state, 'complete')
  assert.deepEqual(agentsAt([scout], events, scout.joinedAt! - 1), [])
})

test('A replay view receives the same historical agents, posts, and completed browser evidence', () => {
  const source = observeRun(sample)
  const time = source.messages[2].at
  const initialCount = source.messages.length
  const address = 'https://example.org/release'
  source.research = {
    seeds: [address], visits: [{ id: 'visit', address, agent: 'scout', attempt: 1,
      at: new Date(time - 100).toISOString(), finishedAt: new Date(time + 100).toISOString(),
      page: { title: 'Release', url: address, text: 'Read later', links: [] },
    }],
  }
  const replay = observationAt(source, time)
  assert.equal(replay.updatedAt, time)
  assert.equal(replay.live, false)
  assert.deepEqual(replay.messages, source.messages.slice(0, 3))
  assert.equal(replay.agents.find(agent => agent.id === 'scout')?.state, 'complete')
  assert.equal(replay.research?.visits[0].page, undefined)
  assert.equal(source.research.visits[0].page?.text, 'Read later')
  assert.equal(source.messages.length, initialCount)
})

test('Browser replay reveals an action at its start and the captured result at its finish', () => {
  const address = 'https://example.org/catalog'
  const opens = Date.parse('2026-11-29T21:00:01Z')
  const finishes = Date.parse('2026-11-29T21:00:05Z')
  const research: ResearchRun = {
    seeds: [address], interactive: true, visits: [{
      id: 'visit', agent: 'scout', attempt: 1, address,
      at: new Date(opens).toISOString(), finishedAt: new Date(finishes).toISOString(),
      action: { type: 'select', label: 'Region', value: 'North' },
      page: { title: 'Catalog', url: address + '#results', text: 'Verified catalog result', links: [] },
    }],
  }
  assert.deepEqual(researchAt(research, opens - 1).visits, [])
  const inProgress = researchAt(research, opens).visits[0]
  assert.equal(inProgress.action?.value, 'North')
  assert.equal(inProgress.page, undefined)
  assert.equal(inProgress.finishedAt, undefined)
  assert.deepEqual(researchAt(research, finishes).visits, research.visits)
})

test('Persisted runs retain actual state transitions over subsequent saves', () => {
  const store = new Store(':memory:')
  try {
    const run = { ...structuredClone(sample), id: 'live-run' }
    delete run.sample
    run.tasks.scout.status = 'queued'
    store.saveRun(run)
    run.tasks.scout.status = 'running'
    store.saveRun(run)
    store.saveRun(run)
    const observed = store.getRun(run.id)!
    assert.deepEqual(observed.activity?.filter(event => event.agent === 'scout').map(event => event.state), ['queued', 'running'])
  } finally { store.db.close() }
})

test('Legion replay keeps departed agents and distinguishes reuse of a slot name', async t => {
  const start = Date.parse('2026-11-28T12:00:00.000Z')
  t.mock.timers.enable({ apis: ['Date'], now: start })
  const member = (joined: number, state: string, type = 'Research') => ({
    name: 'agent-wheel', type, state, created_at: new Date(joined).toISOString(), model: 'local-test',
  })
  let members = [member(start - 1000, 'working')]
  let badPage = false
  const server = createServer((request, response) => {
    if (request.url?.includes('/agents?') && badPage) { response.writeHead(503).end(); return }
    const body = request.url === '/swarms' ? [{ swarm: 'mutable-run', agents_total: members.length }]
      : request.url?.includes('/agents?') ? { agents: members, cursor: null } : { body: { alerts: [] } }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const observer = new LiveObserver()
  const first = await observer.command({ type: 'connect', url: 'http://127.0.0.1:' + address.port })
  assert.equal(first.observation?.agents[0].state, 'running')

  t.mock.timers.tick(6000)
  badPage = true
  const failed = await observer.command({ type: 'poll' })
  assert.equal(failed.observation?.agents.length, 1)
  assert.equal(failed.observation?.departedAgents, undefined)

  badPage = false
  members = []
  const leaving = (await observer.command({ type: 'poll' })).observation!
  assert.deepEqual(leaving.agents, [])
  assert.equal(leaving.states.at(-1)?.state, 'retired')
  assert.equal(leaving.departedAgents?.[0].leftAt, start + 6000)
  assert.equal(observationAt(leaving, start + 5000).agents[0]?.state, 'running')
  assert.deepEqual(observationAt(leaving, start + 6000).agents, [])

  t.mock.timers.tick(6000)
  members = [member(start + 11_000, 'idle', 'Review')]
  const returning = (await observer.command({ type: 'poll' })).observation!
  assert.equal(observationAt(returning, start + 11_100).agents[0]?.state, 'unknown')
  assert.equal(observationAt(returning, start + 12_000).agents[0]?.state, 'waiting')

  t.mock.timers.tick(6000)
  members = [member(start + 16_000, 'working', 'Delivery')]
  const replacing = (await observer.command({ type: 'poll' })).observation!
  assert.equal(replacing.departedAgents?.length, 2)
  assert.equal(replacing.agents[0].joinedAt, start + 18_000)
  assert.equal(observationAt(replacing, start + 16_001).agents[0]?.group, 'Review')
  assert.equal(observationAt(replacing, start + 18_000).agents[0]?.group, 'Delivery')
  const recording = readSwarmRecording(JSON.stringify(swarmRecording(replacing))).observation
  assert.equal(observationAt(recording, start + 5000).agents[0]?.group, 'Research')
  assert.deepEqual(observationAt(recording, start + 10_000).agents, [])
  assert.equal(observationAt(recording, start + 18_000).agents[0]?.state, 'running')
  assert.equal(observationAt(recording, start + 5000).departedAgents, undefined)
})

test('A missing Legion swarm keeps its final capture and requires an explicit new attachment', async t => {
  const start = Date.parse('2026-11-28T12:00:00.000Z')
  t.mock.timers.enable({ apis: ['Date'], now: start })
  let names = ['catalog', 'other']
  const requests: string[] = []
  const post = (id: number, thread_id?: number) => ({
    id, seq: id, thread_id, body: 'Post ' + id, created_at: start + id,
    sender: { external_id: 'reviewer', display_name: 'Reviewer' },
  })
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    requests.push(url.pathname)
    let body: unknown
    if (url.pathname === '/swarms') body = names.map(swarm => ({ swarm, agents_total: 1 }))
    if (url.pathname.endsWith('/agents')) body = { agents: [{ name: 'reviewer', type: 'review', state: 'working' }] }
    if (url.pathname.endsWith('/health')) body = { body: {} }
    if (url.pathname === '/v1/channels') {
      body = { channels: [{ id: 1, name: 'general' }, { id: 2, name: 'review' }, { id: 3, name: 'unvisited' }] }
    }
    if (url.pathname === '/v1/channels/1/messages') {
      body = { messages: url.searchParams.has('thread') ? [post(4), post(6, 4)] : [post(6, 4)] }
    }
    if (url.pathname === '/v1/channels/2/messages') body = { messages: [post(10)] }
    if (!body) { response.writeHead(404).end(); return }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const url = 'http://127.0.0.1:' + address.port
  const observer = new LiveObserver()
  const initial = await observer.command({ type: 'connect', url, board: { url } })
  await observer.command({ type: 'channel', id: '2' })
  await observer.command({ type: 'channel', id: '1' })
  await observer.command({ type: 'thread', id: '4' })

  names = ['other']
  t.mock.timers.tick(16_000)
  const requestCount = requests.length
  const ended = await observer.command({ type: 'poll' })
  assert.deepEqual(requests.slice(requestCount), ['/swarms'])
  assert.equal(ended.attachmentId, initial.attachmentId)
  assert.equal(ended.ended, true)
  assert.equal(ended.observation?.id, 'catalog')
  assert.equal(ended.observation?.live, false)
  assert.equal(ended.observation?.updatedAt, initial.observation?.updatedAt)
  assert.deepEqual(ended.observation?.channels.map(channel => channel.id), ['1', '2'])
  assert.deepEqual(ended.thread?.messages.map(post => post.id), ['4', '6'])
  assert.deepEqual(ended.sources.map(source => source.id), ['other'])

  await observer.command({ type: 'channel', id: '2' })
  await observer.command({ type: 'channel', id: '1' })
  const thread = await observer.command({ type: 'thread', id: '4' })
  assert.deepEqual(thread.thread?.messages.map(post => post.id), ['4', '6'])
  assert.deepEqual(requests.slice(requestCount), ['/swarms'])
  const published = (await observer.command({ type: 'capture', id: 'catalog' })).observation!
  assert.deepEqual(published.messages.map(post => post.id), ['4', '6', '10'])

  t.mock.timers.tick(16_000)
  names = ['catalog', 'other']
  const returned = await observer.command({ type: 'poll' })
  assert.equal(returned.attachmentId, initial.attachmentId)
  assert.equal(returned.ended, true)
  const reattached = await observer.command({ type: 'select', id: 'catalog' })
  assert.notEqual(reattached.attachmentId, initial.attachmentId)
  assert.equal(reattached.ended, undefined)
  assert.equal(reattached.observation?.live, true)
  assert.equal(reattached.thread, undefined)
})

test('Legion observation paginates 1,000 agents and follows Msgboard cursors and threads', async () => {
  const requests: string[] = []
  const origin = Date.now() / 1000
  const members = Array.from({ length: 1000 }, (_, index) => ({
    name: 'worker-' + String(index).padStart(4, '0'),
    type: index < 500 ? 'Research' : 'Review',
    pending: 0, state: index % 2 ? 'idle' : 'working', model: 'fixture-medium',
  }))
  const post = (id: number, body: string, sender: string, thread?: number) => ({
    id, seq: id, body, sender: { external_id: sender, display_name: sender }, thread_id: thread,
    created_at: origin + id / 100 + 0.0004,
  })
  const original = post(40, 'The first agent posted.', members[0].name)
  const reply = post(41, 'The second agent replied.', members[1].name, 40)
  const whileAway = post(42, 'The general channel advanced while another channel was selected.', members[2].name)
  const sidePost = post(90, 'Independent channel.', members[2].name)
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    requests.push(request.method + ' ' + url.pathname + url.search)
    let result: unknown
    if (url.pathname === '/swarms') result = [{ swarm: 'large-run', agents_total: 1000, workers_total: 81, pending_prompts: 18 }]
    if (url.pathname === '/swarms/large-run/health') result = { body: { alerts: [{ msg: 'A worker is reconnecting.' }] } }
    if (url.pathname === '/swarms/large-run/agents') {
      result = url.searchParams.has('cursor')
        ? { agents: members.slice(500), cursor: null }
        : { agents: members.slice(0, 500), cursor: members[499].name }
    }
    if (url.pathname === '/v1/channels') result = { channels: [
      { id: 10, name: 'general', kind: 'public' },
      { id: 15, name: 'review', kind: 'public' },
      { id: 25, name: 'private-conversation', kind: 'dm' },
    ] }
    if (url.pathname === '/v1/channels/10/messages') {
      result = url.searchParams.has('thread') ? { messages: [original, reply], next_cursor: 41 }
        : url.searchParams.get('after') === '40' ? { messages: [reply], next_cursor: 41 }
        : url.searchParams.get('after') === '41' ? { messages: requests.some(entry => entry.includes('/channels/15/messages')) ? [whileAway] : [], next_cursor: null }
        : { messages: [original], next_cursor: 40 }
    }
    if (url.pathname === '/v1/channels/15/messages') result = { messages: [sidePost], next_cursor: 90 }
    if (result === undefined) { response.writeHead(404).end(); return }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const observer = new LiveObserver()
  try {
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const url = 'http://127.0.0.1:' + address.port
    const first = await observer.command({ type: 'connect', url, board: { url, token: 'board-test-token' }, token: 'test-token' })
    assert.equal(first.connected, true)
    assert.ok(first.attachmentId)
    assert.equal(first.observation?.agents.length, 1000)
    assert.equal(first.observation?.states.length, 1000)
    assert.equal(first.observation?.stats?.queued, 18)
    assert.equal(first.observation?.messages.length, 1)
    assert.equal(first.observation?.messages[0].at, Math.trunc(original.created_at * 1000))
    assert.deepEqual(first.observation?.channels.map(room => room.name), ['general', 'review'])
    const next = await observer.command({ type: 'poll' })
    assert.equal(next.attachmentId, first.attachmentId)
    assert.equal(next.observation?.messages[1].to, members[0].name)
    await observer.command({ type: 'poll' })
    assert.equal(requests.filter(path => path.startsWith('GET /swarms/large-run/agents')).length, 2)
    const thread = await observer.command({ type: 'thread', id: '40' })
    assert.equal(thread.attachmentId, first.attachmentId)
    assert.deepEqual(thread.thread?.messages.map(message => message.id), ['40', '41'])
    const switched = await observer.command({ type: 'channel', id: '15' })
    assert.equal(switched.attachmentId, first.attachmentId)
    assert.equal(switched.thread, undefined)
    assert.deepEqual(switched.observation?.messages.map(message => message.id), ['90'])
    const back = await observer.command({ type: 'channel', id: '10' })
    assert.deepEqual(back.observation?.messages.map(message => message.id), ['40', '41', '42'])
    assert.equal(back.observation?.currentChannel, '10')
    assert.equal(requests.filter(item => item.startsWith('GET /v1/channels/10/messages') && item.includes('before=') && !item.includes('thread=')).length, 1)
    const requestCount = requests.length
    const capture = await observer.command({ type: 'capture', id: 'large-run' })
    assert.equal(requests.length, requestCount)
    assert.equal(capture.observation?.live, false)
    assert.deepEqual(capture.observation?.messages.map(message => message.id), ['40', '41', '42', '90'])
    assert.deepEqual(capture.observation?.channels.map(room => room.id), ['10', '15'])
    assert.equal(capture.observation?.currentChannel, '10')
    assert.equal((await observer.command({ type: 'poll' })).observation?.live, true)
    await assert.rejects(observer.command({ type: 'capture', id: 'different-run' }), /Open the swarm/)
    const disconnected = await observer.command({ type: 'disconnect' })
    assert.equal(disconnected.connected, false)
    assert.equal(disconnected.attachmentId, undefined)
    const reconnected = await observer.command({ type: 'connect', url, board: { url, token: 'board-test-token' }, token: 'test-token' })
    assert.equal(reconnected.observation?.id, first.observation?.id)
    assert.ok(reconnected.attachmentId)
    assert.notEqual(reconnected.attachmentId, first.attachmentId)
    assert.ok(requests.every(path => path.startsWith('GET ')))
  } finally {
    observer.disconnect()
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

test('Msgboard history loads backward without losing concurrent live posts and becomes part of replay', async t => {
  const postTime = Date.parse('2026-11-28T12:00:00.000Z')
  function post(id: number) {
    // Both sides of the first page boundary have the same timestamp.
    return { id, seq: id, created_at: postTime + Math.floor(id / 10), body: 'Post ' + id, sender: { external_id: 'agent' } }
  }
  const history = Array.from({ length: 620 }, (_, index) => post(index + 1))
  const requests: string[] = []
  let signalLiveRequest!: () => void
  let releaseLive!: () => void
  const liveRequested = new Promise<void>(resolve => { signalLiveRequest = resolve })
  const waitForRelease = new Promise<void>(resolve => { releaseLive = resolve })
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    const send = (body: unknown) => response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    if (url.pathname === '/swarms') return send([{ swarm: 'catalog', agents_total: 0 }])
    if (url.pathname === '/swarms/catalog/agents') return send({ agents: [] })
    if (url.pathname === '/swarms/catalog/health') return send({ body: {} })
    if (url.pathname === '/v1/channels') return send({ channels: [{ id: 1, name: 'general' }] })
    if (url.pathname !== '/v1/channels/1/messages') return response.writeHead(404).end()
    const before = url.searchParams.get('before')
    const after = url.searchParams.get('after')
    const limit = Number(url.searchParams.get('limit'))
    requests.push(before ? 'before:' + before : 'after:' + after)
    if (after === '620') {
      signalLiveRequest()
      await waitForRelease
    }
    const matches = history.filter(message => before ? message.seq < Number(before) : message.seq > Number(after))
    const messages = before ? matches.slice(-limit) : matches.slice(0, limit)
    return send({ messages, has_more: messages.length < matches.length, next_cursor: messages.at(-1)?.seq })
  })
  const observer = new LiveObserver()
  t.after(() => {
    observer.disconnect()
    releaseLive()
    server.closeAllConnections()
    return new Promise<void>(resolve => server.close(() => resolve()))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const url = 'http://127.0.0.1:' + address.port
  const first = await observer.command({ type: 'connect', url, board: { url } })
  assert.equal(first.earlierMessages, true)
  assert.equal(first.observation?.messages[0]?.id, '371')

  const live = observer.command({ type: 'poll' })
  await liveRequested
  history.push(post(621))
  const earlier = await observer.command({ type: 'earlier', channel: '1' })
  assert.equal(earlier.earlierMessages, true)
  assert.deepEqual(earlier.observation?.messages.map(message => Number(message.id)), Array.from({ length: 500 }, (_, index) => index + 121))
  releaseLive()
  const merged = await live
  assert.equal(merged.observation?.messages.length, 501)
  assert.equal(merged.observation?.messages[0]?.id, '121')
  assert.equal(merged.observation?.messages.at(-1)?.id, '621')

  await observer.command({ type: 'earlier', channel: 'unselected' })
  const all = await observer.command({ type: 'earlier', channel: '1' })
  assert.deepEqual(requests, ['before:' + Number.MAX_SAFE_INTEGER, 'after:620', 'before:371', 'before:121'])
  assert.equal(all.earlierMessages, false)
  assert.deepEqual(all.observation?.messages.map(message => Number(message.id)), history.map(message => message.id))
  await observer.command({ type: 'poll' })
  assert.equal(requests.at(-1), 'after:621')

  const snapshot = (await observer.command({ type: 'capture', id: 'catalog' })).observation!
  const replay = readSwarmRecording(JSON.stringify(swarmRecording(snapshot))).observation
  assert.deepEqual(replay.messages, JSON.parse(JSON.stringify(snapshot.messages)))
  assert.deepEqual(observationAt(replay, post(36).created_at).messages.map(message => Number(message.id)), history.slice(0, 39).map(message => message.id))
})

test('Long Msgboard threads keep their opener, page replies and retain the captured history after closing', async t => {
  const post = (id: number, thread?: number) => ({
    id, seq: id, thread_id: thread, created_at: 1_795_867_200_000 + id,
    sender: { external_id: thread ? 'replying-agent' : 'original-agent' }, body: 'Post ' + id,
  })
  const main = [post(1), ...Array.from({ length: 779 }, (_, index) => post(index + 2, 1)), post(781)]
  const queries: URLSearchParams[] = []
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    const send = (body: unknown) => response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    if (url.pathname === '/swarms') return send([{ swarm: 'threaded', agents_total: 0 }])
    if (url.pathname === '/swarms/threaded/agents') return send({ agents: [] })
    if (url.pathname === '/swarms/threaded/health') return send({ body: {} })
    if (url.pathname === '/v1/channels') return send({ channels: [{ id: 1, name: 'general' }, { id: 2, name: 'review' }] })
    if (url.pathname === '/v1/channels/2/messages') return send({ messages: [], has_more: false })
    if (url.pathname !== '/v1/channels/1/messages') return response.writeHead(404).end()
    const { searchParams } = url
    const before = searchParams.get('before')
    const after = searchParams.get('after')
    const thread = searchParams.get('thread')
    const limit = Number(searchParams.get('limit'))
    queries.push(searchParams)
    const included = main.filter(message => (!thread || String(message.id) === thread || String(message.thread_id) === thread)
      && (before ? message.seq < Number(before) : message.seq > Number(after)))
    const messages = before ? included.slice(-limit) : included.slice(0, limit)
    return send({ messages, next_cursor: messages.at(-1)?.seq, has_more: included.length > messages.length })
  })
  const observer = new LiveObserver()
  t.after(() => {
    observer.disconnect()
    server.closeAllConnections()
    return new Promise<void>(resolve => server.close(() => resolve()))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const url = 'http://127.0.0.1:' + address.port
  const initial = await observer.command({ type: 'connect', url, board: { url } })
  assert.equal(initial.observation?.messages.some(message => message.id === '1'), false)
  const opened = await observer.command({ type: 'thread', id: '1' })
  assert.equal(opened.thread?.messages[0]?.id, '1')
  assert.equal(opened.thread?.messages[1]?.id, '281')
  assert.equal(opened.thread?.messages.length, 501)
  assert.equal(opened.thread?.messages.at(-1)?.to, 'original-agent')
  assert.equal(opened.thread.earlierMessages, true)
  assert.ok(queries.some(query => query.get('thread') === '1' && query.get('after') === '0' && query.get('limit') === '1'))
  const earlier = await observer.command({ type: 'earlier', channel: '1', thread: '1' })
  assert.equal(earlier.thread?.messages[1]?.id, '31')
  assert.equal(earlier.thread.earlierMessages, true)
  const complete = await observer.command({ type: 'earlier', channel: '1', thread: '1' })
  assert.equal(complete.thread?.earlierMessages, false)
  assert.equal(complete.earlierMessages, true)
  assert.deepEqual(complete.thread?.messages.map(message => Number(message.id)), Array.from({ length: 780 }, (_, index) => index + 1))
  assert.deepEqual(queries.filter(query => query.has('thread') && query.has('before')).map(query => query.get('before')),
    [String(Number.MAX_SAFE_INTEGER), '281', '31'])

  main.push(post(782, 1))
  const live = await observer.command({ type: 'poll' })
  assert.equal(live.thread?.messages.at(-1)?.id, '782')
  await observer.command({ type: 'thread' })
  await observer.command({ type: 'channel', id: '2' })
  main.push(post(783, 1))
  await observer.command({ type: 'channel', id: '1' })
  const count = queries.length
  const reopened = await observer.command({ type: 'thread', id: '1' })
  assert.equal(queries.length, count)
  assert.equal(reopened.thread?.messages[1]?.id, '2')
  assert.equal(reopened.thread?.messages.at(-1)?.id, '783')
  await observer.command({ type: 'thread' })
  const capture = await observer.command({ type: 'capture', id: 'threaded' })
  assert.deepEqual(capture.observation?.messages.map(message => Number(message.id)), main.map(message => message.id))
})
