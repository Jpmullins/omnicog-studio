import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { commitIdentityEnvironment, resolveGitCommitIdentity } from '../src/desktop/git-identity.js'

const execute = promisify(execFile)

test('A clean checkout can make its first commit with a GitHub identity without writing Git configuration', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'merocosm-commit-identity-'))
  const env = { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: join(directory, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' }
  const git = async (args: string[], identity?: NodeJS.ProcessEnv) => (await execute('git', ['-C', directory, ...args], { env: { ...env, ...identity } })).stdout
  try {
    await writeFile(env.GIT_CONFIG_GLOBAL, '')
    await git(['init', '-q'])
    const account = { id: 12345, login: 'repo-user' }
    assert.equal(await resolveGitCommitIdentity(git), undefined)
    const identity = await resolveGitCommitIdentity(git, account)
    const noreply = '12345+repo-user@users.noreply.github.com'
    assert.deepEqual(identity, {
      author: { name: 'repo-user', email: noreply }, committer: { name: 'repo-user', email: noreply }, source: 'github',
    })
    const localConfig = join(directory, '.git', 'config')
    const before = await readFile(localConfig, 'utf8')
    await writeFile(join(directory, 'README.md'), '# Initial commit\n')
    await git(['add', 'README.md'])
    await git(['commit', '-qm', 'Initial commit'], commitIdentityEnvironment(identity!))
    assert.equal((await git(['log', '-1', '--format=%an <%ae>%n%cn <%ce>%n%s'])).trim(), `repo-user <${noreply}>\nrepo-user <${noreply}>\nInitial commit`)
    assert.equal(await readFile(localConfig, 'utf8'), before)
    assert.equal(await readFile(env.GIT_CONFIG_GLOBAL, 'utf8'), '')

    await git(['config', 'user.name', 'Configured User'])
    const partial = await resolveGitCommitIdentity(git, account)
    assert.equal(partial?.source, 'github')
    assert.deepEqual(partial?.author, { name: 'Configured User', email: noreply })
    assert.equal(await resolveGitCommitIdentity(git), undefined)

    await git(['config', 'user.email', 'git-user@example.invalid'])
    await git(['config', 'author.name', 'Configured Author'])
    const configured = await resolveGitCommitIdentity(git, account)
    assert.deepEqual(configured, {
      author: { name: 'Configured Author', email: 'git-user@example.invalid' },
      committer: { name: 'Configured User', email: 'git-user@example.invalid' }, source: 'git',
    })
    const entered = { name: 'Local Writer', email: 'writer@localhost' }
    const override = await resolveGitCommitIdentity(git, account, entered)
    assert.deepEqual(override, { author: entered, committer: entered, source: 'entered' })
    await git(['commit', '-qm', 'One-time override', '--allow-empty'], commitIdentityEnvironment(override!))
    assert.equal((await git(['log', '-1', '--format=%an <%ae> · %cn <%ce>'])).trim(), 'Local Writer <writer@localhost> · Local Writer <writer@localhost>')
    assert.equal((await git(['config', '--get', 'user.email'])).trim(), 'git-user@example.invalid')
  } finally { await rm(directory, { recursive: true, force: true }) }
})
