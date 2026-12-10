import { useState } from 'react'
import { ArrowRight, ExternalLink, GitPullRequest, Search } from 'lucide-react'
import type { PullRequestReview as Review } from '../shared/git.js'
import { pullRequestSource } from '../shared/git-review.js'
import { sourceTextLimit } from '../shared/protocol.js'
import type { SwarmSource } from '../shared/protocol.js'
import { Modal } from "@merocosm/worlds/ui/Modal"

const previewLimit = 100_000

export function PullRequestReview({ review, open, close, reviewInSwarm }: {
  review: Review
  open: () => Promise<void>
  close: () => void
  reviewInSwarm: (source: SwarmSource) => void
}) {
  const files = review.files
  const [query, setQuery] = useState('')
  const [active, setActive] = useState('')
  const [selected, setSelected] = useState(() => {
    const available = files.filter(file => file.complete)
    return new Set((pullRequestSource(review, available).source ? available
      : available.filter(file => pullRequestSource(review, [file]).source).slice(0, 1)).map(file => file.path))
  })
  const [error, setError] = useState('')
  const matches = files.filter(file => [file.path, file.previousPath].some(path => path?.toLowerCase().includes(query.trim().toLowerCase())))
  const file = matches.find(candidate => candidate.path === active) ?? matches[0]
  const attachment = pullRequestSource(review, files.filter(file => selected.has(file.path)))
  const preview = file?.patch?.slice(0, previewLimit)

  return <Modal title={'Pull request #' + review.number} wide close={close}>
    <div className="pr-review">
      <div className="pr-review-heading">
        <GitPullRequest size={18} />
        <div>
          <h3>{review.title}</h3>
          <p>{review.repository} · {review.status} · {files.length} of {review.changedFiles} changed files</p>
          <div className="pr-revisions">
            <span>Base <code title={review.baseSha}>{review.baseSha.slice(0, 12)}</code></span>
            <span>Head <code title={review.headSha}>{review.headSha.slice(0, 12)}</code></span>
          </div>
        </div>
      </div>
      <div className="pr-review-body">
        <div className="pr-files">
          <label className="searchbox"><Search size={14} /><input aria-label="Find changed files" placeholder="Find changed files…" value={query}
            onChange={event => setQuery(event.target.value)} /></label>
          <div className="pr-file-list" aria-label="Changed files">
            {matches.map(item => <div className="pr-file-row" key={item.path}>
              <input type="checkbox" aria-label={'Include ' + item.path} disabled={!item.complete} checked={selected.has(item.path)}
                onChange={() => setSelected(current => {
                  const next = new Set(current)
                  if (next.has(item.path)) next.delete(item.path)
                  else next.add(item.path)
                  return next
                })} />
              <button onClick={() => setActive(item.path)} aria-pressed={file?.path === item.path}>
                <strong>{item.path}</strong><small>{item.status} · +{item.additions} −{item.deletions}</small>
              </button>
            </div>)}
            {!matches.length && <p className="muted">No files match this search.</p>}
          </div>
        </div>
        {file && <div className="pr-file-patch">
          <strong>{file.path}</strong>
          {file.previousPath && <small>Previously {file.previousPath}</small>}
          {!file.complete && <p className="muted">GitHub returned {preview ? 'a partial patch' : 'file metadata only'} for this revision.</p>}
          {preview && <pre aria-label="Pull request diff"><code>{preview.split('\n').map((line, index) =>
            <span key={index} className={line.startsWith('+') ? 'pr-addition' : line.startsWith('-') ? 'pr-deletion' : line.startsWith('@') ? 'pr-hunk' : undefined}>{line}</span>)}</code></pre>}
          {preview && file.patch!.length > previewLimit && <p className="muted">The desktop shows the first {previewLimit.toLocaleString()} characters of this patch.</p>}
        </div>}
      </div>
      {attachment.size > sourceTextLimit && <p className="callout warning" role="status">The selected patches exceed the swarm source limit. Choose fewer files.</p>}
      {error && <p className="callout warning" role="alert">{error}</p>}
    </div>
    <footer className="modal-footer">
      <button className="quiet" onClick={() => void open().catch(cause => setError((cause as Error).message))}><ExternalLink size={15} /> Open on GitHub</button>
      <button className="primary" disabled={!attachment.source} onClick={() => { if (attachment.source) reviewInSwarm(attachment.source) }}>
        Review {selected.size === 1 ? '1 file' : selected.size + ' files'} in swarm <ArrowRight size={15} />
      </button>
    </footer>
  </Modal>
}
