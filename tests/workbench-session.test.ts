import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { WorkbenchSession } from '../src/desktop/workbench-session.js'
import { recordingBytes } from "@omnicog/core/shared/recording"
import type { WorkbenchLocation } from '../src/shared/workbench-session.js'

const location: WorkbenchLocation = {
  page: 'swarms', selected: 'local-run', tab: 'workspaces', cursor: 195.25,
  agent: 'worker-1', lane: 'Review', channel: 'board', thread: 'thread-1',
  layout: 'saved-layout', board: true, conversation: false, browser: true,
  live: { attachmentId: '75111a0d-9a38-4367-9a04-088ba3b3c515', cursor: 2261, agent: 'scout',
    lane: 'Observers', board: true, custom: true, customOpened: true, layout: 'live-saved-layout' },
}

test('A replacement workspace can reopen a recording at its previous location', () => {
  const session = new WorkbenchSession()
  const first = session.command({ type: 'import', title: 'First', text: 'source é' }).recording!
  const second = session.command({ type: 'import', title: 'Second', text: 'different recording' }).recording!
  const replay = { ...location, selected: first.id }
  session.command({ type: 'location', location: replay })

  assert.deepEqual(session.command({ type: 'status' }), { session: { location: replay, recordings: [second, first] } })
  assert.deepEqual(session.command({ type: 'read', id: first.id }), { text: 'source é' })

  session.command({ type: 'close', id: first.id })
  assert.throws(() => session.command({ type: 'read', id: first.id }), /no longer open/)
  session.command({ type: 'location', location: replay })
  assert.deepEqual(session.command({ type: 'status' }).session, { location: undefined, recordings: [second] })

  session.command({ type: 'location', location })
  assert.deepEqual(session.command({ type: 'status' }).session?.location, location)
  session.closeWindow()
  assert.deepEqual(session.command({ type: 'status' }).session, {
    location: { ...location, browser: false }, recordings: [second],
  })
  session.close()
})

test('The recording library applies the file byte limit', t => {
  const session = new WorkbenchSession()
  t.after(() => session.close())
  const tooLarge = 'é'.repeat(recordingBytes / 2 + 1)
  assert.throws(() => session.command({ type: 'import', title: 'Oversize', text: tooLarge }), /32 MiB/)
  assert.deepEqual(session.command({ type: 'status' }).session?.recordings, [])
})

test('A full desktop restart restores local replay and archive bytes and drops process-local panels', () => {
  const directory = mkdtempSync(join(tmpdir(), 'omnicog-workbench-'))
  const path = join(directory, 'workbench.sqlite')
  const native = new WorkbenchSession(path)
  try {
    const recording = native.command({ type: 'import', title: 'Review', text: 'Reçu 🛰️' }).recording!
    const second = native.command({ type: 'import', title: 'Board', text: 'Second recording' }).recording!
    const { live, ...local } = location
    native.command({ type: 'location', location: { ...location, selected: recording.id } })
    native.close()
    if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o600)

    const reopened = new WorkbenchSession(path)
    try {
      assert.deepEqual(reopened.command({ type: 'status' }).session, {
        location: { ...local, selected: recording.id, browser: false }, recordings: [second, recording],
      })
      assert.equal(reopened.command({ type: 'read', id: recording.id }).text, 'Reçu 🛰️')
      reopened.command({ type: 'close', id: recording.id })
    } finally { reopened.close() }

    const afterRemoval = new WorkbenchSession(path)
    try {
      assert.deepEqual(afterRemoval.command({ type: 'status' }).session, { location: undefined, recordings: [second] })
      assert.throws(() => afterRemoval.command({ type: 'read', id: recording.id }), /no longer open/)
      assert.equal(afterRemoval.command({ type: 'read', id: second.id }).text, 'Second recording')
    } finally { afterRemoval.close() }
  } finally { rmSync(directory, { recursive: true, force: true }) }
})
