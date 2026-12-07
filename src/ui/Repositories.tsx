import { useEffect, useState } from 'react'
import { ArrowDown, ArrowUp, Check, CircleDot, Copy, Download, ExternalLink, FolderOpen, GitBranch, Github, GitPullRequest, Search } from 'lucide-react'
import type { DesktopBridge, SwarmSource } from '../shared/protocol.js'
import type { GitCommand, GitCommitIdentity, GitHubIssue, GitHubWork, GitResult, GitSearchResult, PullRequestReview as Review } from '../shared/git.js'
import { Modal } from './Editor.js'
import { PullRequestReview } from './PullRequestReview.js'
import { GitHubDraft } from './GitHubDraft.js'
import { GitHubIssueReview } from './GitHubIssueReview.js'

export function Repositories({ desktop, reviewInSwarm, useIssueInSwarm, useRepository, selecting = false, target = 'swarm' }: {
  target?: 'swarm' | 'assistant'; useRepository?: (repository: import("@omnicog/core/shared/coding").SelectedRepository) => void; selecting?: boolean;
  desktop?: DesktopBridge; reviewInSwarm: (source: SwarmSource) => void; useIssueInSwarm: (source: SwarmSource) => string | void
}) {
  const [data, setData] = useState<GitResult>({})
  const [results, setResults] = useState<GitSearchResult[] | null>(null)
  const [work, setWork] = useState<GitHubWork[] | null>(null)
  const [workQuery, setWorkQuery] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [mode, setMode] = useState<'branch' | 'commit' | 'clone' | 'githubLogin' | 'githubDraft' | 'githubReview' | 'githubIssue' | null>(null)
  const [creating, setCreating] = useState(false)
  const [searchScope, setSearchScope] = useState<'mine' | 'all'>('mine')
  const [entry, setEntry] = useState('')
  const [query, setQuery] = useState('')
  const [staging, setStaging] = useState<string[]>([])
  const [diff, setDiff] = useState<string | null>(null)
  const [pullRequest, setPullRequest] = useState<Review>()
  const [issue, setIssue] = useState<GitHubIssue>()
  const [commitIdentity, setCommitIdentity] = useState<GitCommitIdentity>()
  const [loadingIdentity, setLoadingIdentity] = useState(false)
  const [editingIdentity, setEditingIdentity] = useState(false)
  const github = data.github
  const waitingForGitHub = Boolean(github?.pending || github?.userCode)
  function accept(response: GitResult) {
    setData(response)
    if (response.repositories) setResults(response.repositories)
    if (response.work) setWork(response.work)
    if (response.message) setNotice(response.message)
    if (typeof response.diff === 'string') setDiff(response.diff)
    if (response.pullRequest) setPullRequest(response.pullRequest)
    if (response.issue) setIssue(response.issue)
  }

  useEffect(() => {
    if (!desktop) return
    let disposed = false
    const poll = () => {
      void desktop.git({ type: 'refresh' }).then(result => {
        if (!disposed) setData(result)
      }, cause => { if (!disposed) setError((cause as Error).message) })
    }
    poll()
    const timer = waitingForGitHub ? setInterval(poll, 1000) : undefined
    return () => { disposed = true; if (timer) clearInterval(timer) }
  }, [desktop, waitingForGitHub])

  useEffect(() => {
    if (!desktop || mode !== 'commit') return
    let disposed = false
    void desktop.git({ type: 'commitIdentity' }).then(result => {
      if (disposed) return
      setCommitIdentity(result.commitIdentity)
      setEditingIdentity(!result.commitIdentity)
    }, cause => {
      if (disposed) return
      setError((cause as Error).message)
      setEditingIdentity(true)
    }).finally(() => { if (!disposed) setLoadingIdentity(false) })
    return () => { disposed = true }
  }, [desktop, mode])

  async function action(command: GitCommand) {
    if (!desktop) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await desktop.git(command)
      accept(result)
      if (result.selectedRepository) useRepository?.(result.selectedRepository)
      if (command.type === 'clone' && selecting && result.cloned) {
        const selected = await desktop.git({ type: 'useForSwarm' })
        if (selected.selectedRepository) useRepository?.(selected.selectedRepository)
      }
      if (command.type === 'stage' || command.type === 'choose' || command.type === 'clone') setStaging([])
      if (command.type === 'githubLogout') { setResults(null); setWork(null) }
      if (command.type === 'choose' || command.type === 'clone') setWork(null)
      setMode(null)
    } catch (cause) { setError((cause as Error).message) }
    finally { setBusy(false) }
  }

  const status = data.status
  const titles = { branch: 'Create a branch', commit: 'Commit staged changes', clone: 'Clone a GitHub repository', githubLogin: 'Connect GitHub',
    githubReview: 'Open a GitHub pull request', githubIssue: 'Open a GitHub issue' }
  function open(next: NonNullable<typeof mode>) {
    setEntry('')
    setError('')
    if (next === 'commit') {
      setCommitIdentity(undefined)
      setLoadingIdentity(true)
      setEditingIdentity(false)
    }
    setMode(next)
  }
  return <div className="page-stack">
    <header className="page-hero"><div><h1>{selecting ? target === 'assistant' ? 'Choose a repository for this conversation' : 'Choose a repository for your swarm' : 'Repositories'}</h1><p>Find one on GitHub, create a new one, or open a local checkout. Pull, commit, and push from the same place.</p></div>
      <div className="repo-actions">
        <button className="quiet" disabled={!desktop || busy} onClick={() => open('githubIssue')}><CircleDot size={16} /> Open issue</button>
        <button className="quiet" disabled={!desktop || busy} onClick={() => open('githubReview')}><GitPullRequest size={16} /> Open pull request</button>
        <button className="quiet" disabled={!github?.login || busy} onClick={() => { setError(''); setCreating(true) }}>New GitHub repository</button>
        <button className="primary" onClick={() => void action({ type: 'choose' })} disabled={!desktop || busy}><FolderOpen size={17} /> Open repository</button>
      </div>
    </header>
    {!desktop && <p className="callout">Open the desktop app to work with local repositories.</p>}
    {error && !mode && <p className="callout warning" role="alert">{error}</p>}
    {notice && <p className="callout" role="status">{notice}</p>}
    <section className="panel">
      <div className="panel-title"><span><GitBranch size={16} /> {status?.branch ?? 'Local Git'}</span>
        <button className="quiet" disabled={busy || !desktop} onClick={() => open('clone')}><Download size={15} /> Clone</button>
      </div>
      {status ? <div className="repo-area">
        <p className="muted">{status.directory}</p>
        {useRepository && <button className="primary" disabled={busy} onClick={() => void action({ type: 'useForSwarm' })}>{target === 'assistant' ? 'Use in this conversation' : 'Use this repository for swarm'}</button>}
        <div className="repo-actions">
          <button className="quiet" disabled={busy} onClick={() => void action({ type: 'refresh' })}>Refresh</button>
          <button className="quiet" disabled={busy} onClick={() => open('branch')}>New branch</button>
          <button className="quiet" disabled={busy} onClick={() => void action({ type: 'diff' })}>View diff</button>
          <button className="quiet" disabled={busy || !status.origin} onClick={() => void action({ type: 'fetch' })}>Fetch</button>
          <button className="quiet" disabled={busy || !status.origin} onClick={() => void action({ type: 'pull' })}><ArrowDown size={15} /> Pull</button>
          <button className="quiet" disabled={busy || !status.origin} onClick={() => void action({ type: 'push' })}><ArrowUp size={15} /> Push</button>
        </div>
        <div className="repo-changes">{status.changes.map(change => <label key={change.path}><input type="checkbox" checked={staging.includes(change.path)} onChange={event => setStaging(current =>
          event.target.checked ? [...current, change.path] : current.filter(path => path !== change.path))} /><code>{change.status}</code>{change.path}</label>)}</div>
        {!status.changes.length && <p className="muted"><Check size={15} /> Working tree is clean.</p>}
        <div className="repo-actions">
          <button className="quiet" disabled={busy || !staging.length} onClick={() => void action({ type: 'stage', paths: staging })}>Stage selected</button>
          <button className="quiet" disabled={busy || !status.changes.some(change => ![' ', '?'].includes(change.status[0]))} onClick={() => open('commit')}>Commit staged</button>
        </div>
      </div> : <p className="empty">Select a folder containing a Git repository.</p>}
    </section>
    {github?.login && status?.origin && <section className="panel">
      <div className="panel-title"><span><GitBranch size={17} /> Issues and pull requests</span><button className="quiet" disabled={busy} onClick={() => open('githubDraft')}>New draft</button></div>
      <div className="repo-area">
        <form className="repo-actions" onSubmit={event => { event.preventDefault(); void action({ type: 'githubWork', query: workQuery }) }}>
          <input aria-label="Filter issues and pull requests" value={workQuery} onChange={event => setWorkQuery(event.target.value)} placeholder="Filter recent items" />
          <button className="quiet" disabled={busy}><Search size={15} /> Load issues and PRs</button>
        </form>
        {work?.map(item => <button className="artifact-row" key={item.number} disabled={busy} onClick={() => void action(item.kind === 'pull request'
          ? { type: 'githubPullRequest', url: item.url } : { type: 'githubIssue', url: item.url })}><span><strong>#{item.number} {item.title}</strong><small>{item.kind} · {item.status}</small></span></button>)}
        {work?.length === 0 && <p className="muted">No recent items match the filter.</p>}
      </div>
    </section>}
    <section className="panel">
      <div className="panel-title"><span><Github size={17} /> GitHub{github?.login ? ' · ' + github.login : ''}</span>
        {github?.login ? <button className="quiet" disabled={busy} onClick={() => void action({ type: 'githubLogout' })}>Disconnect</button>
          : !waitingForGitHub && <div className="repo-actions">
            <button className="quiet" disabled={!desktop || busy} onClick={() => open('githubLogin')}>GitHub App</button>
            <button className="quiet" disabled={!desktop || busy} onClick={() => void action({ type: 'githubCliConnect' })}>Use GitHub CLI</button>
            <button className="primary" disabled={!desktop || busy} onClick={() => void action({ type: 'githubManagedConnect' })}><Github size={15} /> Sign in to GitHub</button>
          </div>}
      </div>
      {github?.pending === 'restore' && <p className="empty" role="status">Checking GitHub connection…</p>}
      {github?.pending === 'sign-in' && !github.userCode && <div className="repo-area">
        <p role="status">Preparing GitHub sign-in…</p>
        <button className="quiet" onClick={() => void action({ type: 'githubCancel' })}>Cancel sign-in</button>
      </div>}
      {github?.userCode && <div className="repo-area">
        <p>Enter <strong className="device-code">{github.userCode}</strong> on the GitHub sign-in page{github.pending === 'sign-in' ? ' to authorize GitHub CLI for Omnicog.' : '.'}</p>
        <div className="repo-actions">
          <button className="quiet" onClick={() => void action({ type: 'githubCopyCode' })}><Copy size={15} /> Copy code</button>
          {github.verificationUri && <button className="quiet" onClick={() => void action({ type: 'githubOpen', url: github.verificationUri! })}><ExternalLink size={15} /> Open GitHub sign-in</button>}
          <button className="quiet" onClick={() => void action({ type: 'githubCancel' })}>Cancel sign-in</button>
        </div>
      </div>}
      {github?.error && <p className="empty" role="alert">{github.error}</p>}
      {github?.login && <div className="repo-area">
        {github.persistent === false && <p className="muted">Connected for this session.</p>}
        <form className="repo-actions" onSubmit={event => { event.preventDefault(); void action({ type: 'githubSearch', query, scope: searchScope }) }}>
          <label><span className="sr-only">Repository search scope</span><select value={searchScope} onChange={event => setSearchScope(event.target.value as 'mine' | 'all')}><option value="mine">My repositories</option><option value="all">All GitHub</option></select></label>
          <input aria-label="Repository search" value={query} onChange={event => setQuery(event.target.value)} placeholder={searchScope === 'mine' ? 'Search repositories you own, or leave blank for recent accessible repos' : 'Search GitHub repositories'} required={searchScope === 'all'} />
          <button className="quiet" disabled={busy}><Search size={15} /> Search</button>
        </form>
        {results?.map(item => <div className="connected-row" key={item.name}><span><strong>{item.name}</strong><small>{item.description}</small></span>
          <button className="quiet" disabled={busy} onClick={() => void action({ type: 'clone', url: item.cloneUrl })}>{selecting ? 'Clone and use' : 'Clone'}</button></div>)}
        {results?.length === 0 && <p className="muted">No repositories match this search.</p>}
      </div>}
      {!github?.login && !waitingForGitHub && !github?.error && <p className="empty">Connect GitHub to search repositories and work with issues and pull requests.</p>}
    </section>
    {diff !== null && <Modal title="Working and staged diff" close={() => setDiff(null)} wide><div className="inspector"><pre>{diff || 'There are no tracked changes.'}</pre></div></Modal>}
    {creating && <Modal title="Create a GitHub repository" close={() => { if (!busy) setCreating(false) }}><form onSubmit={async event => {
      event.preventDefault(); const form = new FormData(event.currentTarget)
      setBusy(true); setError('')
      try { const result = await desktop!.git({ type: 'githubCreate', name: String(form.get('name')), description: String(form.get('description')), private: form.get('visibility') !== 'public' }); accept(result); setCreating(false) }
      catch (cause) { setError((cause as Error).message) }
      finally { setBusy(false) }
    }}><div className="provider-form"><p>Creates a repository under {github?.login}, with a README so agents have a starting commit.</p>
      <label>Repository name<input name="name" required maxLength={100} pattern="[a-zA-Z0-9][a-zA-Z0-9._-]*" disabled={busy} /></label>
      <label>Description<input name="description" maxLength={350} disabled={busy} /></label>
      <label>Visibility<select name="visibility" defaultValue="private" disabled={busy}><option value="private">Private</option><option value="public">Public</option></select></label>
      {error && <p role="alert" className="callout warning">{error}</p>}
    </div><footer className="modal-footer"><button className="primary" disabled={busy}>{busy ? 'Creating…' : 'Create repository'}</button></footer></form></Modal>}
    {pullRequest && <PullRequestReview review={pullRequest} close={() => setPullRequest(undefined)} reviewInSwarm={reviewInSwarm}
      open={async () => { await desktop?.git({ type: 'githubOpen', url: pullRequest.url }) }} />}
    {issue && desktop && <GitHubIssueReview issue={issue} close={() => setIssue(undefined)} useInSwarm={useIssueInSwarm}
      commentsPage={async page => {
        const result = await desktop.git({ type: 'githubIssueComments', url: issue.url, page })
        if (!result.issueComments) throw new Error('The desktop did not return issue comments.')
        return result.issueComments
      }} open={async () => { await desktop.git({ type: 'githubOpen', url: issue.url }) }} />}
    {mode === 'githubDraft' && desktop && <GitHubDraft git={desktop.git} close={() => setMode(null)} onReceipt={receipt => {
      const item: GitHubWork = { number: receipt.number, title: receipt.title, url: receipt.url, status: receipt.draft ? 'draft' : 'open', kind: 'pull request' }
      setWork(current => [item, ...(current ?? []).filter(entry => entry.number !== receipt.number)])
    }} />}
    {mode && mode !== 'githubDraft' && <Modal title={titles[mode]} close={() => setMode(null)}>
      <form onSubmit={event => {
        event.preventDefault()
        if (mode === 'branch') void action({ type: mode, name: entry })
        if (mode === 'commit' && !loadingIdentity) {
          const fields = new FormData(event.currentTarget)
          const identity = editingIdentity ? { name: String(fields.get('authorName') ?? ''), email: String(fields.get('authorEmail') ?? '') } : undefined
          void action({ type: mode, message: entry, identity })
        }
        if (mode === 'clone') void action({ type: mode, url: entry })
        if (mode === 'githubLogin') void action({ type: mode, clientId: entry })
        if (mode === 'githubReview') void action({ type: 'githubPullRequest', url: entry.trim() })
        if (mode === 'githubIssue') void action({ type: 'githubIssue', url: entry.trim() })
      }}>
        <div className="provider-form">
          <label>{mode === 'githubLogin' ? 'GitHub App client ID' : mode === 'commit' ? 'Commit message' : mode === 'clone' ? 'GitHub HTTPS URL' : mode === 'githubReview' ? 'GitHub pull request URL' : mode === 'githubIssue' ? 'GitHub issue URL' : 'Branch name'}
            <input required value={entry} onChange={event => setEntry(event.target.value)} /></label>
          {mode === 'commit' && (loadingIdentity ? <p className="muted" role="status">Checking Git identity…</p> : editingIdentity ? <>
            <label>Name on this commit<input name="authorName" required maxLength={200} defaultValue={commitIdentity?.author.name} autoComplete="name" /></label>
            <label>Email on this commit<input name="authorEmail" type="email" required maxLength={254} defaultValue={commitIdentity?.author.email} autoComplete="email" /></label>
            {commitIdentity && <button className="quiet" type="button" onClick={() => setEditingIdentity(false)}>Use suggested identity</button>}
          </> : commitIdentity && <div>
            <div><strong>{commitIdentity.author.name}</strong> &lt;{commitIdentity.author.email}&gt;</div>
            {(commitIdentity.committer.name !== commitIdentity.author.name || commitIdentity.committer.email !== commitIdentity.author.email) &&
              <div className="muted">Committer {commitIdentity.committer.name} &lt;{commitIdentity.committer.email}&gt;</div>}
            {commitIdentity.source === 'github' && <p className="muted">Suggested from your GitHub account.</p>}
            <button className="quiet" type="button" onClick={() => setEditingIdentity(true)}>Change identity for this commit</button>
          </div>)}
          {error && <p className="callout warning" role="alert">{error}</p>}
        </div>
        <div className="modal-footer"><button type="button" className="quiet" onClick={() => setMode(null)}>Cancel</button><button className="primary" disabled={busy || (mode === 'commit' && loadingIdentity)}>{busy ? 'Working…' : 'Continue'}</button></div>
      </form>
    </Modal>}
  </div>
}
