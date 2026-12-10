import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { canonicalJson } from "@merocosm/core/sdk/canonical-json"

const hash = data => createHash('sha256').update(data).digest('hex')

function journal(events, view, scopeField, id) {
  let previous = null
  for (const [index, { hash: recorded, ...event }] of events.entries()) {
    assert.equal(event.version, 1)
    assert.equal(event[scopeField], id)
    assert.equal(event.sequence, index + 1)
    assert.equal(event.previous, previous)
    previous = hash(JSON.stringify(event))
    assert.equal(recorded, previous)
  }
  assert.equal(events.length, view.sequence)
  assert.equal(previous, view.head)
}

function normalizeDeployment(template) {
  const normalized = structuredClone(template)
  for (const role of Object.values(normalized.roles)) role.actors = [...new Set(role.actors)].sort()
  for (const policy of Object.values(normalized.appointments ?? {})) {
    for (const field of ['addRoles', 'removeRoles']) {
      if (policy[field]?.length) policy[field] = [...new Set(policy[field])].sort()
      else delete policy[field]
    }
  }
  return normalized
}

function verify(caseData, source, expectedRevision, digest) {
  const { run, events, deployment, deploymentEvents } = caseData
  const definition = deployment.definition
  journal(events, run, 'runId', run.id)
  journal(deploymentEvents, deployment, 'deploymentId', definition.id)
  assert.equal(run.digest, digest)
  assert.equal(definition.digest, digest)
  assert.equal(run.deploymentId, definition.id)
  const { id: _id, digest: _digest, ...template } = definition
  assert.deepEqual(template, normalizeDeployment(source.deployment))
  assert.deepEqual(deploymentEvents[0].transition, { kind: 'opened', definition })
  assert.deepEqual(events[0].transition.input, { participantId: 'river', expectedRevision })

  const entries = events.map(event => event.transition)
  const recordedView = entries.find(entry => entry.kind === 'mechanismAssigned').input
  const completed = entries.find(entry => entry.kind === 'mechanismApplied')
  const node = source.manifest.graph.nodes[recordedView.node].action
  assert.equal(node.kind, 'applyMechanism')
  assert.equal(hash(canonicalJson({ adapter: 'merocosm-model-worker-v1', instruction: source.instructions[recordedView.node],
    scope: node.mechanism.scope, parameters: node.mechanism.parameters })), node.mechanism.implementationDigest)
  assert.equal(recordedView.implementationDigest, node.mechanism.implementationDigest)
  assert.equal(recordedView.viewDigest, hash(JSON.stringify({ ...recordedView, viewDigest: '' })))
  assert.equal(completed.proposal.viewDigest, recordedView.viewDigest)
  assert.deepEqual(completed.proposal.output, { participantId: 'river', expectedRevision })
  assert.deepEqual(completed.proposal.effects, [{ kind: 'setRecord', record: 'vetted', value: true }])
  assert.equal(run.institution.records.vetted.value, true)

  const enrollment = deploymentEvents.find(event => event.transition.kind === 'joined' &&
    event.transition.membership.participantId === 'river')
  assert.equal(enrollment.transition.membership.revision, 1)
  assert.ok(enrollment.transition.membership.roles.includes('applicant'))
  const appointment = events.find(event => event.transition.kind === 'appointmentApplied')
  if (expectedRevision !== 1) {
    assert.equal(run.status, 'failed')
    assert.ok(!appointment)
    assert.ok(!deploymentEvents.some(event => event.transition.kind === 'memberAppointed'))
    const rejected = Object.entries(run.nodes).find(([, state]) => state.status === 'failed')
    assert.equal(source.manifest.graph.nodes[rejected[0]].action.kind, 'appointMember')
    assert.match(rejected[1].reason, /stale membership revision/)
    return { status: run.status, runHead: run.head, deploymentHead: deployment.head }
  }
  assert.equal(run.status, 'completed')
  const { receipt } = appointment.transition
  const enacted = deploymentEvents[receipt.deploymentSequence - 1]
  assert.equal(enacted.hash, receipt.deploymentEventHash)
  assert.equal(enacted.transition.kind, 'memberAppointed')
  assert.deepEqual(enacted.transition.cause, { runId: run.id, node: appointment.transition.node,
    runSequence: appointment.sequence, previousRunEventHash: appointment.previous })
  const policy = definition.appointments[receipt.policy]
  assert.equal(policy.node, appointment.transition.node)
  assert.deepEqual(policy.authority, { kind: 'mechanism', node: recordedView.node })
  assert.deepEqual(enacted.transition.nomination, completed.proposal.output)
  assert.deepEqual(enacted.transition.membership.roles, ['maintainer'])
  assert.equal(enacted.transition.membership.revision, receipt.membershipRevision)
  const claim = deploymentEvents.find(event => event.transition.kind === 'workClaimed' && event.transition.participantId === 'river')
  assert.equal(claim.transition.membershipRevision, receipt.membershipRevision)
  assert.ok(claim.sequence > enacted.sequence)
  assert.equal(events[claim.transition.runSequence - 1].hash, claim.transition.runEventHash)
  assert.deepEqual(run.nodes[source.manifest.graph.output].output, { clearance: 'granted' })
  return { status: run.status, runHead: run.head, deploymentHead: deployment.head, membershipRevision: receipt.membershipRevision }
}

const evidence = JSON.parse(await readFile(process.argv[2], 'utf8'))
const { digest, source } = evidence.authored
const { instructions, fixture, deployment, extensions, worlds, version } = source
assert.equal(hash(canonicalJson({ instructions, fixture, deployment, extensions, worlds, version })), source.manifest.authoringDigest)
assert.equal(hash(JSON.stringify(evidence.publishedManifest)), digest)
assert.equal(evidence.publishedManifest.authoringDigest, source.manifest.authoringDigest)
assert.equal(evidence.publishedManifest.graph.output, source.manifest.graph.output)
const channels = Object.values(deployment.channels)
assert.equal(channels.length, 1)
assert.deepEqual(channels[0].senders, { kind: 'role', role: 'maintainer' })
assert.deepEqual(channels[0].audience, { kind: 'role', role: 'maintainer' })
assert.equal(channels[0].routing.kind, 'broadcast')
const policies = Object.values(deployment.appointments)
assert.equal(policies.length, 1)
assert.deepEqual(policies[0].addRoles, ['maintainer'])
assert.deepEqual(policies[0].removeRoles, ['applicant'])
assert.equal(evidence.fixture.assessment, 'passed')
assert.equal(evidence.fixture.runId, evidence.fixtureExecution.run.id)
assert.equal(evidence.fixture.head, evidence.fixtureExecution.run.head)
assert.equal(evidence.fixture.deploymentId, evidence.fixtureExecution.deployment.definition.id)
assert.equal(evidence.fixture.deploymentHead, evidence.fixtureExecution.deployment.head)
assert.equal(new Set([evidence.fixtureExecution, evidence.positive, evidence.negative]
  .map(item => item.deployment.definition.id)).size, 3)
const fixtureCheck = verify(evidence.fixtureExecution, source, 1, digest)
const accepted = verify(evidence.positive, source, 1, digest)
const refused = verify(evidence.negative, source, 2, digest)
const report = { manifestDigest: digest, model: evidence.model, fixture: fixtureCheck, accepted, refused }
if (process.argv[3]) {
  const replay = JSON.parse(await readFile(process.argv[3], 'utf8'))
  assert.equal(replay.digest, digest)
  assert.equal(replay.installed.definition.digest, digest)
  assert.equal(replay.installed.sequence, 1)
  assert.equal(replay.evaluated.assessment, 'passed')
  assert.equal(replay.evaluated.run.id, replay.run.id)
  assert.equal(replay.evaluated.run.head, replay.run.head)
  assert.equal(replay.evaluated.deploymentHead, replay.deployment.head)
  assert.notEqual(replay.installed.definition.id, replay.deployment.definition.id)
  const headless = verify(replay, source, 1, digest)
  const { channel, request, notice, delivered, rejectWrite, rejectRead, rejectPayload, final, finalEvents } = replay.channelProof
  journal(finalEvents, final, 'deploymentId', replay.deployment.definition.id)
  assert.deepEqual(final.definition, replay.deployment.definition)
  assert.deepEqual(finalEvents.slice(0, -1), replay.deploymentEvents)
  assert.equal(rejectWrite, 401)
  assert.equal(rejectRead, 401)
  assert.equal(rejectPayload, 400)
  const posted = finalEvents.at(-1).transition
  assert.deepEqual(posted, { kind: 'channelMessagePosted', channel, participantId: 'river', messageId: notice.id, request })
  assert.equal(final.definition.channels[channel].discloseSender, false)
  assert.deepEqual(delivered, [{ ...notice, message: request.message, payload: request.payload }])
  report.headless = { ...headless, noticeId: notice.id, noticeDeploymentHead: final.head }
}
if (process.argv[4]) {
  const records = (await readFile(process.argv[4], 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line))
  assert.equal(records.length, 10)
  for (const { request, response } of records) {
    assert.equal(request.model, evidence.model)
    assert.equal(response.choices[0].finish_reason, 'stop')
  }
  const [selection, graph, draftedFixture, correctedFixture, _roles, draftedPolicy, repairedRoles, ...work] = records
  const value = ({ response }) => JSON.parse(response.choices[0].message.content)
  const context = ({ request }) => JSON.parse(request.messages.at(-1).content.split('\n').at(-1))
  assert.equal(value(selection).actions[0].type, 'authorCollective')
  assert.deepEqual(value(graph).nodes.map(node => node.id).sort(), Object.keys(source.manifest.graph.nodes).sort())
  assert.deepEqual(Object.fromEntries(value(graph).nodes.flatMap(node => node.action.instruction ? [[node.id, node.action.instruction]] : [])), instructions)
  assert.deepEqual(context(draftedFixture).fixtureInput, fixture.input)
  assert.deepEqual({ ...value(draftedFixture).work, [source.manifest.graph.output]: value(correctedFixture).value }, fixture.work)
  const authoredPolicy = value(draftedPolicy).deployment.appointments[0]
  const { id: policyId, ...policy } = authoredPolicy
  assert.deepEqual({ ...policy, ...value(repairedRoles) }, deployment.appointments[policyId])
  for (const caseData of [evidence.positive, evidence.negative]) {
    const view = caseData.events.find(event => event.transition.kind === 'mechanismAssigned').transition.input
    const proposal = caseData.events.find(event => event.transition.kind === 'mechanismApplied').transition.proposal
    const response = work.find(record => context(record).viewDigest === view.viewDigest)
    assert.deepEqual(context(response), view)
    assert.deepEqual(value(response), { effects: proposal.effects, output: proposal.output })
  }
  const clearance = work.find(record => value(record).clearance === 'granted')
  assert.deepEqual(value(clearance), evidence.positive.run.nodes[source.manifest.graph.output].output)
  report.modelRequests = records.length
  report.schemaGuidedRequests = records.filter(record => record.request.response_format?.type === 'json_schema').length
}
console.log(JSON.stringify(report, null, 2))
