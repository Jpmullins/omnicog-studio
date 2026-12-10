import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { call } from '../src/daemon/transport.js'
import type { Snapshot } from '../src/shared/protocol.js'

test('The daemon announces readiness over IPC after it can serve snapshots', { timeout: 15_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'merocosm-ready-'))
  const child = fork(fileURLToPath(new URL('../src/daemon/server.js', import.meta.url)), [], {
    env: { ...process.env, MEROCOSM_DATA_DIR: directory },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  })
  const exit = once(child, 'exit')
  try {
    const [message] = await once(child, 'message', { signal: AbortSignal.timeout(8_000) })
    assert.deepEqual(message, { type: 'runtime-ready' })
    const snapshot = await call<Snapshot>('/snapshot', undefined, join(directory, 'merocosm.sock'), 2_000)
    assert.ok(snapshot.runs.some(run => run.sample))
  } finally {
    child.kill('SIGTERM')
    await exit
    await rm(directory, { recursive: true, force: true })
  }
})
