import { useRef, useState } from 'react'
import type { Command, Result, Run } from '../shared/protocol.js'
import { verifiedDeliverable } from "@omnicog/core/shared/deliverable"
import { renderDeliverableMarkdown } from './deliverable-markdown.js'
import type { WorkSummary } from '../shared/assistant-work.js'
const stateNames: Record<string, string> = { creating: 'Waiting to configure', constructing: 'Configuring', dispatching: 'Checking admission', executing: 'Executing', paused: 'Paused', blocked: 'Needs attention', interrupted: 'Paused after restart', complete: 'Finished executing', canceled: 'Canceled' }
export function AssistantWorkCard({ work, control, focus }: { work: WorkSummary; control: (action: 'pause' | 'resume' | 'cancel') => Promise<void>; focus?: (id: string) => void }) {
  const [pending, setPending] = useState(false), [error, setError] = useState('')
  const buildState = work.checkpoint !== 'build' || work.construction?.state === 'complete' ? 'finished' : ['paused', 'interrupted'].includes(work.state) ? 'paused' : work.state === 'blocked' ? 'needs attention' : work.state === 'creating' ? 'waiting for a construction slot' : 'in progress'
  const terminal = ['complete', 'canceled'].includes(work.state), active = ['creating', 'constructing', 'dispatching', 'executing'].includes(work.state)
  async function act(action: 'pause' | 'resume' | 'cancel') { setPending(true);setError('');try { await control(action) } catch (cause) { setError((cause as Error).message) } finally { setPending(false) } }
  return <section className="assistant-work" aria-label="Saved request progress" data-work-state={work.state}>
    <strong>Your request · {stateNames[work.state]}</strong>
    <ol><li>Configure the institution · {buildState}{work.construction?.batches ? ` · ${work.construction.batches} saved ${work.construction.batches === 1 ? 'batch' : 'batches'}` : ''}</li>
      <li>Run the {work.launch.kind} · {work.checkpoint === 'execution' ? work.execution?.state ?? 'admitted' : work.checkpoint === 'launch' ? 'checking admission' : 'not started'}{work.execution?.verdict ? ' · ' + work.execution.verdict : ''}</li></ol>
    <p>The source stays pinned. Execution uses the saved rules and normal resource, communication and governance checks.</p>
    {work.error && <p role="alert">{work.error}</p>}{error && <p role="alert">{error}</p>}
    {!terminal && <div className="assistant-actions">{active ? <button type="button" className="quiet" disabled={pending} onClick={() => void act('pause')}>Pause request</button> : <button type="button" className="quiet" disabled={pending} onClick={() => void act('resume')}>{work.checkpoint === 'launch' ? 'Continue with current saved rules' : 'Continue request'}</button>}<button type="button" className="quiet" disabled={pending} onClick={() => void act('cancel')}>Cancel request</button></div>}
    <small>Pausing or canceling keeps saved changes and earlier results.</small>
    {focus && work.checkpoint !== 'build' && <button type="button" className="quiet" onClick={() => focus(work.launch.target)}>Show its place in the world</button>}
    {work.state === 'complete' && <small>Execution finished under its configured rules. Review activity for its decisions; completion alone does not mean approval.</small>}
  </section>
}

const runPhases = { running: 'In progress', paused: 'Paused', complete: 'Complete', canceled: 'Canceled' } as const
const stepPhases = {
  queued: 'Queued', running: 'In progress', waiting: 'Waiting for input', complete: 'Done',
  blocked: 'Needs attention', interrupted: 'Paused', retired: 'Removed',
} as const

export function AssistantRunCard({ run, command, onActivity, onResult }: {
  run: Run; command: (input: Command) => Promise<Result>; onActivity: () => void;
  onResult?: (result: { taskId: string; title: string; text: string }) => void
}) {
  const [guidance, setGuidance] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const savedGuidance = useRef<{ taskId: string; attempt: number; text: string } | undefined>(undefined)
  const tasks = run.definition.tasks.filter(task => run.tasks[task.id]?.status !== 'retired')
  const blocked = run.status === 'paused' && run.pauseReason === 'failed'
    ? tasks.find(task => run.tasks[task.id]?.status === 'blocked') : undefined
  const state = blocked ? run.tasks[blocked.id] : undefined
  const result = verifiedDeliverable(run)
  const summary = run.status === 'complete' && !result
    ? run.messages.findLast(message => message.from === 'coordinator' && message.to === 'you')?.text : undefined

  async function control(action: 'pause' | 'resume', addGuidance = false) {
    setBusy(true)
    setError('')
    try {
      const text = guidance.trim()
      if (addGuidance && blocked && state && text &&
        (savedGuidance.current?.taskId !== blocked.id || savedGuidance.current.attempt !== state.attempt || savedGuidance.current.text !== text)) {
        await command({ type: 'steer', runId: run.id, taskId: blocked.id, message: text })
        savedGuidance.current = { taskId: blocked.id, attempt: state.attempt, text }
      }
      await command({ type: 'control', runId: run.id, action })
      setGuidance('')
      savedGuidance.current = undefined
    } catch (cause) {
      const message = (cause as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
      setError(savedGuidance.current ? 'Guidance saved. ' + message : message)
    } finally { setBusy(false) }
  }

  return <section className="assistant-work assistant-run-card" aria-label="Work in this conversation">
    <header><h2>{run.definition.name}</h2><span role="status">{blocked ? 'Needs attention' : runPhases[run.status]}</span></header>
    {run.status !== 'complete' && <ul className="assistant-plan-steps">
      {tasks.slice(0, 5).map(task => <li key={task.id}><span>{task.title}</span><small>{stepPhases[run.tasks[task.id]?.status ?? 'queued']}</small></li>)}
      {tasks.length > 5 && <li><span>{tasks.length - 5} more steps</span></li>}
    </ul>}
    {blocked && <div className="assistant-run-blocker">
      <strong>{state?.error ?? 'Work needs attention.'}</strong>
      {state?.output && <p>{state.output}</p>}
      <label>Guidance for the next attempt
        <textarea value={guidance} rows={2} maxLength={8000} disabled={busy} onChange={event => setGuidance(event.target.value)} />
      </label>
      <button type="button" className="primary" disabled={busy || !guidance.trim()} onClick={() => void control('resume', true)}>Save guidance and retry</button>
    </div>}
    {run.status === 'paused' && run.pauseReason === 'waiting' && <p>Work is waiting for input. Open activity to see the latest requests.</p>}
    {result && <section className="assistant-run-result" aria-label="Verified result">
      {result.title !== run.definition.name && <strong>{result.title}</strong>}
      <div className="deliverable-markdown" dangerouslySetInnerHTML={{ __html: renderDeliverableMarkdown(result.text) }} />
      {onResult && <button type="button" className="quiet" onClick={() => onResult(result)}>Open result</button>}
    </section>}
    {summary && <p className="assistant-run-summary">{summary}</p>}
    {error && <p role="alert">{error}</p>}
    <div className="assistant-actions">
      {run.status === 'running' && <button type="button" className="quiet" disabled={busy} onClick={() => void control('pause')}>Pause work</button>}
      {run.status === 'paused' && <button type="button" className="quiet" disabled={busy} onClick={() => void control('resume')}>{blocked ? 'Retry' : 'Resume work'}</button>}
      <button type="button" className="quiet" onClick={onActivity}>View activity</button>
    </div>
  </section>
}
