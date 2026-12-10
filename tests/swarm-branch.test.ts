import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { access, mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { inspectSwarmBranch, stageSwarmBranch } from '../src/desktop/swarm-branch.js'

const exec = promisify(execFile)
const git = async (directory: string, args: string[]) => (await exec('git', [
  '-C', directory, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'core.hooksPath=/dev/null', ...args,
], { env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1' } })).stdout

test('A swarm branch stages the verified patch at its pinned revision and preserves an advanced, dirty source checkout', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'merocosm-swarm-branch-')))
  const source = join(root, 'source')
  const candidate = join(root, 'candidate')
  const data = join(root, 'data')
  const runId = '76054587-243f-4fb8-9cc8-5a9007574d42'
  try {
    await mkdir(source)
    await mkdir(data)
    await git(source, ['init', '-q', '-b', 'main'])
    await writeFile(join(source, 'original.txt'), 'original\n')
    await git(source, ['add', 'original.txt'])
    await git(source, ['commit', '-qm', 'Pinned base'])
    const revision = (await git(source, ['rev-parse', 'HEAD'])).trim()

    await git(root, ['clone', '-q', source, candidate])
    await writeFile(join(candidate, 'original.txt'), 'verified edit\n')
    await writeFile(join(candidate, 'new.txt'), 'verified addition\n')
    await git(candidate, ['add', 'original.txt', 'new.txt'])
    const diff = await git(candidate, ['diff', '--cached', '--binary'])
    const patch = Buffer.from(diff).toString('base64')

    await writeFile(join(source, 'later.txt'), 'work after the swarm began\n')
    await git(source, ['add', 'later.txt'])
    await git(source, ['commit', '-qm', 'Advance original branch'])
    const laterRevision = (await git(source, ['rev-parse', 'HEAD'])).trim()
    await git(source, ['replace', revision, laterRevision])
    await writeFile(join(source, 'original.txt'), 'existing local edit\n')
    await git(source, ['add', 'original.txt'])
    await writeFile(join(source, 'new.txt'), 'existing local file\n')
    const sourceState = await Promise.all([
      git(source, ['rev-parse', 'HEAD']), git(source, ['status', '--porcelain']), git(source, ['diff', '--cached', '--binary']),
    ])
    const receipt = { directory: source, revision, files: 2, patch }
    const inspect = () => inspectSwarmBranch(data, runId, receipt, git)
    const target = await inspect()
    assert.equal(target.exists, false)
    await assert.rejects(stageSwarmBranch(target, 'main', patch, git), /branch already exists/)
    await assert.rejects(stageSwarmBranch(target, target.branch, Buffer.from('broken patch').toString('base64'), git))
    assert.equal((await inspect()).exists, false)
    assert.doesNotMatch(await git(source, ['worktree', 'list', '--porcelain']), /codex\/swarm-/)

    await stageSwarmBranch(target, 'review/verified', patch, git)
    assert.deepEqual(await inspect(), { ...target, branch: 'review/verified', exists: true })
    assert.equal((await git(target.directory, ['rev-parse', 'HEAD'])).trim(), revision)
    assert.equal(await git(target.directory, ['diff', '--cached', '--binary']), diff)
    await assert.rejects(access(join(target.directory, 'later.txt')), { code: 'ENOENT' })
    assert.deepEqual(await Promise.all([
      git(source, ['rev-parse', 'HEAD']), git(source, ['status', '--porcelain']), git(source, ['diff', '--cached', '--binary']),
    ]), sourceState)
    await assert.rejects(stageSwarmBranch(await inspect(), 'review/another', patch, git), /already has a worktree/)
  } finally { await rm(root, { recursive: true, force: true }) }
})
