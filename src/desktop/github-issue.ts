import { z } from 'zod'
import type { GitHubIssue, GitHubIssueComments } from '../shared/git.js'

const origin = 'https://github.com'
const api = 'https://api.github.com'
const pageSize = 30
const author = z.object({ login: z.string().min(1).max(100) }).nullish()
const issue = z.object({
  number: z.number().int().positive(), html_url: z.url().max(1000), title: z.string().trim().min(1).max(1024),
  state: z.enum(['open', 'closed']), user: author, body: z.string().nullish(),
  updated_at: z.iso.datetime(), comments: z.number().int().nonnegative(), pull_request: z.unknown().optional(),
})
const comment = z.object({
  id: z.number().int().positive(), issue_url: z.url().max(1000), user: author, body: z.string().nullish(), updated_at: z.iso.datetime(),
})
const comments = z.array(comment).max(pageSize)
type Read = (path: string) => Promise<unknown>

function issueLink(value: string) {
  const url = new URL(value)
  const parts = url.pathname.match(/^\/([A-Za-z0-9][A-Za-z0-9-]{0,99})\/([A-Za-z0-9_.-]{1,100})\/issues\/([1-9]\d{0,14})\/?$/)
  if (!parts || url.origin !== origin || url.username || url.password) {
    throw new Error('Enter a GitHub issue URL with its repository and number.')
  }
  const repository = parts[1] + '/' + parts[2]
  const number = Number(parts[3])
  return { repository, number, url: origin + '/' + repository + '/issues/' + number,
    endpoint: '/repos/' + [parts[1], parts[2]].map(encodeURIComponent).join('/') + '/issues/' + number }
}

export async function readGitHubIssueComments(value: string, page: number, read: Read): Promise<GitHubIssueComments> {
  const link = issueLink(value)
  const items = comments.parse(await read(link.endpoint + '/comments?per_page=' + pageSize + '&page=' + page))
  const capturedAt = new Date().toISOString()
  const expected = (api + link.endpoint).toLowerCase()
  if (items.some(item => item.issue_url.toLowerCase() !== expected) || new Set(items.map(item => item.id)).size !== items.length) {
    throw new Error('GitHub returned comments for a different issue or repeated a comment.')
  }
  return {
    entries: items.map(item => ({ id: item.id, author: item.user?.login, body: item.body ?? '', updatedAt: item.updated_at, capturedAt })),
    nextPage: items.length === pageSize ? page + 1 : undefined,
  }
}

export async function readGitHubIssue(value: string, read: Read): Promise<GitHubIssue> {
  const request = issueLink(value)
  const result = issue.parse(await read(request.endpoint))
  if (result.pull_request) throw new Error('Use Open pull request to review this GitHub item.')
  const link = issueLink(result.html_url)
  if (result.number !== request.number || request.url.toLowerCase() !== link.url.toLowerCase()) {
    throw new Error('GitHub returned a different issue. Open its current GitHub URL.')
  }
  const capturedAt = new Date().toISOString()
  return {
    repository: link.repository, number: link.number, url: link.url, title: result.title,
    status: result.state, author: result.user?.login, body: result.body ?? '', updatedAt: result.updated_at, capturedAt,
    commentCount: result.comments, comments: result.comments ? await readGitHubIssueComments(link.url, 1, read) : { entries: [] },
  }
}
