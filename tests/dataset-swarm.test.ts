import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import test from 'node:test'
import { datasetLimits, readDataset } from "@omnicog/core/shared/dataset"
import { commandSchema } from '../src/shared/protocol.js'
import { datasetTeam } from '../src/daemon/dataset-swarm.js'
import { Engine } from '../src/daemon/engine.js'
import { Store } from '../src/daemon/store.js'

const plan = {
  name: 'Catalog review', briefing: 'I will extract a value for every catalog record.', workerTitle: 'Extract value',
  rowBrief: 'Return the current code.', batchBrief: 'Validate each code against its source row.',
  finalBrief: 'Confirm the batches cover the full catalog.', groupBy: 'Category',
}

test('CSV parsing preserves quoted values and a maximum-sized plan reviews every row once', () => {
  const sample = readDataset({ name: 'catalog.csv', text: '\uFEFFCategory,Value\r\nNorth,"a,b"\r\nSouth,"Line 1\nLine 2"\r\n' })
  assert.deepEqual(sample.columns, ['Category', 'Value'])
  assert.deepEqual(sample.rows, [['North', 'a,b'], ['South', 'Line 1\nLine 2']])
  assert.throws(() => readDataset({ name: 'bad.csv', text: 'X,X\n1,2' }), /distinct column names/)
  assert.throws(() => readDataset({ name: 'bad.csv', text: 'X,Y\n1' }), /consistent columns/)
  const rows = Array.from({ length: datasetLimits.rows }, (_, index) => `Area ${index % 4},CODE-${index}`).join('\n')
  assert.throws(() => readDataset({ name: 'large.csv', text: 'Category,Value\n' + rows + '\nExtra,One' }), /960 data rows/)
  const data = readDataset({ name: 'catalog.csv', text: 'Category,Value\n' + rows })
  const { definition, dataset } = datasetTeam('Review each row.', data, plan, 32)
  const workers = definition.tasks.filter(task => task.role === 'worker')
  const batches = definition.tasks.filter(task => task.id.startsWith('batch-review-'))
  assert.equal(definition.tasks.length, 1021)
  assert.deepEqual(batches.flatMap(batch => batch.dependsOn), workers.map(task => task.id))
  assert.deepEqual(definition.tasks.at(-1)?.dependsOn, batches.map(batch => batch.id))
  assert.equal(dataset.assignments['row-960'], 959)
  assert.equal(workers[1].lane, 'Area 1')
})

test('A composer CSV run keeps raw rows out of planning and provides each verifier its proper evidence', async () => {
  const store = new Store(':memory:')
  const engine = new Engine(store)
  const received = new Map<string, string>()
  const inputRows = Array.from({ length: 18 }, (_, index) => ['Category ' + index % 2, 'PRIVATE-ROW-' + (index + 1)])
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    const { messages } = JSON.parse(Buffer.concat(chunks).toString())
    const prompt = String(messages[0].content)
    const id = prompt.match(/Your agent ID is ([\w-]+)\./)?.[1] ?? 'plan'
    received.set(id, prompt)
    const row = prompt.split('\n').find(line => line.startsWith('CSV row: '))?.slice('CSV row: '.length)
    const output = id === 'plan' ? JSON.stringify(plan) : row ? JSON.parse(row).fields.Value
      : JSON.stringify({ passed: true, report: id === 'verifier' ? 'All records reviewed.' : 'Verified ' + id })
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: output } }] }))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  store.saveProvider({ id: 'csv-fixture', kind: 'compatible', name: 'CSV test', model: 'fixture', baseUrl: `http://127.0.0.1:${address.port}/v1` })
  try {
    const sources = [{ name: 'MCP catalog instructions', text: 'Keep values and their labels together.' }]
    const { runId } = await engine.command({ type: 'launchCsvSwarm', providerId: 'csv-fixture', objective: 'Extract Value from every row.',
      file: { name: 'catalog.csv', text: ['Category,Value', ...inputRows.map(row => row.join(','))].join('\n') }, sources })
    assert.ok(runId)
    for (const deadline = Date.now() + 5000; store.getRun(runId)?.status === 'running' && Date.now() < deadline;) await sleep(20)
    const run = store.getRun(runId)!
    assert.equal(run.status, 'complete')
    assert.deepEqual(run.definition.sources, sources)
    assert.match(received.get('plan')!, /"Category","Value"/)
    assert.match(received.get('plan')!, /builds the review stages independently of the roster grouping/)
    assert.doesNotMatch(received.get('plan')!, /PRIVATE-ROW-/)
    for (const [index, [, value]] of inputRows.entries()) {
      const id = 'row-' + (index + 1)
      assert.equal(run.tasks[id].output, value)
      assert.deepEqual(received.get(id)?.match(/PRIVATE-ROW-\d+/g), [value])
      assert.ok(received.get(id)?.includes('Attached sources: ' + JSON.stringify(sources)))
    }
    for (const id of ['batch-review-1', 'batch-review-2']) {
      const prompt = received.get(id)!
      const line = prompt.split('\n').find(line => line.startsWith('CSV batch evidence: '))!
      const batch = JSON.parse(line.slice('CSV batch evidence: '.length)) as { task: string }[]
      assert.match(prompt, /batch follows CSV row order and can include workers from different roster groups/)
      assert.deepEqual(batch.map(item => item.task), run.definition.tasks.find(task => task.id === id)?.dependsOn)
      assert.ok(run.tasks[id].verified)
    }
    const final = received.get('verifier')!
    assert.match(final, /batch verifiers perform the comparisons against the original rows/)
    assert.ok(final.includes('Attached sources: ' + JSON.stringify(sources)))
    assert.match(final, /Verified batch-review-1/)
    assert.match(final, /Verified batch-review-2/)
    assert.doesNotMatch(final, /PRIVATE-ROW-/)
    assert.equal(run.tasks.verifier.verified, true)
    assert.match(run.messages.at(-1)!.text, /All records reviewed/)

    const followUp = { type: 'launchCsvSwarm', providerId: 'csv-fixture', objective: 'Recheck the saved values.', sourceRunId: runId } as const
    assert.equal(commandSchema.safeParse({ ...followUp, sourceRunId: undefined }).success, false)
    assert.equal(commandSchema.safeParse({ ...followUp, file: { name: 'other.csv', text: 'Key\nOther' } }).success, false)
    const { swarmPlan } = await engine.command(commandSchema.parse({ ...followUp, reviewOnly: true }))
    assert.ok(swarmPlan)
    assert.equal(store.listRuns().filter(item => !item.sample).length, 1)
    const next = await engine.command({ type: 'startReviewedSwarm', planId: swarmPlan.id, edits: [] })
    assert.ok(next.runId && next.runId !== runId)
    for (const deadline = Date.now() + 5000; store.getRun(next.runId)?.status === 'running' && Date.now() < deadline;) await sleep(20)
    const repeated = store.getRun(next.runId)!
    assert.equal(repeated.status, 'complete')
    assert.equal(repeated.definition.objective, followUp.objective)
    assert.deepEqual(repeated.dataset, run.dataset)
    assert.deepEqual(store.getRun(runId), run)
    await assert.rejects(engine.command({ ...followUp, sourceRunId: '76e55453-0867-4a73-bef3-ec01011293d7' }), /Choose an editable run/)
  } finally {
    await engine.close()
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    store.db.close()
  }
})
