import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import test from 'node:test'
import type { Definition, Result, Snapshot } from '../src/shared/protocol.js'
import { definitionSchema, workflowLimits } from '../src/shared/protocol.js'
import { sample, starterTemplates } from '../src/shared/templates.js'
import { call } from '../src/daemon/transport.js'
import { serve } from '../src/daemon/server.js'
import { Engine } from '../src/daemon/engine.js'
import { Store } from '../src/daemon/store.js'
import { verifiedDeliverable } from "@omnicog/core/shared/deliverable"

const definition: Definition = {
  ...starterTemplates[1],
  tasks: starterTemplates[1].tasks.map(task => ({ ...task })),
}

test('A guidance submission is acknowledged before the coordinator replies and a retry posts only once', async () => {
  const store = new Store(':memory:')
  const engine = new Engine(store)
  const run = { ...structuredClone(sample), id: randomUUID(), sample: undefined, mode: 'swarm' as const,
    status: 'paused' as const, pauseReason: 'user' as const, providerId: 'fixture' }
  store.saveRun(run)
  let release!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  const prompts: string[] = []
  const reply = 'I will wait for further guidance.'
  const fixture = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    prompts.push(JSON.parse(Buffer.concat(chunks).toString()).messages[0].content)
    await hold
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ reply }) } }],
    }))
  })
  await new Promise<void>(resolve => fixture.listen(0, '127.0.0.1', resolve))
  try {
    const address = fixture.address()
    assert.ok(address && typeof address !== 'string')
    store.saveProvider({ id: 'fixture', name: 'Fixture', kind: 'compatible', model: 'fixture', baseUrl: 'http://127.0.0.1:' + address.port })
    const input = { type: 'swarmMessage' as const, runId: run.id, recipient: 'coordinator', message: 'Hold the current assignments.', submissionId: randomUUID() }
    const acknowledgements = await Promise.race([
      Promise.all([engine.command(input), engine.command(input)]),
      sleep(1000, undefined, { ref: false }).then(() => assert.fail('Posting waited for the coordinator response.')),
    ])
    assert.deepEqual(acknowledgements, [{ runId: run.id }, { runId: run.id }])
    const posted = () => store.getRun(run.id)!.messages.filter(message => message.submissionId === input.submissionId)
    assert.equal(posted().length, 1)
    assert.equal(posted()[0].text, input.message)
    assert.equal(store.getRun(run.id)!.messages.some(message => message.text === reply), false)
    await assert.rejects(engine.command({ ...input, message: 'Change the assignments.' }), /already belongs to another post/)
    release()
    for (let attempt = 0; attempt < 100 && !store.getRun(run.id)!.messages.some(message => message.text === reply); attempt++) await sleep(10)
    assert.ok(store.getRun(run.id)!.messages.some(message => message.from === 'coordinator' && message.text === reply))
    assert.equal(posted().length, 1)
    assert.equal(prompts.length, 1)
    assert.match(prompts[0], /User message: Hold the current assignments\./)
  } finally {
    release()
    await engine.close()
    fixture.closeAllConnections()
    await new Promise<void>(resolve => fixture.close(() => resolve()))
    store.db.close()
  }
})

test('Assembles a requested document, preserves a rejected draft, and publishes only the approved retry', async () => {
  const store = new Store(':memory:')
  const engine = new Engine(store)
  const approved = '# Checklist\n- Verify the package.\n- Test startup.'
  const rejected = '# Checklist\n- Verify the package.'
  const tooLong = 'Packaging checklist has more than eight words and includes lots of unnecessary work.'
  const prompts = new Map<string, string>()
  let assemblyCalls = 0
  let testerCalls = 0
  let overLimit = true
  const fixture = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    const prompt: string = JSON.parse(Buffer.concat(chunks).toString()).messages[0].content
    const id = prompt.match(/Your agent ID is ([\w-]+)\./)?.[1] ?? 'planner'
    prompts.set(id, prompt)
    if (id === 'swarm-deliverable') assemblyCalls += 1
    if (id === 'agent-2') testerCalls += 1
    const result = id === 'planner' ? {
      name: 'Release checklist', briefing: 'I will assemble and review one checklist.',
      workers: [
        { agent: 'Packager', title: 'Packaging', brief: 'Recommend a package check.' },
        { agent: 'Tester', title: 'Smoke tests', brief: 'Recommend a startup check.' },
      ],
      deliverable: { title: 'Release checklist', brief: 'Write one Markdown checklist.', wordLimit: 8 },
    } : id === 'agent-1' ? { action: 'report', report: 'Verify the package.' }
      : id === 'agent-2' ? { action: 'report', report: prompt.includes('The previous response did not match the worker report format')
        ? 'Test startup.' : { recommendation: 'Test startup.' } }
      : id === 'swarm-deliverable' ? (overLimit ? tooLong : prompt.includes('Restore the missing startup check.') ? approved : rejected)
      : prompt.includes(JSON.stringify(approved)) ? { passed: true, report: 'Both checks are present.' }
      : { passed: false, report: 'The startup check is missing from the draft.' }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      choices: [{ message: { content: typeof result === 'string' ? result : JSON.stringify(result) } }],
    }))
  })
  await new Promise<void>(resolve => fixture.listen(0, '127.0.0.1', resolve))
  const address = fixture.address()
  assert.ok(address && typeof address !== 'string')
  store.saveProvider({ id: 'fixture', name: 'Fixture', kind: 'compatible', model: 'fixture', baseUrl: `http://127.0.0.1:${address.port}/v1` })
  try {
    const { runId } = await engine.command({ type: 'launchSwarm', providerId: 'fixture', teamSize: 2, topology: 'hub',
      objective: 'Write one release checklist with packaging and a smoke test.' })
    assert.ok(runId)
    async function waitFor(status: 'paused' | 'complete') {
      for (const until = Date.now() + 3500; Date.now() < until;) {
        const run = store.getRun(runId!)!
        if (run.status === status) return run
        await sleep(15)
      }
      assert.fail('The run failed to reach ' + status)
    }
    const oversized = await waitFor('paused')
    assert.equal(testerCalls, 2)
    assert.equal(assemblyCalls, 2)
    assert.match(prompts.get('swarm-deliverable')!, /previous draft exceeded 8 words/)
    assert.equal(oversized.tasks['swarm-deliverable'].output, tooLong)
    assert.equal(oversized.tasks.verifier.attempt, 0)
    assert.equal(verifiedDeliverable(oversized), undefined)
    overLimit = false
    await engine.command({ type: 'retryTask', runId, taskId: 'swarm-deliverable' })
    await engine.command({ type: 'control', runId, action: 'resume' })
    const paused = await waitFor('paused')
    assert.deepEqual(paused.definition.tasks.find(task => task.id === 'swarm-deliverable')?.dependsOn, ['agent-1', 'agent-2'])
    assert.deepEqual(paused.definition.tasks.at(-1)?.dependsOn, ['agent-1', 'agent-2', 'swarm-deliverable'])
    assert.ok(prompts.get('swarm-deliverable')?.includes('"output":"Test startup."'))
    assert.ok(prompts.get('verifier')?.includes(JSON.stringify(rejected)))
    assert.equal(paused.tasks.verifier.verified, false)
    assert.equal(verifiedDeliverable(paused), undefined)
    assert.ok(!paused.messages.some(message => message.to === 'you' && message.text.includes(rejected)))

    await engine.command({ type: 'retryTask', runId, taskId: 'swarm-deliverable' })
    await engine.command({ type: 'steer', runId, taskId: 'swarm-deliverable', message: 'Restore the missing startup check.' })
    await engine.command({ type: 'control', runId, action: 'resume' })
    const done = await waitFor('complete')
    assert.equal(done.tasks['agent-1'].attempt, 1)
    assert.equal(done.tasks['agent-2'].attempt, 1)
    assert.deepEqual(done.tasks['swarm-deliverable'].previousAttempts?.map(attempt => attempt.output), [tooLong, rejected])
    assert.equal(done.tasks.verifier.previousAttempts?.[0].verified, false)
    assert.deepEqual(verifiedDeliverable(done), { taskId: 'swarm-deliverable', title: 'Release checklist', text: approved })
    assert.ok(done.messages.at(-1)?.text.startsWith(approved))
  } finally {
    await engine.close()
    fixture.closeAllConnections()
    await new Promise<void>(resolve => fixture.close(() => resolve()))
    store.db.close()
  }
})

test('Rejects cycles, missing dependencies, and branches without a verifier', () => {
  assert.equal(definitionSchema.safeParse(definition).success, true)
  const invalid = structuredClone(definition)
  invalid.tasks[0].dependsOn = ['verify']
  assert.equal(definitionSchema.safeParse(invalid).success, false)
  invalid.tasks[0].dependsOn = ['missing']
  assert.equal(definitionSchema.safeParse(invalid).success, false)
  invalid.tasks[0].dependsOn = []
  invalid.tasks[2].dependsOn = ['investigate']
  assert.equal(definitionSchema.safeParse(invalid).success, false)
})

test('An explicit thousand-agent workflow supports layered verification and rejects excess tasks', () => {
  const workers: Definition['tasks'] = Array.from({ length: 1000 }, (_, index) => ({
    id: 'shard-' + index, role: 'worker', title: 'Collect shard', brief: 'Collect a record.', dependsOn: [],
  }))
  const reviewers: Definition['tasks'] = Array.from({ length: 23 }, (_, index) => ({
    id: 'review-' + index, role: 'verifier', title: 'Review records', brief: 'Check each attached report.',
    dependsOn: workers.slice(index * 44, (index + 1) * 44).map(task => task.id),
  }))
  const final: Definition['tasks'][number] = {
    id: 'final', role: 'verifier', title: 'Final review', brief: 'Check the batch reviews.', dependsOn: reviewers.map(task => task.id),
  }
  const large = { ...definition, tasks: [...workers, ...reviewers, final] }
  assert.equal(large.tasks.length, workflowLimits.tasks)
  assert.equal(definitionSchema.safeParse(large).success, true)
  const oversized = structuredClone(large)
  oversized.tasks.push({ ...final, id: 'another-review' })
  assert.equal(definitionSchema.safeParse(oversized).success, false)
  reviewers[0].dependsOn.pop()
  assert.equal(definitionSchema.safeParse(large).success, false, 'every worker must have a review path')
})

test('Schedules parallel tasks, hands off sources, and checks verification before completing', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'omnicog-test-'))
  const prompts: string[] = []
  let releaseWorkers!: () => void
  const workers = new Promise<void>(resolve => { releaseWorkers = resolve })
  let pass = false
  const provider = createServer(async (request, response) => {
    if (request.url !== '/v1/chat/completions') return response.writeHead(404).end()
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    const { messages } = JSON.parse(Buffer.concat(chunks).toString())
    const input = String(messages[0].content)
    prompts.push(input)
    if (!input.includes('You are a verifier')) await workers
    const text = input.includes('You are a verifier')
      ? JSON.stringify({ passed: pass, report: pass ? 'Reviewed and verified.' : 'Review could not verify this.' })
      : 'Evidence from worker.'
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      choices: [{ message: { content: text } }],
    }))
  })
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve))
  const running = await serve(directory)
  const rpc = <T,>(path: string, payload?: unknown) => call<T>(path, payload, running.socketPath)
  try {
    const address = provider.address()
    assert.ok(address && typeof address !== 'string')
    await rpc('/connect', {
      provider: { id: 'local', kind: 'compatible', name: 'Fixture', model: 'fixture', baseUrl: 'http://127.0.0.1:' + address.port + '/v1' },
      key: '',
    })
    const { runId } = await rpc<Result>('/command', {
      type: 'start', providerId: 'local',
      definition: { ...definition, sources: [{ name: 'evidence.md', text: 'Attachment context.' }] },
    })
    assert.ok(runId)
    const findRun = async () => (await rpc<Snapshot>('/snapshot')).runs.find(run => run.id === runId)!
    for (let attempt = 0; attempt < 100 && prompts.length < 2; attempt += 1) await sleep(12)
    assert.equal(prompts.length, 2, 'both workers must start before releasing the fixture')
    assert.ok(prompts.every(prompt => prompt.includes('Attachment context.')))
    assert.equal((await findRun()).tasks.verify.status, 'queued')
    releaseWorkers()
    for (let attempt = 0; attempt < 100 && (await findRun()).status !== 'paused'; attempt += 1) await sleep(12)
    const paused = await findRun()
    assert.equal(paused.status, 'paused')
    assert.equal(paused.tasks.verify.status, 'blocked')
    assert.match(prompts[2], /Evidence from worker/)
    pass = true
    await rpc('/command', { type: 'control', runId, action: 'resume' })
    for (let attempt = 0; attempt < 100 && (await findRun()).status !== 'complete'; attempt += 1) await sleep(12)
    const completed = await findRun()
    assert.equal(completed.status, 'complete')
    assert.equal(completed.tasks.verify.attempt, 2)
    assert.equal(completed.tasks.investigate.attempt, 1)
    assert.equal(completed.tasks.verify.verified, true)
  } finally {
    releaseWorkers()
    running.server.closeAllConnections()
    provider.closeAllConnections()
    await Promise.all([
      new Promise<void>(resolve => running.server.close(() => resolve())),
      new Promise<void>(resolve => provider.close(() => resolve())),
    ])
    running.store.db.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('Recovered runs pause unfinished tasks without losing completed work', () => {
  const store = new Store(':memory:')
  try {
    store.saveRun({
      id: 'interrupted', revision: 1, status: 'running', definition, createdAt: new Date().toISOString(), messages: [],
      tasks: {
        investigate: { status: 'complete', attempt: 1, output: 'Keep this.' },
        tests: { status: 'running', attempt: 1 },
        verify: { status: 'queued', attempt: 0 },
      },
    })
    new Engine(store)
    const run = store.getRun('interrupted')
    assert.equal(run?.status, 'paused')
    assert.equal(run.tasks.investigate.output, 'Keep this.')
    assert.equal(run.tasks.tests.status, 'interrupted')
    assert.equal(run.tasks.verify.status, 'queued')
  } finally { store.db.close() }
})

test('Retry archives the affected reports, reruns downstream verification, and preserves independent work', async () => {
  const store = new Store(':memory:')
  const engine = new Engine(store)
  const seen: string[] = []
  const fixture = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    const prompt: string = JSON.parse(Buffer.concat(chunks).toString()).messages[0].content
    const id = prompt.match(/Your agent ID is ([\w-]+)\./)![1]
    seen.push(id)
    const guidance = prompt.includes('Use the current catalog entry.')
    const answer = id === 'lookup' ? (guidance ? 'CURRENT' : 'RETIRED')
      : id === 'other' ? 'UNCHANGED'
      : id === 'batch' ? JSON.stringify({ passed: true, report: prompt.includes('CURRENT') ? 'BATCH CURRENT' : 'BATCH RETIRED' })
      : prompt.includes('BATCH CURRENT') && prompt.includes('UNCHANGED')
        ? JSON.stringify({ passed: true, report: 'Final check passed.' })
        : JSON.stringify({ passed: false, report: 'The batch cited a retired entry.' })
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: answer } }] }))
  })
  await new Promise<void>(resolve => fixture.listen(0, '127.0.0.1', resolve))
  const address = fixture.address()
  assert.ok(address && typeof address !== 'string')
  const provider = { id: 'retry-fixture', name: 'Retry fixture', kind: 'compatible' as const, model: 'fixture', baseUrl: `http://127.0.0.1:${address.port}/v1` }
  store.saveProvider(provider)
  const plan = definitionSchema.parse({ ...definition, tasks: [
    { id: 'lookup', title: 'Look up entry', role: 'worker', brief: 'Collect a catalog entry.', dependsOn: [] },
    { id: 'other', title: 'Independent record', role: 'worker', brief: 'Collect an independent record.', dependsOn: [] },
    { id: 'batch', title: 'Review batch', role: 'verifier', brief: 'Review the supplied entry.', dependsOn: ['lookup'] },
    { id: 'final', title: 'Confirm both results', role: 'verifier', brief: 'Check the approved entries.', dependsOn: ['batch', 'other'] },
  ] })
  try {
    const { runId } = await engine.command({ type: 'start', definition: plan, providerId: provider.id })
    assert.ok(runId)
    async function waitFor(state: 'paused' | 'complete') {
      for (const end = Date.now() + 3000; Date.now() < end;) {
        const current = store.getRun(runId!)!
        if (current.status === state) return current
        await sleep(15)
      }
      assert.fail(`Workflow did not become ${state}.`)
    }
    const before = await waitFor('paused')
    assert.equal(before.tasks.final.verified, false)
    assert.equal(before.tasks.batch.verified, true)
    await engine.command({ type: 'retryTask', runId, taskId: 'lookup' })
    await assert.rejects(engine.command({ type: 'retryTask', runId, taskId: 'lookup' }), /already run/)
    const queued = store.getRun(runId)!
    assert.equal(queued.status, 'paused')
    assert.deepEqual(queued.tasks.other, before.tasks.other)
    for (const id of ['lookup', 'batch', 'final']) {
      const task = queued.tasks[id]
      assert.equal(task.status, 'queued')
      assert.equal(task.output, undefined)
      assert.equal(task.verified, undefined)
      assert.equal(task.previousAttempts?.[0].output, before.tasks[id].output)
      assert.equal(task.previousAttempts?.length, 1)
      assert.equal(task.previousAttempts?.[0].verified, before.tasks[id].verified)
    }
    assert.match(queued.messages.at(-1)!.text, /2 dependent tasks/)
    await engine.command({ type: 'steer', runId, taskId: 'lookup', message: 'Use the current catalog entry.' })
    await engine.command({ type: 'control', runId, action: 'resume' })
    const done = await waitFor('complete')
    assert.equal(done.tasks.lookup.output, 'CURRENT')
    assert.equal(done.tasks.lookup.previousAttempts?.[0].output, 'RETIRED')
    assert.equal(done.tasks.final.verified, true)
    assert.equal(done.tasks.final.attempt, 2)
    assert.equal(done.tasks.other.attempt, 1)
    assert.equal(seen.length, 7)
    await assert.rejects(engine.command({ type: 'retryTask', runId, taskId: 'lookup' }), /Pause/)
  } finally {
    await engine.close()
    fixture.closeAllConnections()
    await new Promise<void>(resolve => fixture.close(() => resolve()))
    store.db.close()
  }
})

test('A named worker waits for a peer handoff, wakes, and passes its evidence to the verifier', async () => {
  const store = new Store(':memory:')
  const engine = new Engine(store)
  let release!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  let alphaTurns = 0
  const operatorNote = 'Use the approved source label QV-304.'
  const coordinatorNote = 'Recruit an agent to review terminology.'
  const verifierNote = 'Check that each finding has a source.'
  const prompts: string[] = []
  const fixture = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    const { messages } = JSON.parse(Buffer.concat(chunks).toString())
    const prompt = String(messages[0].content)
    prompts.push(prompt)
    let output: unknown
    if (prompt.startsWith('Determine whether the user explicitly specifies')) {
      output = { teamSize: null }
    } else if (prompt.startsWith('Recruit a small swarm')) {
      output = { name: 'Peer handoff', briefing: 'I recruited Alpha and Beta.', workers: [
        { agent: 'Alpha', title: 'Summarize', brief: 'Summarize the evidence.' },
        { agent: 'Beta', title: 'Find the evidence', brief: 'Find evidence and send it to Alpha.' },
      ] }
    } else if (prompt.startsWith('You coordinate a live team')) {
      output = { reply: 'I am adding Gamma to check the terminology.', recruit: { agent: 'Gamma', title: 'Terminology', brief: 'Review terminology.' } }
    } else if (prompt.includes('Brief: Summarize')) {
      alphaTurns += 1
      output = alphaTurns === 1
        ? { action: 'wait', report: 'Waiting for evidence.', messages: [{ to: 'agent-2', text: 'Please send the evidence.' }] }
        : { action: 'report', report: 'Synthesis after the handoff.' }
    } else if (prompt.includes('Brief: Find evidence')) {
      await hold
      output = { action: 'report', report: 'Evidence ready.', messages: [{ to: 'agent-1', text: 'Here is the verified source.' }] }
    } else if (prompt.includes('Brief: Review terminology')) {
      output = { action: 'report', report: 'Terminology reviewed.' }
    } else {
      output = { passed: true, report: 'Reviewed the Alpha, Beta, and Gamma findings.' }
    }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      choices: [{ message: { content: JSON.stringify(output) } }],
    }))
  })
  await new Promise<void>(resolve => fixture.listen(0, '127.0.0.1', resolve))
  try {
    const address = fixture.address()
    assert.ok(address && typeof address !== 'string')
    store.saveProvider({ id: 'fixture', name: 'Fixture', kind: 'compatible', model: 'fixture', baseUrl: 'http://127.0.0.1:' + address.port })
    const { runId } = await engine.command({ type: 'launchSwarm', objective: 'Summarize the evidence.', providerId: 'fixture' })
    assert.ok(runId)
    for (let attempt = 0; attempt < 100 && store.getRun(runId)?.tasks['agent-1'].status !== 'waiting'; attempt += 1) await sleep(10)
    const waiting = store.getRun(runId)!
    assert.equal(waiting.mode, 'swarm')
    assert.equal(waiting.tasks['agent-1'].status, 'waiting')
    assert.equal(waiting.tasks['agent-2'].status, 'running')
    assert.deepEqual(waiting.definition.tasks[0].dependsOn, [])
    await engine.command({ type: 'swarmMessage', runId, recipient: 'coordinator', message: coordinatorNote })
    assert.ok(store.getRun(runId)?.definition.tasks.some(task => task.agent === 'Gamma'))
    await engine.command({ type: 'swarmMessage', runId, recipient: 'agent-2', message: operatorNote })
    await engine.command({ type: 'swarmMessage', runId, recipient: 'verifier', message: verifierNote, submissionId: randomUUID() })
    release()
    for (let attempt = 0; attempt < 100 && store.getRun(runId)?.status !== 'complete'; attempt += 1) await sleep(12)
    const complete = store.getRun(runId)!
    assert.equal(complete.status, 'complete')
    assert.equal(complete.tasks['agent-1'].attempt, 2)
    const workerPrompts = prompts.filter(prompt => prompt.includes('Brief: Find evidence'))
    assert.equal(workerPrompts.length, 2)
    assert.ok(!workerPrompts[0].includes(operatorNote))
    assert.ok(workerPrompts[1].includes(operatorNote))
    assert.ok(!workerPrompts[1].includes(verifierNote))
    const note = complete.messages.find(message => message.text === operatorNote)!
    assert.deepEqual(complete.tasks['agent-2'].operatorEvidence, [note.id])
    const reviewPrompt = prompts.find(prompt => prompt.startsWith('You are a verifier'))!
    const provenance = reviewPrompt.split('\n').find(line => line.startsWith('Dependency operator messages: '))!
    assert.deepEqual(JSON.parse(provenance.slice('Dependency operator messages: '.length)), [
      { id: note.id, at: note.at, to: 'agent-2', text: operatorNote, excerpt: false },
    ])
    const timelinePrefix = 'Dependency interaction history: '
    const timeline = JSON.parse(reviewPrompt.split('\n').find(line => line.startsWith(timelinePrefix))!.slice(timelinePrefix.length))
    assert.equal(timeline.length, 1)
    assert.equal(timeline[0].agent, 'agent-2')
    assert.equal(timeline[0].operatorMessage, note.id)
    assert.ok(timeline[0].states.some((event: { state: string }) => event.state === 'complete'))
    assert.ok(timeline[0].workerPosts.some((entry: { id: number; text: string }) => entry.id > note.id && entry.text === 'Evidence ready.'))
    assert.ok(reviewPrompt.includes('Operator messages addressed to you: ' + JSON.stringify([{ from: 'you', text: verifierNote }])))
    assert.ok(prompts.some(prompt => prompt.includes('Brief: Summarize') && prompt.includes('Here is the verified source.')))
    assert.ok(complete.messages.some(message => message.from === 'agent-2' && message.to === 'agent-1'))
    assert.ok(complete.messages.some(message => message.from === 'coordinator' && message.to === 'you' && message.text.includes('Gamma findings')))
  } finally {
    release()
    fixture.closeAllConnections()
    await new Promise<void>(resolve => fixture.close(() => resolve()))
    store.db.close()
  }
})

test('Changing a worker model and retiring another preserves evidence and the pause state', async () => {
  const store = new Store(':memory:')
  try {
    const engine = new Engine(store)
    store.saveProvider({ id: 'other', name: 'Second model', kind: 'compatible', model: 'other', baseUrl: 'http://127.0.0.1:9191' })
    store.saveRun({
      id: 'team', revision: 1, status: 'paused', pauseReason: 'user', mode: 'swarm',
      definition, createdAt: new Date().toISOString(), messages: [],
      tasks: {
        investigate: { status: 'complete', attempt: 1, output: 'Original work.' },
        tests: { status: 'waiting', attempt: 1, output: 'Earlier findings.' },
        verify: { status: 'queued', attempt: 0 },
      },
    })
    await engine.command({ type: 'agentControl', runId: 'team', taskId: 'tests', action: 'model', providerId: 'other' })
    const changed = store.getRun('team')!
    assert.equal(changed.status, 'paused')
    assert.equal(changed.definition.tasks.find(task => task.id === 'tests')?.providerId, 'other')
    assert.equal(changed.tasks.tests.status, 'queued')
    assert.equal(changed.tasks.tests.output, 'Earlier findings.')
    await engine.command({ type: 'agentControl', runId: 'team', taskId: 'investigate', action: 'retire' })
    const retired = store.getRun('team')!
    assert.equal(retired.tasks.investigate.status, 'retired')
    assert.equal(retired.tasks.investigate.output, 'Original work.')
    await assert.rejects(engine.command({ type: 'agentControl', runId: 'team', taskId: 'tests', action: 'retire' }), /last worker/)
  } finally { store.db.close() }
})

test('Paused agent settings update instructions and model together, reject stale edits, and support verifier settings', async () => {
  const store = new Store(':memory:')
  const engine = new Engine(store)
  try {
    store.saveProvider({ id: 'other', name: 'Other model', kind: 'compatible', model: 'other', baseUrl: 'http://127.0.0.1:9191' })
    store.saveRun({ id: 'editable-team', revision: 1, status: 'paused', pauseReason: 'user', mode: 'swarm', definition: structuredClone(definition), createdAt: new Date().toISOString(), messages: [],
      tasks: { investigate: { status: 'complete', attempt: 1, output: 'Original work.' }, tests: { status: 'blocked', attempt: 1, error: 'Old model rejected key' }, verify: { status: 'queued', attempt: 0 } } })
    const change = { type: 'agentControl', runId: 'editable-team', taskId: 'tests', action: 'configure', providerId: 'other', agent: 'Ada', brief: 'Write a careful greeting.', revision: 1 } as const
    await engine.command(change)
    const run = store.getRun('editable-team')!
    assert.equal(run.status, 'paused')
    assert.equal(run.definition.tasks.find(t => t.id === 'tests')?.brief, 'Write a careful greeting.')
    assert.equal(run.definition.tasks.find(t => t.id === 'tests')?.agent, 'Ada')
    assert.equal(run.tasks.tests.error, undefined)
    assert.equal(run.tasks.tests.status, 'queued')
    await assert.rejects(engine.command(change), /swarm changed/)
    await engine.command({ ...change, taskId: 'verify', agent: 'Reviewer', revision: run.revision })
    assert.equal(store.getRun(run.id)?.definition.tasks.find(t => t.id === 'verify')?.providerId, 'other')
  } finally { await engine.close(); store.db.close() }
})
