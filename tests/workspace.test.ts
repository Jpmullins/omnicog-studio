import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { serve } from '../src/daemon/server.js'
import { call } from '../src/daemon/transport.js'
import type { Result, Snapshot } from '../src/shared/protocol.js'
import { exampleWorkspace, workspaceSchema } from "@omnicog/core/shared/workspace"
import { observationAt, observeRun } from "@omnicog/core/shared/observation"
import { sample } from '../src/shared/templates.js'
import { portableWorkspace } from '../src/daemon/ag-ui-view.js'
import { renderDeliverableMarkdown } from '../src/ui/deliverable-markdown.js'
import MarkdownIt from 'markdown-it'

test('Rejects undeclared capabilities and unsafe component trees', () => {
  assert.equal(workspaceSchema.safeParse(exampleWorkspace).success, true)
  const { messages } = structuredClone(exampleWorkspace)
  const updates = messages[1].updateComponents
  assert.equal(workspaceSchema.safeParse({ ...exampleWorkspace, messages: [...messages, { version: '1.0', updateDataModel: {} }] }).success, false)
  const root = updates.components[0]
  assert.ok(root.component === 'Column')
  root.children.push('root')
  assert.match(workspaceSchema.safeParse({ ...exampleWorkspace, messages }).error!.message, /more than once/)
  root.children.pop()
  root.children.push('not_a_component')
  assert.match(workspaceSchema.safeParse({ ...exampleWorkspace, messages }).error!.message, /Unknown component/)
  root.children.pop()
  root.children.push('invalid-id')
  assert.match(workspaceSchema.safeParse({ ...exampleWorkspace, messages }).error!.message, /underscores/)
  root.children.pop()
  const metric = updates.components.find(item => item.component === 'Metric')!
  Object.assign(metric, { value: { '@path': '/secrets/token' } })
  assert.equal(workspaceSchema.safeParse({ ...exampleWorkspace, messages }).success, false)
  Object.assign(metric, { value: { '@path': '/counts/working' } })
  root.children.push('sources')
  updates.components.push({ id: 'sources', component: 'SourceEvidence', title: 'Recorded evidence', focus: 'selected' })
  Object.assign(metric, { value: { '@path': '/counts/sources' } })
  assert.equal(workspaceSchema.safeParse({ ...exampleWorkspace, messages }).success, true)
  Object.assign(updates.components.at(-1)!, { url: 'https://example.com' })
  assert.equal(workspaceSchema.safeParse({ ...exampleWorkspace, messages }).success, false)
  updates.components.pop()
  root.children.pop()
  root.children.push('other_replay')
  updates.components.push({ id: 'other_replay', component: 'ReplayTimeline', title: 'Handoff replay' })
  assert.match(workspaceSchema.safeParse({ ...exampleWorkspace, messages }).error!.message, /at most one ReplayTimeline/)
  updates.components.pop()
  root.children.pop()
  const timeline = updates.components.find(item => item.component === 'ReplayTimeline')!
  Object.assign(timeline, { end: Date.now() })
  assert.equal(workspaceSchema.safeParse({ ...exampleWorkspace, messages }).success, false)
  Reflect.deleteProperty(timeline, 'end')
  root.children.push('guidance')
  updates.components.push({ id: 'guidance', component: 'GuidanceComposer', recipient: 'selected' })
  assert.equal(workspaceSchema.safeParse({ ...exampleWorkspace, messages }).success, true)
  Object.assign(updates.components.at(-1)!, { message: 'Send this immediately.' })
  assert.equal(workspaceSchema.safeParse({ ...exampleWorkspace, messages }).success, false)
  updates.components.pop()
  root.children.pop()
  root.children.push('document')
  updates.components.push({ id: 'document', component: 'VerifiedDeliverable', title: 'Approved release checklist' })
  assert.equal(workspaceSchema.safeParse({ ...exampleWorkspace, messages }).success, true)
  Object.assign(updates.components.at(-1)!, { text: 'A fake result' })
  assert.equal(workspaceSchema.safeParse({ ...exampleWorkspace, messages }).success, false)
  updates.components.pop()
  root.children.pop()
  const roster = updates.components.find(item => item.component === 'AgentRoster')!
  Object.assign(roster, { action: 'runShell' })
  assert.equal(workspaceSchema.safeParse({ ...exampleWorkspace, messages }).success, false)
})

test('The portable A2UI document uses the published result and omits it during earlier replay', () => {
  const run = structuredClone(sample)
  run.definition.tasks.find(task => task.id === 'writer')!.purpose = 'deliverable'
  const draft = '- [Cedar]: 741\n- [Maple]: 826'
  run.tasks.writer.output = draft
  const final = run.messages.at(-1)!
  final.text = draft + '\n\nVerification\n' + run.tasks.verifier.output
  const publishedAt = Date.parse(final.at)
  const workspace = workspaceSchema.parse({
    name: 'Result',
    messages: [
      exampleWorkspace.messages[0],
      { version: '1.0', updateComponents: { surfaceId: 'swarm-workspace', components: [
        { id: 'root', component: 'Column', children: ['time', 'document', 'count', 'guidance'] },
        { id: 'time', component: 'ReplayTimeline', title: 'Publication history' },
        { id: 'document', component: 'VerifiedDeliverable', title: 'Approved report' },
        { id: 'count', component: 'Metric', title: 'Published results', value: { '@path': '/counts/deliverables' } },
        { id: 'guidance', component: 'GuidanceComposer' },
      ] } },
    ],
  })
  const source = observeRun(run)
  const before = observationAt(source, publishedAt - 1)
  assert.equal(before.deliverable, undefined)
  assert.ok(source.deliverable)
  run.tasks.verifier.verified = false
  assert.equal(observeRun(run).deliverable, undefined)
  assert.deepEqual(observationAt(source, publishedAt).deliverable, {
    taskId: 'writer', title: 'Compile the report', text: draft, publishedAt,
  })
  assert.equal(before.messages.some(post => post.text.includes(draft)), false)
  const project = (observation: typeof source) => portableWorkspace(workspace, observation, 'Replay')
  const previous = JSON.stringify(project(before))
  const current = JSON.stringify(project(observationAt(source, publishedAt)))
  assert.ok(!previous.includes('741'))
  assert.match(previous, /"deliverables":"0"/)
  assert.ok(current.includes(JSON.stringify(draft)))
  assert.match(current, /"deliverables":"1"/)
  assert.match(current, /\/deliverables\/document\/display/)
  assert.match(current, /Publication history/)
  assert.match(current, /HistoryZtime.*UTC/)
  assert.match(current, /"component":"Text","text":"Send guidance from the Omnicog desktop app."/)
  const renderable = JSON.parse(current).content.a2ui_operations.at(-1).updateDataModel.value.deliverables.document
  assert.equal(renderable.body, draft)
  assert.match(new MarkdownIt().render(renderable.display), /<li>\[Cedar\]: 741<\/li>/)
  assert.match(renderDeliverableMarkdown(draft), /<li>\[Maple\]: 826<\/li>/)
})

test('Retries invalid generated layouts and saves view definitions across daemon restarts', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'omnicog-workspace-'))
  const prompts: string[] = []
  const view = { ...exampleWorkspace, name: 'Review station' }
  const provider = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const part of request) chunks.push(part)
    prompts.push(JSON.parse(Buffer.concat(chunks).toString()).messages[0].content)
    const content = prompts.length === 1 ? 'I made a workspace.' : JSON.stringify(view)
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content } }] }))
  })
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve))
  let running = await serve(directory)
  running.server.maxRequestsPerSocket = 1
  const rpc = <T,>(path: string, payload?: unknown) => call<T>(path, payload, running.socketPath)
  async function close(running: Awaited<ReturnType<typeof serve>>) {
    running.server.closeAllConnections()
    await new Promise<void>(resolve => running.server.close(() => resolve()))
    running.store.db.close()
  }
  try {
    const address = provider.address()
    assert.ok(address && typeof address !== 'string')
    await rpc('/connect', { provider: { id: 'view-model', kind: 'compatible', name: 'Fixture', model: 'fixture', baseUrl: 'http://127.0.0.1:' + address.port + '/v1' }, key: '' })
    const result = await rpc<Result>('/command', { type: 'generateWorkspace', providerId: 'view-model', prompt: 'Put the board alongside the swarm.', current: exampleWorkspace })
    assert.deepEqual(result.workspace, view)
    assert.equal(prompts.length, 2)
    assert.match(prompts[0], /Current workspace to revise/)
    assert.match(prompts[1], /prior attempt was invalid JSON/)
    assert.equal((await rpc<Snapshot>('/snapshot')).workspaces.length, 0)
    const { workspaceId } = await rpc<Result>('/command', { type: 'saveWorkspace', workspace: view })
    await close(running)
    running = await serve(directory)
    assert.deepEqual((await rpc<Snapshot>('/snapshot')).workspaces, [{ id: workspaceId, workspace: view }])
    const updated = { ...view, name: 'Team review' }
    await rpc('/command', { type: 'saveWorkspace', id: workspaceId, workspace: updated })
    assert.deepEqual((await rpc<Snapshot>('/snapshot')).workspaces, [{ id: workspaceId, workspace: updated }])
    await rpc('/command', { type: 'removeWorkspace', id: workspaceId })
    assert.equal((await rpc<Snapshot>('/snapshot')).workspaces.length, 0)
  } finally {
    await close(running)
    provider.closeAllConnections()
    await new Promise<void>(resolve => provider.close(() => resolve()))
    await rm(directory, { recursive: true, force: true })
  }
})
