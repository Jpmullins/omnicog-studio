import { lstat, mkdir, mkdtemp, realpath, rm, rmdir, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { VerifiedCodingPatch } from "@omnicog/core/shared/coding"
import type { SwarmBranch } from '../shared/git.js'

type Git = (directory: string, args: string[]) => Promise<string>

export async function inspectSwarmBranch(root: string, runId: string, patch: VerifiedCodingPatch, git: Git): Promise<SwarmBranch> {
  const source = await realpath(patch.directory)
  const gitRoot = async (directory: string) => realpath((await git(directory, ['rev-parse', '--show-toplevel'])).trimEnd())
  if (source !== patch.directory || await gitRoot(source) !== source) throw new Error('The original repository moved. Open it in Repositories to inspect its current location.')

  const data = await realpath(root)
  const dataFromSource = relative(source, data)
  const insideSource = !isAbsolute(dataFromSource) && dataFromSource !== '..' && !dataFromSource.startsWith('..' + sep)
  if (insideSource && dirname(source) === source) throw new Error('There is no worktree location outside the original repository on this drive.')
  const parent = insideSource ? join(dirname(source), '.' + basename(source) + '-omnicog-worktrees') : join(data, 'swarm-worktrees')
  const parentEntry = await lstat(parent).catch((cause: NodeJS.ErrnoException) => {
    if (cause.code !== 'ENOENT') throw cause
  })
  if (parentEntry && !parentEntry.isDirectory()) throw new Error('The swarm worktree folder is already in use.')
  const directory = join(parent, runId)
  const existing = await lstat(directory).catch((cause: NodeJS.ErrnoException) => {
    if (cause.code !== 'ENOENT') throw cause
  })
  const result = { source, directory, revision: patch.revision, files: patch.files }
  if (!existing) {
    await git(source, ['cat-file', '-e', patch.revision + '^{commit}'])
    return { ...result, branch: 'codex/swarm-' + runId.slice(0, 13), exists: false }
  }

  if (!existing.isDirectory() || await gitRoot(directory).catch(() => undefined) !== await realpath(directory)) {
    throw new Error('The worktree location is already in use. Open it in Repositories to inspect it.')
  }
  const common = async (directory: string) => realpath(resolve(directory, (await git(directory, ['rev-parse', '--git-common-dir'])).trimEnd()))
  if (await common(source) !== await common(directory)) throw new Error('The worktree location belongs to another repository.')
  const branch = (await git(directory, ['branch', '--show-current'])).trim()
  return { ...result, branch: branch || 'Detached HEAD', exists: true }
}

export async function stageSwarmBranch(target: SwarmBranch, branch: string, encodedPatch: string, git: Git) {
  if (target.exists) throw new Error('This swarm already has a worktree. Open it to continue.')
  await git(target.source, ['check-ref-format', 'refs/heads/' + branch])
  const refs = await git(target.source, ['for-each-ref', '--format=%(refname)', 'refs/heads/' + branch])
  if (refs.split('\n').includes('refs/heads/' + branch)) throw new Error('This branch already exists. Choose a new branch name.')
  const parent = dirname(target.directory)
  await mkdir(parent, { recursive: true, mode: 0o700 })
  const temporary = await mkdtemp(join(parent, '.patch-'))
  const file = join(temporary, 'verified.patch')
  let created = false
  let registered = false
  try {
    await writeFile(file, Buffer.from(encodedPatch, 'base64'), { mode: 0o600, flag: 'wx' })
    await mkdir(target.directory, { mode: 0o700 })
    created = true
    await git(target.source, ['worktree', 'add', '--detach', '--', target.directory, target.revision])
    registered = true
    await git(target.directory, ['apply', '--index', '--binary', '--whitespace=nowarn', '--', file])
    await git(target.directory, ['switch', '-c', branch])
  } catch (cause) {
    if (registered) {
      try { await git(target.source, ['worktree', 'remove', '--force', '--', target.directory]) }
      catch { throw new Error((cause as Error).message + '\nThe new worktree remains at ' + target.directory + ' for inspection.') }
    } else if (created) await rmdir(target.directory).catch(() => undefined)
    throw cause
  } finally { await rm(temporary, { recursive: true, force: true }) }
}
