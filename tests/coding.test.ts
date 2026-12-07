import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import test from 'node:test'
import { serve } from '../src/daemon/server.js'
import { call } from '../src/daemon/transport.js'
import type { SelectedRepository } from "@omnicog/core/shared/coding"
import type { Result, Snapshot } from '../src/shared/protocol.js'

const fixtureCli = `#!${process.execPath}
const fs = require('node:fs');
const child = require('node:child_process');
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('codex integration fixture'); process.exit(0); }
if (args.includes('sandbox')) { if (process.env.PATH.includes('deny-probe')) process.exit(1); fs.writeFileSync('inside', 'ok'); process.exit(0); }
const source = fs.readFileSync(0, 'utf8');
const isVerifier = source.includes('You are a verifier');
const output = event => console.log(JSON.stringify(event));
output({type:'turn.started'});
if (source.includes('Objective: Cancel the coding run.')) {
  child.spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {stdio:'inherit'});
  output({type:'item.completed', item:{type:'command_execution', command:'Fixture started a child process', exit_code:0}});
  setInterval(() => {}, 1000);
  return;
}
if (source.includes('Objective: Check the missing patch guard.') && !isVerifier) {
  output({type:'item.completed', item:{type:'agent_message', text:JSON.stringify({action:'report', report:'I edited the file.', messages:[]})}});
  output({type:'turn.completed'});
  return;
}
if (source.includes('Objective: Check the pre-tool report guard.') && !isVerifier) {
  output({type:'item.completed', item:{type:'agent_message', text:JSON.stringify({action:'report', report:'An earlier report.', messages:[]})}});
  fs.writeFileSync('candidate.txt', 'An actual edit');
  output({type:'item.completed', item:{type:'command_execution', command:'Fixture wrote a candidate', exit_code:0}});
  output({type:'turn.completed'});
  return;
}
if (isVerifier) {
  const check = child.spawnSync(process.execPath, ['--test', 'verify.mjs']);
  output({type:'item.completed', item:{type:'command_execution', command:'node --test verify.mjs', exit_code:check.status}});
  output({type:'item.completed', item:{type:'agent_message', text:JSON.stringify({passed:check.status === 0, report:'Ran the repository test against both candidate files.'})}});
} else {
  const name = source.includes('Brief: Write the beta file.') ? 'beta' : 'alpha';
  if (fs.existsSync('local-only.txt') || fs.existsSync('new-head.txt')) throw Error('The agent checkout was not pinned');
  fs.writeFileSync(name + '.txt', name.toUpperCase() + '\\n');
  output({type:'item.completed', item:{type:'agent_message', text:JSON.stringify({action:'report', report:'Wrote ' + name, messages:[]})}});
}
output({type:'turn.completed'});
`

test('Coding swarm integrates two real Git patches and runs the verification checkout with a Codex event fixture', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'omnicog-test-coding-'))
  const repo = join(directory, 'source')
  const bin = join(directory, 'bin')
  const previousPath = process.env.PATH
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] })
  let planCalls = 0
  let planningPrompt = ''
  const provider = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString()) as { messages: { content: string }[] }
    const prompt = body.messages[0].content
    const sizing = prompt.startsWith('Determine whether the user explicitly specifies')
    if (!sizing) {
      planningPrompt = prompt
      planCalls += 1
    }
    const team = { name: 'Repository checks', briefing: 'Two independent work items.', workers: [
      { agent: 'Alpha', title: 'Alpha implementation', brief: 'Write the alpha file.' },
      { agent: 'Beta', title: 'Beta implementation', brief: 'Write the beta file.' },
    ] }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(sizing ? { teamSize: null } : team) } }] }))
  })
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve))
  const runtimeDir = join(directory, 'runtime')
  const running = await serve(runtimeDir)
  const rpc = <T,>(path: string, payload?: unknown) => call<T>(path, payload, running.socketPath)
  try {
    await mkdir(repo)
    await mkdir(bin)
    await writeFile(join(bin, 'codex'), fixtureCli)
    await chmod(join(bin, 'codex'), 0o700)
    process.env.PATH = bin + delimiter + previousPath
    git('init', '--quiet')
    await writeFile(join(repo, 'verify.mjs'), [
      "import assert from 'node:assert/strict'", "import {readFileSync} from 'node:fs'", "import test from 'node:test'",
      "test('integrated files', () => { assert.equal(readFileSync('alpha.txt', 'utf8'), 'ALPHA\\n'); assert.equal(readFileSync('beta.txt', 'utf8'), 'BETA\\n') })",
    ].join('\n'))
    git('add', 'verify.mjs')
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'Initial fixture')
    const selection = await rpc<SelectedRepository>('/inspect-repository', { directory: repo })
    assert.equal(selection.dirty, false)
    await writeFile(join(repo, 'new-head.txt'), 'Different commit now\n')
    git('add', 'new-head.txt')
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'A later revision')
    await writeFile(join(repo, 'local-only.txt'), 'Uncommitted original data\n')
    const address = provider.address()
    assert.ok(address && typeof address !== 'string')
    await rpc('/connect', { provider: { id: 'planner', kind: 'compatible', name: 'Planner', model: 'planner', baseUrl: 'http://127.0.0.1:' + address.port + '/v1' }, key: '' })
    const launch = () => rpc<Result>('/command', { type: 'launchSwarm', providerId: 'planner', objective: 'Create two files and verify both.', repository: selection.repository })
    process.env.PATH += delimiter + '/deny-probe'
    await assert.rejects(launch(), /could not provide isolated repository access/)
    assert.equal(planCalls, 0)
    process.env.PATH = bin + delimiter + previousPath
    const { runId } = await launch()
    assert.ok(runId)
    assert.match(planningPrompt, /Omnicog saves the Git patch and command results separately/)
    assert.match(planningPrompt, /Do not assign workers to copy diffs or verbatim test transcripts/)
    const readRun = async () => (await rpc<Snapshot>('/snapshot')).runs.find(run => run.id === runId)!
    let run = await readRun()
    for (let wait = 0; wait < 300 && run.status === 'running'; ++wait) {
      await sleep(15)
      run = await readRun()
    }
    assert.equal(run.status, 'complete', JSON.stringify(run.tasks))
    assert.equal(planCalls, 1)
    assert.equal(run.tasks.verifier.verified, true)
    assert.equal(run.tasks['agent-1'].coding?.patch?.files, 1)
    assert.equal(run.tasks['agent-2'].coding?.patch?.files, 1)
    assert.equal(run.tasks.verifier.coding?.patch?.files, 2)
    assert.ok(run.tasks.verifier.coding?.events.some(event => event.text === 'node --test verify.mjs' && event.exitCode === 0))
    const { patch } = await rpc<Result>('/command', { type: 'codingPatch', runId, taskId: 'verifier' })
    assert.ok(patch)
    const { verifiedPatch } = await rpc<Result>('/command', { type: 'verifiedCodingPatch', runId })
    assert.deepEqual(verifiedPatch, { directory: await realpath(repo), revision: selection.repository.revision, files: 2, patch })
    const changes = Buffer.from(patch, 'base64').toString('utf-8')
    assert.match(changes, /\+ALPHA/)
    assert.match(changes, /\+BETA/)
    assert.equal(await readFile(join(repo, 'local-only.txt'), 'utf8'), 'Uncommitted original data\n')
    assert.equal(git('status', '--porcelain').trim(), '?? local-only.txt')
    assert.deepEqual(await readdir(join(runtimeDir, 'checkouts')), [])
    const missing = await rpc<Result>('/command', { type: 'launchSwarm', providerId: 'planner', objective: 'Check the missing patch guard.', repository: selection.repository })
    assert.ok(missing.runId)
    let unverified = (await rpc<Snapshot>('/snapshot')).runs.find(run => run.id === missing.runId)!
    for (let wait = 0; wait < 200 && unverified.status === 'running'; ++wait) {
      await sleep(15)
      unverified = (await rpc<Snapshot>('/snapshot')).runs.find(run => run.id === missing.runId)!
    }
    assert.equal(unverified.status, 'paused')
    assert.equal(unverified.tasks.verifier.attempt, 0)
    assert.ok(Object.values(unverified.tasks).some(task => task.error === 'The edit assignment returned no changes in its checkout.'))
    assert.ok(Object.values(unverified.tasks).every(task => !task.coding?.patch))
    await assert.rejects(rpc<Result>('/command', { type: 'verifiedCodingPatch', runId: missing.runId }), /verified integrated patch is required/)
    const stale = await rpc<Result>('/command', { type: 'launchSwarm', providerId: 'planner', objective: 'Check the pre-tool report guard.', repository: selection.repository })
    assert.ok(stale.runId)
    const staleRun = async () => (await rpc<Snapshot>('/snapshot')).runs.find(run => run.id === stale.runId)!
    let staleReport = await staleRun()
    for (let wait = 0; wait < 200 && staleReport.status === 'running'; ++wait) {
      await sleep(15)
      staleReport = await staleRun()
    }
    assert.equal(staleReport.status, 'paused')
    assert.equal(staleReport.tasks.verifier.attempt, 0)
    assert.ok(Object.values(staleReport.tasks).some(task => task.error === 'Codex completed its turn without a report.'))
    assert.ok(Object.values(staleReport.tasks).every(task => !task.coding?.patch))
    const canceled = await rpc<Result>('/command', { type: 'launchSwarm', providerId: 'planner', objective: 'Cancel the coding run.', repository: selection.repository })
    assert.ok(canceled.runId)
    const canceledRun = async () => (await rpc<Snapshot>('/snapshot')).runs.find(run => run.id === canceled.runId)!
    let began = false
    for (let wait = 0; wait < 200 && !began; ++wait) {
      began = Boolean((await canceledRun()).tasks['agent-1'].coding?.events.some(event => event.text === 'Fixture started a child process'))
      if (!began) await sleep(15)
    }
    assert.equal(began, true)
    await rpc('/command', { type: 'control', runId: canceled.runId, action: 'cancel' })
    for (let wait = 0; wait < 200 && (await readdir(join(runtimeDir, 'checkouts'))).length; ++wait) await sleep(15)
    assert.equal((await canceledRun()).status, 'canceled')
    assert.deepEqual(await readdir(join(runtimeDir, 'checkouts')), [])
    assert.equal((await canceledRun()).tasks['agent-1'].coding?.patch, undefined)
  } finally {
    if (previousPath === undefined) delete process.env.PATH
    else process.env.PATH = previousPath
    await running.engine.close()
    provider.closeAllConnections()
    running.server.closeAllConnections()
    await Promise.all([new Promise<void>(resolve => provider.close(() => resolve())), new Promise<void>(resolve => running.server.close(() => resolve()))])
    running.store.db.close()
    await rm(directory, { recursive: true, force: true })
  }
})
