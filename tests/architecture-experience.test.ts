import assert from 'node:assert/strict'
import test from 'node:test'
import { Store } from '../src/daemon/store.js'
import { PersonalAssistant } from '../src/daemon/assistant.js'
import { Societies } from '../src/daemon/society.js'
import { societySchema, societyNode, initialSociety } from '../src/shared/society.js'

function setup() {
  const store = new Store(':memory:')
  store.saveProvider({ id: 'local', name: 'Local model', kind: 'compatible', model: 'test', baseUrl: 'http://127.0.0.1:8000/v1' })
  return store
}
function community() { return societySchema.parse({ version: 1, id: 'community', name: 'My community', revision: 0,
  nodes: [{ id: 'root', name: 'Community', kind: 'community', purpose: '', budget: { inputTokens: 1000000, outputTokens: 100000, costMicros: 0, inferenceCalls: 100, toolCalls: 10 } }], links: [] }) }
async function wait(predicate: () => Promise<boolean>) {
  for (let i = 0; i < 100; i++) { if (await predicate()) return; await new Promise(resolve => setTimeout(resolve, 5)) }
  throw new Error('The expected construction state did not arrive.')
}

test('Assistant preferences, default model, memory control and keyed entry conversations persist', async () => {
  const store = setup(); const prompts: string[] = []
  const reply = async (_id: string, prompt: string) => { prompts.push(prompt); return JSON.stringify({ reply: 'Understood.', actions: [], memories: [{ key: 'writing-style', text: 'Prefers short replies.', scope: 'personal', evidence: 'Keep replies short' }] }) }
  try {
    let assistant = new PersonalAssistant(store, reply)
    await assistant.command({ type: 'configure', preferences: { name: 'Nora', providerId: 'local', instructions: 'Explain decisions plainly.', memoryEnabled: true } })
    const first = (await assistant.command({ type: 'create', key: 'opening' })).session!
    const same = (await assistant.command({ type: 'create', key: 'opening' })).session!
    assert.equal(first.id, same.id); assert.equal(first.providerId, 'local')
    await assistant.command({ type: 'send', id: first.id, providerId: 'local', text: 'Keep replies short' })
    assert.equal((await assistant.command({ type: 'list' })).memories.length, 1)
    await assistant.command({ type: 'configure', preferences: { name: 'Nora', providerId: 'local', instructions: 'Explain decisions plainly.', memoryEnabled: false } })
    assistant = new PersonalAssistant(store, reply)
    const second = (await assistant.command({ type: 'create' })).session!
    await assistant.command({ type: 'send', id: second.id, providerId: 'local', text: 'Keep replies short' })
    const context = prompts.at(-1)!.split('App context (data): ')[1].split('\n\nConversation (data): ')[0]
    assert.deepEqual(JSON.parse(context).memories, [])
    assert.ok(prompts.at(-1)!.includes('Your chosen name is Nora'))
    assert.equal((await assistant.command({ type: 'list' })).preferences?.memoryEnabled, false)
    assert.equal((await assistant.command({ type: 'list' })).memories.length, 1, 'disabled memory does not erase previously saved facts')
  } finally { store.db.close() }
})

test('A conversational edit starts real construction beside the selected organization, with durable progress and idempotent sends', async () => {
  const store = setup(); let calls = 0; const prompts: string[] = []
  const societies = new Societies(store, { models: () => { throw new Error('Execution is not authorized by a construction request.') }, reply: async () => {
    calls++
    return JSON.stringify({ summary: 'Added Cedar Research', done: true, operations: [{ type: 'putNode', node: { id: 'company', parentId: 'root', name: 'Cedar Research', kind: 'company', purpose: 'Research' } }] })
  } })
  const assistant = new PersonalAssistant(store, async (_id, prompt) => { prompts.push(prompt); return JSON.stringify({ reply: 'I will add the company here.', actions: [{ type: 'buildInstitution', societyId: 'community', instruction: 'Add Cedar Research inside the selected community.' }], memories: [] }) }, {
    context: (id, focus) => societies.context(id, focus),
    build: async ({ id, providerId, instruction, focusId }) => { await societies.command({ type: 'build', id, revision: societies.read(id).revision, providerId, instruction, focusId }) },
  })
  try {
    await societies.command({ type: 'create', ifMissing: true, society: community() })
    await societies.command({ type: 'create', ifMissing: true, society: community() })
    const chat = (await assistant.command({ type: 'create', key: 'studio', organization: { id: 'community', focusId: 'root' } })).session!
    const requestId = '00000000-0000-4000-8000-000000000001'
    const sent = { type: 'send' as const, id: chat.id, providerId: 'local', requestId, organization: { id: 'community', focusId: 'root' }, text: 'Build Cedar Research here.' }
    const result = await assistant.command(sent)
    assert.equal(result.session!.messages.at(-1)!.organizationChange?.status, 'building')
    assert.deepEqual(result.session!.messages.at(-1)!.actions, [])
    await wait(async () => !(await societies.command({ type: 'read', id: 'community' })).building)
    const complete = await societies.command({ type: 'read', id: 'community' })
    assert.equal(complete.society!.nodes.length, 2); assert.equal(complete.build?.state, 'complete'); assert.equal(complete.build?.batches, 1)
    assert.equal(complete.build?.changes[0].nodeIds[0], 'company')
    const repeated = await assistant.command(sent)
    assert.equal(repeated.session!.messages.length, 2); assert.equal(calls, 1)
    const context = JSON.parse(prompts[0].split('App context (data): ')[1].split('\n\nConversation (data): ')[0])
    assert.equal(context.organization.selected.id, 'root')
    const restored = new Societies(store, { models: () => { throw new Error('unused') }, reply: async () => '' })
    assert.equal((await restored.command({ type: 'read', id: 'community' })).build?.state, 'complete')
    await restored.close()
  } finally { assistant.close(); await societies.close(); store.db.close() }
})

test('The architecture assistant cannot change a different organization through an invented action', async () => {
  const store = setup(); let changed = false
  const assistant = new PersonalAssistant(store, async () => JSON.stringify({ reply: 'I will change it.', actions: [{ type: 'buildInstitution', societyId: 'other', instruction: 'Change the other organization.' }] }), {
    context: id => ({ id }), build: async () => { changed = true },
  })
  try {
    const chat = (await assistant.command({ type: 'create', organization: { id: 'selected' } })).session!
    const result = await assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Change this team.' })
    assert.equal(changed, false); assert.equal(result.session!.messages.at(-1)!.organizationChange?.status, 'failed')
    await assert.rejects(assistant.command({ type: 'send', id: chat.id, providerId: 'local', organization: { id: 'other' }, text: 'Unrelated change.' }), /different organizational/)
  } finally { assistant.close(); store.db.close() }
})

test('Stopped construction can continue from its saved graph and reports previous changes to the model', async () => {
  const store = setup(); let count = 0; const prompts: string[] = []
  const societies = new Societies(store, { models: () => { throw new Error('unused') }, reply: async (_id, prompt, signal) => {
    prompts.push(prompt); count++
    if (count === 2) return await new Promise<string>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
    return JSON.stringify({ summary: count === 1 ? 'Added company' : 'Added office', done: count > 2, operations: [{ type: 'putNode', node: count === 1
      ? { id: 'company', parentId: 'root', name: 'Company', kind: 'company' }
      : { id: 'office', parentId: 'company', name: 'Office', kind: 'office' } }] })
  } })
  try {
    await societies.command({ type: 'create', society: community() })
    await societies.command({ type: 'build', id: 'community', revision: 0, instruction: 'Add a company and an office.', providerId: 'local' })
    await wait(async () => count === 2)
    await societies.command({ type: 'stopBuild', id: 'community' })
    await wait(async () => !(await societies.command({ type: 'read', id: 'community' })).building)
    assert.equal((await societies.command({ type: 'read', id: 'community' })).build?.state, 'stopped')
    await societies.command({ type: 'resumeBuild', id: 'community' })
    await wait(async () => !(await societies.command({ type: 'read', id: 'community' })).building)
    const final = await societies.command({ type: 'read', id: 'community' })
    assert.equal(final.society!.nodes.length, 3); assert.equal(final.build?.state, 'complete'); assert.ok(prompts.at(-1)!.includes('Earlier progress:'))
  } finally { await societies.close(); store.db.close() }
})

test('Malformed construction is corrected before mutation and repeated invalid batches leave the graph unchanged', async () => {
  const store = setup(); let attempts = 0; const prompts: string[] = []
  const societies = new Societies(store, { models: () => { throw new Error('unused') }, reply: async (_id, prompt) => {
    prompts.push(prompt); attempts++
    if (attempts === 1) return 'I will create that company now.'
    return JSON.stringify({ summary: 'Created company', operations: [{ type: 'putNode', node: { id: 'company', parentId: 'root', kind: 'company', name: 'Company' } }], done: true })
  } })
  try {
    await societies.command({ type: 'create', society: community() })
    await societies.command({ type: 'build', id: 'community', revision: 0, providerId: 'local', instruction: 'Create a company.' })
    await wait(async () => !(await societies.command({ type: 'read', id: 'community' })).building)
    assert.equal(societies.read('community').revision, 1); assert.equal(attempts, 2); assert.ok(prompts[1].includes('Nothing from that batch was applied'))
    await societies.close()
    const invalid = new Societies(store, { models: () => { throw new Error('unused') }, reply: async () => JSON.stringify({ summary: 'Bad placement', operations: [{ type: 'putNode', node: { id: 'company', parentId: 'company', kind: 'company', name: 'Cycle' } }], done: true }) })
    await invalid.command({ type: 'build', id: 'community', revision: 1, providerId: 'local', instruction: 'Change the company.' })
    await wait(async () => !(await invalid.command({ type: 'read', id: 'community' })).building)
    const result = await invalid.command({ type: 'read', id: 'community' })
    assert.equal(result.society!.revision, 1); assert.equal(result.build?.state, 'failed'); assert.match(result.build?.error ?? '', /three attempts/)
    await invalid.close()
  } finally { await societies.close(); store.db.close() }
})

test('The assistant can navigate to a real selected place and request construction controls without inventing a mutation', async () => {
  const store = setup(); const controls: string[] = []; let action: object = { type: 'focusOrganization', nodeId: 'real-team' }
  const assistant = new PersonalAssistant(store, async () => JSON.stringify({ reply: 'I will show it.', actions: [action] }), {
    context: (id, focus) => ({ id, selected: { id: focus === 'real-team' ? focus : 'root' } }),
    control: async (_id, command) => { controls.push(command) }, build: async () => { throw new Error('Navigation must not build anything.') },
  })
  try {
    const chat = (await assistant.command({ type: 'create', organization: { id: 'community' } })).session!
    const first = await assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Show my real team.' })
    assert.equal(first.session!.organization?.focusId, 'real-team'); assert.equal(first.session!.messages.at(-1)!.organizationChange?.status, 'focused')
    action = { type: 'focusOrganization', nodeId: 'imaginary' }
    const missing = await assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Show another place.' })
    assert.equal(missing.session!.messages.at(-1)!.organizationChange?.status, 'failed'); assert.equal(missing.session!.organization?.focusId, 'real-team')
    action = { type: 'controlOrganization', action: 'stopBuild' }
    await assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Stop construction.' })
    assert.deepEqual(controls, ['stopBuild'])
  } finally { assistant.close(); store.db.close() }
})

test('Conversational search resolves names across the organization and keeps ambiguous choices explicit', async () => {
  const store = setup(); const societies = new Societies(store, { models: () => { throw new Error('unused') }, reply: async () => '' })
  let query = 'Cedar'
  const assistant = new PersonalAssistant(store, async () => JSON.stringify({ reply: 'Looking for that place.', actions: [{ type: 'searchOrganization', query }] }), {
    context: (id, focus) => societies.context(id, focus), search: (id, text) => societies.search(id, text), build: async () => { throw new Error('Search must not change the structure.') },
  })
  try {
    await societies.command({ type: 'create', society: community() })
    await societies.command({ type: 'edit', id: 'community', revision: 0, operations: [
      { type: 'putNode', node: { id: 'company', parentId: 'root', name: 'Cedar', kind: 'company', purpose: '' } },
      { type: 'putNode', node: { id: 'one', parentId: 'company', name: 'Office one', kind: 'office', purpose: '' } },
      { type: 'putNode', node: { id: 'two', parentId: 'company', name: 'Office two', kind: 'office', purpose: '' } },
    ] })
    const chat = (await assistant.command({ type: 'create', organization: { id: 'community' } })).session!
    const unique = await assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Show Cedar.' })
    assert.equal(unique.session!.organization?.focusId, 'company'); assert.equal(unique.session!.messages.at(-1)!.organizationChange?.status, 'focused')
    query = 'Office'
    const choices = await assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Show the office.' })
    assert.equal(choices.session!.messages.at(-1)!.organizationChange?.status, 'searched'); assert.equal(choices.session!.messages.at(-1)!.organizationChange?.matches?.length, 2)
    assert.equal(societies.read('community').revision, 1)
  } finally { assistant.close(); await societies.close(); store.db.close() }
})

test('Disabling memory while a response is pending prevents its late memory write', async () => {
  const store = setup(); let finish: (value: string) => void = () => undefined
  const assistant = new PersonalAssistant(store, async () => new Promise<string>(resolve => { finish = resolve }))
  try {
    const chat = (await assistant.command({ type: 'create' })).session!
    const response = assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'I prefer short replies.' })
    await assistant.command({ type: 'configure', preferences: { name: 'Assistant', memoryEnabled: false, instructions: '' } })
    finish(JSON.stringify({ reply: 'Understood.', memories: [{ key: 'style', text: 'Prefers short replies.', scope: 'personal', evidence: 'I prefer short replies' }], actions: [] }))
    const result = await response
    assert.equal(result.memories.length, 0)
  } finally { assistant.close(); store.db.close() }
})

test('Conversational execution controls operate the real kernel and reject runs from other organizations', async () => {
  const { hashJson } = await import("@omnicog/core/kernel/canonical")
  const { zeroUsage } = await import("@omnicog/core/kernel/spec")
  const store = setup(); let started = false; let action: 'pause' | 'resume' | 'cancel' = 'pause'; let runId = ''
  const societies = new Societies(store, { reply: async () => '', models: () => (role, input) => ({
    requestHash: hashJson({ role, input }), limit: { ...zeroUsage, inferenceCalls: 1, inputTokens: 100, outputTokens: 100 },
    execute: async signal => { started = true; await new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })); throw new Error('Expected cancellation') },
  }) })
  const assistant = new PersonalAssistant(store, async () => JSON.stringify({ reply: 'I will apply that execution control.', actions: [{ type: 'controlExecution', runId, action }] }), {
    context: (id, focus) => societies.context(id, focus), build: async () => { throw new Error('Not building') },
    controlExecution: async (id, runId, action) => { await societies.command({ type: 'control', id, runId, action }) },
  })
  try {
    const graph = community(); graph.nodes.push(...[
      { id: 'author', parentId: 'root', name: 'Author', kind: 'agent', purpose: '', agent: { role: 'author', providerId: 'local', family: 'author', instruction: 'Investigate' } },
      { id: 'reviewer', parentId: 'root', name: 'Reviewer', kind: 'agent', purpose: '', agent: { role: 'reviewer', providerId: 'local', family: 'reviewer', instruction: 'Review' } },
    ].map(node => societyNode.parse(node)))
    await societies.command({ type: 'create', society: graph })
    const launch = await societies.command({ type: 'launch', id: graph.id, revision: 0, target: 'root', objective: 'Check the claim', artifactText: 'Pinned source', checks: [], concurrency: 1 })
    runId = launch.executions![0].id; await wait(async () => started)
    const chat = (await assistant.command({ type: 'create', organization: { id: graph.id } })).session!
    const talk = (text: string) => assistant.command({ type: 'send', id: chat.id, providerId: 'local', text })
    assert.equal((await talk('Pause this execution.')).session!.messages.at(-1)!.organizationChange?.status, 'controlled')
    assert.equal((await societies.command({ type: 'read', id: graph.id })).executions![0].status, 'paused')
    action = 'resume'; started = false
    await talk('Resume this execution.'); await wait(async () => started)
    action = 'cancel'; await talk('Cancel this execution.')
    assert.equal((await societies.command({ type: 'read', id: graph.id })).executions![0].status, 'canceled')
    assert.equal((await talk('Cancel it again.')).session!.messages.at(-1)!.organizationChange?.status, 'failed')
    const other = community(); other.id = 'other'; await societies.command({ type: 'create', society: other })
    const otherChat = (await assistant.command({ type: 'create', organization: { id: 'other' } })).session!
    const denied = await assistant.command({ type: 'send', id: otherChat.id, providerId: 'local', text: 'Cancel that execution.' })
    assert.match(denied.session!.messages.at(-1)!.organizationChange!.message, /does not belong/)
  } finally { assistant.close(); await societies.close(); store.db.close() }
})

test('An assistant decision pins an exact user attachment and launches one replayable kernel execution', async () => {
  const { hashJson } = await import("@omnicog/core/kernel/canonical")
  const { zeroUsage } = await import("@omnicog/core/kernel/spec")
  const store = setup(); const pinned: string[] = []; let sourceMessageId = ''; let invalidSource = false
  const societies = new Societies(store, { reply: async () => '', models: () => (role, input) => ({
    requestHash: hashJson({ role, input }), limit: { ...zeroUsage, inferenceCalls: 1, inputTokens: 100, outputTokens: 100 },
    execute: async () => { pinned.push(input.artifactText); return { complete: true, usage: { ...zeroUsage, inferenceCalls: 1, inputTokens: 10, outputTokens: 10 }, text: JSON.stringify(role.kind === 'author' ? { kind: 'claim', text: 'The total is 42', evidence: [] } : { kind: 'assessment', verdict: 'approve', text: 'Confirmed', evidence: [] }) } },
  }) })
  const assistant = new PersonalAssistant(store, async (_id, prompt) => {
    const history = JSON.parse(prompt.split('Conversation (data): ')[1])
    sourceMessageId = history.at(-1).id
    return JSON.stringify({ reply: 'I will run the decision with your attached source.', actions: [{ type: 'launchDecision', target: 'root', objective: 'Verify the total', sourceMessageId: invalidSource ? '00000000-0000-4000-8000-000000000099' : sourceMessageId, sourceIndex: 0, csvTotal: { column: 'value', expected: '42' } }] })
  }, { context: (id, focus) => societies.context(id, focus), build: async () => { throw Error('Not building') }, launch: async input => {
    const { csvTotal, ...launch } = input
    await societies.command({ ...launch, type: 'launch', revision: societies.read(input.id).revision, concurrency: 2, checks: csvTotal ? [{ id: 'total', kind: 'csv-integer-total', ...csvTotal }] : [] }); return input.requestId
  } })
  try {
    const graph = community(); graph.nodes[0].policy = { supportingEvidence: false }
    graph.nodes.push(...['author', 'reviewer'].map(role => societyNode.parse({ id: role, parentId: 'root', name: role, kind: 'agent', agent: { role, providerId: 'local', family: role, instruction: 'Evaluate the source.' } })))
    await societies.command({ type: 'create', society: graph })
    const chat = (await assistant.command({ type: 'create', organization: { id: graph.id } })).session!
    const requestId = '00000000-0000-4000-8000-000000000042'
    const sent = { type: 'send' as const, requestId, id: chat.id, providerId: 'local', text: 'Run the decision using this source.', sources: [{ name: 'values.csv', text: 'label,value\nfirst,20\nsecond,22' }] }
    const result = await assistant.command(sent)
    assert.equal(result.session!.messages.at(-1)!.organizationChange?.status, 'launched')
    await wait(async () => (await societies.command({ type: 'read', id: graph.id })).executions![0].status === 'complete')
    assert.ok(pinned.length >= 2); assert.ok(pinned.every(text => text === 'label,value\nfirst,20\nsecond,22'))
    await assistant.command(sent)
    const launch = { type: 'launch' as const, requestId, id: graph.id, target: 'root', revision: 0, objective: 'Verify the total', artifactText: 'label,value\nfirst,20\nsecond,22', concurrency: 2, checks: [{ id: 'total', kind: 'csv-integer-total', column: 'value', expected: '42' }] }
    await societies.command(launch)
    assert.equal((await societies.command({ type: 'read', id: graph.id })).executions!.length, 1)
    await assert.rejects(societies.command({ ...launch, artifactText: 'different source' }), /different input/)
    invalidSource = true
    const denied = await assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Run another decision.' })
    assert.equal(denied.session!.messages.at(-1)!.organizationChange?.status, 'failed')
    assert.equal((await societies.command({ type: 'read', id: graph.id })).executions!.length, 1)
    const journal = (await societies.command({ type: 'journal', id: graph.id, runId: requestId })).journal!
    assert.match(journal, /run.opened/); assert.match(journal, /input.checked/)
  } finally { assistant.close(); await societies.close(); store.db.close() }
})

test('A build request from a project chat opens a real world automatically without losing the conversation', async () => {
  const store = setup(); let buildCalls = 0; let opens = 0
  const societies = new Societies(store, { models: () => { throw Error('No execution authorized') }, reply: async () => { buildCalls++; return JSON.stringify({ summary: 'Created Harbor Studio', done: true, operations: [{ type: 'putNode', node: { id: 'studio', parentId: 'community', name: 'Harbor Studio', kind: 'company', purpose: 'Research' } }] }) } })
  const architecture = { context: (id: string, focus?: string) => societies.context(id, focus), open: async ({ id, name }: { id: string; name: string }) => { opens++; const graph = (await societies.command({ type: 'create', ifMissing: true, society: initialSociety(name, id) })).society!; return { id: graph.id, focusId: 'community' } }, build: async ({ id, providerId, instruction }: { id: string; providerId: string; instruction: string }) => { await societies.command({ type: 'build', id, revision: societies.read(id).revision, providerId, instruction }) } }
  const assistant = new PersonalAssistant(store, async (_id, prompt) => prompt.includes('Build Harbor Studio now') ? JSON.stringify({ reply: 'I will build it while you watch.', actions: [{ type: 'buildInstitution', name: 'Harbor community', instruction: 'Build Harbor Studio now.' }] }) : JSON.stringify({ reply: 'Remembered.', actions: [], memories: [{ key: 'report-style', text: 'Keep reports brief.', evidence: 'Keep my reports brief', scope: 'project' }] }), architecture)
  try {
    const project = (await assistant.command({ type: 'project', title: 'Harbor project' })).projects[0]
    const chat = (await assistant.command({ type: 'create', projectId: project.id })).session!
    await assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Keep my reports brief' })
    const requestId = '00000000-0000-4000-8000-000000000111'; const repository = { directory: '/tmp/harbor-repository', revision: 'a'.repeat(40) }
    const command = { type: 'send' as const, id: chat.id, requestId, providerId: 'local', repository, text: 'Build Harbor Studio now.' }
    const result = await assistant.command(command); const worldId = 'world-' + requestId
    assert.equal(result.session!.id, chat.id); assert.equal(result.session!.projectId, project.id); assert.deepEqual(result.session!.repository, repository)
    assert.equal(result.session!.organization?.id, worldId); assert.equal(result.session!.messages.length, 4); assert.equal(result.session!.messages.at(-1)!.organizationChange?.status, 'building'); assert.deepEqual(result.session!.messages.at(-1)!.actions, [])
    await wait(async () => !(await societies.command({ type: 'read', id: worldId })).building)
    assert.equal(societies.read(worldId).name, 'Harbor community'); assert.ok(societies.read(worldId).nodes.some(node => node.name === 'Harbor Studio'))
    const repeated = await assistant.command(command); assert.equal(repeated.session!.messages.length, 4); assert.equal(opens, 1); assert.equal(buildCalls, 1)
    const restored = new PersonalAssistant(store, async () => '', architecture); const read = await restored.command({ type: 'read', id: chat.id })
    assert.equal(read.session!.organization!.id, worldId); assert.equal(read.memories[0].projectId, project.id); assert.equal((await societies.command({ type: 'read', id: worldId })).executions!.length, 0)
  } finally { assistant.close(); await societies.close(); store.db.close() }
})

test('A personal-chat build cannot auto-open an organization invented outside the supplied list', async () => {
  const store = setup(); let opened = false
  const assistant = new PersonalAssistant(store, async () => JSON.stringify({ reply: 'I will change it.', actions: [{ type: 'buildInstitution', societyId: 'unknown', instruction: 'Replace its company.' }] }), { context: id => ({ id }), open: async ({ id }) => { opened = true; return { id } }, build: async () => { throw Error('Must not build') } })
  try {
    const chat = (await assistant.command({ type: 'create' })).session!; const result = await assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Build my research company.' })
    assert.equal(opened, false); assert.equal(result.session!.organization, undefined); assert.equal(result.session!.messages.at(-1)!.organizationChange?.status, 'failed')
  } finally { assistant.close(); store.db.close() }
})

test('An empty optional organization ID from a model still opens a new world', async () => {
  const store = setup(); let built = false
  const assistant = new PersonalAssistant(store, async () => JSON.stringify({ reply: 'I will build the company.', actions: [{ type: 'buildInstitution', societyId: '', name: 'Harbor', instruction: 'Build a research company.' }] }), {
    context: id => ({ id }), open: async ({ id, existing, name }) => { assert.equal(existing, false); const graph = initialSociety(name, id); assert.match(graph.id, /^world-/); return { id: graph.id } },
    build: async () => { built = true },
  })
  try {
    const chat = (await assistant.command({ type: 'create' })).session!
    const result = await assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Build a research company.' })
    assert.equal(built, true); assert.match(result.session!.organization!.id, /^world-/)
    assert.equal(result.session!.messages.at(-1)!.organizationChange?.status, 'building')
  } finally { assistant.close(); store.db.close() }
})
