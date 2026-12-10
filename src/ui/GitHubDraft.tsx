import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { ExternalLink, GitPullRequest } from 'lucide-react'
import type { GitHubDraftContext, GitHubDraftInput, GitHubDraftPreview, GitHubDraftReceipt } from '../shared/git.js'
import type { DesktopBridge } from '../shared/protocol.js'
import { Modal } from "@merocosm/worlds/ui/Modal"

const errorText = (cause: unknown) => (cause as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

export function GitHubDraft({ git, close, onReceipt }: {
  git: DesktopBridge['git']; close: () => void; onReceipt: (receipt: GitHubDraftReceipt) => void
}) {
  const [context, setContext] = useState<GitHubDraftContext>()
  const [draft, setDraft] = useState<GitHubDraftInput>({ title: '', base: '', body: '' })
  const [preview, setPreview] = useState<GitHubDraftPreview>()
  const [receipt, setReceipt] = useState<GitHubDraftReceipt>()
  const [version, setVersion] = useState(0)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let mounted = true
    void git({ type: 'githubDraftContext' }).then(({ draftContext }) => {
      if (!mounted || !draftContext) return
      setContext(draftContext)
      setDraft(current => ({ ...current, title: current.title || draftContext.title, base: current.base || draftContext.defaultBase }))
    }, cause => { if (mounted) setError(errorText(cause)) }).finally(() => { if (mounted) setBusy(false) })
    return () => { mounted = false }
  }, [git, version])

  function reload() {
    setContext(undefined)
    setPreview(undefined)
    setError('')
    setBusy(true)
    setVersion(current => current + 1)
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!context || busy || receipt) return
    setBusy(true)
    setError('')
    try {
      if (preview) {
        const result = await git({ type: 'githubDraft', previewId: preview.id })
        if (!result.draftReceipt) throw new Error('GitHub did not return a pull request receipt.')
        setReceipt(result.draftReceipt)
        onReceipt(result.draftReceipt)
      } else {
        const result = await git({ type: 'githubDraftPreview', contextId: context.id, ...draft })
        if (!result.draftPreview) throw new Error('GitHub did not return a change preview.')
        setPreview(result.draftPreview)
      }
    } catch (cause) { setError(errorText(cause)) }
    finally { setBusy(false) }
  }

  const label = receipt ? (receipt.existing ? 'Pull request already exists' : 'GitHub pull request created') : 'New draft pull request'
  return <Modal title={label} wide close={() => { if (!busy) close() }}>
    <form onSubmit={submit}>
      <div className="provider-form github-draft">
        {receipt ? <>
          <div><strong>#{receipt.number} {receipt.title}</strong><p className="muted">{receipt.repository} · {receipt.draft ? 'Draft' : 'Open'}</p></div>
          {!receipt.revisionsMatch && <section className="github-draft-preview" aria-label="Revisions returned by GitHub">
            <p className="callout warning" role="alert">The pull request revisions differ from the preview.</p>
            <dl><dt>Head</dt><dd><code>{receipt.headSha}</code></dd><dt>Base</dt><dd><code>{receipt.baseSha}</code></dd></dl>
          </section>}
          <button type="button" className="quiet" disabled={busy} onClick={async () => {
            setBusy(true)
            try { await git({ type: 'githubOpen', url: receipt.url }) }
            catch (cause) { setError(errorText(cause)) }
            finally { setBusy(false) }
          }}><ExternalLink size={15} /> View #{receipt.number} on GitHub</button>
        </> : context ? <>
          <p className="muted">{context.repository} · {context.head}</p>
          <label>Title<input required maxLength={180} disabled={busy} readOnly={Boolean(preview)} value={draft.title} onChange={event => setDraft(current => ({ ...current, title: event.target.value }))} /></label>
          <label>Base branch<input required maxLength={1024} disabled={busy} readOnly={Boolean(preview)} value={draft.base} onChange={event => setDraft(current => ({ ...current, base: event.target.value }))} /></label>
          <label>Description<textarea rows={4} maxLength={20000} disabled={busy} readOnly={Boolean(preview)} value={draft.body} onChange={event => setDraft(current => ({ ...current, body: event.target.value }))} /></label>
          {preview && <section className="github-draft-preview" aria-label="Published comparison">
            <h3>Published comparison</h3>
            <dl><dt>Head</dt><dd>{preview.head} <code title={preview.headSha}>{preview.headSha.slice(0, 12)}</code></dd>
              <dt>Base</dt><dd>{preview.base} <code title={preview.baseSha}>{preview.baseSha.slice(0, 12)}</code></dd></dl>
            <p>{preview.commitsAhead} {preview.commitsAhead === 1 ? 'commit' : 'commits'} ahead · {preview.files.length === 300 ? 'First 300 changed files' : `${preview.files.length} changed ${preview.files.length === 1 ? 'file' : 'files'}`}</p>
            {preview.files.length > 0 && <ul>{preview.files.map(file => <li key={file.path}>
              <span>{file.path} <small>{file.status}</small></span><span className="github-draft-counts"><span className="addition">+{file.additions}</span><span className="deletion">−{file.deletions}</span></span>
            </li>)}</ul>}
          </section>}
        </> : busy && <p role="status">Checking the repository and its default branch…</p>}
        {error && <p className="callout warning" role="alert">{error}</p>}
      </div>
      <div className="modal-footer">
        {!receipt && error && <button type="button" className="quiet" disabled={busy} onClick={reload}>Refresh checkout</button>}
        {preview && !receipt && <button type="button" className="quiet" disabled={busy} onClick={() => { setPreview(undefined); setError('') }}>Edit draft</button>}
        <button type="button" className="quiet" disabled={busy} onClick={close}>{receipt ? 'Done' : 'Cancel'}</button>
        {!receipt && context && <button className="primary" disabled={busy}><GitPullRequest size={15} /> {busy ? 'Working…' : preview ? 'Create draft pull request' : 'Preview published changes'}</button>}
      </div>
    </form>
  </Modal>
}
