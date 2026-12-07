import assert from 'node:assert/strict'
import test from 'node:test'
import type { WorldWorkEvent } from '../src/shared/world-work.js'
import { readHandoffs } from '../src/ui/world-handoffs.js'

const brief = { fromPlaceId: 'lab', toPlaceId: 'studio', kind: 'brief' } as const
const delivery = { fromPlaceId: 'studio', toPlaceId: 'lab', kind: 'delivery' } as const
const events: WorldWorkEvent[] = [
  { sequence: 1, at: 0, kernel: 'authority', text: 'Commission authorized' },
  { sequence: 2, at: 0, kernel: 'communication', text: 'Brief sent', handoff: brief },
  { sequence: 3, at: 0, kernel: 'work', text: 'Browser tests finished' },
  { sequence: 4, at: 0, kernel: 'communication', text: 'Build delivered', handoff: delivery },
]

test('The courier follows new communication events while a commission is watched', () => {
  const started = readHandoffs(undefined, 'commission', events.slice(0, 1))
  const outbound = readHandoffs(started.cursor, 'commission', events.slice(0, 2))
  assert.deepEqual(outbound.routes, [brief])
  const incoming = readHandoffs(outbound.cursor, 'commission', events)
  assert.deepEqual(incoming.routes, [delivery])
  const older = readHandoffs(incoming.cursor, 'commission', events.slice(0, 2))
  assert.deepEqual(readHandoffs(older.cursor, 'commission', events).routes, [])
  assert.deepEqual(readHandoffs(incoming.cursor, 'another-commission', events).routes, [])
  assert.deepEqual(readHandoffs(undefined, 'commission', events).routes, [])
})
