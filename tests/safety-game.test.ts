import assert from 'node:assert/strict'
import test from 'node:test'
import { analyzeSafety, defaultSafetyGame, safetyGame, verifySafetyCertificate } from "@omnicog/core/shared/safety-game"
import type { SafetyGame } from "@omnicog/core/shared/safety-game"
import { compileSociety, societySchema } from '../src/shared/society.js'
import { Store } from '../src/daemon/store.js'
import { Societies } from '../src/daemon/society.js'
import { PersonalAssistant } from '../src/daemon/assistant.js'

// Independent small-arena oracle: enumerate institutional choices, then check all reachable environment branches.
function bruteWin(game: SafetyGame): boolean {
  const controlled = game.states.filter(state => state.owner === 'institution'); const choices = new Map<string, string>()
  const states = new Map(game.states.map(state => [state.id, state]))
  function check() {
    const reached = new Set<string>(); const queue = [game.initial]
    for (let i = 0; i < queue.length; i++) {
      const id = queue[i]; if (reached.has(id)) continue; reached.add(id)
      const state = states.get(id)!; if (state.unsafe) return false
      queue.push(...(state.owner === 'institution' ? [choices.get(id)!] : state.next))
    }
    return true
  }
  function choose(index: number): boolean { if (index === controlled.length) return check(); const state = controlled[index]; return state.next.some(next => { choices.set(state.id, next); return choose(index + 1) }) }
  return choose(0)
}

test('Safety strategies and counterstrategies have independently checkable certificates, including adversarial cycles', () => {
  const game = defaultSafetyGame(); const safe = analyzeSafety(game)
  assert.equal(safe.winning, true); assert.equal(safe.strategy.review, 'audit'); assert.equal(verifySafetyCertificate(game, safe), true)
  const losing = { ...game, initial: 'release' }; const proof = analyzeSafety(losing)
  assert.equal(proof.winning, false); assert.equal(proof.counterStrategy.release, 'unsafe'); assert.equal(proof.lossRanks.release, 1)
  assert.equal(verifySafetyCertificate(losing, { ...proof, winning: true }), false)
  assert.equal(verifySafetyCertificate(game, { ...safe, strategy: { ...safe.strategy, review: 'release' } }), false)
  assert.equal(verifySafetyCertificate(losing, { ...proof, lossRanks: { ...proof.lossRanks, release: 0 } }), false)
  assert.throws(() => safetyGame.parse({ ...game, states: game.states.map(state => state.id === 'review' ? { ...state, next: [] } : state) }), /at least|small/)
})

test('Safety solver agrees with exhaustive two-state arenas and independently enumerated four-state strategies', () => {
  for (let owners = 0; owners < 4; owners++) for (let unsafe = 0; unsafe < 4; unsafe++) for (let first = 1; first < 4; first++) for (let second = 1; second < 4; second++) {
    const game: SafetyGame = { initial: 's0', states: [first, second].map((mask, index) => ({ id: 's' + index, name: 'State ' + index, owner: owners & 1 << index ? 'institution' : 'environment', unsafe: !!(unsafe & 1 << index), next: [0, 1].filter(target => mask & 1 << target).map(target => 's' + target) })) }
    assert.equal(analyzeSafety(game).winning, bruteWin(game))
  }
  let seed = 17; const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0)
  for (let i = 0; i < 400; i++) {
    const game: SafetyGame = { initial: 's' + next() % 4, states: Array.from({ length: 4 }, (_, index) => {
      const mask = next() % 15 + 1; return { id: 's' + index, name: 'State ' + index, owner: next() & 1 ? 'institution' : 'environment', unsafe: next() % 5 === 0, next: [0, 1, 2, 3].filter(target => mask & 1 << target).map(target => 's' + target) }
    }) }
    const result = analyzeSafety(game); assert.equal(result.winning, bruteWin(game)); assert.equal(verifySafetyCertificate(game, result), true)
  }
})

function organization() {
  return societySchema.parse({ version: 1, id: 'city', name: 'Institution', revision: 0, nodes: [
    { id: 'root', kind: 'community', name: 'Community', budget: { inputTokens: 1000000, outputTokens: 100000, inferenceCalls: 100, toolCalls: 10, costMicros: 0 } },
    { id: 'lab', parentId: 'root', kind: 'team', name: 'Lab' },
    { id: 'council', parentId: 'root', kind: 'council', name: 'Council' },
    ...['author', 'reviewer'].map(role => ({ id: role, parentId: role === 'author' ? 'lab' : 'council', kind: 'agent', name: role, agent: { role, providerId: 'local', family: role, instruction: 'Evaluate' } })),
  ], links: [{ id: 'governs', from: 'council', to: 'lab', kind: 'governs' }] })
}

test('Safety gates on ancestors, agents and governing councils block actual admission without making model calls', async () => {
  const store = new Store(':memory:'); store.saveProvider({ id: 'local', name: 'Local', kind: 'compatible', model: 'test', baseUrl: 'http://127.0.0.1:1/v1' })
  let routed = 0; const service = new Societies(store, { reply: async () => '', models: () => { routed++; throw Error('No model call should be admitted') } })
  try {
    for (const id of ['root', 'author', 'council']) {
      const graph = organization(); const scope = graph.nodes.find(node => node.id === id)!; scope.kernel = { safetyGate: true }; scope.analysis = { safety: { ...defaultSafetyGame(), initial: 'release' } }
      assert.throws(() => compileSociety(graph, 'lab', [{ id: 'local', model: 'test' }]), /no winning safety strategy/)
    }
    const graph = organization(); graph.nodes[0].kernel = { safetyGate: true }; graph.nodes[0].analysis = { safety: { ...defaultSafetyGame(), initial: 'release' } }
    await service.command({ type: 'create', society: graph })
    await assert.rejects(service.command({ type: 'launch', id: 'city', target: 'lab', revision: 0, objective: 'Evaluate', artifactText: 'Source', checks: [], concurrency: 1 }), /no winning safety strategy/)
    assert.equal(routed, 0); assert.equal((await service.command({ type: 'read', id: 'city' })).executions!.length, 0)
    const valid = organization(); valid.nodes[0].kernel = { safetyGate: true }; valid.nodes[0].analysis = { safety: defaultSafetyGame() }
    assert.equal(compileSociety(valid, 'lab', [{ id: 'local', model: 'test' }]).roles.length, 2)
  } finally { await service.close(); store.db.close() }
})

test('The assistant obtains saved-model analysis from the checker instead of inventing a verdict', async () => {
  const store = new Store(':memory:'); store.saveProvider({ id: 'local', name: 'Local', kind: 'compatible', model: 'test', baseUrl: 'http://127.0.0.1:1/v1' })
  const service = new Societies(store, { reply: async () => '', models: () => { throw Error('Analysis does not run agents') } })
  const prompts: string[] = []
  const assistant = new PersonalAssistant(store, async (_id, prompt) => { prompts.push(prompt); return JSON.stringify({ reply: 'I will check the saved model.', actions: [{ type: 'analyzeInstitution', nodeId: 'root' }] }) }, { context: (id, focus) => service.context(id, focus), analyze: (id, node) => service.analyze(id, node), build: async () => { throw Error('No edits authorized') } })
  try {
    const graph = organization(); graph.nodes[0].analysis = { safety: { ...defaultSafetyGame(), initial: 'release' } }; await service.command({ type: 'create', society: graph })
    const chat = (await assistant.command({ type: 'create', organization: { id: 'city', focusId: 'root' } })).session!
    const result = await assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Does this institution have a winning safety strategy?' })
    const report = result.session!.messages.at(-1)!.organizationChange!
    assert.equal(report.status, 'analyzed'); assert.match(report.message, /No winning safety strategy/); assert.equal(JSON.parse(report.analysis!.details).safety.winning, false)
    await assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Why does that result hold?' })
    const history = JSON.parse(prompts.at(-1)!.split('Conversation (data): ')[1]); const prior = history.find((turn: { role: string }) => turn.role === 'assistant')
    assert.equal(prior.appVerifiedOperation.analysis.modelHash, report.analysis!.modelHash); assert.match(prior.appVerifiedOperation.message, /No winning safety strategy/)
    assert.equal(service.read('city').revision, 0)
  } finally { assistant.close(); await service.close(); store.db.close() }
})

test('Admitted execution captures the safety certificate in its configuration commitment', async () => {
  const { hashJson } = await import("@omnicog/core/kernel/canonical"); const { zeroUsage } = await import("@omnicog/core/kernel/spec")
  const store = new Store(':memory:'); store.saveProvider({ id: 'local', name: 'Local', kind: 'compatible', model: 'test', baseUrl: 'http://127.0.0.1:1/v1' })
  const service = new Societies(store, { reply: async () => '', models: () => (role, input) => ({ requestHash: hashJson({ role, input }), limit: { ...zeroUsage, inferenceCalls: 1, inputTokens: 100, outputTokens: 100 }, execute: async () => ({ complete: true, usage: { ...zeroUsage, inferenceCalls: 1, inputTokens: 10, outputTokens: 10 }, text: JSON.stringify(role.kind === 'author' ? { kind: 'claim', text: 'Result', evidence: [] } : { kind: 'assessment', verdict: 'approve', text: 'Reviewed', evidence: [] }) }) }) })
  try {
    const graph = organization(); graph.nodes[0].kernel = { safetyGate: true }; graph.nodes[0].analysis = { safety: defaultSafetyGame() }; await service.command({ type: 'create', society: graph })
    const result = await service.command({ type: 'launch', id: 'city', target: 'lab', revision: 0, objective: 'Evaluate', artifactText: 'Source', checks: [], concurrency: 1 }); const id = result.executions![0].id
    for (let i = 0; i < 100 && service.ledger.overview(id)?.status !== 'complete'; i++) await new Promise(resolve => setTimeout(resolve, 5))
    assert.equal(service.ledger.overview(id)?.status, 'complete')
    const job = JSON.parse(String(store.db.prepare('SELECT data FROM society_jobs WHERE id = ?').get(id)!.data))
    assert.equal(job.safetyCertificates.length, 1); assert.equal(job.safetyCertificates[0].modelHash, hashJson(graph.nodes[0].analysis!.safety)); assert.equal(verifySafetyCertificate(graph.nodes[0].analysis!.safety, job.safetyCertificates[0].certificate), true)
    const opened = service.ledger.records(id)[0].event
    assert.equal(opened.type, 'run.opened'); if (opened.type !== 'run.opened') throw Error('Missing run opening')
    assert.equal(opened.configurationHash, hashJson({ society: job.societyId, revision: job.revision, target: job.target, spec: job.spec, safetyCertificates: job.safetyCertificates }))
  } finally { await service.close(); store.db.close() }
})
