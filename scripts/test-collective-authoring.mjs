import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout } from 'node:timers/promises'
import { promisify } from 'node:util'
import { serve } from '../build/src/daemon/server.js'
import { call } from '../build/src/daemon/transport.js'
import { CollectiveRuntime } from "@merocosm/core/sdk/collective"
import { CollectivePackageRunner, collectivePackageDigest, extractPackageExtension, validateEvaluatorRevision, verifyRevisionReplayOracles } from "@merocosm/core/sdk/collective-package"
import { portableReplayExecutor } from "@merocosm/core/sdk/extension-executor"

const exec = promisify(execFile)

function deploymentDesign() {
  const nomination = { participantId: 'lin', expectedRevision: 1 }
  const work = { accepted: true }
  return {
    id: 'repair-cooperative', title: 'Repair cooperative',
    actors: [{ id: 'chair', capabilities: ['nominate'] }, { id: 'reviewer' }],
    collectives: [],
    institution: { records: { reviewed: false } },
    deployment: {
      roles: [{ id: 'chair', actors: ['chair'] }, { id: 'applicant', actors: [] }, { id: 'reviewer', actors: ['reviewer'] }],
      appointments: [{ id: 'grant-review', node: 'appoint', candidates: { kind: 'role', role: 'applicant' },
        authority: { kind: 'mechanism', node: 'choose' }, addRoles: ['reviewer'], removeRoles: ['applicant'],
      }],
      relationshipTypes: [{ id: 'referral', source: { kind: 'role', role: 'chair' }, target: { kind: 'activeMember' },
        readers: ['source', 'target'] }],
      channels: [{ id: 'findings', senders: { kind: 'role', role: 'chair' }, audience: { kind: 'role', role: 'reviewer' },
        routing: { kind: 'direct', requiredRelationships: [{ relationshipType: 'referral', direction: 'senderToRecipient' }] },
        discloseSender: true, messages: [{ id: 'report', schema: { type: 'string' } }],
      }],
    },
    nodes: [
      { id: 'application', dependencies: [], action: { kind: 'input' } },
      { id: 'approval', dependencies: [], action: { kind: 'wait', signal: 'intake-reviewed' } },
      { id: 'choose', dependencies: ['application', 'approval'], action: { kind: 'applyMechanism', actor: 'chair',
        capability: 'nominate', scope: { readRecords: ['reviewed'], writeRecords: ['reviewed'] },
        instruction: 'Nominate the participant in application when approval is true. Mark reviewed true.' } },
      { id: 'appoint', dependencies: ['choose'],
        action: { kind: 'appointMember', policyId: 'grant-review', nominationNodeId: 'choose' } },
      { id: 'record', dependencies: ['appoint'], action: { kind: 'work', actor: 'reviewer', capability: 'record',
        instruction: 'File the review and return accepted true.' } },
    ],
    output: 'record',
    fixture: {
      input: nomination, signals: [{ name: 'intake-reviewed', value: true }],
      work: [{ node: 'choose', value: { effects: [{ kind: 'setRecord', record: 'reviewed', value: true }], output: nomination } },
        { node: 'record', value: work }],
      members: [{ id: 'sponsor', roles: ['chair'] }, { id: 'lin', roles: ['applicant'] }],
      workers: [{ actor: 'chair', participant: 'sponsor' }, { actor: 'reviewer', participant: 'lin' }],
      relationships: [{ id: 'intake-referral', relationshipType: 'referral', source: 'sponsor', target: 'lin', terms: null }],
      expectedRoles: [{ member: 'lin', roles: ['reviewer'] }],
      expect: { status: 'completed', output: work },
    },
  }
}

function worldFixture(start, capacity, moves, end, id) {
  const expect = (charge, status) => ({ state: { charge }, status, observations: { yard: { charge } }, feedback: {} })
  return { id, scenario: { start, capacity }, initial: expect(start, 'open'), steps: [
    { moves: [{ participantId: 'sol', seat: 'yard', opportunity: 'adjust', action: 'add', payload: moves }], expect: expect(end, 'finished') },
  ] }
}

function portableFixtureReply(prompt, buildAttempts, revision) {
  if (prompt.startsWith('Author a runnable Merocosm collective')) return {
    id: 'shade-compiler-fixture', title: 'Shading compiler fixture', actors: [{ id: 'sol' }], collectives: [],
    useDeployment: true, useWorlds: true, institution: { records: { reading: null } },
    nodes: [{ id: 'readings', dependencies: [], action: { kind: 'input' } },
      { id: 'median', dependencies: ['readings'], action: { kind: 'applyMechanism', actor: 'sol',
        capability: 'median', instruction: 'Calculate and record the middle reading.', implementation: 'rust',
        scope: { readRecords: ['reading'], writeRecords: ['reading'] } } },
      { id: 'result', dependencies: ['median'], action: { kind: 'collect' } }],
    output: 'result',
  }
  if (prompt.startsWith('Draft the Merocosm execution fixture')) return {
    work: { median: { effects: [{ kind: 'setRecord', record: 'reading', value: 4 }], output: 4 } },
    signals: {}, expect: { status: 'completed', output: 4 },
  }
  if (prompt.startsWith('Declare the Merocosm roles')) return {
    actorRoles: { sol: ['steward'] }, roles: [{ id: 'steward', initialMembers: ['sol'] }],
  }
  if (prompt.startsWith('Author the Merocosm deployment')) return {
    deployment: {}, fixture: { workers: [{ actor: 'sol', participant: 'sol' }] },
  }
  if (prompt.startsWith('Resolve the output binding for this failed native fixture.')) {
    const evidence = JSON.parse(prompt.split('\n').at(-1))
    assert.deepEqual(evidence.wrapped, { median: 4 })
    assert.equal(evidence.direct, 4)
    assert.match(evidence.runHead, /^[a-f0-9]{64}$/)
    return { output: evidence.child }
  }
  if (prompt.startsWith('Define the executable environments')) {
    const integer = { type: 'integer', minimum: 0 }
    if (revision) {
      const request = JSON.parse(prompt.split('\n').at(-1))
      assert.equal(request.previousWorldComparisons[0].id, revision.comparison.id)
      assert.equal(request.previousWorldComparisons[0].branch.head, revision.comparison.branch.head)
    }
    const behavior = revision ? 'Apply half the admitted quantity before the capacity cap.' : 'Add a single action to available charge up to a capacity.'
    return { worlds: [{ id: 'shade-yard', behavior, maxFrames: 2,
      scenarioSchema: { type: 'object', required: ['start', 'capacity'], properties: { start: integer, capacity: integer } },
      stateSchema: { type: 'object', required: ['charge'], properties: { charge: integer } },
      actions: [{ id: 'add', schema: { ...integer, minimum: 1 } }], observations: [{ id: 'charge', schema: integer }],
      feedback: [], seats: [{ id: 'yard', members: { kind: 'role', role: 'steward' } }],
    }] }
  }
  if (prompt.startsWith('Draft runnable Merocosm world fixtures')) return { 'shade-yard': [
    worldFixture(1, 6, 2, revision ? 2 : 3, 'normal'), worldFixture(4, 9, 12, 9, 'capped'),
  ] }
  if (prompt.startsWith('Write a Rust replay oracle')) {
    return `fn expect(case: ReplayCase) -> Option<ReplayExpectations> {
        let ceiling = case.scenario["capacity"].as_u64()?;
        let mut charge = case.scenario["start"].as_u64()?;
        let mut assertions = Vec::new();
        for step in case.steps {
            charge = (charge + step.moves.first()?.payload.as_u64()? / 2).min(ceiling);
            let mut frame = step.expect;
            frame.state = json!({"charge": charge});
            frame.observations.as_mut()?.get_mut("yard")?.insert("charge".into(), json!(charge));
            assertions.push(frame);
        }
        Some(ReplayExpectations { initial: case.initial, steps: assertions })
    }`
  }
  if (prompt.startsWith('Write a complete Rust mechanism') || prompt.startsWith('Repair a Rust mechanism using its failed native fixture.')) {
    if (buildAttempts === 1) return 'fn run(view: MechanismInput) -> Option<MechanismResult> { invalid_function(view) }'
    if (buildAttempts === 2) {
      assert.match(prompt, /cannot find function .*invalid_function/)
      return 'fn run(_view: MechanismInput) -> Option<MechanismResult> { None }'
    }
    if (buildAttempts === 3) {
      assert.match(prompt, /Repair a Rust mechanism using its failed native fixture/)
      const evidence = JSON.parse(prompt.split('\n').find(line => line.startsWith('{"instruction"')))
      assert.deepEqual(evidence.view.dependencies.readings, [2, 8, 4])
      assert.equal(evidence.observed.status, 'failed')
      assert.match(evidence.runHead, /^[a-f0-9]{64}$/)
    }
    return `fn run(view: MechanismInput) -> Option<MechanismResult> {
        let mut values = view.dependencies.get("readings")?.as_array()?.iter().map(Value::as_i64).collect::<Option<Vec<_>>>()?;
        if values.len().is_multiple_of(2) { return None; }
        values.sort_unstable();
        let median = json!(values[values.len() / 2]);
        Some(MechanismResult {
            effects: vec![InstitutionalEffect::SetRecord { record: "reading".into(), value: median.clone() }],
            output: median,
        })
    }`
  }
  if (prompt.startsWith('Write a complete Rust environment') || prompt.startsWith('Repair a Rust environment evaluator') ||
      prompt.startsWith('Revise a Rust environment evaluator')) {
    if (revision) assert.match(prompt, new RegExp(revision.comparison.forkCheckpoint))
    const repair = prompt.startsWith('Repair a Rust environment evaluator')
    if (repair) {
      const evidence = JSON.parse(prompt.split('\n').find(line => line.startsWith('{"world"')))
      assert.deepEqual(evidence.evaluation.transition.state, { charge: 1 })
      assert.deepEqual(evidence.observed.result.state, { charge: 1 })
      assert.deepEqual(evidence.observed.result.observations.yard, { charge: 3 })
      assert.deepEqual(evidence.expected.state, { charge: 3 })
      assert.match(evidence.runHead, /^[a-f0-9]{64}$/)
    }
    const update = revision || repair ? 'json!({"charge": charge})' : 'state.clone()'
    return `fn initialize(view: &WorldEvaluation) -> Option<WorldFrameResult> {
    let charge = view.scenario["start"].as_u64()?;
    let next = WorldStep::new(view.tick + 1, WorldClose::WhenFilled)
        .with_opportunity("adjust", WorldOpportunity::new("yard", ["add"], 64));
    Some(WorldFrameResult::new(json!({"charge": charge})).with_observation("yard", "charge", json!(charge)).with_next(next))
}

fn advance(view: &WorldEvaluation, state: &Value, moves: &[WorldMove]) -> Option<WorldFrameResult> {
    let capacity = view.scenario["capacity"].as_u64()?;
    let amount = moves.first()?.payload.as_u64()? ${revision ? '/ 2' : ''};
    let charge = state["charge"].as_u64()?.saturating_add(amount).min(capacity);
    Some(WorldFrameResult::new(${update}).with_observation("yard", "charge", json!(charge)))
}`
  }
  return { reply: 'I will author and compile the two programs.', memories: [], actions: [
    { type: 'authorCollective', title: 'Shading compiler fixture', brief: 'Author the shading mechanism and world.',
      previousId: revision?.projectId },
  ] }
}

async function checkExport(directory, source, digest) {
  const token = randomUUID()
  const server = spawn(process.env.MEROCOSM_RUNTIME_BIN ?? './platform/target/debug/merocosm-runtime',
    ['--database', join(directory, 'package-import.sqlite'), '--listen', '127.0.0.1:0'],
    { env: { ...process.env, MEROCOSM_RUNTIME_TOKEN: token }, stdio: ['ignore', 'pipe', 'inherit'] })
  const exited = once(server, 'exit')
  const output = createInterface({ input: server.stdout })
  try {
    const [address] = await Promise.race([once(output, 'line', { signal: AbortSignal.timeout(5000) }),
      exited.then(([code]) => { throw new Error('The import runtime exited with code ' + code) })])
    const url = 'http://' + address
    const runtime = new CollectiveRuntime(url, token)
    const file = join(directory, 'repair.merocosm-collective.json')
    await writeFile(file, JSON.stringify(source))
    const cli = ['build/src/daemon/cli.js', 'runtime']
    const env = { ...process.env, MEROCOSM_RUNTIME_TOKEN: token, MEROCOSM_RUNTIME_URL: url }
    const command = async (...args) => JSON.parse((await exec(process.execPath, [...cli, ...args], { env })).stdout)
    assert.deepEqual(await command('validate-package', file), { digest })
    await assert.rejects(runtime.manifest(digest), { status: 404 })
    await assert.rejects(runtime.deployment(source.manifest.id), { status: 404 })
    const deployed = await command('deploy-package', file, 'headless-import')
    assert.equal(deployed.sequence, 1)
    assert.equal(deployed.definition.digest, digest)
    const evaluated = await command('evaluate-package', file, 'outside-app-fixture')
    assert.equal(evaluated.assessment, 'passed')
    assert.notEqual(evaluated.deploymentId, 'headless-import')
    assert.equal((await runtime.verifyDeployment('headless-import')).sequence, 1)
    assert.equal((await runtime.verify(evaluated.run.id)).head, evaluated.run.head)
    const deployment = deployed.definition.id
    const digestCredential = value => createHash('sha256').update(value).digest('hex')
    const enroll = async (participantId, role) => {
      const id = randomUUID()
      const inviteToken = randomUUID()
      const memberToken = randomUUID()
      await runtime.invite(deployment, { id, participantId, identity: { issuer: 'import-test', subject: participantId },
        roles: [role], expiresAtMs: Date.now() + 60_000, credentialDigest: digestCredential(inviteToken) })
      await new CollectiveRuntime(url, inviteToken).joinDeployment(deployment, { invitationId: id, credentialDigest: digestCredential(memberToken) })
      return new CollectiveRuntime(url, memberToken)
    }
    const sponsor = await enroll('sponsor', 'chair')
    const reviewer = await enroll('lin', 'reviewer')
    const outsider = await enroll('guest', 'applicant')
    const message = { commandId: 'announce-review', message: 'report', recipientId: 'lin', payload: 'The review is ready.' }
    await assert.rejects(sponsor.postChannelMessage(deployment, 'findings', message), { status: 401 })
    await runtime.changeRelationship(deployment, 'sponsor-referral', { commandId: 'establish-referral', expectedRevision: 0,
      action: { kind: 'establish', relationshipType: 'referral', source: 'sponsor', target: 'lin', terms: null } })
    await assert.rejects(sponsor.postChannelMessage(deployment, 'findings', { ...message, payload: 42 }), { status: 400 })
    const delivered = await sponsor.postChannelMessage(deployment, 'findings', message)
    assert.deepEqual(await reviewer.channelMessages(deployment, 'findings'), [
      { ...delivered, message: 'report', senderId: 'sponsor', payload: message.payload },
    ])
    await assert.rejects(outsider.channelMessages(deployment, 'findings'), { status: 401 })
    assert.equal((await runtime.verifyDeployment(deployment)).head, (await runtime.deployment(deployment)).head)
    const runner = new CollectivePackageRunner(runtime, credential => new CollectiveRuntime(url, credential), token)
    const resumed = await runner.execute(source, { runId: evaluated.run.id, mode: 'fixture', signal: AbortSignal.timeout(5000) })
    assert.deepEqual(resumed, evaluated)
    const customWork = async job => {
      if (job.mechanism) {
        const application = job.mechanism.dependencies.application
        assert.equal(job.mechanism.dependencies.approval, true)
        assert.equal(job.mechanism.state.records.reviewed.value, false)
        return { kind: 'succeeded', output: { effects: [{ kind: 'setRecord', record: 'reviewed', value: true }],
          output: { participantId: application.participantId, expectedRevision: application.expectedRevision } } }
      }
      assert.equal(job.dependencies.appoint.participantId, 'lin')
      return { kind: 'succeeded', output: { accepted: true } }
    }
    const customRun = { runId: 'headless-sdk-worker', mode: 'live', input: { participantId: 'lin', expectedRevision: 1 },
      signal: AbortSignal.timeout(5000), work: customWork }
    assert.deepEqual((await runner.execute(source, customRun)).waiting, ['intake-reviewed'])
    await runtime.signal(customRun.runId, 'headless-review', 'intake-reviewed', true)
    const live = await runner.execute(source, customRun)
    assert.equal(live.run.status, 'completed')
    assert.equal(live.run.institution.records.reviewed.value, true)
    assert.equal((await runtime.verifyDeployment(live.deploymentId)).head, live.deploymentHead)
    const tampered = structuredClone(source)
    tampered.deployment.roles.reviewer.actors = []
    await writeFile(file, JSON.stringify(tampered))
    await assert.rejects(command('validate-package', file), /authored content digest/)
  } finally {
    output.close()
    server.kill()
    await exited
  }
}

function design() {
  const workers = ['first', 'second']
  const vote = worker => ({
    id: worker, dependencies: ['input', 'ready'],
    action: { kind: 'work', actor: worker, capability: 'vote', instruction: 'Return a vote on the request.' },
  })
  const constant = (id, value) => ({ id, dependencies: [], action: { kind: 'constant', value } })
  return {
    id: 'review-council', title: 'Review council',
    actors: [...workers.map(id => ({ id, capabilities: ['vote'] })), { id: 'editor', capabilities: ['deliver'] }],
    collectives: [{ id: 'council', members: workers.map(id => ({ kind: 'actor', id })) }],
    nodes: [
      { id: 'input', dependencies: [], action: { kind: 'input' } },
      { id: 'ready', dependencies: [], action: { kind: 'wait', signal: 'review-ready' } },
      ...workers.map(vote),
      { id: 'decision', dependencies: workers, action: { kind: 'decide', collective: 'council', quorum: 2, approvals: 2 } },
      { id: 'gate', dependencies: ['decision'], action: { kind: 'requireApproval', decision: 'decision' } },
      constant('market', {
        proposers: { editor: { capacity: 1, preferences: ['release'] } },
        receivers: { release: { capacity: 1, preferences: ['editor'] } },
      }),
      constant('appointment', { proposer: 'editor', receiver: 'release' }),
      { id: 'matching', dependencies: ['market'], action: { kind: 'matchingCheck', problem: 'market' } },
      { id: 'assigned', dependencies: ['matching', 'appointment'], action: { kind: 'requireMatch', assessment: 'matching', pair: 'appointment' } },
      constant('evidence-model', {
        actual: 'checked', agents: ['editor'], worlds: {
          checked: { facts: ['ready'], observations: { editor: 'acknowledged' } },
          pending: { facts: [], observations: { editor: 'awaiting' } },
        },
      }),
      { id: 'knowledge', dependencies: ['evidence-model'], action: { kind: 'epistemicCheck', model: 'evidence-model',
        formula: { op: 'knows', agent: 'editor', value: { op: 'atom', name: 'ready' } } } },
      { id: 'informed', dependencies: ['knowledge'], action: { kind: 'requireKnowledge', assessment: 'knowledge' } },
      constant('risk-model', {
        network: { variables: { defect: { outcomes: ['yes', 'no'], probabilities: [0.1, 0.9] } } },
        query: 'defect', decision: { losses: { release: { yes: 5, no: 0 } }, abstentionLoss: 1 },
      }),
      { id: 'risk', dependencies: ['risk-model'], action: { kind: 'bayesianCheck', evaluation: 'risk-model' } },
      { id: 'affordable-risk', dependencies: ['risk'], action: { kind: 'requireBayesianAction', assessment: 'risk', action: 'release' } },
      constant('model-variants', {
        models: Object.fromEntries([['baseline', 0.1], ['stressed', 0.18]].map(([id, failure]) => [id, {
          variables: { defect: { outcomes: ['yes', 'no'], probabilities: [failure, 1 - failure] } },
        }])),
        query: 'defect', losses: { release: { yes: 5, no: 0 } }, abstentionLoss: 1, criterion: 'minimaxLoss',
      }),
      { id: 'risk-bounds', dependencies: ['model-variants'], action: { kind: 'robustBayesianCheck', evaluation: 'model-variants' } },
      { id: 'bounded-risk', dependencies: ['risk-bounds'], action: { kind: 'requireRobustBayesianAction', assessment: 'risk-bounds', action: 'release' } },
      constant('arena', {
        initial: 'start', objective: { kind: 'reachAvoid', targets: ['complete'] },
        states: {
          start: { owner: 'controller', moves: { verify: 'complete', skip: 'stuck' } },
          complete: { owner: 'environment', moves: { wait: 'complete' } },
          stuck: { owner: 'environment', moves: { wait: 'stuck' } },
        },
      }),
      constant('move', 'verify'),
      { id: 'strategy', dependencies: ['arena'], action: { kind: 'gameCheck', problem: 'arena' } },
      { id: 'safe-move', dependencies: ['strategy', 'move'], action: { kind: 'requireWinningMove', assessment: 'strategy', proposal: 'move' } },
      { id: 'deliver', dependencies: ['gate', 'assigned', 'informed', 'affordable-risk', 'bounded-risk', 'safe-move'],
        action: { kind: 'work', actor: 'editor', capability: 'deliver', instruction: 'Return the invocation input with approved true.' } },
    ],
    output: 'deliver',
    fixture: {
      input: { example: true }, signals: [{ name: 'review-ready', value: true }],
      work: [...workers.map(node => ({ node, value: { vote: 'approve' } })), { node: 'deliver', value: { approved: true } }],
      expect: { status: 'completed', output: { approved: true } },
    },
  }
}

export async function checkCollectiveAuthoring({ directory, runtime, origin, token }) {
  const liveModel = process.env.MEROCOSM_AUTHORING_MODEL
  const liveModelUrl = process.env.MEROCOSM_AUTHORING_MODEL_URL
  assert.equal(Boolean(liveModel), Boolean(liveModelUrl), 'Set both live authoring model settings.')
  let authorCalls = 0, workerCalls = 0
  let version = 1, previousId, institutional = false, institutionalCalls = 0, institutionalGraphs = 0, draftRepairs = 0
  let roleDrafts = 0, roleChangeRepairs = 0
  let fixtureDrafts = 0, fixtureCorrections = 0
  let compilerFixture = false, buildAttempts = 0, environmentDrafts = 0, environmentRepairs = 0, revision
  const provider = createServer(async (request, response) => {
    try {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      const call = JSON.parse(Buffer.concat(chunks))
      const prompt = call.messages.at(-1).content
      let answer
      let finishReason = 'stop'
      if (compilerFixture) {
        if (prompt.startsWith('Write a complete Rust mechanism') || prompt.startsWith('Repair a Rust mechanism using its failed native fixture.')) buildAttempts++
        if (prompt.startsWith('Repair a Rust environment evaluator')) environmentRepairs++
        if (prompt.startsWith('Define the executable environments') && ++environmentDrafts === 1) {
          await once(response, 'close')
          return
        }
        answer = portableFixtureReply(prompt, buildAttempts, revision)
      } else if (prompt.startsWith('Declare the Merocosm roles')) {
        const { deployment: { roles, appointments }, fixture: { members } } = deploymentDesign()
        const actorRoles = Object.fromEntries(roles.flatMap(role => role.actors.map(actor => [actor, [role.id]])))
        answer = { actorRoles, roles: roles.map(({ id }) => ({ id,
          initialMembers: members.filter(member => member.roles.includes(id)).map(member => member.id),
          appointmentEffects: Object.fromEntries(appointments.filter(policy => policy.addRoles.includes(id)).map(policy => [policy.id, 'add'])),
        })) }
        if (roleDrafts++ === 0) actorRoles.reviewer = ['unknown-role']
        else assert.match(prompt, /Declare the role unknown-role assigned to actor reviewer/)
      } else if (prompt.startsWith('Correct the role change for this single Merocosm appointment.')) {
        roleChangeRepairs++
        const details = JSON.parse(prompt.split('\n').at(-1))
        assert.equal(details.policy, 'grant-review')
        assert.deepEqual(details.roles, ['applicant'])
        assert.deepEqual(details.after, ['applicant', 'reviewer'])
        assert.deepEqual(details.expected, ['reviewer'])
        answer = { addRoles: ['reviewer'], removeRoles: ['applicant'] }
      } else if (prompt.startsWith('Author the Merocosm deployment')) {
        const { deployment: { roles, appointments, ...policies }, fixture: { workers, relationships, expectedRoles } } = deploymentDesign()
        policies.appointments = appointments.map(({ addRoles: _add, removeRoles: _remove, ...appointment }) => appointment)
        answer = { deployment: policies, fixture: { workers, relationships, expectedRoles } }
        institutionalCalls++
        const context = prompt.split('\n').findLast(line => line.startsWith('{"brief"'))
        assert.deepEqual(JSON.parse(context).roles, roles)
        assert.deepEqual(JSON.parse(context).appointmentChanges, { 'grant-review': { addRoles: ['reviewer'], removeRoles: [] } })
        if (institutionalCalls === 1) {
          assert.equal(call.response_format?.type, 'json_schema')
          assert.equal(call.structured_outputs, undefined)
          const deploymentSchema = call.response_format.json_schema.schema.properties.deployment.properties
          const pinned = deploymentSchema.appointments.prefixItems[0].properties
          assert.equal(pinned.id.const, 'grant-review')
          assert.equal(pinned.node.const, 'appoint')
          assert.equal(pinned.authority.properties.kind.const, 'mechanism')
          assert.equal(pinned.authority.properties.node.const, 'choose')
          assert.equal(Object.hasOwn(pinned, 'addRoles'), false)
          finishReason = 'length'
        } else if (institutionalCalls === 2) {
          assert.equal(call.response_format, undefined)
          assert.equal(call.structured_outputs, undefined)
          policies.appointments[0].candidates.role = 'unknown-role'
        } else if (institutionalCalls === 3) {
          policies.appointments[0].candidates.role = 'chair'
        } else {
          assert.match(prompt, /candidate selector excludes fixture nominee lin/)
        }
      } else if (prompt.startsWith('Author a runnable Merocosm collective.') || prompt.startsWith('Repair this Merocosm graph draft')) {
        authorCalls++
        if (institutional) {
          institutionalGraphs++
          const { deployment: _deployment, fixture: _fixture, ...graph } = deploymentDesign()
          answer = { ...graph, useDeployment: true }
          if (prompt.startsWith('Repair this Merocosm graph draft')) {
            assert.match(JSON.parse(prompt.split('\n').at(-1)).feedback, /Unrecognized key: "scope"/)
            draftRepairs++
          } else if (!draftRepairs) {
            answer.nodes.at(-1).action.scope = {}
          }
        } else {
          const { fixture: _fixture, ...graph } = design()
          answer = graph
          if (authorCalls === 1) answer.nodes.at(-1).dependencies = ['missing-gate']
          if (version === 2) {
            assert.ok(prompt.includes('Return the invocation input with approved true.'))
            answer.nodes.at(-1).action.instruction = 'Return the invocation input and acknowledge approval.'
          }
        }
      } else if (prompt.startsWith('Draft the Merocosm execution fixture')) {
        const { fixture: { input, work, signals, expect } } = institutional ? deploymentDesign() : design()
        const properties = call.response_format.json_schema.schema.properties
        answer = { ...(Object.hasOwn(properties, 'input') && { input }), work: Object.fromEntries(work.map(({ node, value }) => [node, value])),
          signals: Object.fromEntries(signals.map(({ name, value }) => [name, value])), expect }
        if (institutional) {
          assert.equal(Object.hasOwn(properties, 'input'), false)
          const context = prompt.split('\n').findLast(line => line.startsWith('{"brief"'))
          assert.deepEqual(JSON.parse(context).fixtureInput, input)
          const schema = properties.work
          assert.deepEqual(schema.required.sort(), ['choose', 'record'])
          assert.equal(schema.additionalProperties, false)
          assert.deepEqual(schema.properties.choose.properties.output.required, ['participantId', 'expectedRevision'])
          if (fixtureDrafts++ === 0) answer.work.appoint = { accepted: true }
          else {
            assert.match(JSON.parse(prompt.split('\n').at(-1)).feedback, /Unrecognized key: "appoint"/)
            answer.work.record = { output: { accepted: true } }
          }
        }
      } else if (prompt.startsWith('Correct the output of this ordinary Merocosm worker.')) {
        fixtureCorrections++
        const schema = call.response_format.json_schema.schema.properties.value
        assert.deepEqual(schema.properties, { accepted: { type: 'boolean' } })
        answer = { value: { accepted: true } }
      } else if (prompt.startsWith('Execute the assigned Merocosm task.')) {
        workerCalls++
        const data = JSON.parse(prompt.split('\n').at(-1))
        if (institutional && prompt.includes('Nominate the participant')) {
          assert.equal(data.state.records.reviewed.value, false)
          assert.equal(data.dependencies.approval, true)
          answer = { effects: [{ kind: 'setRecord', record: 'reviewed', value: true }], output: data.dependencies.application }
        } else if (institutional) {
          assert.equal(data.dependencies.appoint.participantId, 'lin')
          answer = { accepted: true }
        } else if (prompt.includes('Return a vote on the request.')) {
          assert.deepEqual(Object.keys(data.dependencies), ['input', 'ready'])
          answer = { vote: 'approve' }
        } else {
          assert.equal(data.dependencies.gate.status, 'approved')
          assert.deepEqual(data.dependencies.assigned, { proposer: 'editor', receiver: 'release' })
          assert.equal(data.dependencies.informed.holds, true)
          assert.deepEqual(data.dependencies['affordable-risk'].decision.recommendation, { kind: 'act', action: 'release' })
          assert.deepEqual(data.dependencies['bounded-risk'], { kind: 'act', action: 'release' })
          assert.equal(data.dependencies['safe-move'].approvedMove, 'verify')
          answer = { approved: true, input: data.input }
        }
      } else {
        answer = { reply: 'I can author this runnable collective.', memories: [],
          actions: [institutional
            ? { type: 'authorCollective', title: 'Repair cooperative', brief: 'Create a repair cooperative with appointed reviewers and a private referral channel.' }
            : { type: 'authorCollective', title: 'Review council', brief: 'Create a review council with independent votes and gated delivery.', previousId: previousId ?? null }] }
      }
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ choices: [{ finish_reason: finishReason,
        message: { content: finishReason === 'length' ? '{' : typeof answer === 'string' ? answer : JSON.stringify(answer) } }] }))
    } catch (error) {
      response.statusCode = 500
      response.end(String(error))
    }
  })
  provider.listen(0, '127.0.0.1')
  await once(provider, 'listening')
  const saved = { url: process.env.MEROCOSM_RUNTIME_URL, token: process.env.MEROCOSM_RUNTIME_TOKEN }
  Object.assign(process.env, { MEROCOSM_RUNTIME_URL: origin, MEROCOSM_RUNTIME_TOKEN: token })
  let app
  const portableEvidence = process.env.MEROCOSM_AUTHORING_PORTABLE_EVIDENCE
  const revisionEvidence = process.env.MEROCOSM_AUTHORING_REVISION_EVIDENCE
  const generateRevisionFixtures = process.env.MEROCOSM_AUTHORING_GENERATE_REVISION_FIXTURES === '1'
  if (revisionEvidence && !portableEvidence) throw new Error('Set MEROCOSM_AUTHORING_PORTABLE_EVIDENCE for the revision base evidence.')
  const testCompiler = process.env.MEROCOSM_TEST_ASSISTANT_COMPILER === '1'
  const readCommand = command => call('/assistant', command, app.socketPath, liveModel ? 125_000 : 10_000).catch(error => {
    throw new Error(command.type + ': ' + error.message, { cause: error })
  })
  async function request(command, wait = true) {
    const result = await readCommand(command)
    const message = result.session?.messages.at(-1)
    if (wait && command.type === 'send' && message?.collectiveAuthoringId && !message.collective) {
      return await waitForAuthoring(command.id, message.collectiveAuthoringId, job => job.state === 'completed')
    }
    return result
  }
  async function waitForAuthoring(sessionId, jobId, ready) {
    const deadline = performance.now() + (liveModel ? 720_000 : testCompiler ? 180_000 : 30_000)
    let job
    while (performance.now() < deadline) {
      const result = await readCommand({ type: 'read', id: sessionId })
      job = result.collectiveAuthoring?.find(item => item.id === jobId)
      if (job && ready(job)) return result
      assert.ok(!['interrupted', 'failed', 'canceled'].includes(job?.state), JSON.stringify(job))
      await setTimeout(liveModel ? 250 : 30)
    }
    assert.fail('Collective authoring did not reach its checkpoint. ' + JSON.stringify(job))
  }
  const launch = async () => {
    app = await serve(join(directory, 'a'))
    app.store.saveProvider({ id: 'local', name: 'Fixture model', model: 'fixture', kind: 'compatible',
      baseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1' })
  }
  const stop = async () => {
    if (!app) return
    const current = app
    app = undefined
    const closed = once(current.server, 'close')
    await Promise.all([current.assistant.close(), current.work.close(), current.worldWork.close(), current.evolution.close()])
    current.server.close()
    current.server.closeAllConnections()
    await closed
    await Promise.all([current.societies.close(), current.agUi.close(), current.mcpShare.close(), current.engine.close()])
    current.store.db.close()
  }
  async function waitFor(session, id, state, timeoutMs = 2500) {
    const deadline = performance.now() + timeoutMs
    while (performance.now() < deadline) {
      const attempt = (await request({ type: 'read', id: session })).collectives.find(item => item.id === id)
      if (attempt?.state === state) return attempt
      assert.ok(!['interrupted', 'failed', 'canceled'].includes(attempt?.state), JSON.stringify(attempt))
      await setTimeout(25)
    }
    assert.fail('Collective did not reach ' + state)
  }
  try {
    await launch()
    const { session } = await request({ type: 'create' })
    const other = (await request({ type: 'create' })).session
    const sent = { type: 'send', id: session.id, providerId: 'local', text: 'Author a native review collective with two independent votes.', requestId: randomUUID() }
    const authored = await request(sent)
    const project = authored.session.messages.at(-1).collective
    assert.equal(project?.title, 'Review council', authored.session.messages.at(-1).text)
    assert.equal(authorCalls, 2)
    await request(sent)
    assert.equal(authorCalls, 2)
    const exported = (await request({ type: 'readCollective', id: session.id, projectId: project.id })).collectiveProject
    assert.equal(exported.digest, project.digest)
    assert.match(exported.source.manifest.authoringDigest, /^[a-f0-9]{64}$/)
    await assert.rejects(request({ type: 'readCollective', id: other.id, projectId: project.id }), /outside the conversation/)
    assert.equal((await waitFor(session.id, project.id, 'completed')).assessment, 'passed')

    await runtime.publish(exported.source.manifest)
    await runtime.invoke('outside-collective', project.digest, { private: true })
    await runtime.signal('outside-collective', 'outside-ready', 'review-ready', true)
    const fixtureId = randomUUID()
    await request({ type: 'startCollective', id: session.id, projectId: project.id, attemptId: fixtureId, mode: 'fixture' })
    const fixture = await waitFor(session.id, fixtureId, 'completed')
    assert.equal(fixture.assessment, 'passed')
    assert.equal(workerCalls, 0)
    assert.equal((await runtime.run('outside-collective')).nodes.first.status, 'queued')
    assert.equal((await runtime.verify(fixture.runId)).head, fixture.head)

    const liveId = randomUUID()
    await request({ type: 'startCollective', id: session.id, projectId: project.id, attemptId: liveId, mode: 'live', providerId: 'local', input: { context: 'live' } })
    const live = await waitFor(session.id, liveId, 'waiting')
    assert.deepEqual(live.signals, ['review-ready'])
    await stop()
    await launch()
    await waitFor(session.id, liveId, 'waiting')
    await assert.rejects(request({ type: 'signalCollective', id: other.id, attemptId: liveId, commandId: randomUUID(), name: 'review-ready', value: true }), /outside the conversation/)
    await request({ type: 'signalCollective', id: session.id, attemptId: liveId, commandId: randomUUID(), name: 'review-ready', value: true })
    const verified = await waitFor(session.id, liveId, 'completed')
    assert.deepEqual(verified.output, { approved: true, input: { context: 'live' } })
    assert.equal(workerCalls, 3)
    assert.equal((await runtime.verify(live.runId)).head, verified.head)

    version = 2
    previousId = project.id
    const revised = (await request({ ...sent, requestId: randomUUID(), text: 'Revise the saved native collective and keep its review gate.' })).session.messages.at(-1).collective
    assert.notEqual(revised.digest, project.digest)
    const successor = (await request({ type: 'readCollective', id: session.id, projectId: revised.id })).collectiveProject
    assert.equal(successor.previousId, project.id)
    assert.equal((await waitFor(session.id, revised.id, 'completed')).assessment, 'passed')
    assert.equal((await runtime.verify(live.runId)).digest, project.digest)

    institutional = true
    const fixedInput = { participantId: 'lin', expectedRevision: 1 }
    const authoringMessage = (await request({ ...sent, requestId: randomUUID(), text: 'Author a cooperative with appointed reviewers.',
      collectiveFixtureInput: fixedInput })).session.messages.at(-1)
    const organized = authoringMessage.collective
    assert.equal(organized?.title, 'Repair cooperative', authoringMessage.text)
    assert.equal(institutionalCalls, 4)
    assert.equal(institutionalGraphs, 2)
    assert.equal(draftRepairs, 1)
    assert.equal(fixtureDrafts, 2)
    assert.equal(fixtureCorrections, 1)
    const organizedProject = (await request({ type: 'readCollective', id: session.id, projectId: organized.id })).collectiveProject
    assert.equal(roleDrafts, 2)
    assert.equal(roleChangeRepairs, 1)
    assert.deepEqual(organizedProject.source.fixture.input, fixedInput)
    assert.equal(organized.deployable, true)
    assert.deepEqual(organizedProject.source.manifest.actors.reviewer.capabilities, ['record'])
    const initial = await waitFor(session.id, organized.id, 'completed')
    assert.equal(initial.assessment, 'passed')
    const scenario = await runtime.verifyDeployment(initial.deploymentId)
    assert.equal(scenario.head, initial.deploymentHead)
    const events = await runtime.deploymentEvents(initial.deploymentId, 0)
    const appointment = events.find(event => event.transition.kind === 'memberAppointed')
    assert.equal(appointment.transition.membership.participantId, 'lin')
    assert.deepEqual(appointment.transition.membership.roles, ['reviewer'])
    assert.ok(events.some(event => event.transition.kind === 'relationshipChanged'))
    assert.ok(events.some(event => event.transition.kind === 'workClaimed' && event.transition.participantId === 'lin'))
    assert.equal((await runtime.verify(initial.runId)).institution.records.reviewed.value, true)
    const deploymentCommand = { type: 'deployCollective', id: session.id, projectId: organized.id,
      deploymentId: 'app-release-' + organized.id }
    await assert.rejects(request({ ...deploymentCommand, id: other.id }), /outside the conversation/)
    const deployed = (await request(deploymentCommand)).collectiveDeployment
    assert.equal(deployed.digest, organized.digest)
    assert.equal((await runtime.verifyDeployment(deployed.id)).sequence, 1)
    assert.deepEqual((await request(deploymentCommand)).collectiveDeployment, deployed)
    const institutionalRunId = randomUUID()
    const nomination = { participantId: 'lin', expectedRevision: 1 }
    await request({ type: 'startCollective', id: session.id, projectId: organized.id, attemptId: institutionalRunId,
      mode: 'live', providerId: 'local', input: nomination })
    const parked = await waitFor(session.id, institutionalRunId, 'waiting')
    await stop()
    await checkExport(directory, organizedProject.source, organized.digest)
    await launch()
    const resumed = await waitFor(session.id, institutionalRunId, 'waiting')
    assert.equal(resumed.deploymentId, parked.deploymentId)
    await request({ type: 'signalCollective', id: session.id, attemptId: institutionalRunId, commandId: randomUUID(),
      name: 'intake-reviewed', value: true })
    const enacted = await waitFor(session.id, institutionalRunId, 'completed')
    assert.deepEqual(enacted.output, { accepted: true })
    const resumedEvents = await runtime.deploymentEvents(enacted.deploymentId, 0)
    assert.equal(resumedEvents.filter(event => event.transition.kind === 'joined').length, 2)
    assert.equal(resumedEvents.filter(event => event.transition.kind === 'memberAppointed').length, 1)
    institutional = false

    if (liveModel) {
      const providerId = 'live-authoring-model'
      app.store.saveProvider({ id: providerId, name: 'Live authoring model', kind: 'compatible', model: liveModel, baseUrl: liveModelUrl })
    }
    const deploymentEvidence = process.env.MEROCOSM_AUTHORING_DEPLOYMENT_EVIDENCE
    const matchingEvidence = process.env.MEROCOSM_AUTHORING_EVIDENCE
    if (liveModel && ((!deploymentEvidence && !portableEvidence) || matchingEvidence)) {
      const providerId = 'live-authoring-model'
      const { session } = await request({ type: 'create' })
      const authored = await request({
        type: 'send', id: session.id, requestId: randomUUID(), providerId,
        text: 'Save a native graph-only collective to assign instruments at a polar station. There is one actor, registrar, and no deployment, membership, or collective groups. Use exactly five nodes: roster (constant), request (input), allocation (matchingCheck over roster), admit (requireMatch of allocation and request), record (work for registrar depending only on admit). The output is record. Roster: mika prefers spectrometer then camera, sam prefers camera then spectrometer. Spectrometer prefers sam then mika, camera prefers mika then sam. Each capacity is 1. The registrar returns the admitted pair exactly. The passing fixture input, record work value, and expected output are each {"proposer":"mika","receiver":"spectrometer"}. There are no signals.',
      })
      const message = authored.session.messages.at(-1)
      assert.ok(message.collective, message.text)
      const { collectiveProject } = await request({ type: 'readCollective', id: session.id, projectId: message.collective.id })
      const fixture = await waitFor(session.id, collectiveProject.id, 'completed', 40_000)
      assert.equal(fixture.assessment, 'passed')
      const manifest = collectiveProject.source.manifest
      assert.equal(manifest.graph.nodes.allocation.action.kind, 'matchingCheck')
      assert.equal(manifest.graph.nodes.admit.action.kind, 'requireMatch')

      const accepted = { proposer: 'sam', receiver: 'camera' }
      const rejected = { proposer: 'mika', receiver: 'camera' }
      const attemptId = randomUUID()
      const deniedId = randomUUID()
      for (const [id, input] of [[attemptId, accepted], [deniedId, rejected]]) {
        await request({ type: 'startCollective', id: session.id, projectId: collectiveProject.id, attemptId: id, mode: 'live', providerId, input })
      }
      const [allowed, denied] = await Promise.all([
        waitFor(session.id, attemptId, 'completed', 45_000),
        waitFor(session.id, deniedId, 'failed', 45_000),
      ])
      assert.deepEqual(allowed.output, accepted)
      const allowedRun = await runtime.verify(allowed.runId)
      const deniedRun = await runtime.verify(denied.runId)
      assert.equal(allowedRun.head, allowed.head)
      assert.equal(deniedRun.head, denied.head)
      assert.equal(deniedRun.nodes.admit.status, 'failed')
      assert.equal(deniedRun.nodes.record.status, 'canceled')
      if (matchingEvidence) {
        await writeFile(matchingEvidence, JSON.stringify({ model: liveModel, collectiveProject, fixture, allowedRun, deniedRun }, null, 2), { flag: 'wx' })
      }
      console.log('Live Assistant authored and verified a matching-gated collective with ' + liveModel + '.')
    }

    if ((liveModel && portableEvidence) || testCompiler) {
      compilerFixture = !liveModel
      const providerId = compilerFixture ? 'local' : 'live-authoring-model'
      const { session: compilerSession } = await request({ type: 'create' })
      const { id } = compilerSession
      const buildId = randomUUID()
      const queued = await request({ type: 'send', id, providerId, requestId: buildId,
        collectiveFixtureInput: [2, 8, 4], collectiveBuild: { title: 'Rooftop Shading Cooperative', mechanisms: 'rust',
          ...(compilerFixture ? {} : { fixtureOutput: 4 }), worlds: { brief: [
          'The world is named shade-yard and has a single seat named yard held by a steward. A scenario has start and capacity as nonnegative integers. World state is {"charge":integer}. The initial charge is start.',
          'After initialization the yard seat has one opportunity named adjust. Its only action add takes a positive integer. The next frame adds that value to charge, capped at capacity, and finishes the episode. No feedback is needed. Publish charge to the yard seat.',
        ].join(' '), observationSchemas: { 'shade-yard': { charge: { type: 'integer', minimum: 0 } } },
        ...(compilerFixture ? {} : { fixtures: { 'shade-yard': [worldFixture(1, 6, 2, 3, 'normal'), worldFixture(4, 9, 12, 9, 'capped')] } }),
        } },
        text: [
          'Author and save a deployable Merocosm collective with a custom Rust mechanism and Rust world evaluator for a rooftop shading cooperative.',
          'Each invocation receives an odd nonempty list of integer field readings. The custom mechanism takes the median, writes it to a scoped institutional record called reading, and returns that integer as the workflow output.',
          'Its initial reading is null. The fixture readings are [2,8,4] and the expected output is 4. One member Sol has the steward role and runs the mechanism. The invocation graph passes input directly to the Rust mechanism, which is the final output. It needs no model workers or additional rules.',
          'Use only steward membership with a worker grant. The environment brief is separate. Include a mechanism that writes the median to the reading record and returns it directly.',
        ].join(' '),
      }, false)
      assert.equal(queued.session.messages.at(-1).collectiveAuthoringId, buildId, queued.session.messages.at(-1).text)
      assert.equal(queued.session.messages.at(-1).collective, undefined)
      await assert.rejects(request({ type: 'controlCollectiveAuthoring', id: other.id, jobId: buildId, action: 'cancel' }), /outside the conversation/)
      if (compilerFixture) {
        await waitForAuthoring(id, buildId, job => job.stage === 'environments' && environmentDrafts > 0)
        assert.equal(buildAttempts, 2)
        await stop()
        await launch()
        const interrupted = await request({ type: 'read', id })
        assert.equal(interrupted.collectiveAuthoring.find(job => job.id === buildId).state, 'interrupted')
        await Promise.all([
          request({ type: 'controlCollectiveAuthoring', id, jobId: buildId, action: 'continue' }),
          request({ type: 'controlCollectiveAuthoring', id, jobId: buildId, action: 'continue' }),
        ])
      }
      const { session } = await waitForAuthoring(id, buildId, job => job.state === 'completed')
      const message = session.messages.at(-1)
      assert.ok(message.collective, message.text)
      const projectId = message.collective.id
      const { collectiveProject: authored } = await request({ type: 'readCollective', id, projectId })
      const { source } = authored
      assert.ok(source.extensions && Object.keys(source.extensions).length === 2, JSON.stringify({ extensions: Object.keys(source.extensions ?? {}), worlds: source.worlds }))
      assert.equal(authored.worldFixtures.length, 2)
      for (const receipt of authored.worldFixtures) {
        const caseDefinition = source.fixture.worlds[receipt.world].find(item => item.id === receipt.fixture)
        const episode = await runtime.verifyWorld(receipt.worldId, receipt.episodeId)
        assert.equal(episode.head, receipt.head)
        assert.deepEqual(episode.frame.result.state, caseDefinition.steps.at(-1).expect.state)
        assert.equal(receipt.implementationDigest, source.worlds[receipt.world].implementationDigest)
        assert.equal((await runtime.worldCheckpoint(receipt.worldId, receipt.episodeId, receipt.frame)).digest, receipt.checkpoint)
      }
      const exported = join(directory, 'shade-export.json')
      await writeFile(exported, JSON.stringify(source))
      const cli = async () => JSON.parse((await exec(process.execPath, ['build/src/daemon/cli.js', 'runtime',
        'evaluate-package-worlds', exported, 'shade-export', 'shade-yard'], { env: { ...process.env,
        MEROCOSM_RUNTIME_TOKEN: token, MEROCOSM_RUNTIME_URL: origin } })).stdout)
      const portableReceipts = await cli()
      assert.deepEqual(await cli(), portableReceipts)
      assert.deepEqual(portableReceipts.map(receipt => [receipt.fixture, receipt.implementationDigest]),
        authored.worldFixtures.map(receipt => [receipt.fixture, receipt.implementationDigest]))
      const fixture = await waitFor(id, projectId, 'completed', 45_000)
      assert.equal(fixture.assessment, 'passed', JSON.stringify(fixture))
      const run = await runtime.verify(fixture.runId)
      assert.equal(run.institution.records.reading.value, 4)
      const binding = Object.values(source.manifest.graph.nodes).find(node => node.action.kind === 'applyMechanism').action.mechanism
      assert.equal(source.extensions[binding.implementationDigest].source.language, 'rust')
      const worker = resolve(process.env.MEROCOSM_EXTENSION_WORKER)
      const attemptId = randomUUID()
      await request({ type: 'startCollective', id, projectId, attemptId, mode: 'live', providerId, input: [100, 3, 7, 11, 1] })
      const live = await waitFor(id, attemptId, 'completed', 60_000)
      const liveRun = await runtime.verify(live.runId)
      assert.equal(liveRun.institution.records.reading.value, 7)
      assert.equal(liveRun.nodes[source.manifest.graph.output].output, 7)

      const deploymentId = 'shade-cooperative'
      const worldId = 'shade-qualification'
      await request({ type: 'deployCollective', id, projectId, deploymentId })
      const { collectiveWorldDeployment: published } = await request({ type: 'deployCollectiveWorld',
        id, projectId, deploymentId, world: 'shade-yard', worldId })
      assert.equal(source.worlds['shade-yard'].implementationDigest, published.implementationDigest)
      const module = join(directory, 'shade-evaluate.wasm')
      await writeFile(module, extractPackageExtension(source, published.implementationDigest))
      const config = join(directory, 'shade-worker.json')
      await writeFile(config, JSON.stringify({ runtimeUrl: origin, capability: published.capability,
        implementationDigest: published.implementationDigest, kind: 'world', module }))
      const grant = await runtime.grant(published.evaluatorDigest, published.actor, undefined, published.implementationDigest)
      const evaluate = () => exec(worker, ['once', config], { env: { MEROCOSM_WORKER_TOKEN: grant.token }, timeout: 15_000 })
      await runtime.openWorld(worldId, { id: 'base', seed: '31'.repeat(32), scenario: { start: 3, capacity: 7 } })
      await evaluate()
      const initial = await runtime.worldCheckpoint(worldId, 'base', 0)
      assert.deepEqual(initial.frame.result.state, { charge: 3 })
      await runtime.forkWorld(worldId, { id: 'fork', parent: 'base', frame: 0, checkpoint: initial.digest })
      const credential = randomUUID(), invitationToken = randomUUID()
      const hash = value => createHash('sha256').update(value).digest('hex')
      await runtime.invite(deploymentId, { id: 'steward-invitation', identity: { issuer: 'shade-test', subject: 'sol' }, participantId: 'sol',
        roles: ['steward'], expiresAtMs: Date.now() + 60_000, credentialDigest: hash(invitationToken) })
      await new CollectiveRuntime(origin, invitationToken).joinDeployment(deploymentId,
        { invitationId: 'steward-invitation', credentialDigest: hash(credential) })
      const member = new CollectiveRuntime(origin, credential)
      for (const [episode, payload] of [['base', 2], ['fork', 8]]) {
        assert.deepEqual((await member.worldSeat(worldId, episode, 'yard')).observations, { charge: 3 })
        await member.submitWorldAction(worldId, episode, 'yard',
          { commandId: 'add-charge', action: 'add', frame: 0, opportunity: 'adjust', payload })
        await evaluate()
      }
      const base = await runtime.verifyWorld(worldId, 'base')
      const fork = await runtime.verifyWorld(worldId, 'fork')
      assert.equal(base.phase.kind, 'finished')
      assert.equal(fork.phase.kind, 'finished')
      assert.deepEqual(base.frame.result.state, { charge: 5 })
      assert.deepEqual(fork.frame.result.state, { charge: 7 })
      await runtime.revoke(grant.id)
      const comparisonCommand = { type: 'compareCollectiveWorldBranches', id, projectId, worldId, parent: 'base', branch: 'fork' }
      const { collectiveWorldComparison: comparison } = await request(comparisonCommand)
      assert.deepEqual(comparison.parent.state, { charge: 5 })
      assert.deepEqual(comparison.branch.state, { charge: 7 })
      assert.equal(comparison.parent.head, base.head)
      assert.equal(comparison.branch.head, fork.head)
      assert.equal(comparison.forkCheckpoint, initial.digest)
      assert.equal((await request(comparisonCommand)).collectiveWorldComparison.id, comparison.id)
      await assert.rejects(request({ ...comparisonCommand, id: other.id }), /outside the conversation/)
      await assert.rejects(request({ ...comparisonCommand, parent: 'fork', branch: 'base' }), /parent episode and its fork/)
      const worldJournal = async episode => {
        const events = []
        while (events.length < episode.sequence) {
          const page = await runtime.worldEvents(episode.worldId, episode.id, events.length, 8)
          assert.ok(page.length, 'World journal ended before the verified head.')
          events.push(...page)
        }
        assert.equal(events.at(-1).hash, episode.head)
        return events
      }
      const evaluatorJournals = events => Promise.all(events.flatMap(({ transition }) =>
        transition.kind === 'frameCommitted' ? [transition] : []).map(async ({ runId, runHead }) => {
        const [evaluation, events] = await Promise.all([runtime.verify(runId), runtime.events(runId)])
        assert.equal(evaluation.head, runHead)
        return { evaluation, events }
      }))
      const fixtureJournals = project => Promise.all(project.worldFixtures.map(async receipt => {
        const [episode, definition] = await Promise.all([runtime.verifyWorld(receipt.worldId, receipt.episodeId), runtime.worldDefinition(receipt.worldId)])
        const events = await worldJournal(episode)
        const [evaluator, evaluations] = await Promise.all([runtime.manifest(definition.evaluatorDigest), evaluatorJournals(events)])
        return { receipt, episode, definition, evaluator, events, evaluations }
      }))
      if (portableEvidence) {
        const [publishedManifest, evaluatorManifest, mechanismEvents, liveEvents, worldDefinition, baseEvents, forkEvents] = await Promise.all([
          runtime.manifest(authored.digest), runtime.manifest(published.evaluatorDigest), runtime.events(run.id), runtime.events(liveRun.id),
          runtime.worldDefinition(worldId), worldJournal(base), worldJournal(fork),
        ])
        const worldRuns = await evaluatorJournals([...baseEvents, ...forkEvents])
        const worldFixtureRuns = await fixtureJournals(authored)
        await writeFile(portableEvidence, JSON.stringify({
          model: liveModel ?? 'fixture', authored, fixture, run, live: liveRun, published, initial, base, fork, comparison,
          publishedManifest, evaluatorManifest, mechanismEvents, liveEvents, worldDefinition, baseEvents, forkEvents, worldRuns, worldFixtureRuns,
        }, null, 2), { flag: 'wx' })
      }
      if (compilerFixture) {
        assert.equal(buildAttempts, 3)
        assert.equal(environmentDrafts, 2)
        assert.equal(environmentRepairs, 1)
        await stop()
        await launch()
        assert.deepEqual((await request({ type: 'readCollective', id, projectId })).collectiveWorldComparisons, [comparison])
      }
      const scopes = compilerFixture ? ['full', 'evaluators'] : revisionEvidence ? ['evaluators'] : []
      for (const scope of scopes) {
        revision = { projectId, comparison }
        const scoped = scope === 'evaluators'
        const mechanismCalls = buildAttempts
        const revisedId = randomUUID()
        const brief = 'Revise shade-yard so each admitted add quantity is halved using floor division before the capacity cap. Keep the same initialization, opportunity, schemas and terminal transition.'
        const scopedWorld = { brief, revise: { evaluators: ['shade-yard'], comparisons: [comparison.id] },
          ...(compilerFixture || generateRevisionFixtures ? {} : { fixtures: { 'shade-yard': [worldFixture(1, 6, 2, 2, 'normal'), worldFixture(4, 9, 12, 9, 'capped')] } }) }
        const command = { type: 'send', id, providerId, requestId: revisedId,
          ...(scoped ? {} : { collectiveFixtureInput: [2, 8, 4] }),
          collectiveBuild: scoped ? { previousId: projectId, worlds: scopedWorld } : { previousId: projectId, mechanisms: 'rust',
            worlds: { brief, observationSchemas: { 'shade-yard': { charge: { type: 'integer', minimum: 0 } } } } },
          text: 'Revise the evaluator using its verified branch comparison. Halve admitted charges before applying the cap.' }
        if (scoped) {
          await assert.rejects(request({ ...command, id: other.id }), /outside the conversation/)
          await assert.rejects(request({ ...command, collectiveFixtureInput: null }), /accepts world fixtures/)
          await assert.rejects(request({ ...command, collectiveBuild: { previousId: projectId,
            worlds: { ...scopedWorld, revise: { ...scopedWorld.revise, comparisons: ['a'.repeat(64)] } } } }), /outside the base collective/)
        }
        await request(command)
        const { collectiveProject: updated } = await request({ type: 'readCollective', id, projectId: revisedId })
        assert.equal(updated.previousId, projectId)
        assert.notEqual(updated.digest, authored.digest)
        assert.notEqual(updated.source.worlds['shade-yard'].implementationDigest, published.implementationDigest)
        assert.ok(updated.source.extensions[binding.implementationDigest])
        if (!generateRevisionFixtures) assert.equal(updated.worldFixtures.length, 2)
        else assert.ok(updated.source.fixture.worlds['shade-yard'].some(fixture => fixture.steps.length > 0))
        const revisedFixture = await waitFor(id, revisedId, 'completed')
        assert.equal(revisedFixture.assessment, 'passed')
        if (scoped) {
          assert.equal(buildAttempts, mechanismCalls)
          const { replayOracles, ...ancestry } = updated.source.revision
          assert.deepEqual(ancestry, { kind: 'worldEvaluators', baseDigest: authored.digest,
            evaluators: { 'shade-yard': published.implementationDigest }, comparisonIds: [comparison.id] })
          validateEvaluatorRevision(source, updated.source, authored.digest)
          if (compilerFixture || generateRevisionFixtures) {
            assert.ok(replayOracles['shade-yard'])
            const verify = candidate => verifyRevisionReplayOracles(source, candidate, authored.digest,
              portableReplayExecutor(worker), new AbortController().signal)
            assert.deepEqual(await verify(updated.source), [
              { world: 'shade-yard', implementationDigest: replayOracles['shade-yard'].implementationDigest, fixtures: ['normal', 'capped'] },
            ])
            const alteredFixtures = structuredClone(updated.source)
            alteredFixtures.fixture.worlds['shade-yard'][0].steps[0].expect.state = { charge: 99 }
            alteredFixtures.manifest.authoringDigest = collectivePackageDigest(alteredFixtures)
            await assert.rejects(verify(alteredFixtures), /Replay assertions differ/)
          }
          const tampered = structuredClone(updated.source)
          tampered.fixture.input = [1, 2, 3]
          tampered.manifest.authoringDigest = collectivePackageDigest(tampered)
          assert.throws(() => validateEvaluatorRevision(source, tampered, authored.digest), /protected workflow/)
        }

        const revisedDeployment = 'revised-shade-cooperative-' + scope
        const revisedWorld = 'revised-shade-world-' + scope
        await request({ type: 'deployCollective', id, projectId: revisedId, deploymentId: revisedDeployment })
        const { collectiveWorldDeployment: revisedBinding } = await request({ type: 'deployCollectiveWorld', id, projectId: revisedId,
          deploymentId: revisedDeployment, world: 'shade-yard', worldId: revisedWorld })
        await writeFile(module, extractPackageExtension(updated.source, revisedBinding.implementationDigest))
        await writeFile(config, JSON.stringify({ runtimeUrl: origin, capability: revisedBinding.capability,
          implementationDigest: revisedBinding.implementationDigest, kind: 'world', module }))
        const revisedGrant = await runtime.grant(revisedBinding.evaluatorDigest, revisedBinding.actor, undefined, revisedBinding.implementationDigest)
        const evaluateRevised = () => exec(worker, ['once', config], { env: { MEROCOSM_WORKER_TOKEN: revisedGrant.token }, timeout: 15_000 })
        await runtime.openWorld(revisedWorld, { id: 'replay', seed: base.seed, scenario: base.scenario })
        await evaluateRevised()
        const revisedInvitation = randomUUID(), revisedCredential = randomUUID()
        await runtime.invite(revisedDeployment, { id: 'steward-invitation', identity: { issuer: 'shade-test', subject: 'sol' }, participantId: 'sol',
          roles: ['steward'], expiresAtMs: Date.now() + 60_000, credentialDigest: hash(revisedInvitation) })
        await new CollectiveRuntime(origin, revisedInvitation).joinDeployment(revisedDeployment,
          { invitationId: 'steward-invitation', credentialDigest: hash(revisedCredential) })
        await new CollectiveRuntime(origin, revisedCredential).submitWorldAction(revisedWorld, 'replay', 'yard',
          { commandId: 'add-charge', action: 'add', frame: 0, opportunity: 'adjust', payload: 2 })
        await evaluateRevised()
        const replay = await runtime.verifyWorld(revisedWorld, 'replay')
        assert.equal(replay.phase.kind, 'finished')
        assert.deepEqual(replay.frame.result.state, { charge: 4 })
        assert.equal((await runtime.verifyWorld(worldId, 'base')).head, base.head)
        await runtime.revoke(revisedGrant.id)
        if (scoped && revisionEvidence) {
          const replayEvents = await worldJournal(replay)
          const [manifest, fixtureRun, fixtureEvents, definition, evaluator, evaluations, worldFixtures] = await Promise.all([
            runtime.manifest(updated.digest), runtime.verify(revisedFixture.runId), runtime.events(revisedFixture.runId),
            runtime.worldDefinition(revisedWorld), runtime.manifest(revisedBinding.evaluatorDigest), evaluatorJournals(replayEvents), fixtureJournals(updated),
          ])
          await writeFile(revisionEvidence, JSON.stringify({ model: liveModel ?? 'fixture', updated, manifest, fixture: revisedFixture,
            fixtureRun, fixtureEvents, replay, replayEvents, definition, evaluator, evaluations, worldFixtures }, null, 2), { flag: 'wx' })
        }
      }
      console.log('Assistant compiled and ran a mechanism and two environment branches with ' + (liveModel ?? 'a scripted compiler repair fixture') + '.')
    }

    if (liveModel && deploymentEvidence) {
      const providerId = 'live-authoring-model'
      const { session: projectSession } = await request({ type: 'create' })
      const fixedInput = { participantId: 'river', expectedRevision: 1 }
      const projectAnswer = await request({ type: 'send', id: projectSession.id, requestId: randomUUID(), providerId,
        collectiveFixtureInput: fixedInput,
        text: [
          'Author a runnable Merocosm collective package I can export and deploy for a neighborhood tool library.',
          'Quinn is the intake member. River starts as an applicant. A scoped intake mechanism reads an application, marks a run record named vetted as true, and nominates the same participant with the exact expectedRevision from the application. Its decision is the source of a native appointment that changes an applicant into a maintainer.',
          'Only the appointed maintainer can claim the job that files clearance. The receipt from that job is {"clearance":"granted"}. Expose a typed notices channel for maintainers. Quinn has only the intake role.',
          'Use the role IDs intake, applicant, and maintainer. Admission removes only applicant and adds only maintainer. It preserves all other roles.',
          'Use exactly four nodes: application (input), intake (applyMechanism, depends on application), admission (appointMember, depends on intake), and clearance (work, depends on admission and is the output). Give the intake and clearance workers distinct actor IDs. The initial vetted record is false. The intake reads the request from its application dependency. Its scope grants readRecords and writeRecords for vetted. Put dependencies next to each node’s action. The notices channel is a standing deployment declaration.',
          'Set the graph output to clearance so the workflow returns the receipt directly. The clearance worker returns the receipt itself. Its deployable actor belongs exclusively to the maintainer role. In the organization draft create an applicant-only appointment using intake as its authority, and a broadcast notices channel with a typed message and maintainer-only sender and audience selectors. The appointment and channel are the complete set of deployment policies for this project.',
          'Run directly from the application JSON with no manual waiting step. For the fixture, enroll quinn and river, start River at revision 1, and use input {"participantId":"river","expectedRevision":1}. Check that River has the maintainer role and loses the applicant role.',
        ].join(' '),
      })
      const created = projectAnswer.session.messages.at(-1)
      assert.ok(created.collective, created.text)
      const { collectiveProject: authored } = await request({ type: 'readCollective', id: projectSession.id, projectId: created.collective.id })
      assert.ok(authored.source.deployment?.channels)
      assert.equal(authored.source.manifest.institution.records.vetted, false)
      assert.equal(authored.source.manifest.graph.output, 'clearance')
      assert.deepEqual(authored.source.fixture.input, fixedInput)
      assert.ok(!authored.source.fixture.members.quinn.includes('maintainer'))
      const authoredFixture = await waitFor(projectSession.id, authored.id, 'completed', 30_000)
      assert.equal(authoredFixture.assessment, 'passed')
      const trials = [1, 2].map(expectedRevision => ({
        attemptId: randomUUID(), input: { participantId: 'river', expectedRevision },
      }))
      for (const trial of trials) {
        await request({ type: 'startCollective', id: projectSession.id, projectId: authored.id, mode: 'live', providerId, ...trial })
      }
      const [entered, stale] = await Promise.all([
        waitFor(projectSession.id, trials[0].attemptId, 'completed', 65_000),
        waitFor(projectSession.id, trials[1].attemptId, 'failed', 65_000),
      ])
      const capture = async attempt => {
        const [run, events, deployment, deploymentEvents] = await Promise.all([
          runtime.verify(attempt.runId), runtime.events(attempt.runId, 0),
          runtime.verifyDeployment(attempt.deploymentId), runtime.deploymentEvents(attempt.deploymentId, 0),
        ])
        assert.equal(run.head, attempt.head)
        assert.equal(deployment.head, attempt.deploymentHead)
        return { run, events, deployment, deploymentEvents }
      }
      const [fixtureExecution, positive, negative, publishedManifest] = await Promise.all([
        capture(authoredFixture), capture(entered), capture(stale), runtime.manifest(authored.digest),
      ])
      const effect = positive.deploymentEvents.find(event => event.transition.kind === 'memberAppointed')
      assert.equal(effect.transition.membership.participantId, 'river')
      assert.deepEqual(effect.transition.membership.roles, ['maintainer'])
      assert.equal(positive.run.institution.records.vetted.value, true)
      assert.deepEqual(entered.output, { clearance: 'granted' })
      assert.match(stale.error, /stale membership revision/)
      assert.ok(!negative.deploymentEvents.some(event => event.transition.kind === 'memberAppointed'))
      await writeFile(deploymentEvidence, JSON.stringify({ model: liveModel, authored, publishedManifest,
        fixture: authoredFixture, fixtureExecution, positive, negative }, null, 2) + '\n', { flag: 'wx' })
      console.log('Live Assistant authored a deployment and verified both its appointment and its stale-member rejection.')
    }
  } finally {
    await stop()
    for (const [name, value] of Object.entries({ MEROCOSM_RUNTIME_URL: saved.url, MEROCOSM_RUNTIME_TOKEN: saved.token })) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    provider.close()
    provider.closeAllConnections()
  }
}
