import { useState } from 'react'
import { ArrowDownToLine, Diff, GitBranch, GitCommitHorizontal, Terminal } from 'lucide-react'
import type { Command, DesktopBridge, Result, Run } from '../shared/protocol.js'
import type { SwarmBranch } from '../shared/git.js'
import { codingRuntimeNames } from "@omnicog/core/shared/coding"
import { download } from './Editor.js'
import { Status } from './Swarm.js'
import { Modal } from "@omnicog/worlds/ui/Modal"

export function CodeChanges({ run, command, git, openRepositories }: {
  run: Run; command: (value: Command) => Promise<Result>; git?: DesktopBridge['git']; openRepositories: () => void;
}) {
  const [selected, setSelected] = useState<string>()
  const [preview, setPreview] = useState<{ taskId: string; patch: string }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [showBranch, setShowBranch] = useState(false)
  const [worktree, setWorktree] = useState<SwarmBranch>()
  const [branch, setBranch] = useState('')
  const [branchBusy, setBranchBusy] = useState(false)
  const [branchError, setBranchError] = useState('')
  const verifier = run.definition.tasks.find(task => task.role === 'verifier')
  const task = run.definition.tasks.find(task => task.id === selected) ?? verifier ?? run.definition.tasks[0]
  const state = run.tasks[task.id]
  const patch = state.coding?.patch
  const repo = run.repository!
  const canStage = git && task.role === 'verifier' && run.status === 'complete' && state.status === 'complete'
    && state.verified === true && patch?.attempt === state.attempt

  async function prepareBranch() {
    if (!git) return
    setShowBranch(true)
    setWorktree(undefined)
    setBranchError('')
    setBranchBusy(true)
    try {
      const result = await git({ type: 'inspectSwarmBranch', runId: run.id })
      if (!result.swarmBranch) throw new Error('The branch information is unavailable.')
      setWorktree(result.swarmBranch)
      setBranch(result.swarmBranch.branch)
    } catch (cause) { setBranchError((cause as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')) }
    finally { setBranchBusy(false) }
  }

  async function stageBranch() {
    if (!git || !worktree || branchBusy) return
    setBranchBusy(true)
    setBranchError('')
    try {
      await git(worktree.exists ? { type: 'openSwarmBranch', runId: run.id } : { type: 'stageSwarmBranch', branch, runId: run.id })
      openRepositories()
    } catch (cause) { setBranchError((cause as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')) }
    finally { setBranchBusy(false) }
  }

  async function readPatch(exportFile: boolean) {
    setError('')
    setBusy(true)
    try {
      const result = await command({ type: 'codingPatch', runId: run.id, taskId: task.id })
      if (!result.patch) throw new Error('This patch is unavailable.')
      const bytes = Uint8Array.from(atob(result.patch), character => character.charCodeAt(0))
      if (exportFile) download(run.definition.name + '-' + task.id + '.patch', bytes, 'text/x-diff')
      else setPreview({ taskId: task.id, patch: new TextDecoder().decode(bytes) })
    } catch (cause) { setError((cause as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')) }
    finally { setBusy(false) }
  }

  const shownPatch = preview?.taskId === task.id ? preview.patch.split('\n') : undefined
  return <div className="page-stack">
    <div className="panel coding-changes">
      <header><GitCommitHorizontal size={18} /><div><h2>{repo.directory.split(/[/\\]/).at(-1)}</h2><small>{repo.revision.slice(0, 12)} · {codingRuntimeNames[repo.runtime ?? 'codex']}{repo.model ? ' · ' + repo.model : ''}</small></div>
        <label className="coding-agent-select"><span>Coding agent</span><select aria-label="Coding agent" value={task.id} onChange={event => { setSelected(event.target.value); setPreview(undefined); setError('') }} disabled={busy}>
          {run.definition.tasks.map(item => <option key={item.id} value={item.id}>{item.role === 'verifier' ? 'Integration and verification' : item.agent ?? item.title}</option>)}
        </select></label><Status status={state.status} /></header>
      <div className="coding-report">
        <div><h3>{task.role === 'verifier' ? 'Integrated changes' : 'Worker changes'}</h3><p>{patch ? `${patch.files} ${patch.files === 1 ? 'file' : 'files'} changed · attempt ${patch.attempt}` : state.status === 'complete' ? 'This agent completed without a patch.' : 'A patch will appear after this agent finishes its changes.'}</p></div>
        {patch && <div className="hero-actions"><button className="quiet" disabled={busy} onClick={() => void readPatch(false)}><Diff size={15} /> Preview patch</button>
          <button className={canStage ? 'quiet' : 'primary'} disabled={busy} onClick={() => void readPatch(true)}><ArrowDownToLine size={15} /> Download patch</button>
          {canStage && <button className="primary" disabled={busy || branchBusy} onClick={() => void prepareBranch()}><GitBranch size={15} /> Stage on a branch</button>}</div>}
      </div>
      {state.error && <p className="callout warning coding-message" role="status">{state.error}</p>}
      {error && <p className="callout warning coding-message" role="alert">{error}</p>}
      {shownPatch && <div className="coding-diff"><pre>{shownPatch.slice(0, 650).map((line, index) => <span key={index} className={line.startsWith('+') ? 'addition' : line.startsWith('-') ? 'deletion' : undefined}>{line || ' '}</span>)}</pre>
        {shownPatch.length > 650 && <small>Download the patch for the remaining lines.</small>}</div>}
    </div>
    <section className="panel coding-changes">
      <header><Terminal size={18} /><div><h2>Runtime activity</h2><small>{task.agent ?? task.title}</small></div></header>
      {state.coding?.usage && <p className="coding-message">Metered {state.coding.usage.meteredCalls} of {state.coding.usage.calls} responses · {state.coding.usage.inputTokens.toLocaleString()} input tokens · {state.coding.usage.outputTokens.toLocaleString()} output tokens</p>}
      {state.coding?.events.length ? <ol className="coding-events">{state.coding.events.map((event, index) => <li key={event.at + '-' + index}>
        <time dateTime={event.at}>{new Date(event.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</time>
        {event.kind === 'command' ? <code>{event.text}</code> : <span>{event.text}</span>}
        {event.exitCode !== undefined && <small className={event.exitCode ? 'failed' : ''}>{event.executor === 'omnicog' && 'Omnicog · '}Exit {event.exitCode}</small>}
        {event.output && (event.output.stdout || event.output.stderr) && <details className="coding-command-output">
          <summary>Command output</summary>
          {event.output.truncated && <small>Showing up to the last 6,000 characters from each stream.</small>}
          {event.output.stdout && <><span>Standard output</span><pre>{event.output.stdout}</pre></>}
          {event.output.stderr && <><span>Standard error</span><pre>{event.output.stderr}</pre></>}
        </details>}
      </li>).reverse()}</ol> : <p className="empty">Checkout and command events appear as this agent works.</p>}
    </section>
    {showBranch && <Modal title={worktree?.exists ? 'Open swarm worktree' : 'Stage verified changes'} close={() => { if (!branchBusy) setShowBranch(false) }}>
      <form onSubmit={event => { event.preventDefault(); void stageBranch() }}>
        <div className="provider-form swarm-branch-form">
          {worktree ? <>
            {worktree.exists ? <p>Open the existing <strong>{worktree.branch}</strong> worktree in Repositories.</p>
              : <p>Stage {worktree.files} verified {worktree.files === 1 ? 'file change' : 'file changes'} in a separate worktree at commit <code>{worktree.revision.slice(0, 12)}</code>.</p>}
            <p className="muted">{worktree.directory}</p>
            {!worktree.exists && <label>Branch name<input required maxLength={120} value={branch} onChange={event => setBranch(event.target.value)} disabled={branchBusy} /></label>}
          </> : branchBusy && <p role="status">Checking the original repository…</p>}
          {branchError && <p className="callout warning" role="alert">{branchError}</p>}
        </div>
        <div className="modal-footer"><button type="button" className="quiet" disabled={branchBusy} onClick={() => setShowBranch(false)}>Cancel</button>
          {worktree && <button className="primary" disabled={branchBusy || !branch.trim()}>{worktree.exists ? 'Open in Repositories' : 'Stage and open repository'}</button>}</div>
      </form>
    </Modal>}
  </div>
}
