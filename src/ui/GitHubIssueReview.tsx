import { useMemo, useState } from 'react'
import { ArrowRight, CircleDot, ExternalLink } from 'lucide-react'
import type { GitHubIssue, GitHubIssueComment, GitHubIssueComments } from '../shared/git.js'
import { issueSource } from '../shared/git-issue-source.js'
import type { SwarmSource } from '../shared/protocol.js'
import { renderDeliverableMarkdown } from './deliverable-markdown.js'
import { Modal } from "@merocosm/worlds/ui/Modal"

const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const errorMessage = (cause: unknown) => (cause as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

function IssueText({ text }: { text: string }) {
  const html = useMemo(() => renderDeliverableMarkdown(text), [text])
  return <div className="issue-text" dangerouslySetInnerHTML={{ __html: html }} />
}

function IssueComment({ item, selected, toggle }: { item: GitHubIssueComment; selected: boolean; toggle: () => void }) {
  const [expanded, setExpanded] = useState(false)
  return <div className="issue-comment">
    <input type="checkbox" aria-label={'Include comment ' + item.id + (item.author ? ' by ' + item.author : '')}
      disabled={!item.body.trim()} checked={selected} onChange={toggle} />
    <details onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>{item.author ? '@' + item.author : 'GitHub comment'} <time dateTime={item.updatedAt}>{date.format(new Date(item.updatedAt))}</time></summary>
      {expanded && <IssueText text={item.body || 'This comment has no text.'} />}
    </details>
  </div>
}

export function GitHubIssueReview({ issue, commentsPage, close, open, useInSwarm }: {
  issue: GitHubIssue
  commentsPage: (page: number) => Promise<GitHubIssueComments>
  close: () => void
  open: () => Promise<void>
  useInSwarm: (source: SwarmSource) => string | void
}) {
  const [discussion, setDiscussion] = useState(issue.comments)
  const [includeDescription, setIncludeDescription] = useState(Boolean(issue.body.trim()))
  const [selected, setSelected] = useState(() => new Set<number>())
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const attachment = issueSource(issue, includeDescription, discussion.entries.filter(item => selected.has(item.id)))

  async function loadMore() {
    if (!discussion.nextPage || loading) return
    setLoading(true)
    setError('')
    try {
      const next = await commentsPage(discussion.nextPage)
      setDiscussion(current => {
        const ids = new Set(current.entries.map(comment => comment.id))
        return { entries: [...current.entries, ...next.entries.filter(comment => !ids.has(comment.id))], nextPage: next.nextPage }
      })
    } catch (cause) { setError(errorMessage(cause)) }
    finally { setLoading(false) }
  }

  return <Modal title={'GitHub issue #' + issue.number} wide close={close}>
    <div className="pr-review">
      <div className="pr-review-heading">
        <CircleDot size={19} />
        <div>
          <h3>{issue.title}</h3>
          <p>{issue.repository} · {issue.status}{issue.author ? ' · @' + issue.author : ''} · Updated <time dateTime={issue.updatedAt}>{date.format(new Date(issue.updatedAt))}</time></p>
        </div>
      </div>
      {issue.body.trim() && <section className="issue-description" aria-label="Issue description">
        <label><input type="checkbox" checked={includeDescription} onChange={event => setIncludeDescription(event.target.checked)} /> Include issue description</label>
        <IssueText text={issue.body} />
      </section>}
      {discussion.entries.length > 0 && <section className="issue-discussion" aria-label="Issue discussion">
        <div className="issue-discussion-heading"><strong>Discussion</strong>
          <span>{discussion.entries.length} of {Math.max(issue.commentCount, discussion.entries.length)} loaded · {selected.size} selected</span>
        </div>
        {discussion.entries.map(item => <IssueComment key={item.id} item={item} selected={selected.has(item.id)} toggle={() => setSelected(current => {
          const next = new Set(current)
          if (next.has(item.id)) next.delete(item.id)
          else next.add(item.id)
          return next
        })} />)}
        {discussion.nextPage && <button className="quiet" disabled={loading} onClick={() => void loadMore()}>
          {loading ? 'Loading comments…' : 'Load more comments'}
        </button>}
      </section>}
      {!attachment.source && <p className="callout warning" role="status">The selected text exceeds the swarm source limit. Choose less of the discussion or exclude the description.</p>}
      {error && <p className="callout warning" role="alert">{error}</p>}
    </div>
    <footer className="modal-footer">
      <button className="quiet" onClick={() => void open().catch(cause => setError(errorMessage(cause)))}><ExternalLink size={15} /> Open on GitHub</button>
      <button className="primary" disabled={!attachment.source} onClick={() => {
        if (attachment.source) setError(useInSwarm(attachment.source) ?? '')
      }}>Use in swarm <ArrowRight size={15} /></button>
    </footer>
  </Modal>
}
