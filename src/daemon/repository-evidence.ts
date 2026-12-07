import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { basename } from 'node:path'
import { realpath } from 'node:fs/promises'
import { repositorySchema } from "@omnicog/core/shared/coding"
import type { CodingRepository } from "@omnicog/core/shared/coding"
import { repositoryEvidencePaths } from "@omnicog/core/shared/repository-evidence"
import { sourceSchema, sourceTextLimit } from '../shared/protocol.js'

const execute = promisify(execFile)
/** Read raw committed blobs only: no checkout, filters, hooks, shell or working-tree files. */
export async function captureRepositoryEvidence(input: CodingRepository, requested: string[], cancellation?: AbortSignal) {
  const repository = repositorySchema.parse(input), paths = repositoryEvidencePaths.parse(requested)
  const directory = await realpath(repository.directory)
  const signal = AbortSignal.any([AbortSignal.timeout(15000), ...(cancellation ? [cancellation] : [])])
  const git = async (args: string[], limit = sourceTextLimit * 4) => {
    signal.throwIfAborted()
    try { return (await execute('git', ['--no-optional-locks', '--no-replace-objects', '--literal-pathspecs', '-C', directory, ...args],
      { encoding: 'buffer', maxBuffer: limit, signal, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } })).stdout }
    catch { signal.throwIfAborted();throw new Error('Could not capture the selected committed files. Check the selected revision, file paths and size; the working copy was not changed.') }
  }
  const root = (await git(['rev-parse', '--show-toplevel'])).toString('utf8').replace(/\r?\n$/, '')
  if (await realpath(root) !== directory) throw new Error('Choose the repository root before capturing committed files.')
  const commit = (await git(['rev-parse', '--verify', repository.revision + '^{commit}'])).toString('utf8').trim()
  if (commit !== repository.revision) throw new Error('The selected revision is not the pinned commit.')
  const chunks = ['Repository: ' + basename(directory), 'Pinned commit: ' + commit]
  for (const path of paths) {
    const entry = (await git(['ls-tree', '-z', commit, '--', path], 8192)).toString('utf8')
    const match = /^(100644|100755) blob ([0-9a-f]{40}|[0-9a-f]{64})\t([^\0]+)\0$/.exec(entry)
    if (!match || match[3] !== path) throw new Error('Choose committed regular files; folders, symbolic links, submodules and missing paths cannot be captured.')
    const blob = await git(['cat-file', 'blob', match[2]])
    let text: string
    try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(blob) } catch { throw new Error('Choose UTF-8 text files for this conversation.') }
    if (text.includes('\0')) throw new Error('Binary files cannot be attached as repository text.')
    chunks.push('\nFile: ' + path + '\nGit blob: ' + match[2] + '\n' + text)
    if (chunks.join('\n').length + 26 > sourceTextLimit) throw new Error('These files exceed the conversation source limit. Choose fewer or smaller files.')
  }
  signal.throwIfAborted()
  chunks.push('\nEnd repository snapshot.')
  return sourceSchema.parse({ name: basename(directory).slice(0, 180) + ' · committed files', text: chunks.join('\n'),
    provenance: { kind: 'repository', repository: basename(directory).slice(0, 240), revision: commit, paths, capturedAt: new Date().toISOString() } })
}
