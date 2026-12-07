import { z } from 'zod'
import type { PullRequestFile, PullRequestReview } from '../shared/git.js'

const sha = z.string().regex(/^[a-f0-9]{40}$/i).transform(value => value.toLowerCase())
const ref = z.string().min(1).max(1024)
const path = z.string().min(1).max(4096)
const counter = z.number().int().nonnegative()
const pull = z.object({
  number: z.number().int().positive(),
  title: z.string().trim().min(1).max(1024),
  state: z.enum(['open', 'closed']),
  merged: z.boolean(),
  changed_files: counter,
  base: z.object({ sha, ref, repo: z.object({ full_name: z.string() }) }),
  head: z.object({ sha, ref }),
})
const comparison = z.object({
  base_commit: z.object({ sha }),
  merge_base_commit: z.object({ sha }),
  files: z.array(z.object({
    filename: path, previous_filename: path.optional(), status: z.string().min(1).max(40),
    additions: counter, deletions: counter, patch: z.string().optional(),
  })).max(300),
})

export function parsePullRequestUrl(value: string) {
  const url = new URL(value)
  const parts = url.pathname.match(/^\/([A-Za-z0-9][A-Za-z0-9-]{0,99})\/([A-Za-z0-9_.-]{1,100})\/pull\/([1-9]\d{0,14})(?:\/(?:files|commits|checks))?\/?$/)
  if (url.origin !== 'https://github.com' || url.username || url.password || !parts) {
    throw new Error('Enter a GitHub pull request URL with its repository and number.')
  }
  const repository = parts[1] + '/' + parts[2]
  return { repository, number: Number(parts[3]), url: 'https://github.com/' + repository + '/pull/' + parts[3] }
}

function completePatch(file: PullRequestFile) {
  if (!file.patch) return false
  let added = 0
  let removed = 0
  let hunk: { oldLeft: number; newLeft: number } | undefined
  for (const line of file.patch.replace(/\n$/, '').split('\n')) {
    const header = line.match(/^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/)
    if (header) {
      if (hunk && (hunk.oldLeft || hunk.newLeft)) return false
      hunk = { oldLeft: Number(header[1] ?? 1), newLeft: Number(header[2] ?? 1) }
      continue
    }
    if (!hunk) return false
    if (line[0] === '+') { added += 1; hunk.newLeft -= 1 }
    else if (line[0] === '-') { removed += 1; hunk.oldLeft -= 1 }
    else if (line[0] === ' ') { hunk.oldLeft -= 1; hunk.newLeft -= 1 }
    else if (!line.startsWith('\\ No newline at end of file')) return false
    if (hunk.oldLeft < 0 || hunk.newLeft < 0) return false
  }
  return Boolean(hunk && !hunk.oldLeft && !hunk.newLeft && added === file.additions && removed === file.deletions)
}

export async function readPullRequest(url: string, read: (path: string) => Promise<unknown>): Promise<PullRequestReview> {
  const request = parsePullRequestUrl(url)
  const endpoint = '/repos/' + request.repository.split('/').map(encodeURIComponent).join('/')
  const metadata = pull.parse(await read(endpoint + '/pulls/' + request.number))
  if (metadata.number !== request.number || metadata.base.repo.full_name.toLowerCase() !== request.repository.toLowerCase()) {
    throw new Error('GitHub returned a different pull request. Open its current GitHub URL.')
  }
  const diff = comparison.parse(await read(endpoint + '/compare/' + metadata.base.sha + '...' + metadata.head.sha + '?per_page=1'))
  if (diff.base_commit.sha !== metadata.base.sha) throw new Error('GitHub returned a different base revision.')
  const files = diff.files.map(item => {
    const file: PullRequestFile = { path: item.filename, previousPath: item.previous_filename, status: item.status,
      additions: item.additions, deletions: item.deletions, patch: item.patch, complete: false }
    return { ...file, complete: completePatch(file) }
  })
  return { ...request, title: metadata.title, status: metadata.merged ? 'merged' : metadata.state,
    baseRef: metadata.base.ref, headRef: metadata.head.ref, baseSha: metadata.base.sha, headSha: metadata.head.sha,
    mergeBaseSha: diff.merge_base_commit.sha, changedFiles: metadata.changed_files, files }
}
