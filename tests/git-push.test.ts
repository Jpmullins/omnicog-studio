import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { promisify } from 'node:util'
import { pushCurrentBranch } from '../src/desktop/git-push.js'

const execute = promisify(execFile)
const branchRef = 'refs/heads/main'

async function repository(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'merocosm-push-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const env = {
    PATH: process.env.PATH, GIT_CONFIG_GLOBAL: join(directory, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Git Test', GIT_AUTHOR_EMAIL: 'git@example.invalid',
    GIT_COMMITTER_NAME: 'Git Test', GIT_COMMITTER_EMAIL: 'git@example.invalid',
  }
  const run = async (args: string[]) => (await execute('git', ['-C', directory, ...args], { env })).stdout
  const git = (args: string[]) => run(['-C', 'source', ...args])
  await run(['init', '--quiet', '--initial-branch=main', 'source'])
  await git(['commit', '--quiet', '--allow-empty', '-m', 'Initial commit'])
  const commit = (await git(['rev-parse', 'HEAD'])).trim()
  const fetch = join(directory, 'fetch.git')
  const push = join(directory, 'push.git')
  const secondary = join(directory, 'secondary.git')
  for (const destination of [fetch, push, secondary]) await run(['init', '--quiet', '--bare', destination])
  await git(['remote', 'add', 'origin', fetch])
  await git(['remote', 'set-url', '--push', 'origin', push])
  const refs = (destination: string) => run(['-C', destination, 'for-each-ref', '--format=%(refname) %(objectname)'])
  return { directory, git, commit, fetch, push, secondary, refs }
}

test('Push presents every resolved push URL and publishes only the reviewed commit and branch', async t => {
  const { directory, git, commit, fetch, push, secondary, refs } = await repository(t)
  await git(['config', 'url.' + directory + '/.insteadOf', 'destination:'])
  await git(['remote', 'set-url', '--push', 'origin', 'destination:push.git'])
  await git(['remote', 'set-url', '--push', '--add', 'origin', 'destination:secondary.git'])
  await git(['config', 'push.followTags', 'true'])
  await git(['config', 'remote.origin.mirror', 'true'])
  await git(['branch', 'another-branch'])
  await git(['tag', '-a', 'release', '-m', 'Test tag'])

  const approvals: string[] = []
  await pushCurrentBranch(git, async detail => {
    approvals.push(detail)
    assert.equal(await refs(push), '')
    assert.equal(await refs(secondary), '')
  }, () => true)

  assert.deepEqual(approvals, [['Branch  main', 'Commit  ' + commit, '', push, secondary].join('\n')])
  assert.equal(await refs(fetch), '')
  assert.equal(await refs(push), branchRef + ' ' + commit + '\n')
  assert.equal(await refs(secondary), branchRef + ' ' + commit + '\n')
  assert.equal((await git(['rev-parse', 'refs/remotes/origin/main'])).trim(), commit)
})

test('Push requires new approval if the destination, branch, commit, or repository selection changes', async t => {
  const { git, fetch, push, secondary, refs } = await repository(t)
  const changed = /changed\. Review a new push/
  const approveAfter = (args: string[]) => async () => { await git(args) }
  await assert.rejects(pushCurrentBranch(git, approveAfter(['remote', 'set-url', '--push', 'origin', secondary]), () => true), changed)
  await assert.rejects(pushCurrentBranch(git, approveAfter(['commit', '--quiet', '--allow-empty', '-m', 'Another commit']), () => true), changed)
  await assert.rejects(pushCurrentBranch(git, approveAfter(['switch', '--quiet', '-c', 'another-branch']), () => true), changed)
  let selected = true
  await assert.rejects(pushCurrentBranch(git, async () => { selected = false }, () => selected), changed)

  for (const destination of [fetch, push, secondary]) assert.equal(await refs(destination), '')
})

test('Canceling a push leaves the remote unchanged and hides HTTPS credentials from the approval', async t => {
  const { git, fetch, push, refs } = await repository(t)
  await git(['remote', 'set-url', '--push', '--add', 'origin', 'https://user:placeholder@github.com/example/project.git'])
  await assert.rejects(pushCurrentBranch(git, async detail => {
    assert.ok(detail.includes('https://github.com/example/project.git'))
    assert.ok(!detail.includes('user:placeholder'))
    throw new Error('Operation canceled.')
  }, () => true), /Operation canceled/)
  assert.equal(await refs(fetch), '')
  assert.equal(await refs(push), '')
})
