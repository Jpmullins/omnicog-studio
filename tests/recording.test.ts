import assert from 'node:assert/strict'
import test from 'node:test'
import { observationAt, observationBounds, observeRun } from "@omnicog/core/shared/observation"
import { readSwarmRecording, swarmRecording } from "@omnicog/core/shared/recording"
import { sample } from '../src/shared/templates.js'

test('An exported run opens as a passive recording with its board, receipts and publication time', () => {
  const run = structuredClone(sample)
  const text = 'The recorded deliverable.'
  run.definition.tasks.find(task => task.id === 'writer')!.purpose = 'deliverable'
  run.definition.sources = [
    { name: 'Evidence excerpt', text: 'The attached source.' },
    { name: 'Catalog · Read manifest', text: 'The captured manifest.', provenance: {
      kind: 'mcp', server: 'Catalog', tool: 'read_manifest', capturedAt: '2026-01-02T03:04:05.000Z',
    } },
  ]
  run.tasks.writer.output = text
  run.tasks.writer.executor = { id: 'worker-1', name: 'First worker', model: 'example-model', instanceId: 'process-1' }
  run.tasks.verifier.verified = true
  const published = run.messages.at(-1)!
  published.text = text
  const legacy = { ...run, accessToken: 'sample-secret', execution: { endpoint: 'https://example.org/runtime' } }
  const recording = readSwarmRecording(JSON.stringify(legacy))
  const original = observeRun(run)
  assert.deepEqual(recording.observation.messages, original.messages)
  assert.deepEqual(recording.observation.states, original.states)
  assert.deepEqual(recording.sources, run.definition.sources)
  assert.equal(recording.observation.agents.find(agent => agent.id === 'writer')?.executor, 'First worker')
  const at = Date.parse(published.at)
  assert.equal(observationAt(recording.observation, at - 1).deliverable, undefined)
  assert.equal(observationAt(recording.observation, at).deliverable?.text, text)
  assert.equal(recording.observation.live, false)
  assert.doesNotMatch(JSON.stringify(recording), /sample-secret|example\.org\/runtime/)
  assert.deepEqual(readSwarmRecording(JSON.stringify(recording)), JSON.parse(JSON.stringify(recording)))
})

test('Recording captures current state without attaching to a running swarm and rejects invalid timestamps', () => {
  const run = structuredClone(sample)
  delete run.sample
  run.status = 'running'
  const live = observeRun(run)
  const recording = swarmRecording(live)
  assert.equal(live.live, true)
  assert.equal(recording.observation.live, false)
  assert.deepEqual(observationBounds(recording.observation), observationBounds(live))
  const coding = readSwarmRecording(JSON.stringify({ ...run, repository: { directory: '/private/checkout', revision: 'a'.repeat(40) } }))
  assert.equal(coding.observation.agents.find(agent => agent.id === 'writer')?.executor, 'Codex')
  assert.doesNotMatch(JSON.stringify(coding), /private\/checkout/)
  assert.throws(() => readSwarmRecording(JSON.stringify({ ...recording, version: 2 })), /unsupported version/)
  assert.throws(() => readSwarmRecording(JSON.stringify({ ...recording, observation: { ...recording.observation, updatedAt: 1e18 } })), /valid swarm history/)
  delete run.tasks.writer
  assert.throws(() => readSwarmRecording(JSON.stringify(run)), /valid swarm history/)
})
