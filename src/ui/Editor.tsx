import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ArrowRight, Braces, Download, FilePlus2, GitBranch, Network, Plus, RotateCcw, Save, Sparkles, Trash2, Upload, X } from 'lucide-react'
import { definitionSchema, workflowLimits } from '../shared/protocol.js'
import type { Command, Definition, Provider, Result, Run, TaskDefinition } from '../shared/protocol.js'
import type { RemoteExecution, WorkerStatus } from "@omnicog/core/shared/workers"
import { starterTemplates } from '../shared/templates.js'
import { datasetRecord } from "@omnicog/core/shared/dataset"
import { keepsDependentAttempts, verifiedDeliverable } from "@omnicog/core/shared/deliverable"
import { readSource } from './sources.js'

import { AgentSettings } from './AgentSettings.js'
import { ExecutionSettings } from './ExecutionSettings.js'
import { Modal } from "@omnicog/worlds/ui/Modal"

export { Modal } from "@omnicog/worlds/ui/Modal"

export function download(name: string, content: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }))
  const link = document.createElement('a')
  link.href = url
  link.download = name.replace(/[^a-zA-Z0-9._-]+/g, '-').toLowerCase()
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const inlineTaskLimit = 24

export function Editor({ initial, run, providers, workers, command, close, onStart }: {
  initial?: Definition; run?: Run; providers: Provider[]; workers: WorkerStatus[]; command: (value: Command) => Promise<Result>
  close: () => void; onStart: (id: string) => void
}) {
  const [value, setValue] = useState<Definition>(() => structuredClone(initial ?? { ...starterTemplates[0], name: 'Untitled swarm', objective: '' }))
  const [providerId, setProviderId] = useState(run?.providerId ?? providers[0]?.id ?? '')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [working, setWorking] = useState(false)
  const [selectedTask, setSelectedTask] = useState('')
  const [dependencyQuery, setDependencyQuery] = useState('')
  const [execution, setExecution] = useState<RemoteExecution>()
  const [poolOpen, setPoolOpen] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const attachments = useRef<HTMLInputElement>(null)
  const pool = run?.execution ?? execution
  const compact = value.tasks.length > inlineTaskLimit
  const activeTask = value.tasks.find(task => task.id === selectedTask) ?? value.tasks[0]
  const visibleTasks = compact ? [activeTask] : value.tasks
  const query = dependencyQuery.trim().toLowerCase()
  const updateTask = (id: string, patch: Partial<TaskDefinition>) => setValue(current => ({
    ...current, tasks: current.tasks.map(task => task.id === id ? { ...task, ...patch } : task),
  }))
  function add() {
    setError('')
    let index = value.tasks.length + 1
    while (value.tasks.some(task => task.id === 'task-' + index)) index += 1
    const id = 'task-' + index
    const reviewers = value.tasks.filter(task => task.role === 'verifier' && !run?.tasks[task.id]?.attempt && task.dependsOn.length < workflowLimits.dependencies)
    if (compact && reviewers.length === 0) {
      setError('Add room for another dependency on a queued verifier before adding a task.')
      return
    }
    const reviewIds = new Set((compact ? reviewers.slice(0, 1) : reviewers).map(task => task.id))
    setValue({ ...value, tasks: [...value.tasks.map(task => reviewIds.has(task.id)
      ? { ...task, dependsOn: [...task.dependsOn, id] } : task), {
      id, title: 'New task', role: 'worker', brief: '', dependsOn: [],
    }] })
    setSelectedTask(id)
  }
  function remove(id: string) {
    setValue({ ...value, tasks: value.tasks.filter(task => task.id !== id)
      .map(task => ({ ...task, dependsOn: task.dependsOn.filter(dependency => dependency !== id) })) })
  }
  async function confirm(intent: 'start' | 'template' | 'plan' | 'export' | 'revise') {
    setError('')
    setNotice('')
    setWorking(true)
    try {
      if (intent === 'plan') {
        if (!value.objective.trim() || !providerId) throw new Error('Enter an objective and select a provider.')
        const response = await command({ type: 'plan', objective: value.objective, providerId })
        if (response.definition) setValue({ ...response.definition, sources: value.sources })
        setNotice('Review the proposed workflow before running it.')
        return
      }
      const definition = definitionSchema.parse(value)
      if (intent === 'export') {
        download(definition.name + '.omnicog.json', JSON.stringify({ ...definition, sources: [] }, null, 2), 'application/json')
        return
      }
      if (intent === 'template') {
        await command({ type: 'saveTemplate', definition: { ...definition, sources: [] } })
        setNotice('Template saved.')
        return
      }
      const response = await command(intent === 'revise' && run
        ? { type: 'revise', runId: run.id, revision: run.revision, definition }
        : { type: 'start', definition, providerId, execution })
      if (response.runId) onStart(response.runId)
    } catch (cause) {
      setError(cause instanceof Error && 'issues' in cause
        ? (cause.issues as { message: string }[]).map(issue => issue.message).join(' ')
        : cause instanceof Error ? cause.message : 'The workflow could not be saved.')
    } finally {
      setWorking(false)
    }
  }
  return <><Modal title={run ? 'Edit queued tasks' : 'Create a swarm'} close={close} wide>
    <form className="editor" onSubmit={event => { event.preventDefault(); void confirm(run ? 'revise' : 'start') }}>
      <div className="editor-body">
        <div className="field-row">
          <label>Name<input value={value.name} onChange={event => setValue({ ...value, name: event.target.value })} required /></label>
          <label>Concurrency<input type="number" min={1} max={pool ? workflowLimits.concurrency : 8} value={pool?.concurrency ?? value.concurrency} disabled={Boolean(pool)} onChange={event => setValue({ ...value, concurrency: Number(event.target.value) })} required /></label>
          {!run && <label>Default model<select value={providerId} onChange={event => setProviderId(event.target.value)}><option value="">Select a connection</option>{providers.map(provider => <option key={provider.id} value={provider.id}>{provider.name} · {provider.model}</option>)}</select></label>}
        </div>
        <label>Objective<textarea rows={3} value={value.objective} readOnly={Boolean(run && Object.values(run.tasks).some(task => task.attempt))} placeholder="What should the swarm accomplish?" onChange={event => setValue({ ...value, objective: event.target.value })} required /></label>
        {!run && <div className="editor-tools">
          <button type="button" className="quiet" disabled={working || !providerId} onClick={() => void confirm('plan')}><Sparkles size={15} /> Propose tasks</button>
          <button type="button" className="quiet" disabled={working || (value.sources?.length ?? 0) >= 5} onClick={() => attachments.current?.click()}><FilePlus2 size={15} /> Attach sources</button>
          {workers.length > 0 && <button type="button" className="quiet" onClick={() => setPoolOpen(true)}><Network size={15} /> {execution ? `${execution.workers.length} paired workers` : 'Execution pool'}</button>}
          <button type="button" className="quiet" onClick={() => file.current?.click()}><Upload size={15} /> Import</button>
          <button type="button" className="quiet" onClick={() => void confirm('export')}><Download size={15} /> Export</button>
          <input hidden ref={file} type="file" accept=".json" onChange={async event => {
            const input = event.currentTarget
            const selected = input.files?.[0]
            if (selected) {
              try {
                if (selected.size > workflowLimits.bytes) throw new Error('The workflow file is too large.')
                setValue(definitionSchema.parse(JSON.parse(await selected.text())))
                setError('')
              } catch { setError('The file does not contain a valid Omnicog workflow.') }
            }
            input.value = ''
          }} />
          <input hidden ref={attachments} type="file" accept=".pdf,.md,.txt,.csv" multiple onChange={async event => {
            const input = event.currentTarget
            const selected = Array.from(input.files ?? [])
            input.value = ''
            if (selected.length === 0) return
            setWorking(true)
            setError('')
            try {
              const sources = [...(value.sources ?? []), ...await Promise.all(selected.map(readSource))]
              if (sources.length > 5 || sources.reduce((size, source) => size + source.text.length, 0) > 70_000) throw new Error('Attach up to five files totaling 70,000 characters.')
              setValue(current => ({ ...current, sources }))
            } catch (cause) { setError((cause as Error).message) }
            finally { setWorking(false) }
          }} />
        </div>}
        {Boolean(value.sources?.length) && <div className="source-list">
          {(value.sources ?? []).map((source, index) => <span key={source.name + ':' + index}>{source.name}{!run && <button type="button" className="icon-button" aria-label={'Remove ' + source.name} onClick={() => setValue(current => ({ ...current, sources: current.sources?.filter((_, position) => position !== index) }))}><X size={14} /></button>}</span>)}
          <small>Run providers receive the extracted text. Saved templates and workflow exports omit file contents.</small>
        </div>}
        <div className="editor-task-heading"><h3><GitBranch size={16} /> {value.tasks.length.toLocaleString()} tasks</h3><button type="button" className="quiet" onClick={add} disabled={value.tasks.length >= workflowLimits.tasks}><Plus size={15} /> Add task</button></div>
        {compact && <label>Task<select value={activeTask.id} onChange={event => { setSelectedTask(event.target.value); setDependencyQuery('') }}>
          {value.tasks.map(task => <option key={task.id} value={task.id}>{task.title} · {task.id}</option>)}
        </select></label>}
        {visibleTasks.map(task => {
          const locked = Boolean(run?.tasks[task.id]?.attempt)
          const dependencies = new Set(task.dependsOn)
          const candidates = value.tasks.filter(other => other.id !== task.id)
          const displayed = compact ? [...candidates.filter(other => dependencies.has(other.id)),
            ...candidates.filter(other => !dependencies.has(other.id) && query && `${other.title} ${other.id}`.toLowerCase().includes(query)).slice(0, 32)] : candidates
          return <fieldset key={task.id} className="editor-task" disabled={locked || working}>
            <legend>{task.id}{locked ? ' · started' : ''}</legend>
            <div className="field-row">
              <label>Title<input value={task.title} onChange={event => updateTask(task.id, { title: event.target.value })} /></label>
              <label>Role<select value={task.role} onChange={event => updateTask(task.id, { role: event.target.value as TaskDefinition['role'] })}><option value="worker">Worker</option><option value="verifier">Verifier</option></select></label>
              {pool && !task.providerId ? <label>Worker<select value={task.workerId ?? ''} onChange={event => updateTask(task.id, { workerId: event.target.value || undefined })}><option value="">Any worker in pool</option>{workers.filter(worker => pool.workers.includes(worker.id)).map(worker => <option key={worker.id} value={worker.id}>{worker.name} · {worker.model}</option>)}</select></label>
                : <label>Model<select value={task.providerId ?? ''} onChange={event => updateTask(task.id, { providerId: event.target.value || undefined })}><option value="">Use default</option>{providers.map(provider => <option key={provider.id} value={provider.id}>{provider.name}</option>)}</select></label>}
              <button type="button" className="icon-button" aria-label={'Remove ' + task.title} onClick={() => remove(task.id)}><Trash2 size={16} /></button>
            </div>
            <label>Brief<textarea rows={2} value={task.brief} onChange={event => updateTask(task.id, { brief: event.target.value })} /></label>
            {compact && <label>Find dependencies<input type="search" value={dependencyQuery} onChange={event => setDependencyQuery(event.target.value)} placeholder="Search by task title or ID" /></label>}
            <div className="dependencies"><span>Depends on</span>{displayed.map(other => <label key={other.id}><input type="checkbox" checked={dependencies.has(other.id)} disabled={!dependencies.has(other.id) && dependencies.size >= workflowLimits.dependencies} onChange={event => updateTask(task.id, {
              dependsOn: event.target.checked ? [...task.dependsOn, other.id] : task.dependsOn.filter(id => id !== other.id),
            })} />{other.title}</label>)}</div>
          </fieldset>
        })}
        {error && <p role="alert" className="callout warning">{error}</p>}
        {notice && <p role="status" className="callout">{notice}</p>}
      </div>
      <footer className="modal-footer">
        {!run && <button type="button" className="quiet" onClick={() => void confirm('template')} disabled={working}><Save size={16} /> Save template</button>}
        <button type="submit" className="primary" disabled={working || (!run && !providerId)}>{working ? 'Working…' : run ? 'Save changes' : 'Run swarm'}<ArrowRight size={16} /></button>
      </footer>
    </form>
  </Modal>{poolOpen && <ExecutionSettings workers={workers} execution={execution} save={pool => { setExecution(pool); setPoolOpen(false) }} close={() => setPoolOpen(false)} />}</>
}

export function Inspector({ run, id, close, command, providers = [], workers = [] }: { run: Run; id: string; close: () => void; command: (value: Command) => Promise<Result>; providers?: Provider[]; workers?: WorkerStatus[] }) {
  const task = run.definition.tasks.find(item => item.id === id)
  const state = task ? run.tasks[id] : undefined
  const record = run.dataset && datasetRecord(run.dataset, id)
  const messages = run.messages.filter(message => [message.from, message.to].includes(id))
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [settings, setSettings] = useState(false)
  const [sending, setSending] = useState(false)
  const canRetry = !run.sample && keepsDependentAttempts(run) && run.status === 'paused' && state?.attempt && ['complete', 'blocked', 'interrupted'].includes(state.status)
  const deliverable = task?.purpose === 'deliverable'
  const approved = deliverable && Boolean(verifiedDeliverable(run))
  async function send(event: FormEvent) {
    event.preventDefault()
    setSending(true)
    try {
      await command({ type: 'steer', runId: run.id, taskId: id, message })
      setMessage('')
      setError('')
    } catch (cause) { setError((cause as Error).message) }
    finally { setSending(false) }
  }
  async function retry() {
    setSending(true)
    try {
      const result = await command({ type: 'retryTask', runId: run.id, taskId: id })
      setNotice(result.message ? result.message + ' Resume the swarm when ready.' : '')
      setError('')
    } catch (cause) { setError((cause as Error).message) }
    finally { setSending(false) }
  }
  if (settings && task) return <AgentSettings run={run} task={task} providers={providers} workers={workers} command={command} close={() => setSettings(false)} />
  return <Modal title={task?.title ?? (id === 'you' ? 'Your messages' : 'Coordinator')} close={close} wide>
    <div className="inspector">
      {task && !run.sample && ['running', 'paused', 'complete'].includes(run.status) && state?.status !== 'retired' && <button className="primary" onClick={() => setSettings(true)}>Edit agent · instructions and model</button>}
      {task && <><h3>Brief</h3><p>{task.brief}</p></>}
      {record && <details><summary>Source row {record.row}</summary><pre>{JSON.stringify(record.fields, null, 2)}</pre></details>}
      {state?.error && <p className="callout warning">{state.error}</p>}
      {state?.output && <><div className="inspector-heading">
        <h3><Braces size={16} /> {deliverable ? approved ? 'Verified deliverable' : 'Draft awaiting approval' : 'Report'}</h3>
        {(!deliverable || approved) && <button className="quiet" onClick={() => download((task?.title ?? id) + '.md', state.output!, 'text/markdown')}><Download size={15} /> Export</button>}
      </div><pre>{state.output}</pre></>}
      {Boolean(state?.previousAttempts?.length) && <details>
        <summary>Previous attempts ({state?.previousAttempts?.length})</summary>
        {state?.previousAttempts?.map(attempt => <section key={attempt.attempt}>
          <h4>Attempt {attempt.attempt} · {attempt.status}{attempt.executor ? ` · ${attempt.executor.name}` : attempt.provider ? ` · ${attempt.provider.model}` : ''}</h4>
          {attempt.definition && <details><summary>Instructions and inputs used</summary><p>{attempt.definition.brief}</p><small>Configuration revision {attempt.definitionRevision} · {attempt.definition.dependsOn.length} input reports</small></details>}
          {attempt.error && <p className="callout warning">{attempt.error}</p>}
          {attempt.output && <pre>{attempt.output}</pre>}
        </section>)}
      </details>}
      {canRetry ? <button className="quiet" disabled={sending} onClick={() => void retry()}><RotateCcw size={15} /> Retry task and dependent work</button> : null}
      {notice && <p className="callout" role="status">{notice}</p>}
      {error && <p role="alert" className="callout warning">{error}</p>}
      <h3>Messages</h3>
      {messages.map(entry => <p className="inspector-message" key={entry.id}><strong>{entry.from} → {entry.to}</strong>{entry.text}</p>)}
      {!messages.length && <p className="muted">No messages yet.</p>}
      {task && !run.sample && ['running', 'paused', 'complete'].includes(run.status) && state && !['complete', 'running'].includes(state.status) &&
        <form onSubmit={send}><label>Guidance for next attempt<textarea rows={3} required value={message} onChange={event => setMessage(event.target.value)} /></label><button className="primary" disabled={sending}>Send guidance <ArrowRight size={16} /></button></form>}
    </div>
  </Modal>
}
