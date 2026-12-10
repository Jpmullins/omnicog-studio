import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { canonicalJson } from "@merocosm/core/sdk/canonical-json"

const hash = data => createHash('sha256').update(data).digest('hex')
const wireDigest = value => hash(JSON.stringify(value))

function packageDigest(source) {
  const { version, instructions, fixture, deployment, extensions, worlds, revision } = source
  return hash(canonicalJson({ version, instructions, fixture, deployment, extensions, worlds, revision }))
}

function verifyModules(extensions) {
  for (const [id, extension] of Object.entries(extensions)) {
    const bytes = Buffer.from(extension.bytesBase64, 'base64')
    assert.equal(bytes.toString('base64'), extension.bytesBase64)
    assert.equal(hash(bytes), id)
    assert.equal(extension.source.language, 'rust')
    assert.match(extension.source.compilerDigest, /^sha256:[a-f0-9]{64}$/)
  }
}

function runJournal(run, events, digest) {
  assert.equal(run.digest, digest)
  assert.equal(run.status, 'completed')
  let previous = null
  for (const [index, { hash: recorded, ...event }] of events.entries()) {
    assert.equal(event.version, 1)
    assert.equal(event.runId, run.id)
    assert.equal(event.sequence, index + 1)
    assert.equal(event.previous, previous)
    previous = wireDigest(event)
    assert.equal(recorded, previous)
  }
  assert.equal(run.sequence, events.length)
  assert.equal(run.head, previous)
}

function worldJournal(episode, events, definitionDigest) {
  assert.equal(episode.definitionDigest, definitionDigest)
  const opening = events[0].transition
  assert.equal(opening.kind, 'opened')
  assert.equal(opening.definitionDigest, definitionDigest)
  assert.equal(opening.scenarioDigest, episode.scenarioDigest)
  assert.equal(opening.scenarioDigest, wireDigest(opening.scenario))
  assert.equal(opening.seed, episode.seed)
  assert.deepEqual(opening.parent, episode.parent)
  let previous = ''
  for (const [index, event] of events.entries()) {
    assert.equal(event.version, 1)
    assert.equal(event.worldId, episode.worldId)
    assert.equal(event.episodeId, episode.id)
    assert.equal(event.sequence, index + 1)
    assert.equal(event.previous, previous)
    previous = wireDigest(['merocosm.world.event.v1', event.version, event.worldId, event.episodeId,
      event.sequence, event.atMs, event.previous, event.transition])
    assert.equal(event.hash, previous)
    if (event.transition.kind === 'frameCommitted') {
      assert.equal(event.transition.checkpoint, wireDigest(event.transition.frame))
    }
  }
  assert.equal(episode.sequence, events.length)
  assert.equal(episode.head, previous)
  assert.equal(episode.phase.kind, 'finished')
  const terminal = events.at(-1).transition
  assert.equal(terminal.kind, 'frameCommitted')
  assert.deepEqual(terminal.frame, episode.frame)
  assert.equal(terminal.frame.result.next, null)
}

const data = JSON.parse(await readFile(process.argv[2], 'utf8'))
const headless = process.argv[4] ? JSON.parse(await readFile(process.argv[4], 'utf8')) : undefined
const revision = process.argv[5] ? JSON.parse(await readFile(process.argv[5], 'utf8')) : undefined
const revisedHeadless = process.argv[6] ? JSON.parse(await readFile(process.argv[6], 'utf8')) : undefined
const { authored, published, initial, base, fork, comparison } = data
const { source, digest } = authored
const { extensions, worlds } = source
assert.equal(source.manifest.authoringDigest, packageDigest(source))
assert.equal(wireDigest(data.publishedManifest), digest)
assert.equal(data.publishedManifest.authoringDigest, source.manifest.authoringDigest)
verifyModules(extensions)

const cases = [
  { run: data.run, events: data.mechanismEvents, input: [2, 8, 4], result: 4 },
  { run: data.live, events: data.liveEvents, input: [100, 3, 7, 11, 1], result: 7 },
]
if (headless) {
  assert.equal(headless.packageDigest, digest)
  assert.equal(headless.mechanism.assessment, 'passed')
  assert.equal(headless.mechanism.run.id, 'independent-mechanism')
  cases.push({ run: headless.mechanism.run, events: headless.mechanismEvents, input: [2, 8, 4], result: 4 })
}
assert.equal(data.fixture.assessment, 'passed')
assert.equal(data.fixture.head, data.run.head)
assert.equal(data.fixture.runId, data.run.id)
let mechanismDigest
function verifyMechanism({ run, events, input, result }, project) {
  const { source, digest } = project
  runJournal(run, events, digest)
  assert.deepEqual(events[0].transition.input, input)
  const view = events.find(event => event.transition.kind === 'mechanismAssigned').transition.input
  const proposal = events.find(event => event.transition.kind === 'mechanismApplied').transition.proposal
  assert.equal(view.viewDigest, wireDigest({ ...view, viewDigest: '' }))
  assert.equal(proposal.viewDigest, view.viewDigest)
  const action = source.manifest.graph.nodes[view.node].action
  assert.equal(action.kind, 'applyMechanism')
  assert.equal(view.implementationDigest, action.mechanism.implementationDigest)
  assert.ok(Object.hasOwn(source.extensions, view.implementationDigest))
  mechanismDigest ??= view.implementationDigest
  assert.equal(view.implementationDigest, mechanismDigest)
  assert.deepEqual(proposal.effects, [{ kind: 'setRecord', record: 'reading', value: result }])
  assert.equal(proposal.output, result)
  assert.equal(run.institution.records.reading.value, result)
  assert.equal(run.nodes[source.manifest.graph.output].output, result)
}
for (const test of cases) verifyMechanism(test, authored)

assert.equal(wireDigest(data.evaluatorManifest), published.evaluatorDigest)
const evaluator = data.evaluatorManifest.graph.nodes[data.evaluatorManifest.graph.output].action
assert.equal(evaluator.implementationDigest, published.implementationDigest)
assert.equal(worlds[comparison.world].implementationDigest, published.implementationDigest)
assert.ok(Object.hasOwn(extensions, published.implementationDigest))
assert.equal(wireDigest(data.worldDefinition), published.digest)
assert.equal(data.worldDefinition.evaluatorDigest, published.evaluatorDigest)
worldJournal(base, data.baseEvents, published.digest)
worldJournal(fork, data.forkEvents, published.digest)
assert.equal(initial.digest, wireDigest(initial.frame))
assert.equal(data.baseEvents.find(event => event.transition.kind === 'frameCommitted').transition.checkpoint, initial.digest)
assert.deepEqual(fork.parent, { id: fork.id, parent: base.id, frame: initial.frame.number, checkpoint: initial.digest })
assert.deepEqual(data.forkEvents[0].transition.base, initial.frame)
assert.equal(fork.seed, base.seed)
assert.equal(fork.scenarioDigest, base.scenarioDigest)
for (const [episode, events, expectedAction, expectedCharge] of [[base, data.baseEvents, 2, 5], [fork, data.forkEvents, 8, 7]]) {
  const admission = events.find(event => event.transition.kind === 'actionAdmitted').transition.admission
  assert.equal(admission.action.action, 'add')
  assert.equal(admission.action.payload, expectedAction)
  assert.equal(admission.action.frame, initial.frame.number)
  assert.deepEqual(episode.frame.result.state, { charge: expectedCharge })
}
const { id: comparisonId, ...comparisonBody } = comparison
assert.equal(comparisonId, hash(canonicalJson(comparisonBody)))
assert.equal(comparison.projectId, authored.id)
assert.equal(comparison.definitionDigest, published.digest)
assert.equal(comparison.scenarioDigest, base.scenarioDigest)
assert.equal(comparison.forkCheckpoint, initial.digest)
assert.equal(comparison.parent.head, base.head)
assert.equal(comparison.branch.head, fork.head)
assert.deepEqual(comparison.parent.state, base.frame.result.state)
assert.deepEqual(comparison.branch.state, fork.frame.result.state)
if (data.worldRuns) {
  const commits = [...data.baseEvents, ...data.forkEvents].flatMap(({ transition }) =>
    transition.kind === 'frameCommitted' ? [transition] : [])
  assert.equal(data.worldRuns.length, commits.length)
  for (const [index, { evaluation, events }] of data.worldRuns.entries()) {
    const committed = commits[index]
    runJournal(evaluation, events, published.evaluatorDigest)
    assert.equal(evaluation.id, committed.runId)
    assert.equal(evaluation.head, committed.runHead)
    assert.deepEqual(evaluation.nodes[data.evaluatorManifest.graph.output].output, committed.frame.result)
  }
}

const report = { model: data.model, digest, mechanismDigest, worldDigest: published.implementationDigest,
  mechanismHeads: cases.slice(0, 2).map(({ run }) => run.head), worldHeads: [base.head, fork.head], comparisonId }
function verifyWorldFixtures(runs, qualificationId, project = authored, publishedEvaluator = published.evaluatorDigest) {
  const { digest, source: { fixture, worlds } } = project
  const identifiers = Object.entries(fixture.worlds).flatMap(([world, tests]) => tests.map(test => [world, test.id]))
  assert.deepEqual(runs.map(({ receipt }) => [receipt.world, receipt.fixture]), identifiers)
  const scope = hash(canonicalJson([qualificationId, digest]))
  for (const { receipt, episode, definition, evaluator, events, evaluations } of runs) {
    const test = fixture.worlds[receipt.world].find(test => test.id === receipt.fixture)
    assert.equal(receipt.implementationDigest, worlds[receipt.world].implementationDigest)
    assert.equal(wireDigest(evaluator), definition.evaluatorDigest)
    assert.notEqual(definition.evaluatorDigest, publishedEvaluator)
    assert.equal(evaluator.id, 'fixture-evaluator-' + hash(canonicalJson(receipt.worldId)))
    assert.equal(evaluator.graph.nodes[evaluator.graph.output].action.implementationDigest, receipt.implementationDigest)
    assert.equal(wireDigest(definition), receipt.definitionDigest)
    assert.equal(receipt.worldId, episode.worldId)
    assert.equal(receipt.worldId, 'world-fixture-' + hash(canonicalJson([scope, receipt.world])))
    assert.ok(Object.values(definition.seats).every(seat => seat.deploymentId === 'world-fixture-' + scope))
    assert.equal(receipt.episodeId, episode.id)
    assert.equal(episode.id, 'case-' + hash(canonicalJson(test.id)))
    assert.equal(receipt.head, episode.head)
    assert.deepEqual(episode.scenario, test.scenario)
    worldJournal(episode, events, receipt.definitionDigest)
    const commits = events.filter(({ transition }) => transition.kind === 'frameCommitted')
    const expectations = [test.initial, ...test.steps.map(({ expect }) => expect)]
    assert.equal(commits.length, expectations.length)
    assert.equal(evaluations.length, commits.length)
    for (const [index, expected] of expectations.entries()) {
      const { frame, runId, runHead } = commits[index].transition
      const { evaluation, events: runEvents } = evaluations[index]
      runJournal(evaluation, runEvents, definition.evaluatorDigest)
      assert.equal(evaluation.id, runId)
      assert.equal(evaluation.head, runHead)
      assert.deepEqual(evaluation.nodes[evaluator.graph.output].output, frame.result)
      assert.equal(frame.number, index)
      assert.equal(frame.result.next ? 'open' : 'finished', expected.status)
      assert.deepEqual(frame.result.state, expected.state)
      if (expected.observations) assert.deepEqual(frame.result.observations, expected.observations)
      if (expected.feedback) assert.deepEqual(frame.result.feedback, expected.feedback)
    }
    assert.equal(commits.at(-1).transition.checkpoint, receipt.checkpoint)
    const admissions = events.flatMap(({ transition }) => transition.kind === 'actionAdmitted' ? [transition.admission] : [])
    assert.deepEqual(admissions.map(({ action, seat, participantId }) => [action.frame, action.opportunity, action.action, action.payload, seat, participantId]),
      test.steps.flatMap(({ moves }, frame) => moves.map(move => [frame, move.opportunity, move.action, move.payload, move.seat, move.participantId])))
  }
  return runs.map(({ receipt }) => receipt.head)
}
if (data.worldFixtureRuns) {
  assert.deepEqual(data.worldFixtureRuns.map(({ receipt }) => receipt), authored.worldFixtures)
  report.qualificationHeads = verifyWorldFixtures(data.worldFixtureRuns, authored.id)
}
if (headless) {
  report.headless = { mechanismHead: headless.mechanism.run.head, qualificationHeads: verifyWorldFixtures(headless.worlds, 'independent-worlds') }
}
if (revision) {
  const { updated, manifest, fixture, fixtureRun, fixtureEvents, replay, replayEvents, definition, evaluator, evaluations, worldFixtures } = revision
  const next = updated.source
  assert.equal(updated.previousId, authored.id)
  assert.notEqual(updated.digest, digest)
  const { replayOracles, ...ancestry } = next.revision
  assert.deepEqual(ancestry, { kind: 'worldEvaluators', baseDigest: digest,
    evaluators: { [comparison.world]: published.implementationDigest }, comparisonIds: [comparisonId] })
  assert.equal(next.manifest.authoringDigest, packageDigest(next))
  assert.equal(manifest.authoringDigest, next.manifest.authoringDigest)
  assert.equal(wireDigest(manifest), updated.digest)
  verifyModules(next.extensions)
  const { authoringDigest: _first, ...baseWorkflow } = source.manifest
  const { authoringDigest: _next, ...revisedWorkflow } = next.manifest
  const { worlds: _earlierWorlds, ...baseFixture } = source.fixture
  const { worlds: _newWorlds, ...revisedFixture } = next.fixture
  assert.deepEqual(revisedWorkflow, baseWorkflow)
  assert.deepEqual(revisedFixture, baseFixture)
  assert.deepEqual(next.instructions, source.instructions)
  assert.deepEqual(next.deployment, source.deployment)
  assert.deepEqual(next.extensions[mechanismDigest], extensions[mechanismDigest])
  const { implementationDigest: oldEvaluator, ...baseContract } = worlds[comparison.world]
  const { implementationDigest: newEvaluator, ...revisedContract } = next.worlds[comparison.world]
  assert.deepEqual(revisedContract, baseContract)
  assert.notEqual(newEvaluator, oldEvaluator)
  assert.equal(wireDigest(evaluator), definition.evaluatorDigest)
  assert.equal(evaluator.graph.nodes[evaluator.graph.output].action.implementationDigest, newEvaluator)
  worldJournal(replay, replayEvents, wireDigest(definition))
  assert.deepEqual(replay.scenario, base.scenario)
  assert.equal(replay.seed, base.seed)
  assert.deepEqual(replayEvents.filter(event => event.transition.kind === 'actionAdmitted').map(event => event.transition.admission),
    data.baseEvents.filter(event => event.transition.kind === 'actionAdmitted').map(event => event.transition.admission))
  const committed = replayEvents.flatMap(({ transition }) => transition.kind === 'frameCommitted' ? [transition] : [])
  assert.equal(committed.length, 2)
  assert.equal(evaluations.length, committed.length)
  for (const [index, { evaluation, events }] of evaluations.entries()) {
    const commit = committed[index]
    runJournal(evaluation, events, definition.evaluatorDigest)
    assert.equal(evaluation.id, commit.runId)
    assert.equal(evaluation.head, commit.runHead)
    assert.deepEqual(evaluation.nodes[evaluator.graph.output].output, commit.frame.result)
  }
  assert.deepEqual(committed[0].frame.result.state, initial.frame.result.state)
  assert.deepEqual(replay.frame.result.state, { charge: 4 })
  assert.equal(fixture.assessment, 'passed')
  assert.equal(fixture.head, fixtureRun.head)
  assert.equal(fixture.runId, fixtureRun.id)
  verifyMechanism({ run: fixtureRun, events: fixtureEvents, input: [2, 8, 4], result: 4 }, updated)
  assert.deepEqual(worldFixtures.map(({ receipt }) => receipt), updated.worldFixtures)
  report.revision = { digest: updated.digest, baseDigest: digest, comparisonId, implementationDigest: newEvaluator,
    priorCharge: base.frame.result.state.charge, revisedCharge: replay.frame.result.state.charge, replayHead: replay.head,
    qualificationHeads: verifyWorldFixtures(worldFixtures, updated.id, updated, definition.evaluatorDigest) }
  if (replayOracles) {
    const oracles = Object.entries(replayOracles).map(([world, { implementationDigest, extension }]) => {
      assert.ok(Object.hasOwn(next.revision.evaluators, world))
      verifyModules({ [implementationDigest]: extension })
      assert.ok(!Object.hasOwn(next.extensions, implementationDigest))
      const inputs = ({ id, seed, scenario, steps }) => ({ id, seed, scenario, steps: steps.map(({ moves }) => moves) })
      assert.deepEqual(next.fixture.worlds[world].map(inputs), source.fixture.worlds[world].map(inputs))
      return { world, implementationDigest, fixtures: next.fixture.worlds[world].map(({ id }) => id) }
    })
    report.revision.replayOracles = oracles
    if (revisedHeadless) assert.deepEqual(revisedHeadless.replayOracles, oracles)
  }
  if (revisedHeadless) {
    assert.deepEqual(revisedHeadless.ancestry, { baseDigest: digest, digest: updated.digest })
    assert.equal(revisedHeadless.packageDigest, updated.digest)
    assert.equal(revisedHeadless.mechanism.assessment, 'passed')
    verifyMechanism({ run: revisedHeadless.mechanism.run, events: revisedHeadless.mechanismEvents, input: [2, 8, 4], result: 4 }, updated)
    report.revision.headless = { mechanismHead: revisedHeadless.mechanism.run.head,
      qualificationHeads: verifyWorldFixtures(revisedHeadless.worlds, 'independent-worlds', updated, definition.evaluatorDigest) }
  }
}
if (process.argv[3]) {
  const trace = (await readFile(process.argv[3], 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line))
  assert.ok(trace.length)
  assert.ok(trace.every(row => row.request.model === data.model && row.response.choices[0].finish_reason === 'stop'))
  const recipes = trace.map(row => row.response.choices[0].message.content.trim())
    .map(content => /^```(?:rust|rs)?[ \t]*\r?\n([\s\S]+)\r?\n```$/i.exec(content)?.[1] ?? content)
  for (const id of [mechanismDigest, published.implementationDigest]) {
    assert.ok(recipes.some(code => code.includes('fn ') && extensions[id].source.code.includes('\n' + code + '\n')),
      'The compiled module source must contain the complete live-model response.')
  }
  if (revision) {
    assert.equal(revision.model, data.model)
    const prompts = trace.map(row => row.request.messages.at(-1).content)
    const index = prompts.findIndex(prompt => prompt.startsWith('Revise a Rust environment evaluator'))
    assert.notEqual(index, -1)
    assert.ok(prompts[index].includes(comparisonId) && prompts[index].includes(base.head) && prompts[index].includes(fork.head),
      'The evaluator revision must receive the selected comparison and both checkpoint histories.')
    const revisedCode = revision.updated.source.extensions[report.revision.implementationDigest].source.code
    assert.ok(recipes.slice(index).some(code => code.includes('fn ') && revisedCode.includes('\n' + code + '\n')),
      'The revised evaluator must contain the complete live-model response.')
    assert.ok(prompts.slice(index).every(prompt => prompt.startsWith('Revise a Rust environment evaluator') || prompt.startsWith('Repair a Rust environment evaluator')))
    for (const { extension } of Object.values(revision.updated.source.revision.replayOracles ?? {})) {
      assert.ok(prompts.some((prompt, n) => n < index && prompt.startsWith('Write a Rust replay oracle') &&
        recipes[n].includes('fn expect(') && extension.source.code.includes('\n' + recipes[n] + '\n')),
      'The replay oracle must contain the complete model response produced before evaluator authoring.')
    }
    const resultIndex = prompts.findLastIndex(prompt => prompt.startsWith('Recompute the expected outputs for these fixed Merocosm world replays'))
    if (resultIndex !== -1) {
      assert.ok(resultIndex < index, 'Replay expectations must precede evaluator authoring.')
      const expected = JSON.parse(trace[resultIndex].response.choices[0].message.content)[comparison.world]
      const earlier = source.fixture.worlds[comparison.world]
      const revised = revision.updated.source.fixture.worlds[comparison.world]
      const inputs = ({ id, seed, scenario, steps }) => ({ id, seed, scenario, steps: steps.map(({ moves }) => moves) })
      assert.deepEqual(revised.map(inputs), earlier.map(inputs))
      for (const fixture of revised) {
        assert.deepEqual(fixture.initial, expected[fixture.id].initial)
        assert.deepEqual(fixture.steps.map(({ expect }) => expect), expected[fixture.id].steps)
      }
      report.revision.recomputedCases = revised.map(({ id }) => id)
    }
  }
  report.modelRequests = trace.length
}
console.log(JSON.stringify(report, null, 2))
