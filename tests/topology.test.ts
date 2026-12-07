import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import test from 'node:test'
import type { Run } from '../src/shared/protocol.js'
import { Engine } from '../src/daemon/engine.js'
import { Store } from '../src/daemon/store.js'
import { addToTeam, makeTeam, post, workerRecipients } from '../src/daemon/swarm.js'

const roster = {
  name: 'Topology exercise', briefing: 'I assigned two workers.', workers: [
    { agent: 'Cedar', title: 'Collect', brief: 'Collect the seed evidence.', lane: 'Research' },
    { agent: 'Juniper', title: 'Transform', brief: 'Transform the supplied evidence.', lane: 'Analysis' },
  ],
}

test('Routing constrains the real message board and recruiting a pipeline stage extends its dependencies', () => {
  const tasks = makeTeam('Route requests', roster, 'lanes').tasks
  const run: Run = { id: 'lanes', definition: makeTeam('Route requests', roster, 'lanes'), revision: 1, status: 'running',
    createdAt: new Date().toISOString(), messages: [], mode: 'swarm', topology: 'lanes',
    tasks: Object.fromEntries(tasks.map(task => [task.id, { status: 'queued', attempt: 0 }])) }
  const teammate = addToTeam(run, { agent: 'Aspen', title: 'Review', brief: 'Review evidence.', lane: 'research' })
  assert.deepEqual(workerRecipients(run, tasks[0]), ['coordinator', teammate.id])
  assert.equal(post(run, 'agent-1', 'agent-2', 'Cross-lane post'), false)
  assert.equal(post(run, 'agent-1', 'all', 'Cross-lane broadcast'), false)
  assert.equal(post(run, 'agent-1', teammate.id, 'Same-lane post'), true)
  run.topology = 'hub'
  assert.equal(post(run, 'agent-1', teammate.id, 'Hub peer post'), false)
  assert.equal(post(run, 'agent-1', 'coordinator', 'Route via coordinator'), true)
  assert.equal(post(run, 'coordinator', 'agent-2', 'Relayed post'), true)
  assert.deepEqual(run.messages.map(message => message.text), ['Same-lane post', 'Route via coordinator', 'Relayed post'])

  run.topology = 'pipeline'
  run.definition = makeTeam('Chain reports', roster, 'pipeline')
  delete run.tasks[teammate.id]
  const stage = addToTeam(run, { agent: 'Aspen', title: 'Review', brief: 'Review both reports.' })
  assert.deepEqual(run.definition.tasks[1].dependsOn, ['agent-1'])
  assert.deepEqual(stage.dependsOn, ['agent-1', 'agent-2'])
  assert.deepEqual(run.definition.tasks.at(-1)?.dependsOn, ['agent-1', 'agent-2', stage.id])
  assert.equal(post(run, 'agent-1', stage.id, 'Skip the next stage'), false)
  assert.equal(post(run, 'agent-1', 'agent-2', 'Handoff to next stage'), true)
})

test('Pipeline stages consume earlier reports and the hub coordinator answers a waiting agent', { timeout: 10_000 }, async () => {
  const store = new Store(':memory:')
  const engine = new Engine(store)
  const prompts: string[] = []
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const fixture = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    const prompt = String(JSON.parse(Buffer.concat(chunks).toString()).messages[0].content)
    prompts.push(prompt)
    let answer: unknown
    if (prompt.startsWith('Determine whether the user explicitly specifies')) {
      answer = { teamSize: null }
    } else if (prompt.startsWith('Recruit a small swarm')) {
      answer = { ...roster, topology: 'mesh' }
    } else if (prompt.startsWith('You coordinate a live team')) {
      answer = { reply: 'I found the seed in the other report.', handoff: { to: 'agent-1', text: 'The supplied seed is 19.' } }
    } else if (prompt.includes('You are a verifier')) {
      answer = { passed: true, report: 'Verified the two reports.' }
    } else if (prompt.includes('Pipeline evidence')) {
      if (prompt.includes('Your agent ID is agent-1')) await held
      answer = { action: 'report', report: prompt.includes('Your agent ID is agent-1') ? 'Seed evidence 19.' : 'Transformed evidence 42.' }
    } else if (prompt.includes('Your agent ID is agent-1') && !prompt.includes('The supplied seed is 19.')) {
      answer = { action: 'wait', report: 'Need the seed.', messages: [
        { to: 'agent-2', text: 'A prohibited peer post.' }, { to: 'coordinator', text: 'What value did Juniper find?' },
      ] }
    } else answer = { action: 'report', report: 'Seed confirmed as 19.' }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }))
  })
  await new Promise<void>(resolve => fixture.listen(0, '127.0.0.1', resolve))
  const address = fixture.address()
  assert.ok(address && typeof address !== 'string')
  store.saveProvider({ id: 'fixture', name: 'Fixture', model: 'fixture', kind: 'compatible', baseUrl: `http://127.0.0.1:${address.port}/v1` })
  async function runUntil(id: string, condition: (run: Run) => boolean) {
    const deadline = Date.now() + 3000
    for (;;) {
      const run = store.getRun(id)!
      if (condition(run)) return run
      assert.ok(Date.now() < deadline, `Timed out with status ${run.status}.`)
      await sleep(20)
    }
  }
  try {
    const pipeline = await engine.command({ type: 'launchSwarm', providerId: 'fixture', objective: 'Pipeline evidence', topology: 'pipeline' })
    assert.ok(pipeline.runId)
    const firstStage = await runUntil(pipeline.runId, run => run.tasks['agent-1'].status === 'running')
    assert.equal(firstStage.topology, 'pipeline', 'explicit selection takes precedence over the model suggestion')
    assert.equal(firstStage.tasks['agent-2'].status, 'queued')
    await assert.rejects(engine.command({ type: 'swarmRouting', runId: pipeline.runId, routing: 'hub' }), /execution order/)
    release()
    const chained = await runUntil(pipeline.runId, run => run.status === 'complete')
    assert.ok(prompts.some(prompt => prompt.includes('Your agent ID is agent-2') && prompt.includes('Seed evidence 19.')))
    assert.equal(chained.tasks.verifier.verified, true)

    const hub = await engine.command({ type: 'launchSwarm', providerId: 'fixture', objective: 'Hub evidence', topology: 'hub' })
    assert.ok(hub.runId)
    const routed = await runUntil(hub.runId, run => run.status === 'complete')
    assert.equal(routed.tasks['agent-1'].attempt, 2)
    assert.equal(routed.tasks.verifier.verified, true)
    assert.equal(routed.messages.some(message => message.text === 'A prohibited peer post.'), false)
    assert.ok(routed.messages.some(message => message.from === 'coordinator' && message.to === 'agent-1' && message.text === 'The supplied seed is 19.'))
    assert.ok(prompts.some(prompt => prompt.includes('Waiting agent requests') && prompt.includes('What value did Juniper find?')))
  } finally {
    release()
    await engine.close()
    fixture.closeAllConnections()
    await new Promise<void>(resolve => fixture.close(() => resolve()))
    store.db.close()
  }
})
