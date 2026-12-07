import type { GitHubIssue, GitHubIssueComment } from './git.js'
import { sourceTextLimit } from './protocol.js'
import type { SwarmSource } from './protocol.js'

export function issueSource(issue: GitHubIssue, includeDescription: boolean, selected: GitHubIssueComment[]): { size: number; source?: SwarmSource } {
  const text = [
    'GitHub issue ' + issue.repository + '#' + issue.number,
    'Title: ' + issue.title,
    'URL: ' + issue.url,
    'State: ' + issue.status,
    ...(issue.author ? ['Author: @' + issue.author] : []),
    'Updated: ' + issue.updatedAt,
    'Captured: ' + issue.capturedAt,
    ...(includeDescription && issue.body.trim() ? ['\nIssue description\n' + issue.body] : []),
    '\nSelected discussion comments: ' + selected.length,
    ...selected.map(comment => [
      '\nComment ' + issue.url + '#issuecomment-' + comment.id,
      ...(comment.author ? ['Author: @' + comment.author] : []),
      'Updated: ' + comment.updatedAt,
      'Captured: ' + comment.capturedAt,
      comment.body,
    ].join('\n')),
  ].join('\n')
  return { size: text.length, source: text.length <= sourceTextLimit ? {
    name: issue.repository + '#' + issue.number, text,
    provenance: { kind: 'github-issue', url: issue.url, capturedAt: issue.capturedAt },
  } : undefined }
}
