import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import test from 'node:test'
import { Engine } from '../src/daemon/engine.js'
import { isGroupReview, isSectionReview, planGroupedSwarm } from '../src/daemon/grouped-swarm.js'
import { Store } from '../src/daemon/store.js'
import { addToTeam, post, workerRecipients } from '../src/daemon/swarm.js'
import { commandSchema, definitionSchema, workflowLimits } from '../src/shared/protocol.js'
import type { Definition, Run } from '../src/shared/protocol.js'
import { swarmTeamLimits } from "@omnicog/core/shared/topology"

function outsidePlan(count: number) {
  return {
    name: 'Grouped experiment', briefing: 'I split the experiment into distinct groups.', topology: 'mesh',
    finalBrief: 'Confirm the experiment was reviewed end to end.',
    sections: Array.from({ length: Math.min(4, Math.ceil(count / 8)) }, (_, index) => ['Team ' + (index + 1),
      'Partition ' + (index + 1), 'Check the reports from this partition.']),
  }
}

function insidePlan(prompt: string) {
  const [_, low, high] = prompt.match(/Use slots (\d+) through (\d+) exactly once/)!
  const workers = Array.from({ length: Number(high) - Number(low) + 1 }, (_, index): [number, string, string] => {
    const slot = Number(low) + index
    return [slot, `Scan compartment ${slot}`, `Report findings from compartment ${slot}.`]
  })
  return { label: 'Group from slot ' + low, workers }
}

function scopes(prompt: string) {
  const ranges = JSON.parse(prompt.match(/Assigned groups and their inclusive worker slots: (.*)/)![1]) as [number, number, number][]
  return ranges.map(([group, first, last]) => [group, 'Scope for group ' + group, `Investigate compartments ${first} through ${last}.`] as const)
}

function groupedRun(definition: Definition): Run {
  return { id: 'lanes', definition, revision: 1, status: 'running', messages: [], createdAt: new Date().toISOString(), mode: 'swarm',
    groupedPlan: true, topology: 'lanes', tasks: Object.fromEntries(definition.tasks.map(task => [task.id, { status: 'queued', attempt: 0 }])) }
}

test('An objective can size a flat or grouped swarm while an explicit setting takes precedence', { timeout: 10_000 }, async () => {
  const store = new Store(':memory:')
  const engine = new Engine(store, undefined, async () => { throw new Error('A plan must not browse.') })
  const prompts: string[] = []
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    const prompt: string = JSON.parse(Buffer.concat(chunks).toString()).messages[0].content
    prompts.push(prompt)
    let answer: unknown
    if (prompt.startsWith('Plan a large')) answer = outsidePlan(36)
    else if (prompt.startsWith('Recruit named agents')) answer = insidePlan(prompt)
    else if (prompt.includes('Use the configured worker count')) {
      const count = Number(prompt.match(/workers \(exactly (\d+)/)?.[1])
      answer = { ...outsidePlan(count), topology: 'parallel', workers: Array.from({ length: count }, (_, index) => ({
        agent: 'Worker ' + index, title: 'Review record ' + index, brief: 'Review separately numbered record ' + index,
      })) }
    } else if (prompt.includes('Leave optional grouping open')) answer = { teamSize: null }
    else if (prompt.includes('twelve hundred')) answer = { teamSize: 1200 }
    else if (prompt.includes('nine groups')) answer = { teamSize: 36, laneCount: 9 }
    else if (prompt.includes('one worker in each of three groups')) answer = { teamSize: 3, laneCount: 3 }
    else answer = { teamSize: 8, laneCount: 2 }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  store.saveProvider({ id: 'planner', name: 'Planner', kind: 'compatible', model: 'fixture', baseUrl: 'http://127.0.0.1:' + address.port + '/v1' })
  const base = { type: 'launchSwarm', providerId: 'planner', reviewOnly: true, topology: 'lanes' } as const
  const largeObjective = 'Recruit nine groups of four workers to review the numbered records.'
  const workers = (definition?: Definition) => definition?.tasks.filter(task => task.role === 'worker' && !task.purpose).length
  const laneSizes = (definition?: Definition) => {
    const lanes = new Map<string | undefined, number>()
    for (const task of definition?.tasks ?? []) if (task.role === 'worker' && !task.purpose) lanes.set(task.lane, (lanes.get(task.lane) ?? 0) + 1)
    return [...lanes.values()]
  }
  try {
    const { swarmPlan: flat } = await engine.command({ ...base, objective: 'Recruit two groups of four workers.' })
    assert.equal(workers(flat?.definition), 8)
    assert.deepEqual(laneSizes(flat?.definition), [4, 4])
    assert.equal(flat?.topology, 'lanes')
    assert.match(prompts.at(-1)!, /workers \(exactly 8 objects/)
    const { swarmPlan: small } = await engine.command({ ...base, objective: 'Recruit one worker in each of three groups.' })
    assert.equal(workers(small?.definition), 3)
    assert.deepEqual(laneSizes(small?.definition), [1, 1, 1])
    assert.match(prompts.at(-1)!, /workers \(exactly 3 objects/)
    const beforeGrouped = prompts.length
    const { swarmPlan: grouped } = await engine.command({ ...base, objective: largeObjective })
    assert.equal(workers(grouped?.definition), 36)
    assert.deepEqual(laneSizes(grouped?.definition), Array(9).fill(4))
    assert.equal(grouped?.fixedLanes, true)
    assert.ok(prompts[beforeGrouped + 1].startsWith('Plan a large'))
    const { swarmPlan: minimum } = await engine.command({ ...base, objective: 'Build a swarm of at least 10 distinct agents to review numbered records.' })
    assert.equal(workers(minimum?.definition), 10, 'A smaller model-generated count cannot weaken an explicit minimum')
    const { swarmPlan: openMinimum } = await engine.command({ ...base, objective: 'Build a swarm with at least 10 agents. Leave optional grouping open.' })
    assert.equal(workers(openMinimum?.definition), 10, 'An open model-generated count still preserves a clear minimum')
    const beforeOverride = prompts.length
    const { swarmPlan: override } = await engine.command({ ...base, objective: largeObjective, teamSize: 3 })
    assert.equal(workers(override?.definition), 3)
    assert.equal(prompts.length - beforeOverride, 1)
    assert.equal(override?.topology, 'lanes')
    const layout = ['Origin', null, 'Comparison']
    const { swarmPlan: reusedFlat } = await engine.command({ ...base, objective: 'Use the saved layout for another project.',
      teamSize: layout.length, workerLanes: layout })
    assert.deepEqual(reusedFlat?.definition.tasks.filter(task => task.role === 'worker').map(task => task.lane ?? null), layout)
    const savedGroupLanes = Array.from({ length: 36 }, (_, slot) => slot < 12 ? 'First' : slot < 28 ? 'Second' : 'Third')
    const { swarmPlan: reusedGroup } = await engine.command({ ...base, objective: 'Review the new project using the saved lanes.',
      teamSize: savedGroupLanes.length, workerLanes: savedGroupLanes })
    assert.deepEqual(reusedGroup?.definition.tasks.filter(task => task.role === 'worker').map(task => task.lane), savedGroupLanes)
    const beforeMismatch = prompts.length
    await assert.rejects(engine.command({ ...base, objective: 'Keep the saved lanes.', teamSize: 4, workerLanes: layout }), /original team size/)
    assert.equal(prompts.length, beforeMismatch)
    await assert.rejects(engine.command({ ...base, objective: 'Recruit twelve hundred workers.' }), /up to 896 workers/)
    await assert.rejects(engine.command({ ...base, objective: largeObjective, research: { seeds: ['https://example.com/'] } }), /up to 32 workers/)
    assert.equal(store.listRuns().length, 0)
    assert.equal(engine.planningSnapshot().length, 0)
  } finally {
    await engine.close()
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    store.db.close()
  }
})

test('Large planning refuses a duplicated slot and carries routing and reviews through a recruitment threshold', async () => {
  await assert.rejects(planGroupedSwarm('Scan the compartments', 40, 'lanes', 16, async prompt => {
    if (prompt.startsWith('Plan a large')) return JSON.stringify(outsidePlan(40))
    const plan = insidePlan(prompt)
    if (plan.workers[0][0] === 9) plan.workers[1][0] = 9
    return JSON.stringify(plan)
  }), /allotted slot in Team 2/)
  const plan = await planGroupedSwarm('Scan the compartments', 128, 'lanes', 16, async prompt =>
    JSON.stringify(prompt.startsWith('Plan a large') ? { ...outsidePlan(128), topology: 'parallel' } : insidePlan(prompt)))
  assert.equal(plan.topology, 'lanes')
  const workers = plan.definition.tasks.filter(task => task.role === 'worker')
  const reviews = plan.definition.tasks.filter(task => task.id.startsWith('group-review-'))
  assert.equal(workers.length, 128)
  assert.equal(reviews.length, 16)
  assert.deepEqual(reviews.flatMap(review => review.dependsOn), workers.map(task => task.id))
  assert.deepEqual(plan.definition.tasks.at(-1)?.dependsOn, reviews.map(task => task.id))
  const run = groupedRun(plan.definition)
  assert.equal(post(run, 'agent-1', 'agent-2', 'Same lane'), true)
  assert.equal(post(run, 'agent-1', 'agent-9', 'Different lane'), false)
  const first = addToTeam(run, { agent: 'Extra', title: 'Extra', lane: 'Extra', brief: 'Inspect more evidence.' })
  let sections = run.definition.tasks.filter(isSectionReview)
  assert.equal(first.id, 'agent-129')
  assert.deepEqual(sections.map(section => section.dependsOn.length), [8, 8, 1])
  assert.deepEqual(sections.at(-1)?.dependsOn, ['group-review-17'])
  const next = addToTeam(run, { agent: 'Next', title: 'Next', lane: 'Next', brief: 'Inspect the supplemental evidence.' })
  sections = run.definition.tasks.filter(isSectionReview)
  assert.equal(next.id, 'agent-130')
  assert.deepEqual(sections.at(-1)?.dependsOn, ['group-review-17', 'group-review-18'])
  assert.deepEqual(run.definition.tasks.at(-1)?.dependsOn, sections.map(section => section.id))
  assert.equal(definitionSchema.safeParse(run.definition).success, true)
})

test('The maximum free-form roster and its deliverable fit under the assignment limit with complete review coverage', async () => {
  const count = swarmTeamLimits.grouped
  const focusByGroup = new Map<number, string>()
  const plan = await planGroupedSwarm('Scan all numbered compartments.', count, 'lanes', 16, async prompt => {
    if (prompt.startsWith('Plan a large')) return JSON.stringify({ ...outsidePlan(count), deliverable: { title: 'Audit report', brief: 'Compile the reviews.' } })
    if (prompt.startsWith('Give each assigned group')) {
      const batch = scopes(prompt)
      for (const [group, , brief] of batch) {
        assert.ok(!focusByGroup.has(group))
        focusByGroup.set(group, brief)
      }
      return JSON.stringify([...batch].reverse())
    }
    const roster = insidePlan(prompt)
    const group = Math.ceil(roster.workers[0][0] / swarmTeamLimits.groupSize)
    assert.ok(prompt.includes(focusByGroup.get(group)!))
    return JSON.stringify(roster)
  })
  const { tasks } = plan.definition
  const groups = tasks.filter(isGroupReview)
  const sections = tasks.filter(isSectionReview)
  const workers = tasks.filter(task => task.role === 'worker' && !task.purpose)
  const assembly = tasks.find(task => task.purpose === 'deliverable')!
  assert.equal(workers.length, count)
  assert.equal(groups.length, 112)
  assert.equal(sections.length, 14)
  assert.equal(focusByGroup.size, groups.length)
  assert.equal(tasks.length, workflowLimits.tasks)
  assert.deepEqual(groups.flatMap(task => task.dependsOn), workers.map(task => task.id))
  assert.deepEqual(sections.flatMap(task => task.dependsOn), groups.map(task => task.id))
  assert.deepEqual(assembly.dependsOn, sections.map(task => task.id))
  assert.deepEqual(tasks.at(-1)?.dependsOn, [...assembly.dependsOn, assembly.id])
  assert.throws(() => addToTeam(groupedRun(plan.definition), { agent: 'Extra', title: 'Extra', brief: 'Inspect more evidence.' }), /maximum/)
})

test('Grouped scheduling checks pipeline handoffs and holds parallel reviews until the workers are done', { timeout: 45_000 }, async ({ signal }) => {
  const store = new Store(':memory:')
  const engine = new Engine(store)
  const prompts = new Map<string, string>()
  let unblock!: () => void
  const firstReview = new Promise<void>(resolve => { unblock = resolve })
  let unblockWorker!: () => void
  const lastWorker = new Promise<void>(resolve => { unblockWorker = resolve })
  let passParallel = false
  let waitingToCancel = 0
  let canceledRequests = 0
  const fixture = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    const prompt: string = JSON.parse(Buffer.concat(chunks).toString()).messages[0].content
    if (prompt.startsWith('Give each assigned group') && prompt.includes('Stop this outline')) {
      waitingToCancel += 1
      res.once('close', () => { canceledRequests += 1 })
      return
    }
    let answer: unknown
    if (prompt.startsWith('Plan a large')) answer = {
      ...outsidePlan(prompt.includes('Parallel coverage') ? 129 : 33), deliverable: prompt.includes('Parallel coverage') ? { title: 'Coverage report', brief: 'Summarize reviewed results.' } : null,
    }
    else if (prompt.startsWith('Give each assigned group')) answer = scopes(prompt)
    else if (prompt.startsWith('Recruit named agents')) answer = insidePlan(prompt)
    else {
      const id = prompt.match(/Your agent ID is ([\w-]+)\./)![1]
      prompts.set(id, prompt)
      if (id === 'group-review-1') await firstReview
      if (id === 'agent-129') await lastWorker
      answer = id === 'swarm-deliverable' ? 'Compiled coverage across the reviewed sections.'
        : id === 'verifier' || id.includes('-review-') ? { passed: true, report: 'Approved handoff ' + id }
        : { action: 'report', report: 'Findings for ' + id }
      if (id === 'verifier' && prompt.includes('Parallel coverage') && !passParallel) {
        answer = { passed: false, report: 'One group needs a corrected worker report.' }
      }
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      choices: [{ message: { content: typeof answer === 'string' ? answer : JSON.stringify(answer) } }],
    }))
  })
  await new Promise<void>(resolve => fixture.listen(0, '127.0.0.1', resolve))
  const address = fixture.address()
  assert.ok(address && typeof address !== 'string')
  for (const model of ['fixture', 'lane-model', 'assignment-model', 'review-model']) {
    store.saveProvider({ id: model, name: model, kind: 'compatible', model, baseUrl: `http://127.0.0.1:${address.port}/v1` })
  }
  async function waitFor(check: () => boolean) {
    while (!check()) await sleep(15, undefined, { signal })
  }
  try {
    const sources = [{ name: 'MCP compartment map', text: 'The current compartment map identifies group 1.' }]
    const { runId } = await engine.command({ type: 'launchSwarm', providerId: 'fixture', teamSize: 33,
      topology: 'pipeline', objective: 'Scan numbered compartments in order of stages.', sources })
    assert.ok(runId)
    await waitFor(() => prompts.has('group-review-1') || store.getRun(runId)?.status !== 'running')
    const before = store.getRun(runId)!
    assert.equal(before.topology, 'pipeline')
    assert.equal(before.tasks['group-review-1'].status, 'running')
    const next = before.definition.tasks.find(task => task.id === 'agent-7')!
    assert.deepEqual(next.dependsOn, ['group-review-1'])
    assert.equal(before.tasks[next.id].attempt, 0)
    assert.ok(workerRecipients(before, before.definition.tasks[0]).includes(next.id))
    assert.ok(!workerRecipients(before, before.definition.tasks[0]).includes('agent-14'))
    assert.throws(() => addToTeam(before, { agent: 'Extra', title: 'Extra', brief: 'Inspect more evidence.' }), /after verification/)
    unblock()
    await waitFor(() => store.getRun(runId)?.status !== 'running')
    const done = store.getRun(runId)!
    assert.equal(done.status, 'complete')
    assert.deepEqual(done.definition.sources, sources)
    assert.ok(prompts.get('agent-33')!.includes('Attached sources: ' + JSON.stringify(sources)))
    assert.ok(prompts.get('verifier')!.includes('Attached sources: ' + JSON.stringify(sources)))
    assert.equal(done.tasks.verifier.verified, true)
    assert.match(prompts.get('agent-7')!, /Approved handoff group-review-1/)
    assert.match(prompts.get('group-review-2')!, /Approved handoff group-review-1/)
    assert.match(prompts.get('verifier')!, /Approved handoff group-review-5/)
    assert.match(done.messages.at(-1)!.text, /Approved handoff verifier/)

    const planningId = randomUUID()
    const planning = { type: 'launchSwarm', planningId, providerId: 'fixture', teamSize: 129,
      objective: 'Stop this outline after the coordinator scopes the groups.' } as const
    const canceled = assert.rejects(engine.command(planning), /Swarm planning stopped/)
    await waitFor(() => waitingToCancel > 0)
    assert.ok(waitingToCancel > 0)
    assert.deepEqual(engine.planningSnapshot(), [{ id: planningId, phase: 'scopes', totalGroups: 17, completedGroups: 0 }])
    await assert.rejects(engine.command(planning), /already planning/)
    await engine.command({ type: 'cancelSwarmPlanning', planningId })
    await canceled
    await waitFor(() => canceledRequests >= waitingToCancel)
    assert.equal(canceledRequests, waitingToCancel)
    assert.deepEqual(engine.planningSnapshot(), [])
    assert.equal(store.listRuns().length, 1)

    prompts.clear()
    const reviewed = await engine.command({ type: 'launchSwarm', providerId: 'fixture', teamSize: 129, reviewOnly: true,
      topology: 'mesh', objective: 'Parallel coverage across numbered compartments.',
      assignmentModels: { reviewer: { kind: 'provider', providerId: 'review-model' } } })
    assert.ok(reviewed.swarmPlan?.fixedLanes)
    assert.equal(prompts.size, 0)
    const approval = { type: 'startReviewedSwarm', planId: reviewed.swarmPlan.id, edits: [{ id: 'agent-2', providerId: 'assignment-model' }] } as const
    const laneModel = { lane: 'Group from slot 1', route: { kind: 'provider', providerId: 'lane-model' } } as const
    await assert.rejects(engine.command(commandSchema.parse({ ...approval, laneModels: [{ ...laneModel, lane: 'Verification' }] })), /lanes with planned worker assignments/)
    await assert.rejects(engine.command(commandSchema.parse({ ...approval, laneModels: [laneModel, laneModel] })), /only one model for each lane/)
    assert.equal(prompts.size, 0)
    const parallel = await engine.command(commandSchema.parse({ ...approval, laneModels: [laneModel] }))
    assert.ok(parallel.runId)
    const parallelId = parallel.runId
    await waitFor(() => prompts.has('agent-129') || store.getRun(parallelId)?.status !== 'running')
    assert.ok(prompts.has('agent-129'))
    assert.ok(!prompts.has('group-review-1'))
    assert.ok(!prompts.has('swarm-deliverable'))
    unblockWorker()
    await waitFor(() => store.getRun(parallelId)?.status !== 'running')
    const paused = store.getRun(parallelId)!
    assert.equal(paused.status, 'paused')
    assert.deepEqual(paused.laneModels, [laneModel])
    assert.equal(paused.tasks['agent-1'].provider?.model, 'lane-model')
    assert.equal(paused.tasks['agent-2'].provider?.model, 'assignment-model')
    assert.equal(paused.tasks['agent-3'].provider?.model, 'lane-model')
    assert.equal(paused.tasks['agent-8'].provider?.model, 'fixture')
    assert.equal(paused.tasks['swarm-deliverable'].provider?.model, 'fixture')
    assert.equal(paused.tasks['group-review-1'].provider?.model, 'review-model')
    assert.equal(paused.tasks.verifier.provider?.model, 'review-model')
    assert.equal(paused.tasks.verifier.verified, false)
    assert.equal(paused.tasks['group-review-1'].verified, true)
    assert.match(prompts.get('group-review-1')!, /Group review scope: 7 assigned workers/)
    assert.match(prompts.get('section-review-3')!, /Section review scope: 8 assigned workers\. Assigned group reviews: 1\./)
    assert.match(prompts.get('section-review-3')!, /first assigned worker is agent-122 and the last is agent-129/)
    assert.match(prompts.get('verifier')!, /Final review scope: 129 workers in the current swarm/)
    for (const section of paused.definition.tasks.filter(isSectionReview)) {
      assert.ok(prompts.get('swarm-deliverable')!.includes('Approved handoff ' + section.id))
      for (const group of section.dependsOn) assert.ok(prompts.get(section.id)!.includes('Approved handoff ' + group))
    }
    assert.match(prompts.get('verifier')!, /Compiled coverage across the reviewed sections/)
    await engine.command({ type: 'retryTask', runId: parallelId, taskId: 'agent-1' })
    const pending = store.getRun(parallelId)!
    assert.deepEqual(pending.tasks['group-review-5'], paused.tasks['group-review-5'])
    assert.equal(pending.tasks['group-review-1'].status, 'queued')
    assert.equal(pending.tasks['group-review-1'].previousAttempts?.[0].verified, true)
    passParallel = true
    await engine.command({ type: 'control', runId: parallelId, action: 'resume' })
    await waitFor(() => store.getRun(parallelId)?.status !== 'running')
    const repaired = store.getRun(parallelId)!
    assert.equal(repaired.status, 'complete')
    assert.equal(repaired.tasks['agent-1'].attempt, 2)
    assert.equal(repaired.tasks['agent-1'].provider?.model, 'lane-model')
    assert.equal(repaired.tasks['agent-1'].previousAttempts?.[0].provider?.model, 'lane-model')
    assert.equal(repaired.tasks['group-review-1'].attempt, 2)
    assert.equal(repaired.tasks['group-review-5'].attempt, 1)
    assert.equal(repaired.tasks['section-review-1'].attempt, 2)
    assert.equal(repaired.tasks['section-review-2'].attempt, 1)
    assert.equal(repaired.tasks['swarm-deliverable'].attempt, 2)
  } finally {
    unblock()
    unblockWorker()
    await engine.close()
    fixture.closeAllConnections()
    await new Promise<void>(resolve => fixture.close(() => resolve()))
    store.db.close()
  }
})
