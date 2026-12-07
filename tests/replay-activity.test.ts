import assert from 'node:assert/strict'
import test from 'node:test'
import { observationAt, withThreadMessages } from "@omnicog/core/shared/observation"
import type { Observation } from "@omnicog/core/shared/observation"
import { activityVolume, replayActivity } from '../src/shared/replay-activity.js'

const epoch = Date.parse('2026-11-30T12:00:00Z')
const post = (id: string, time: number) => ({ id, at: epoch + time, from: 'agent', author: 'Agent', text: id, channel: 'general' })
const empty: Observation = { id: 'activity', title: 'Activity', source: 'recorded', live: false, updatedAt: epoch + 96_000,
  agents: [], messages: [], states: [], channels: [{ id: 'general', name: 'General' }] }

test('The replay plot counts recorded activity and gives peaks the exact last event time', () => {
  const data: Observation = {
    ...empty, messages: [post('later', 1800), post('earlier', 1100), post('start', 0)],
    states: [{ at: epoch + 1250, agent: 'agent', state: 'running' }, { at: epoch + 1350, agent: 'agent', state: 'blocked' }],
    mcpReceipts: [{ id: 'result', task: 'agent', server: 'Lab', tool: 'reference', title: 'Lab reference', requestedAt: epoch + 1800,
      finishedAt: epoch + 1900, status: 'captured', source: { name: 'Lab reference', text: 'Reference 1' } }],
    deliverable: { taskId: 'result', title: 'Result', text: 'Published.', publishedAt: epoch + 96_000 },
  }
  const activity = replayActivity(data)
  assert.equal(activity.begin, epoch)
  assert.equal(activity.end, epoch + 96_000)
  assert.equal(activity.buckets.length, 96)
  assert.deepEqual(activity.buckets[1], { posts: 2, states: 2, attention: 1, evidence: 1, deliverables: 0, lastAt: epoch + 1900 })
  assert.equal(activity.peak, 5)
  assert.deepEqual(activity.stops, [epoch, epoch + 1900, activity.end])
  assert.equal(activity.buckets.at(-1)?.deliverables, 1)
  assert.equal(observationAt(data, activity.stops[1]).deliverable, undefined)
  assert.equal(observationAt(data, activity.stops[1]).mcpReceipts?.[0].source?.text, 'Reference 1')
})

test('Replay activity uses a bounded plot for large histories and includes older thread posts once', () => {
  const data: Observation = { ...empty, messages: Array.from({ length: 100_000 }, (_, index) => post(String(index), index + 2000)) }
  const combined = withThreadMessages(data, [data.messages[0], { ...post('root', 0), thread: 'old-discussion' }])
  const activity = replayActivity(combined)
  assert.equal(activity.buckets.length, 96)
  assert.equal(activity.buckets.reduce((sum, bucket) => sum + activityVolume(bucket), 0), 100_001)
  assert.equal(combined.messages[0].id, 'root')
  assert.equal(activity.begin, epoch)
  assert.equal(activity.end, epoch + 101_999)
  assert.equal(replayActivity(empty).peak, 0)
})
