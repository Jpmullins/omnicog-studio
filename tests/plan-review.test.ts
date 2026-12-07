import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { createServer } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import test from 'node:test'
import { Engine } from '../src/daemon/engine.js'
import { Store } from '../src/daemon/store.js'
import type { ResearchReader } from "@omnicog/core/shared/research"

test('Reviewed rosters wait for approval and execute only the approved edits', { timeout: 10_000 }, async () => {
  const store = new Store(':memory:')
  const released: string[] = []
  let reads = 0
  const research: ResearchReader = async () => { reads += 1; throw new Error('This test should not read a site.') }
  research.releaseGrant = id => { released.push(id) }
  const engine = new Engine(store, undefined, research)
  const calls: { model: string; prompt: string }[] = []
  const revisions: unknown[] = []
  const revisionEvents = new EventEmitter()
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    const { model, messages } = JSON.parse(Buffer.concat(chunks).toString())
    const prompt: string = messages[0].content
    calls.push({ model, prompt })
    if (prompt.startsWith('Revise a single assignment') && prompt.includes('Hold this suggestion until canceled.')) {
      revisionEvents.emit('request')
      return
    }
    const answer = prompt.startsWith('Revise a single assignment') ? revisions.shift()
      : prompt.startsWith('Determine whether the user explicitly specifies') ? { teamSize: null } : prompt.startsWith('Recruit a small swarm') ? {
      name: 'Evidence team', briefing: 'Two independent reports and a review.',
      workers: [{ agent: 'Scout', title: 'Scout', brief: 'Original assignment.', lane: 'First' },
        { agent: 'Analyst', title: 'Check context', brief: 'Second assignment.', lane: null, codingIntent: null }],
    } : prompt.startsWith('Plan an Omnicog swarm for a CSV') ? {
      name: 'Catalog', briefing: 'One assignment per row.', workerTitle: 'Extract code', rowBrief: 'Return the row code.',
      batchBrief: 'Check row codes.', finalBrief: 'Check coverage.',
    } : prompt.includes('You are a verifier') ? { passed: true, report: 'Verified evidence.' }
      : { action: 'report', report: 'Observed evidence.' }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  for (const id of ['planner', 'worker-model', 'review-model']) {
    store.saveProvider({ id, name: id, kind: 'compatible', model: id, baseUrl: 'http://127.0.0.1:' + address.port + '/v1' })
  }
  try {
    const { swarmPlan } = await engine.command({ type: 'launchSwarm', providerId: 'planner', objective: 'Study the evidence.',
      reviewOnly: true, topology: 'lanes', teamSize: 2, assignmentModels: { reviewer: { kind: 'provider', providerId: 'review-model' } } })
    assert.ok(swarmPlan)
    assert.equal(swarmPlan.topology, 'lanes')
    assert.deepEqual(swarmPlan.definition.tasks.map(task => task.id), ['agent-1', 'agent-2', 'verifier'])
    assert.equal(store.listRuns().length, 0)
    assert.equal(calls.length, 1)
    swarmPlan.definition.tasks[1].brief = 'A caller cannot modify the server plan through its copy.'

    const approval = { type: 'startReviewedSwarm', planId: swarmPlan.id, edits: [] } as const
    await assert.rejects(engine.command({ ...approval, edits: [{ id: 'outside', brief: 'External assignment' }] }), /outside the reviewed plan/)
    await assert.rejects(engine.command({ ...approval, edits: [{ id: 'verifier', providerId: 'worker-model' }] }), /model selected in the swarm configuration/)
    await assert.rejects(engine.command({ ...approval, edits: [{ id: 'agent-1', workerId: randomUUID() }] }), /assignment.s work pool/)
    assert.equal(store.listRuns().length, 0)

    const revise = { type: 'suggestAssignmentRevision', planId: swarmPlan.id, taskId: 'agent-1', request: 'Ask for a precise evidence summary.',
      current: { title: 'Edited assignment', brief: 'Manual draft brief.' } } as const
    await assert.rejects(engine.command({ ...revise, taskId: 'outside' }), /Choose an assignment in the reviewed plan/)
    revisions.push({ workerId: randomUUID(), brief: 'Become a different executor.' }, { title: 'Edited assignment', brief: 'Approved replacement brief.' })
    const suggestion = (await engine.command(revise)).assignmentRevision
    assert.deepEqual(suggestion, { brief: 'Approved replacement brief.' })
    const revisionCalls = calls.filter(call => call.prompt.startsWith('Revise a single assignment'))
    assert.equal(revisionCalls.length, 2)
    assert.ok(revisionCalls.every(call => call.model === 'planner' && call.prompt.includes('Manual draft brief.')
      && call.prompt.includes(revise.request) && !call.prompt.includes('A caller cannot modify the server plan')))

    revisions.push({ brief: 'Unaccepted suggestion should never run.' })
    const unused = await engine.command({ ...revise, taskId: 'agent-2', current: {} })
    assert.ok(unused.assignmentRevision)
    assert.equal(store.listRuns().length, 0)

    const { runId } = await engine.command({ ...approval, edits: [{ id: 'agent-1', ...revise.current, ...suggestion,
      agent: 'First specialist', lane: 'Shared', providerId: 'worker-model' }] })
    assert.ok(runId)
    await assert.rejects(engine.command({ ...approval, edits: [] }), /plan is no longer available/)
    for (const end = Date.now() + 3500; store.getRun(runId)?.status === 'running' && Date.now() < end;) await sleep(15)
    const run = store.getRun(runId)!
    assert.equal(run.status, 'complete')
    assert.equal(run.topology, 'lanes')
    assert.equal(run.messages[1].text, 'I started the reviewed plan.')
    assert.equal(run.definition.tasks[0].lane, 'Shared')
    assert.equal(run.definition.tasks[0].title, 'Edited assignment')
    assert.equal(run.definition.tasks[1].brief, 'Second assignment.')
    assert.equal(run.definition.tasks[1].lane, undefined)
    assert.deepEqual(run.definition.tasks[2].dependsOn, ['agent-1', 'agent-2'])
    assert.deepEqual(run.revisedBriefs, ['agent-1'])
    assert.ok(calls.some(call => call.model === 'worker-model' && call.prompt.includes('Your name is First specialist.') &&
      call.prompt.includes('Brief: Approved replacement brief.')))
    const verification = calls.find(call => call.model === 'review-model' && call.prompt.includes('You are a verifier'))
    assert.ok(verification)
    assert.ok(verification.prompt.includes('Approved dependency briefs: ' + JSON.stringify([{ task: 'agent-1', brief: 'Approved replacement brief.' }])))
    assert.ok(!verification.prompt.includes('Unaccepted suggestion should never run.'))
    assert.equal(calls.filter(call => call.prompt.startsWith('Recruit a small swarm')).length, 1)
    assert.equal(store.listRuns().length, 1)

    const grant = randomUUID()
    const signed = await engine.command({ type: 'launchSwarm', reviewOnly: true, providerId: 'planner',
      objective: 'Review this signed-in source.', research: { signedIn: true, seeds: ['https://example.org/'] }, researchGrant: grant })
    assert.ok(signed.swarmPlan)
    assert.ok(!JSON.stringify(signed.swarmPlan).includes(grant))
    assert.equal(reads, 0)
    const signedPlanId = signed.swarmPlan.id
    const pendingRevision = once(revisionEvents, 'request')
    const hold = engine.command({ type: 'suggestAssignmentRevision', planId: signedPlanId, taskId: 'agent-1',
      current: {}, request: 'Hold this suggestion until canceled.' })
    const canceled = assert.rejects(hold, /plan is no longer available/)
    await pendingRevision
    await assert.rejects(engine.command({ type: 'startReviewedSwarm', planId: signedPlanId, edits: [] }), /current assignment revision/)
    await engine.command({ type: 'discardSwarmPlan', planId: signed.swarmPlan.id })
    await canceled
    assert.deepEqual(released, [grant])
    await assert.rejects(engine.command({ type: 'startReviewedSwarm', planId: signed.swarmPlan.id, edits: [] }), /plan is no longer available/)

    const privateCodes = ['csv-source-code-violet', 'csv-source-code-amber']
    const csv = await engine.command({ type: 'launchCsvSwarm', reviewOnly: true, providerId: 'planner',
      objective: 'Extract every code.', file: { name: 'catalog.csv', text: ['Code', ...privateCodes].join('\n') } })
    assert.ok(csv.swarmPlan)
    assert.equal(csv.swarmPlan.fixedLanes, true)
    assert.equal(csv.swarmPlan.definition.tasks.length, 4)
    for (const code of privateCodes) assert.ok(!JSON.stringify(csv.swarmPlan).includes(code))
    revisions.push({ brief: 'Review each input record for the exact code.' })
    const revisedCsv = await engine.command({ type: 'suggestAssignmentRevision', planId: csv.swarmPlan.id, taskId: 'batch-review-1',
      current: {}, request: 'Check codes precisely.' })
    assert.ok(revisedCsv.assignmentRevision)
    const csvRevisionPrompt = calls.at(-1)!.prompt
    assert.match(csvRevisionPrompt, /CSV columns are \["Code"\]/)
    for (const code of privateCodes) assert.ok(!csvRevisionPrompt.includes(code))
    await engine.command({ type: 'discardSwarmPlan', planId: csv.swarmPlan.id })
    assert.equal(store.listRuns().length, 1)
  } finally {
    await engine.close()
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    store.db.close()
  }
})
