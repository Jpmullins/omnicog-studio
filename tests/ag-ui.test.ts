import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { createServer, request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import test from 'node:test'
import { HttpAgent } from '@ag-ui/client'
import type { BaseEvent, Interrupt } from '@ag-ui/core'
import { AgentCapabilitiesSchema, EventSchemas } from '@ag-ui/core/schemas'
import { MessageProcessor } from '@a2ui/web_core'
import { basicCatalog } from '@a2ui/web_core/catalogs/basic/v1'
import { serve } from '../src/daemon/server.js'
import { call } from '../src/daemon/transport.js'
import type { AgUiConnection } from '../src/shared/ag-ui.js'
import { definitionSchema } from '../src/shared/protocol.js'
import type { Result, Run, Snapshot } from '../src/shared/protocol.js'
import { exampleWorkspace } from "../src/shared/workspace.js"
import type { Workspace } from "../src/shared/workspace.js"

function inspectSurface(agent: HttpAgent) {
  const activity = agent.messages.findLast(message => message.role === 'activity')
  assert.ok(activity?.role === 'activity' && activity.activityType === 'a2ui-surface')
  const processor = new MessageProcessor([basicCatalog])
  processor.processMessages(activity.content.a2ui_operations)
  assert.equal(processor.model.surfacesMap.size, 1)
  return [...processor.model.surfacesMap.values()][0]
}

function fixtureView(revise: boolean): Workspace {
  const [create, update] = exampleWorkspace.messages
  return { name: revise ? 'Review revision' : 'Waiting desk', messages: [create, {
    ...update, updateComponents: { ...update.updateComponents, components: [
      { id: 'root', component: revise ? 'Column' : 'Row', children: [revise ? 'reviewers' : 'board', 'total'] },
      revise ? { id: 'reviewers', component: 'AgentRoster', title: 'Verification team', role: 'verifier' }
        : { id: 'board', component: 'MessageBoard', title: 'Open questions' },
      { id: 'total', component: 'Metric', title: 'Posts', value: { '@path': '/counts/messages' } },
    ] },
  }] }
}

test('The official AG-UI client streams a swarm, answers a worker interrupt, and renders a valid A2UI activity', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'merocosm-ag-ui-'))
  const daemon = await serve(directory)
  const prompts: string[] = []
  const thinkingModes: unknown[] = []
  let canceledDraftReachedProvider = false
  let canceledDraftProviderClosed = false
  const provider = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const text: string = body.messages[0].content
    thinkingModes.push(body.chat_template_kwargs?.enable_thinking)
    prompts.push(text)
    if (text.includes('Close the tracked desktop draft')) {
      canceledDraftReachedProvider = true
      response.once('close', () => { canceledDraftProviderClosed = true })
      return
    }
    await sleep(25)
    const result = text.startsWith('Determine whether the user explicitly specifies') ? { teamSize: null }
      : text.startsWith('Design a live swarm observation workspace') ? fixtureView(text.endsWith('Show the verification team instead.'))
      : text.startsWith('Recruit a small swarm') ? {
      name: 'AG-UI research', briefing: 'Researcher is starting.', workers: [{ agent: 'Researcher', title: 'Review sources', brief: 'Ask the user for a source before completing.' }],
    } : text.startsWith('You are a verifier') ? { passed: true, report: 'The report matches the source.' }
      : text.includes('Confirmed source') ? { action: 'report', report: 'Reviewed the confirmed source.' }
        : { action: 'wait', report: 'Waiting for source.', messages: [{ to: 'coordinator', text: 'Please confirm the source.' }] }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(result) } }] }))
  })
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve))
  const rpc = <T,>(path: string, input?: unknown) => call<T>(path, input, daemon.socketPath)
  try {
    const address = provider.address()
    assert.ok(address && typeof address !== 'string')
    await rpc('/connect', { provider: { id: 'fixture', name: 'Fixture', kind: 'compatible', model: 'fixture', baseUrl: 'http://127.0.0.1:' + address.port + '/v1', thinking: 'disabled' }, key: '' })
    const { connection } = await rpc<{ connection: AgUiConnection }>('/ag-ui-connection', { type: 'start', grant: { access: 'run', providerId: 'fixture' } })
    assert.equal(new URL(connection.url).hostname, '127.0.0.1')
    assert.equal((await fetch(connection.url)).status, 401)
    const headers = { authorization: 'Bearer ' + connection.token }
    const localBrowser = await fetch(connection.url, { method: 'OPTIONS', headers: { origin: 'http://localhost:3000', 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization,content-type' } })
    assert.equal(localBrowser.status, 204)
    assert.equal(localBrowser.headers.get('access-control-allow-origin'), 'http://localhost:3000')
    const otherOrigin = await fetch(connection.url + '/capabilities', { headers: { ...headers, origin: 'https://remote.invalid' } })
    assert.equal(otherOrigin.status, 403)
    assert.equal(otherOrigin.headers.get('access-control-allow-origin'), null)
    const cap = AgentCapabilitiesSchema.parse(await (await fetch(connection.url + '/capabilities', { headers })).json())
    assert.equal(cap.humanInTheLoop?.interrupts, true)
    const agent = new HttpAgent({ url: connection.url, headers, threadId: 'fixture-thread', initialMessages: [{ id: 'goal', role: 'user', content: 'Review the project sources.' }] })
    const events: BaseEvent[] = []
    let pending: Interrupt | undefined
    const outcomes: string[] = []
    const capture = {
      onEvent: ({ event }: { event: BaseEvent }) => { EventSchemas.parse(event); events.push(event) },
      onRunFinishedEvent: (terminal: { outcome: string; interrupts?: Interrupt[] }) => { pending = terminal.interrupts?.[0]; outcomes.push(terminal.outcome) },
    }
    const forward = { merocosm: { a2ui: true, topology: 'lanes', teamSize: 1 } }
    await agent.runAgent({ runId: 'first', context: [{ description: 'Scope', value: 'Published sources only.' }],
      forwardedProps: { merocosm: { ...forward.merocosm, view: 'Put open questions beside the post count.' } } }, capture)
    assert.ok(pending)
    assert.deepEqual(outcomes, ['interrupt'])
    assert.equal(pending.reason, 'worker_input_required')
    assert.equal(agent.state.merocosm.status, 'paused')
    assert.equal(agent.state.merocosm.topology, 'lanes')
    assert.equal(agent.state.merocosm.members.find((member: { id: string }) => member.id === 'agent-1').status, 'waiting')
    assert.match(prompts[0], /Put open questions beside the post count/)
    assert.match(prompts[1], /Published sources only/)
    assert.match(prompts[1], /workers \(exactly 1 objects/)
    assert.match(prompts[2], /Your agent ID is agent-1\. Your name is Researcher\./)
    assert.ok(agent.messages.some(message => message.role === 'assistant' && message.content === 'Researcher is starting.'))
    const localId = agent.state.merocosm.id
    const count = prompts.length
    const duplicate = await fetch(connection.url, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ runId: 'first', threadId: 'fixture-thread', messages: [] }) })
    assert.equal(duplicate.status, 409)
    assert.equal(prompts.length, count)
    const workerInterrupt = pending
    const waitingBoardTotal = agent.state.merocosm.messageCount
    const waiting = inspectSurface(agent)
    assert.equal(waiting.componentsModel.get('root')?.type, 'Row')
    assert.equal(waiting.componentsModel.get('PanelZboardZlist')?.type, 'List')
    assert.equal(waiting.dataModel.get('/counts/messages'), String(waitingBoardTotal))
    assert.match(JSON.stringify(waiting.dataModel.get('/panels/board/rows')), /Please confirm the source/)
    assert.equal(agent.state.merocosm.id, localId)
    assert.equal(agent.state.merocosm.status, 'paused')

    await agent.runAgent({ runId: 'resume', forwardedProps: forward,
      resume: [{ interruptId: workerInterrupt.id, status: 'resolved', payload: { recipient: 'agent-1', message: 'Confirmed source: the project README.' } }],
    }, capture)
    assert.deepEqual(outcomes, ['interrupt', 'success'])
    assert.equal(agent.state.merocosm.id, localId)
    assert.equal(agent.state.merocosm.status, 'complete')
    assert.equal(agent.state.merocosm.members.find((member: { id: string }) => member.id === 'verifier').model, 'fixture')
    assert.ok(agent.messages.some(message => message.role === 'assistant' && String(message.content).includes('The report matches the source.')))
    assert.ok(events.some(event => event.type === 'STATE_DELTA'))
    const completed = inspectSurface(agent)
    assert.equal(completed.dataModel.get('/swarm/status'), 'complete')
    assert.equal(completed.componentsModel.get('root')?.type, 'Row')
    assert.ok(agent.state.merocosm.messageCount > waitingBoardTotal)
    assert.equal(completed.dataModel.get('/counts/messages'), String(agent.state.merocosm.messageCount))
    assert.match(JSON.stringify(completed.dataModel.get('/panels/board/rows')), /Reviewed the confirmed source/)
    assert.equal((await rpc<Snapshot>('/snapshot')).runs.find(run => run.id === localId)?.status, 'complete')

    agent.addMessage({ id: 'revise-view', role: 'user', content: '/view Show the verification team instead.' })
    await agent.runAgent({ runId: 'revise-view', forwardedProps: forward })
    assert.match(prompts.at(-1) ?? '', /Current workspace to revise:\n.*Waiting desk/s)
    const revised = inspectSurface(agent)
    assert.equal(revised.componentsModel.get('root')?.type, 'Column')
    assert.equal(revised.componentsModel.get('board'), undefined)
    const roster = JSON.stringify(revised.dataModel.get('/panels/reviewers/rows'))
    assert.doesNotMatch(roster, /Researcher/)
    assert.match(roster, /complete/)

    const aborted = new AbortController()
    const starting = await fetch(connection.url, {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, signal: aborted.signal,
      body: JSON.stringify({ threadId: 'left-thread', runId: 'left-run', messages: [{ id: 'left-message', role: 'user', content: 'Continue after the connection drops.' }] }),
    })
    const firstFrame = await starting.body!.getReader().read()
    assert.match(Buffer.from(firstFrame.value!).toString(), /RUN_STARTED/)
    aborted.abort()
    let continuingId: string | undefined
    for (let attempt = 0; attempt < 100 && !continuingId; attempt += 1) {
      const state = await rpc<Snapshot>('/snapshot')
      continuingId = state.runs.find(run => run.definition.objective === 'Continue after the connection drops.' && run.status === 'paused')?.id
      if (!continuingId) await sleep(15)
    }
    assert.ok(continuingId, 'the real daemon should continue the run after the subscriber leaves')
    const beforeMonitor = prompts.length
    const reconnected = new HttpAgent({ url: connection.url, headers, threadId: 'left-thread' })
    await reconnected.runAgent({ forwardedProps: { merocosm: { observe: true } } })
    assert.equal(reconnected.state.merocosm.id, continuingId)
    assert.equal(reconnected.state.merocosm.status, 'paused')
    assert.equal(prompts.length, beforeMonitor)

    await rpc('/ag-ui-connection', { type: 'stop' })
    const { workspaceId } = await rpc<Result>('/command', { type: 'saveWorkspace', workspace: fixtureView(false) })
    assert.ok(workspaceId)
    const { connection: spectator } = await rpc<{ connection: AgUiConnection }>('/ag-ui-connection', { type: 'start', grant: { access: 'observe', runId: localId, a2ui: true, workspaceId } })
    assert.notEqual(spectator.token, connection.token)
    assert.equal((await fetch(spectator.url, { headers })).status, 401)
    const observer = new HttpAgent({ url: spectator.url, headers: { authorization: 'Bearer ' + spectator.token }, initialMessages: [{ id: 'other', role: 'user', content: 'Start a different swarm.' }] })
    await observer.runAgent()
    assert.equal(observer.state.merocosm.id, localId)
    assert.equal(observer.state.merocosm.status, 'complete')
    assert.equal(inspectSurface(observer).componentsModel.get('root')?.type, 'Row')
    const denied = await fetch(spectator.url, {
      method: 'POST', headers: { authorization: 'Bearer ' + spectator.token, 'content-type': 'application/json' },
      body: JSON.stringify({ threadId: 'view-only', runId: 'denied', messages: [{ id: 'request', role: 'user', content: '/view A different layout' }] }),
    })
    assert.equal(denied.status, 403)
    const stateOnly = new HttpAgent({ url: spectator.url, headers: { authorization: 'Bearer ' + spectator.token } })
    await stateOnly.runAgent({ forwardedProps: { merocosm: { a2ui: false } } })
    assert.equal(stateOnly.state.merocosm.id, localId)
    assert.ok(stateOnly.messages.every(message => message.role !== 'activity'))
    assert.equal(prompts.length, beforeMonitor)
    assert.deepEqual(thinkingModes, Array(prompts.length).fill(false))

    const planningId = randomUUID()
    const draft = JSON.stringify({ type: 'launchSwarm', providerId: 'fixture', planningId, objective: 'Close the tracked desktop draft.' })
    const request = httpRequest({ socketPath: daemon.socketPath, method: 'POST', path: '/command',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(draft) } })
    request.on('error', () => {})
    request.end(draft)
    try {
      for (const deadline = Date.now() + 2000; !canceledDraftReachedProvider && Date.now() < deadline;) await sleep(15)
      assert.ok(canceledDraftReachedProvider)
      assert.equal(daemon.engine.planningSnapshot().find(progress => progress.id === planningId)?.phase, 'drafting')
    } finally { request.destroy() }
    for (const deadline = Date.now() + 2000; !canceledDraftProviderClosed && Date.now() < deadline;) await sleep(15)
    assert.ok(canceledDraftProviderClosed)
    assert.ok(!daemon.engine.planningSnapshot().some(progress => progress.id === planningId))
    assert.ok(!daemon.store.listRuns().some(run => run.definition.objective === 'Close the tracked desktop draft.'))
  } finally {
    await daemon.agUi.close()
    await daemon.engine.close()
    provider.closeAllConnections()
    daemon.server.closeAllConnections()
    await Promise.all([new Promise<void>(resolve => provider.close(() => resolve())), new Promise<void>(resolve => daemon.server.close(() => resolve()))])
    daemon.store.db.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('Large AG-UI streams update one member and roll the board window with JSON Patch', { timeout: 10_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'merocosm-ag-ui-scale-'))
  const daemon = await serve(directory)
  const workers = Array.from({ length: 1000 }, (_, index) => ({
    id: 'worker-' + (index + 1), title: 'Worker ' + (index + 1), role: 'worker', brief: 'Check the assigned row.', dependsOn: [],
  }))
  const reviews = Array.from({ length: 23 }, (_, index) => ({
    id: 'review-' + (index + 1), title: 'Review ' + (index + 1), role: 'verifier', brief: 'Verify the assigned reports.',
    dependsOn: workers.slice(index * 45, (index + 1) * 45).map(task => task.id),
  }))
  const definition = definitionSchema.parse({ version: 1, name: 'Catalog', objective: 'Check 1000 catalog records.', concurrency: 16,
    tasks: [...workers, ...reviews, { id: 'verifier', title: 'Final review', role: 'verifier', brief: 'Check review coverage.', dependsOn: reviews.map(task => task.id) }],
  })
  const stamp = new Date().toISOString()
  const run: Run = { id: randomUUID(), definition, createdAt: stamp, revision: 1, status: 'running',
    tasks: Object.fromEntries(definition.tasks.map(task => [task.id, { status: 'complete', attempt: 1 }])),
    messages: Array.from({ length: 50 }, (_, index) => ({ id: index + 1, at: stamp, from: 'worker-' + (index + 1), to: 'all', text: 'Report ' + (index + 1) })),
  }
  run.tasks['worker-498'].status = 'running'
  run.tasks['review-12'] = { status: 'queued', attempt: 0 }
  run.tasks.verifier = { status: 'queued', attempt: 0 }
  daemon.store.saveRun(run)
  try {
    const { connection } = await call<{ connection: AgUiConnection }>('/ag-ui-connection', { type: 'start', grant: { access: 'observe', runId: run.id } }, daemon.socketPath)
    const agent = new HttpAgent({ url: connection.url, headers: { authorization: 'Bearer ' + connection.token } })
    let receivedSnapshot!: () => void
    const ready = new Promise<void>(resolve => { receivedSnapshot = resolve })
    const deltas: unknown[] = []
    const following = agent.runAgent({}, { onEvent: ({ event }) => {
      const parsed = EventSchemas.parse(event)
      if (parsed.type === 'STATE_SNAPSHOT') receivedSnapshot()
      if (parsed.type === 'STATE_DELTA') deltas.push(parsed.delta)
    } })
    await Promise.race([ready, following.then(() => { throw new Error('The observer closed before its snapshot.') })])
    run.tasks['worker-498'].status = 'complete'
    run.messages.push({ id: 51, at: stamp, from: 'worker-498', to: 'all', text: 'Report 498' })
    daemon.store.saveRun(run)
    run.tasks['review-12'] = { status: 'complete', attempt: 1, verified: true }
    run.tasks.verifier = { status: 'complete', attempt: 1, verified: true }
    run.status = 'complete'
    daemon.store.saveRun(run)
    await following
    const state = agent.state.merocosm
    assert.equal(state.status, 'complete')
    assert.equal(state.members[497].id, 'worker-498')
    assert.equal(state.members[497].status, 'complete')
    assert.equal(state.members.length, 1024)
    assert.deepEqual(state.board.map((post: { id: number }) => post.id), Array.from({ length: 50 }, (_, index) => index + 2))
    const first = deltas[0] as { op: string; path: string }[]
    assert.deepEqual(first.map(({ op, path }) => [op, path]), [
      ['replace', '/merocosm/messageCount'], ['replace', '/merocosm/members/497'], ['remove', '/merocosm/board/0'], ['add', '/merocosm/board/-'],
    ])
    assert.ok(JSON.stringify(first).length < 1000)
  } finally {
    await daemon.agUi.close()
    await daemon.engine.close()
    daemon.server.closeAllConnections()
    await new Promise<void>(resolve => daemon.server.close(() => resolve()))
    daemon.store.db.close()
    await rm(directory, { recursive: true, force: true })
  }
})
