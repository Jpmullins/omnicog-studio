import assert from 'node:assert/strict'
import test from 'node:test'
import { PersonalAssistant } from '../src/daemon/assistant.js'
import { Store } from '../src/daemon/store.js'

function setup() {
  const store = new Store(':memory:')
  store.saveProvider({ id: 'local', name: 'Local', kind: 'compatible', model: 'fixture', baseUrl: 'http://127.0.0.1:8000/v1' })
  return store
}

test('Assistant conversations, drafts, projects, and evidenced memories survive service recreation and stay scoped', async () => {
  const store = setup(), prompts: string[] = []
  const reply = async (_id: string, prompt: string) => {
    prompts.push(prompt)
    return JSON.stringify({ reply: 'I will keep the project notes concise.', actions: [{ type: 'openRun', runId: 'invented' }], memories: [
      { key: 'writing-style', text: 'Prefers concise replies.', scope: 'personal', evidence: 'I prefer concise replies' },
      { key: 'project-name', text: 'Project codename is Cedar.', scope: 'project', evidence: 'This project is Cedar' },
      { key: 'secret', text: 'API key is sk-do-not-store', scope: 'personal', evidence: 'I prefer concise replies' },
      // The response schema bounds extraction to three suggestions.
    ] })
  }
  try {
    let assistant = new PersonalAssistant(store, reply)
    const project = (await assistant.command({ type: 'project', title: 'Cedar' })).projects[0]
    const other = (await assistant.command({ type: 'project', title: 'Birch' })).projects.find(p => p.id !== project.id)!
    const chat = (await assistant.command({ type: 'create', projectId: project.id })).session!
    await assistant.command({ type: 'saveDraft', id: chat.id, text: 'Unsent draft' })
    assistant = new PersonalAssistant(store, reply)
    assert.equal((await assistant.command({ type: 'read', id: chat.id })).session?.draft, 'Unsent draft')
    const result = await assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'I prefer concise replies. This project is Cedar.' })
    assert.equal(result.session?.messages.length, 2)
    assert.deepEqual(result.session?.messages[1].actions, [])
    assert.equal(result.memories.length, 2)
    const cedar = result.memories.find(m => m.projectId)!
    const second = (await assistant.command({ type: 'create', projectId: other.id })).session!
    await assistant.command({ type: 'send', id: second.id, providerId: 'local', text: 'Hello' })
    const context = prompts.at(-1)!.split('App context (data): ')[1].split('\n\nConversation (data): ')[0]
    assert.ok(context.includes('Prefers concise replies.'))
    assert.ok(!context.includes('Project codename is Cedar.'))
    assert.equal((await assistant.command({ type: 'list' })).memories.length, 2, 'memories without an exact user quote are rejected')
    await assistant.command({ type: 'editMemory', id: cedar.id, text: 'Project codename is Cedar Two.' })
    assert.ok((await assistant.command({ type: 'list' })).memories.some(m => m.text.endsWith('Cedar Two.')))
    await assistant.command({ type: 'forgetMemory', id: cedar.id })
    assert.equal((await assistant.command({ type: 'list' })).memories.length, 1)
  } finally { store.db.close() }
})

test('A failed assistant reply preserves the unanswered turn and attachments for an explicit retry', async () => {
  const store = setup()
  try {
    let calls = 0
    const assistant = new PersonalAssistant(store, async () => {
      if (!calls++) throw new Error('Model disconnected')
      return 'Ready to continue.'
    })
    const chat = (await assistant.command({ type: 'create' })).session!
    await assert.rejects(assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Read this.', sources: [{ name: 'Notes', text: 'Saved attachment' }] }), /disconnected/)
    const saved = (await assistant.command({ type: 'read', id: chat.id })).session!
    assert.equal(saved.messages.length, 1)
    assert.equal(saved.messages[0].sources?.[0].text, 'Saved attachment')
    await assert.rejects(assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Duplicate' }), /Retry the unanswered/)
    const retried = await assistant.command({ type: 'retry', id: chat.id, providerId: 'local' })
    assert.equal(retried.session?.messages.length, 2)
    assert.equal(retried.session?.messages[1].text, 'Ready to continue.')
  } finally { store.db.close() }
})

test('Stopping an assistant response retains the user turn and prevents concurrent sends', async () => {
  const store = setup()
  try {
    let begun!: () => void
    const started = new Promise<void>(resolve => { begun = resolve })
    const assistant = new PersonalAssistant(store, async (_id, _prompt, signal) => new Promise((_, reject) => {
      begun(); signal.addEventListener('abort', () => reject(new Error('Stopped')), { once: true })
    }))
    const chat = (await assistant.command({ type: 'create' })).session!
    const pending = assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Wait here.' })
    const rejected = assert.rejects(pending, /Stopped/)
    await started
    await assert.rejects(assistant.command({ type: 'retry', id: chat.id, providerId: 'local' }), /still responding/)
    await assistant.command({ type: 'stop', id: chat.id })
    await rejected
    assert.equal((await assistant.command({ type: 'read', id: chat.id })).session?.messages.length, 1)
  } finally { store.db.close() }
})

test('Assistant chat history and drafts persist after closing and reopening the SQLite database', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const directory = await mkdtemp(join(tmpdir(), 'merocosm-assistant-restart-'))
  let store: Store | undefined
  try {
    store = new Store(join(directory, 'state.sqlite'))
    store.saveProvider({ id: 'local', name: 'Local', kind: 'compatible', model: 'fixture', baseUrl: 'http://127.0.0.1:8000' })
    let assistant = new PersonalAssistant(store, async () => 'Saved reply.')
    const project = (await assistant.command({ type: 'project', title: 'Persistent project' })).projects[0]
    const chat = (await assistant.command({ type: 'create', projectId: project.id })).session!
    await assistant.command({ type: 'send', id: chat.id, providerId: 'local', text: 'Remember this conversation.' })
    await assistant.command({ type: 'saveDraft', id: chat.id, text: 'Unsent follow-up' })
    assistant.close(); store.db.close(); store = undefined
    store = new Store(join(directory, 'state.sqlite'))
    assistant = new PersonalAssistant(store, async () => 'Another reply.')
    const restored = await assistant.command({ type: 'read', id: chat.id })
    assert.equal(restored.session?.projectId, project.id)
    assert.deepEqual(restored.session?.messages.map(message => message.text), ['Remember this conversation.', 'Saved reply.'])
    assert.equal(restored.session?.draft, 'Unsent follow-up')
  } finally { store?.db.close(); await rm(directory, { recursive: true, force: true }) }
})

test('Unsent connected sources survive recreation, stay scoped to their chat and transfer into the saved user turn before inference', async () => {
  const store = setup()
  let calls = 0
  const reply = async () => { calls++; throw new Error('Connection interrupted after saving') }
  try {
    let assistant = new PersonalAssistant(store, reply)
    const first = (await assistant.command({ type: 'create' })).session!
    const second = (await assistant.command({ type: 'create' })).session!
    const sources = [{ name: 'Project notes', text: 'Exact captured notes <script>literal</script>', provenance: { kind: 'mcp' as const, server: 'Google Workspace', tool: 'docs.read_doc', capturedAt: '2026-12-05T12:00:00.000Z' } }]
    await assistant.command({ type: 'saveDraft', id: first.id, text: 'Review these notes', sources })
    await assistant.command({ type: 'saveDraft', id: first.id, text: 'Review these exact notes' })
    assistant = new PersonalAssistant(store, reply)
    const restored = (await assistant.command({ type: 'read', id: first.id })).session!
    assert.deepEqual(restored.draftSources, sources)
    assert.equal(restored.draft, 'Review these exact notes')
    assert.equal((await assistant.command({ type: 'read', id: second.id })).session!.draftSources, undefined)
    assert.equal(calls, 0)
    const emptyBefore = String(store.db.prepare('SELECT data FROM assistant_sessions WHERE id = ?').get(second.id)!.data)
    await assistant.command({ type: 'saveDraft', id: second.id, text: '', sources: [] })
    const emptyAfter = JSON.parse(String(store.db.prepare('SELECT data FROM assistant_sessions WHERE id = ?').get(second.id)!.data))
    assert(!('draftSources' in emptyAfter), 'empty attachment lists must not be introduced on startup')
    assert.deepEqual({ ...JSON.parse(emptyBefore), draft: '' }, emptyAfter)
    await assert.rejects(assistant.command({ type: 'send', id: first.id, providerId: 'local', text: restored.draft!, sources: restored.draftSources }), /Connection interrupted/)
    const saved = (await assistant.command({ type: 'read', id: first.id })).session!
    assert.equal(saved.draftSources, undefined)
    assert.deepEqual(saved.messages[0].sources, sources)
    assert.equal(saved.messages[0].text, restored.draft)
    assert.equal(calls, 1)
  } finally { store.db.close() }
})
