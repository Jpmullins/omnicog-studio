import type { PullRequestFile, PullRequestReview } from './git.js'
import { sourceTextLimit } from './protocol.js'
import type { SwarmSource } from './protocol.js'

export function pullRequestSource(review: PullRequestReview, selected: Iterable<PullRequestFile>): { size: number; source?: SwarmSource } {
  const files = [...selected]
  if (!files.length || files.some(file => !file.complete || !file.patch)) return { size: 0 }
  const text = [
    'GitHub pull request ' + review.repository + '#' + review.number,
    'Base commit ' + review.baseSha,
    'Head commit ' + review.headSha,
    'Diff starts at merge base ' + review.mergeBaseSha,
    'Selected patches cover ' + files.length + ' of ' + review.changedFiles + ' files reported by GitHub. Review only the attached changes.',
    ...files.map(file => [
      'File ' + JSON.stringify(file.path) + (file.previousPath ? ' formerly ' + JSON.stringify(file.previousPath) : ''),
      file.patch,
    ].join('\n')),
    'End of selected patches.',
  ].join('\n\n')
  return { size: text.length, source: text.length <= sourceTextLimit ? {
    name: review.repository + '#' + review.number + ' @ ' + review.headSha.slice(0, 12),
    text,
  } : undefined }
}
