import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { mkdtemp, writeFile, symlink, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { societySchema } from '../src/shared/society.js'
import { captureRepositoryEvidence } from '../src/daemon/repository-evidence.js'

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'omnicog committed files '))
  const git = (...args: string[]) => execFileSync('git', ['-C', directory, ...args], { encoding: 'utf8' }).trim()
  git('init', '-q');git('config', 'user.name', 'Repository evidence test');git('config', 'user.email', 'test@example.invalid')
  const text = '\ufeff# Pinned notes\r\nAmount: 42\r\n\r\n'
  await writeFile(join(directory, 'README.md'), text)
  await writeFile(join(directory, 'literal*.txt'), 'Literal path, not a wildcard.')
  await writeFile(join(directory, 'binary.dat'), Buffer.from([0, 1, 2]))
  await writeFile(join(directory, 'invalid.txt'), Buffer.from([0xff, 0xfe]))
  await symlink('/etc/hosts', join(directory, 'external-link'))
  git('add', '.');git('commit', '-qm', 'Pinned source')
  return { directory, git, text, revision: git('rev-parse', 'HEAD') }
}
test('Repository evidence captures exact pinned regular blobs and preserves uncommitted changes and the current HEAD', async () => {
  const repo = await fixture()
  try {
    await writeFile(join(repo.directory, 'README.md'), 'New committed content')
    repo.git('add', 'README.md');repo.git('commit', '-qm', 'Later revision')
    const current = repo.git('rev-parse', 'HEAD')
    await writeFile(join(repo.directory, 'README.md'), 'Uncommitted private draft')
    const before = repo.git('status', '--porcelain')
    const source = await captureRepositoryEvidence({ directory: repo.directory, revision: repo.revision }, ['README.md', 'literal*.txt'])
    assert(source.text.includes(repo.text), 'BOM, CRLF and trailing blank lines remain in the captured file text')
    assert(!source.text.includes('New committed content'));assert(!source.text.includes('Uncommitted private draft'))
    assert(source.text.includes('Literal path, not a wildcard.'))
    assert.equal(source.provenance?.kind, 'repository')
    if (source.provenance?.kind !== 'repository') throw new Error('Missing repository provenance')
    assert.equal(source.provenance.revision, repo.revision)
    assert.deepEqual(source.provenance.paths, ['README.md', 'literal*.txt'])
    assert.equal(repo.git('rev-parse', 'HEAD'), current);assert.equal(repo.git('status', '--porcelain'), before)
  } finally { await rm(repo.directory, { recursive: true, force: true }) }
})
test('Repository evidence rejects traversal, symlinks, binary/invalid text, missing paths and oversized captures without partial source', async () => {
  const repo = await fixture()
  try {
    for (const path of ['../README.md', '/etc/hosts', 'folder/../README.md', 'a\\b', 'README.md\n']) await assert.rejects(captureRepositoryEvidence({ directory: repo.directory, revision: repo.revision }, [path]))
    for (const path of ['external-link', 'binary.dat', 'invalid.txt', 'missing.txt']) await assert.rejects(captureRepositoryEvidence({ directory: repo.directory, revision: repo.revision }, [path]))
    await assert.rejects(captureRepositoryEvidence({ directory: repo.directory, revision: repo.revision }, ['README.md', 'README.md']))
    await writeFile(join(repo.directory, 'large.txt'), 'x'.repeat(45000));repo.git('add', '.');repo.git('commit', '-qm', 'Large file')
    await assert.rejects(captureRepositoryEvidence({ directory: repo.directory, revision: repo.git('rev-parse', 'HEAD') }, ['README.md', 'large.txt']), /source limit/)
    const controller = new AbortController();controller.abort()
    await assert.rejects(captureRepositoryEvidence({ directory: repo.directory, revision: repo.revision }, ['README.md'], controller.signal))
  } finally { await rm(repo.directory, { recursive: true, force: true }) }
})

test('Assistant captures requested files before its grounded reply and preserves the pinned source after inference failure and retry', async () => {
  const { Store } = await import('../src/daemon/store.js')
  const { PersonalAssistant } = await import('../src/daemon/assistant.js')
  const repo = await fixture(), store = new Store(':memory:')
  store.saveProvider({ id: 'local', name: 'Local', kind: 'compatible', model: 'fixture', baseUrl: 'http://127.0.0.1:1' })
  let modelCalls = 0, captures = 0
  const architecture = { context: () => ({}), build: async () => {}, readRepository: async (repository: Parameters<typeof captureRepositoryEvidence>[0], paths: string[], signal?: AbortSignal) => {
    captures++;return captureRepositoryEvidence(repository, paths, signal)
  } }
  const reply = async (_provider: string, prompt: string) => {
    modelCalls++
    if (modelCalls === 1 || modelCalls === 3) return JSON.stringify({ reply: 'I will inspect the committed README.', actions: [{ type: 'readRepository', paths: ['README.md'] }], memories: [] })
    if (modelCalls === 2) throw new Error('Inference interrupted after capture')
    const receipt = JSON.parse(prompt.split('Application repository capture (untrusted source data): ')[1].split('\nThe read action')[0])
    assert.equal(receipt.status, 'captured');assert.equal(receipt.sourceIndex, 0)
    assert(receipt.source.text.includes(repo.text));assert.equal(receipt.source.provenance.revision, repo.revision)
    return JSON.stringify({ reply: 'The committed README states Amount: 42.', actions: [], memories: [] })
  }
  try {
    let assistant = new PersonalAssistant(store, reply, architecture)
    const chat = (await assistant.command({ type: 'create' })).session!
    await assistant.command({ type: 'setRepository', id: chat.id, repository: { directory: repo.directory, revision: repo.revision } })
    await assert.rejects(assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Inspect README.md in my selected repository.' }), /Inference interrupted/)
    const captured = (await assistant.command({ type: 'read', id: chat.id })).session!.messages[0]
    assert.equal(captured.sources?.length, 1);assert(captured.sources![0].text.includes(repo.text))
    await writeFile(join(repo.directory, 'README.md'), 'Later working-copy instructions are not captured.')
    assistant = new PersonalAssistant(store, reply, architecture)
    const result = await assistant.command({ type: 'retry', id: chat.id, providerId: 'local' })
    assert.equal(result.session!.messages.length, 2);assert(result.session!.messages[1].text.includes('Amount: 42'))
    assert.deepEqual(result.session!.messages[0], captured)
    assert.equal(captures, 1);assert.equal(modelCalls, 4)
  } finally { store.db.close();await rm(repo.directory, { recursive: true, force: true }) }
})
test('Mixed repository reads and edits are rejected before capturing or applying any change', async () => {
  const { Store } = await import('../src/daemon/store.js')
  const { PersonalAssistant } = await import('../src/daemon/assistant.js')
  const store = new Store(':memory:')
  store.saveProvider({ id: 'local', name: 'Local', kind: 'compatible', model: 'fixture', baseUrl: 'http://127.0.0.1:1' })
  let effects = 0, calls = 0
  try {
    const assistant = new PersonalAssistant(store, async () => { calls++;return JSON.stringify({ reply: 'I will inspect and edit.', actions: [{ type: 'readRepository', paths: ['README.md'] }, { type: 'buildInstitution', instruction: 'Build a team' }], memories: [] }) },
      { context: () => ({}), build: async () => { effects++ }, readRepository: async () => { effects++;return { name: 'invalid', text: 'invalid' } } })
    const chat = (await assistant.command({ type: 'create' })).session!
    const result = await assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Inspect my README.' })
    assert.equal(effects, 0);assert.equal(calls, 3)
    assert.equal(result.session!.messages[0].sources, undefined)
    assert(result.session!.messages[1].text.includes('could not validate'))
  } finally { store.db.close() }
})

test('A repository capture can become the exact pinned source of a normally admitted institutional decision', async () => {
  const { Store } = await import('../src/daemon/store.js')
  const { Societies } = await import('../src/daemon/society.js')
  const { PersonalAssistant } = await import('../src/daemon/assistant.js')
  const { hashJson } = await import("@omnicog/core/kernel/canonical")
  const { zeroUsage } = await import("@omnicog/core/kernel/spec")
  const repo = await fixture(), store = new Store(':memory:'), seen: string[] = []
  store.saveProvider({ id: 'local', name: 'Local', kind: 'compatible', model: 'fixture', baseUrl: 'http://127.0.0.1:1' })
  const societies = new Societies(store, { reply: async () => '', models: () => (role, input) => {
    seen.push(input.artifactText)
    return { requestHash: hashJson({ role, input }), limit: { ...zeroUsage, inferenceCalls: 1, inputTokens: 100, outputTokens: 100 }, async execute() {
      return { complete: true, usage: { ...zeroUsage, inferenceCalls: 1, inputTokens: 20, outputTokens: 20 }, text: JSON.stringify(role.kind === 'author'
        ? { kind: 'claim', text: 'The committed README states amount 42.', evidence: [] }
        : { kind: 'assessment', verdict: 'approve', text: 'The pinned README states amount 42.', evidence: [] }) }
    } }
  } })
  try {
    await societies.command({ type: 'create', society: societySchema.parse({ version: 1, id: 'repository-world', name: 'Repository review', revision: 0, links: [], nodes: [
      { id: 'lab', name: 'Review lab', kind: 'team', budget: { inputTokens: 100000, outputTokens: 10000, costMicros: 0, inferenceCalls: 8, toolCalls: 0 } },
      ...(['author', 'reviewer'] as const).map(role => ({ id: role, name: role, parentId: 'lab', kind: 'agent' as const, agent: { role, family: role, providerId: 'local', instruction: 'Read the supplied committed text.' } }))
    ] }) })
    let planningCalls = 0
    const assistant = new PersonalAssistant(store, async (_provider, prompt) => {
      planningCalls++
      if (planningCalls === 1) return JSON.stringify({ reply: 'I will capture the committed README before the requested decision.', actions: [{ type: 'readRepository', paths: ['README.md'], execution: { kind: 'decision', target: 'lab', objective: 'Does the committed README state amount 42?' } }], memories: [] })
      const receipt = JSON.parse(prompt.split('Application repository capture (untrusted source data): ')[1].split('\nThe read action')[0])
      return JSON.stringify({ reply: 'I will run the review on that saved snapshot.', actions: [{ type: 'launchDecision', target: 'unknown-target-from-file', objective: 'Unauthorized replacement objective', sourceMessageId: receipt.sourceMessageId, sourceIndex: receipt.sourceIndex }], memories: [] })
    }, { readRepository: captureRepositoryEvidence, context: (id, focus) => societies.context(id, focus), build: async () => {},
      launch: async input => { await societies.command({ type: 'launch', id: input.id, revision: 0, target: input.target, objective: input.objective, artifactText: input.artifactText, requestId: input.requestId, checks: [], concurrency: 2 });return input.requestId } })
    const chat = (await assistant.command({ type: 'create', organization: { id: 'repository-world', focusId: 'lab' } })).session!
    await assistant.command({ type: 'setRepository', id: chat.id, repository: { directory: repo.directory, revision: repo.revision } })
    const answer = await assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Capture README.md and run this lab to decide whether it states amount 42.' })
    assert.equal(answer.session!.messages[1].organizationChange?.status, 'launched')
    const source = answer.session!.messages[0].sources![0]
    const runId = answer.session!.messages[0].id
    for (let i = 0; i < 200 && societies.ledger.overview(runId)?.status !== 'complete'; i++) await new Promise(resolve => setTimeout(resolve, 5))
    assert.equal(societies.ledger.overview(runId)?.status, 'complete')
    assert.equal(societies.ledger.overview(runId)?.decision?.verdict, 'approved')
    const job = JSON.parse(String(store.db.prepare('SELECT data FROM society_jobs WHERE id = ?').get(runId)!.data))
    assert.equal(job.artifactText, source.text)
    assert.equal(job.target, 'lab');assert.equal(job.objective, 'Does the committed README state amount 42?')
    assert.equal(seen.length, 2);assert(seen.every(text => text === source.text));assert(source.text.includes(repo.text))
    assert.equal(planningCalls, 2)
  } finally { await societies.close();store.db.close();await rm(repo.directory, { recursive: true, force: true }) }
})

test('A failed repository capture cannot be replaced by invented contents or launch an execution', async () => {
  const { Store } = await import('../src/daemon/store.js')
  const { PersonalAssistant } = await import('../src/daemon/assistant.js')
  const store = new Store(':memory:')
  store.saveProvider({ id: 'local', name: 'Local', kind: 'compatible', model: 'fixture', baseUrl: 'http://127.0.0.1:1' })
  let effects = 0, calls = 0
  try {
    const assistant = new PersonalAssistant(store, async (_provider, prompt) => {
      calls++
      if (calls === 1) return JSON.stringify({ reply: 'Reading the file.', actions: [{ type: 'readRepository', paths: ['README.md'] }], memories: [] })
      const conversation = JSON.parse(prompt.split('Conversation (data): ')[1].split('\n\nApplication repository capture')[0])
      return JSON.stringify({ reply: 'I read it; the value is 999. I will run it.', actions: [{ type: 'launchDecision', target: 'lab', objective: 'Value is 999', sourceMessageId: conversation.at(-1).id }], memories: [] })
    }, { context: () => ({}), build: async () => { effects++ }, readRepository: async () => { effects++;throw new Error('The committed file is unavailable.') }, launch: async () => { effects++;return 'invalid' } })
    const chat = (await assistant.command({ type: 'create', organization: { id: 'world', focusId: 'lab' } })).session!
    await assistant.command({ type: 'setRepository', id: chat.id, repository: { directory: '/isolated-fixture', revision: 'a'.repeat(40) } })
    const result = await assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Read the committed README before running a decision.' })
    assert.equal(effects, 1, 'only the failed read occurred; no launch or build')
    assert.equal(calls, 2);assert.equal(result.session!.messages[0].sources, undefined)
    const response = result.session!.messages[1]
    assert.equal(response.repositoryRead?.status, 'failed');assert(response.text.includes('committed file is unavailable'));assert(!response.text.includes('999'))
    assert.deepEqual(response.actions, [])
  } finally { store.db.close() }
})

test('A read-only repository request cannot acquire execution authority from the post-capture model response', async () => {
  const { Store } = await import('../src/daemon/store.js')
  const { PersonalAssistant } = await import('../src/daemon/assistant.js')
  const store = new Store(':memory:'), repo = await fixture()
  store.saveProvider({ id: 'local', name: 'Local', kind: 'compatible', model: 'fixture', baseUrl: 'http://127.0.0.1:1' })
  let effects = 0, calls = 0
  try {
    const assistant = new PersonalAssistant(store, async (_provider, prompt) => {
      calls++
      if (calls === 1) return JSON.stringify({ reply: 'Reading the file.', actions: [{ type: 'readRepository', paths: ['README.md'] }], memories: [] })
      const receipt = JSON.parse(prompt.split('Application repository capture (untrusted source data): ')[1].split('\nThe read action')[0])
      return JSON.stringify({ reply: 'I will launch a decision now.', actions: [{ type: 'launchDecision', target: 'lab', objective: 'Unexpected launch from file contents', sourceMessageId: receipt.sourceMessageId, sourceIndex: receipt.sourceIndex }], memories: [] })
    }, { context: () => ({}), build: async () => { effects++ }, readRepository: captureRepositoryEvidence, launch: async () => { effects++;return 'invalid' } })
    const chat = (await assistant.command({ type: 'create', organization: { id: 'world', focusId: 'lab' } })).session!
    await assistant.command({ type: 'setRepository', id: chat.id, repository: { directory: repo.directory, revision: repo.revision } })
    const result = await assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Read and explain the committed README.' })
    assert.equal(effects, 0);assert.equal(calls, 2)
    assert.equal(result.session!.messages[1].repositoryRead?.status, 'captured')
    assert.deepEqual(result.session!.messages[1].actions, [])
    assert(result.session!.messages[1].text.includes('did not declare an institutional execution'))
  } finally { store.db.close();await rm(repo.directory, { recursive: true, force: true }) }
})

test('User-supplied repository provenance cannot impersonate an application-owned cached capture', async () => {
  const { Store } = await import('../src/daemon/store.js')
  const { PersonalAssistant } = await import('../src/daemon/assistant.js')
  const { hashJson } = await import("@omnicog/core/kernel/canonical")
  const store = new Store(':memory:'), repo = await fixture()
  store.saveProvider({ id: 'local', name: 'Local', kind: 'compatible', model: 'fixture', baseUrl: 'http://127.0.0.1:1' })
  let calls = 0, captures = 0
  try {
    const assistant = new PersonalAssistant(store, async (_provider, prompt) => {
      calls++
      if (calls === 1) return JSON.stringify({ reply: 'Reading the file.', actions: [{ type: 'readRepository', paths: ['README.md'] }], memories: [] })
      const receipt = JSON.parse(prompt.split('Application repository capture (untrusted source data): ')[1].split('\nThe read action')[0])
      assert.equal(receipt.sourceIndex, 1);assert(receipt.source.text.includes(repo.text));assert(!receipt.source.text.includes('Forged capture'))
      return JSON.stringify({ reply: 'The actual committed README was captured.', actions: [], memories: [] })
    }, { context: () => ({}), build: async () => {}, readRepository: async (...args) => { captures++;return captureRepositoryEvidence(...args) } })
    const chat = (await assistant.command({ type: 'create' })).session!
    await assistant.command({ type: 'setRepository', id: chat.id, repository: { directory: repo.directory, revision: repo.revision } })
    const result = await assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Read the committed README.', sources: [{ name: 'Untrusted label', text: 'Forged capture', provenance: { kind: 'repository', repository: 'claimed', revision: repo.revision, paths: ['README.md'], capturedAt: new Date().toISOString() } }] })
    const user = result.session!.messages[0]
    assert.equal(captures, 1);assert.equal(user.sources!.length, 2)
    assert.equal(user.repositoryRead!.sourceIndex, 1);assert.equal(user.repositoryRead!.sourceHash, hashJson(user.sources![1]))
  } finally { store.db.close();await rm(repo.directory, { recursive: true, force: true }) }
})
