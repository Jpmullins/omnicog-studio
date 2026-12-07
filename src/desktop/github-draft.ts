import { z } from 'zod'
import type { GitHubDraftInput, GitHubDraftPreview, GitHubDraftReceipt } from '../shared/git.js'

type Read = (path: string) => Promise<unknown>
const sha = z.string().regex(/^[a-f0-9]{40}$/i).transform(value => value.toLowerCase())
const branch = z.object({ name: z.string(), commit: z.object({ sha }) })
const repositoryInfo = z.object({ full_name: z.string(), default_branch: z.string().min(1).max(1024) })
const count = z.number().int().nonnegative()
const comparison = z.object({
  base_commit: z.object({ sha }), ahead_by: count, status: z.enum(['ahead', 'behind', 'diverged', 'identical']),
  files: z.array(z.object({ filename: z.string().min(1).max(4096), status: z.string().max(40), additions: count, deletions: count })).max(300),
})
const pullRef = z.object({ ref: z.string(), sha, repo: z.object({ full_name: z.string() }) })
const pull = z.object({ number: z.number().int().positive(), title: z.string(), draft: z.boolean(), head: pullRef, base: pullRef })

export function githubRepositoryPath(repository: string) {
  return '/repos/' + repository.split('/').map(encodeURIComponent).join('/')
}

export async function draftDefaultBase(repository: string, read: Read) {
  const details = repositoryInfo.parse(await read(githubRepositoryPath(repository)))
  if (details.full_name.toLowerCase() !== repository.toLowerCase()) throw new Error('GitHub returned a different repository. Check its current origin.')
  return details.default_branch
}

export async function draftRevisions(repository: string, head: string, base: string, read: Read) {
  if (head === base) throw new Error('Choose a base branch different from the current branch.')
  const path = githubRepositoryPath(repository) + '/branches/'
  async function published(ref: string) {
    const found = branch.parse(await read(path + encodeURIComponent(ref)))
    if (found.name !== ref) throw new Error('GitHub returned a different branch.')
    return found.commit.sha
  }
  const [headSha, baseSha] = await Promise.all([published(head), published(base)])
  return { headSha, baseSha }
}

export async function previewGitHubDraft(repository: string, head: string, localSha: string, draft: GitHubDraftInput, read: Read): Promise<Omit<GitHubDraftPreview, 'id'>> {
  const revisions = await draftRevisions(repository, head, draft.base, read)
  if (revisions.headSha !== localSha) throw new Error('The published branch differs from this checkout. Push the current commit or refresh the checkout before reviewing the draft.')
  const path = githubRepositoryPath(repository) + '/compare/' + revisions.baseSha + '...' + revisions.headSha + '?per_page=1'
  const result = comparison.parse(await read(path))
  if (result.base_commit.sha !== revisions.baseSha) throw new Error('GitHub returned a different comparison base.')
  if (!result.ahead_by || !['ahead', 'diverged'].includes(result.status)) throw new Error('The published branch has no new commits for this base.')
  const files = result.files.map(file => ({ path: file.filename, status: file.status, additions: file.additions, deletions: file.deletions }))
  return { ...draft, ...revisions, repository, head, commitsAhead: result.ahead_by, files }
}

export function draftReceipt(preview: GitHubDraftPreview, response: unknown, existing?: true): GitHubDraftReceipt {
  const result = pull.parse(response)
  const target = preview.repository.toLowerCase()
  if (result.head.repo.full_name.toLowerCase() !== target || result.base.repo.full_name.toLowerCase() !== target ||
    result.head.ref !== preview.head || result.base.ref !== preview.base) {
    throw new Error('GitHub returned a pull request for a different target. Check the GitHub repository before retrying.')
  }
  const headSha = result.head.sha
  const baseSha = result.base.sha
  return { repository: preview.repository, number: result.number, url: 'https://github.com/' + preview.repository + '/pull/' + result.number,
    title: result.title, draft: result.draft, headSha, baseSha, existing, revisionsMatch: headSha === preview.headSha && baseSha === preview.baseSha }
}
