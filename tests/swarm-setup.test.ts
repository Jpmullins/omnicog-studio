import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Engine } from '../src/daemon/engine.js'
import { Store } from '../src/daemon/store.js'
import type { Run } from '../src/shared/protocol.js'
import { sample } from '../src/shared/templates.js'

test('A saved setup keeps the active team and routes across database restart and cleared run history', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'merocosm-setup-test-'))
  const path = join(directory, 'state.sqlite')
  const store = new Store(path)
  const engine = new Engine(store)
  const runId = randomUUID()
  const workerId = randomUUID()
  const reviewerId = randomUUID()
  const run: Run = {
    ...structuredClone(sample), id: runId, sample: undefined, mode: 'swarm', providerId: 'coordinator', status: 'complete', topology: 'lanes',
    execution: { workers: [workerId], concurrency: 2, teamSize: 3 },
    assignmentModels: { reviewer: { kind: 'worker', workerId: reviewerId } },
  }
  const workers = run.definition.tasks.filter(task => task.role === 'worker' && !task.purpose)
  workers[0].lane = 'Primary'
  workers[1].lane = 'Retired lane'
  run.tasks[workers[1].id].status = 'retired'
  run.laneModels = [
    { lane: 'Primary', route: { kind: 'worker', workerId } },
    { lane: 'Retired lane', route: { kind: 'worker', workerId } },
  ]
  run.definition.sources = [{ name: 'Private attachment', text: 'Private evidence is specific to the original objective.' }]
  store.saveRun(run)
  try {
    await assert.rejects(engine.command({ type: 'saveSwarmSetup', runId: randomUUID(), name: 'Missing run' }), /Choose a local swarm/)
    await engine.command({ type: 'saveSwarmSetup', runId, name: 'Audit team' })
    const saved = store.snapshot().swarmSetups![0]
    const activeWorkers = workers.filter(task => task.id !== workers[1].id)
    assert.deepEqual(saved.settings, {
      providerId: 'coordinator', topology: 'lanes', teamSize: activeWorkers.length,
      execution: { workers: [workerId], concurrency: 2 },
      assignmentModels: { reviewer: { kind: 'worker', workerId: reviewerId } },
      workerLanes: activeWorkers.map(task => task.lane ?? null), laneModels: [run.laneModels[0]],
    })
    await engine.command({ type: 'renameSwarmSetup', id: saved.id, name: 'Reusable audit team' })
    await engine.command({ type: 'clearHistory' })
    assert.equal(store.listRuns().length, 0)

    const restarted = new Store(path)
    const newEngine = new Engine(restarted)
    try {
      assert.deepEqual(restarted.snapshot().swarmSetups, [{ ...saved, name: 'Reusable audit team' }])
      await newEngine.command({ type: 'removeSwarmSetup', id: saved.id })
      assert.deepEqual(restarted.snapshot().swarmSetups, [])
    } finally {
      await newEngine.close()
      restarted.db.close()
    }
  } finally {
    await engine.close()
    store.db.close()
    await rm(directory, { recursive: true, force: true })
  }
})
