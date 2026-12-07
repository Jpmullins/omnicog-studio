import { useEffect, useRef, useState } from 'react'
import { ArrowRight, MessageSquare, Search } from 'lucide-react'
import { assignmentProvider, assignmentWorkers, modelLane } from "@omnicog/core/shared/assignment-models"
import type { LaneModel } from "@omnicog/core/shared/assignment-models"
import { assignmentRevisionRequestLimit } from '../shared/protocol.js'
import type { AssignmentRevision, PlannedTaskEdit, Provider, Result, SwarmPlan, TaskDefinition } from '../shared/protocol.js'
import { swarmTopologies } from "@omnicog/core/shared/topology"
import type { WorkerStatus } from "@omnicog/core/shared/workers"
import { Modal } from "@omnicog/worlds/ui/Modal"

const revisionLabels = [['title', 'Assignment title'], ['agent', 'Agent name'], ['brief', 'Assignment brief']] as const

export function SwarmPlanReview({ plan, providers, workers, close, start, suggest, initialLaneModels = [], inline = false }: {
  plan: SwarmPlan
  providers: Provider[]
  workers: WorkerStatus[]
  close: () => void
  start: (edits: PlannedTaskEdit[], laneModels: LaneModel[]) => Promise<void>
  suggest: (taskId: string, request: string, current: AssignmentRevision) => Promise<Result>
  initialLaneModels?: LaneModel[]
  inline?: boolean
}) {
  const [editingPlan, setEditingPlan] = useState(false)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState('')
  const [edits, setEdits] = useState<Record<string, PlannedTaskEdit>>({})
  const [selectedLane, setSelectedLane] = useState('')
  const [laneRoutes, setLaneRoutes] = useState(() => new Map(initialLaneModels.map(({ lane, route }) => [lane, route])))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [showRevision, setShowRevision] = useState(false)
  const [revisionRequest, setRevisionRequest] = useState({ taskId: '', text: '' })
  const [revising, setRevising] = useState(false)
  const [suggestion, setSuggestion] = useState<AssignmentRevision>()
  const [revisionNote, setRevisionNote] = useState('')
  const revisionPreview = useRef<HTMLElement>(null)
  useEffect(() => {
    if (suggestion) {
      revisionPreview.current?.scrollIntoView({ block: 'center' })
      revisionPreview.current?.focus({ preventScroll: true })
    }
  }, [suggestion])
  const locked = busy || revising || Boolean(suggestion)
  const tasks = plan.definition.tasks
  const reviewers = tasks.filter(task => task.role === 'verifier').length
  const assembly = tasks.some(task => task.purpose === 'deliverable')
  const count = tasks.length - reviewers - Number(assembly)
  const label = (id: string, fallback: string) => edits[id]?.title?.trim() || fallback
  const laneOf = (task: TaskDefinition) => edits[task.id]?.lane === null ? undefined : edits[task.id]?.lane?.trim() ?? task.lane
  const matches = tasks.filter(task => [task.id, label(task.id, task.title), edits[task.id]?.agent ?? task.agent, laneOf(task)]
    .some(value => value?.toLowerCase().includes(query.trim().toLowerCase())))
  const task = matches.find(candidate => candidate.id === selected) ?? matches[0]
  const edit = task && edits[task.id]
  const request = revisionRequest.taskId === task?.id ? revisionRequest.text : ''
  const current = task && { title: edit?.title ?? task.title, brief: edit?.brief ?? task.brief,
    agent: edit?.agent === null ? null : edit?.agent ?? task.agent ?? null }
  const update = (patch: Omit<Partial<PlannedTaskEdit>, 'id'>) => {
    if (task) setEdits(current => ({ ...current, [task.id]: { ...current[task.id], id: task.id, ...patch } }))
  }
  const laneCounts = new Map<string, number>()
  for (const candidate of tasks) {
    const lane = modelLane({ ...candidate, lane: laneOf(candidate) })
    if (lane) laneCounts.set(lane, (laneCounts.get(lane) ?? 0) + 1)
  }
  const lane = laneCounts.has(selectedLane) ? selectedLane : laneCounts.keys().next().value
  const route = lane ? laneRoutes.get(lane) : undefined
  const laneModels = [...laneRoutes].filter(([name]) => laneCounts.has(name)).map(([name, selectedRoute]) => ({ lane: name, route: selectedRoute }))
  const unusedLanes = [...laneRoutes.keys()].filter(name => !laneCounts.has(name))
  const lanePool = assignmentWorkers(plan, { role: 'worker' })
  const unavailableLanes = laneModels.filter(({ route }) => route.kind === 'provider'
    ? Boolean(lanePool) || !providers.some(provider => provider.id === route.providerId && provider.available !== false)
    : !lanePool?.includes(route.workerId) || !workers.some(worker => worker.id === route.workerId && worker.online))
  const routeVisible = route?.kind === 'provider' ? !lanePool && providers.some(provider => provider.id === route.providerId)
    : route?.kind === 'worker' && lanePool?.includes(route.workerId) && workers.some(worker => worker.id === route.workerId)
  const pool = task && assignmentWorkers(plan, { role: task.role })
  const modelOptions = (ids?: string[]) => ids
    ? workers.filter(worker => ids.includes(worker.id)).map(worker => <option key={worker.id} value={worker.id}
      disabled={!worker.online}>{worker.name} · {worker.model}</option>)
    : providers.map(candidate => <option key={candidate.id} value={candidate.id} disabled={candidate.available === false}>
      {candidate.name} · {candidate.model}</option>)
  function modelLabel(candidate: Pick<TaskDefinition, 'role' | 'purpose' | 'lane' | 'workerId' | 'providerId'>, inherited: LaneModel[] = []) {
    const routing = { ...plan, laneModels: inherited }
    const ids = assignmentWorkers(routing, candidate)
    if (ids) {
      const executor = ids.length === 1 ? workers.find(worker => worker.id === ids[0]) : undefined
      return executor ? executor.name + ' · ' + executor.model : 'Any executor in the selected pool'
    }
    const provider = providers.find(connection => connection.id === assignmentProvider(routing, candidate))
    return provider ? provider.name + ' · ' + provider.model : 'Selected model connection'
  }
  const assignmentLabel = task && (plan.codingModel ?? modelLabel({ ...task, lane: laneOf(task) }, laneModels))
  const fixedModel = plan.codingModel || (task?.role === 'verifier' && plan.assignmentModels?.reviewer)

  async function approve() {
    setBusy(true)
    setError('')
    try { await start(Object.values(edits), laneModels) }
    catch (cause) { setError((cause as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')) }
    finally { setBusy(false) }
  }

  async function requestRevision() {
    if (!task || !current || !request.trim() || locked) return
    setRevising(true)
    setError('')
    setRevisionNote('')
    try {
      const result = await suggest(task.id, request, {
        title: current.title.trim() || task.title, brief: current.brief.trim() || task.brief, agent: current.agent?.trim() || null,
      })
      setSuggestion(result.assignmentRevision)
      setRevisionNote(result.message ?? '')
    } catch (cause) {
      setError((cause as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    } finally { setRevising(false) }
  }

  const content = <>
    <div className="provider-form swarm-plan-review">
      <div className="swarm-plan-summary">
        <strong>{plan.definition.name}</strong>
        {!inline && <span>{count} {count === 1 ? 'worker' : 'workers'} · {reviewers} {reviewers === 1 ? 'review' : 'reviews'}
          {assembly ? ' · 1 deliverable' : ''}{plan.topology ? ' · ' + swarmTopologies[plan.topology].name : ''}</span>}
        {!inline && <p className="swarm-plan-status">Assignments start after you approve.</p>}
        {plan.mcpTool && <p>Live MCP tool · {plan.mcpTool.title} · {plan.mcpTool.server}</p>}
        <p>{plan.briefing}</p>
        {inline && <><ul className="assistant-plan-steps">
          {tasks.slice(0, 5).map(task => <li key={task.id}>{label(task.id, task.title)}</li>)}
          {tasks.length > 5 && <li>{tasks.length - 5} more steps</li>}
        </ul><small>{plan.definition.sources?.length ? plan.definition.sources.length + ' attached sources · ' : ''}{plan.codingModel ? 'Coding worktree · ' : ''}Result in this conversation</small></>}
      </div>
      {(!inline || editingPlan) && <>
      {!plan.codingModel && lane && <details className="swarm-plan-lanes" open={initialLaneModels.length ? true : undefined}>
        <summary>Lane models{laneModels.length > 0 && <span>{laneModels.length} configured</span>}</summary>
        <div className="swarm-plan-fields">
          <label>Worker lane<select value={lane} disabled={locked} onChange={event => setSelectedLane(event.target.value)}>
            {[...laneCounts].map(([name, total]) => <option key={name} value={name}>{name} · {total} {total === 1 ? 'worker' : 'workers'}</option>)}
          </select></label>
          <label>Lane model<select value={route?.kind === 'provider' ? route.providerId : route?.workerId ?? ''} disabled={locked} onChange={event => {
            const id = event.target.value
            setLaneRoutes(current => {
              const next = new Map(current)
              if (id) next.set(lane, lanePool ? { kind: 'worker', workerId: id } : { kind: 'provider', providerId: id })
              else next.delete(lane)
              return next
            })
          }}>
            <option value="">Swarm default · {modelLabel({ role: 'worker' })}</option>
            {route && !routeVisible && <option value={route.kind === 'provider' ? route.providerId : route.workerId} disabled>Unavailable saved route</option>}
            {modelOptions(lanePool)}
          </select></label>
        </div>
      </details>}
      {unusedLanes.length > 0 && <div className="callout warning" role="status">
        <p>These model routes have no workers in the current plan: {unusedLanes.join(', ')}.</p>
        <button type="button" className="quiet" disabled={locked}
          onClick={() => setLaneRoutes(new Map(laneModels.map(model => [model.lane, model.route])))}>Remove unused routes</button>
      </div>}
      {unavailableLanes.length > 0 && <p className="callout warning" role="status">
        Choose an available model for {unavailableLanes.map(model => model.lane).join(', ')} in Lane models.
      </p>}
      <div className="swarm-plan-assignment">
        <label className="swarm-plan-search"><Search size={15} />
          <input aria-label="Find planned assignments" placeholder="Find assignments…" value={query}
            disabled={locked} onChange={event => { setQuery(event.target.value); setRevisionNote('') }} />
        </label>
        <label>Assignment<select disabled={locked || !matches.length} value={task?.id ?? ''} onChange={event => { setSelected(event.target.value); setRevisionNote('') }}>
          {!matches.length && <option value="">No matches</option>}
          {matches.map(candidate => <option key={candidate.id} value={candidate.id}>{label(candidate.id, candidate.title)}</option>)}
        </select></label>
      </div>
      {task && current && <>
        <div className="swarm-plan-fields">
          <label>Assignment title<input value={current.title} maxLength={120} disabled={locked}
            onChange={event => update({ title: event.target.value })} /></label>
          <label>Agent name<input value={current.agent ?? ''} maxLength={80} disabled={locked}
            onChange={event => update({ agent: event.target.value || null })} /></label>
          <label>Lane<input value={edit?.lane === null ? '' : edit?.lane ?? task.lane ?? ''} maxLength={80} disabled={locked || plan.fixedLanes}
            onChange={event => update({ lane: event.target.value || null })} /></label>
          <label>Assignment model{fixedModel ? <span className="swarm-plan-model">{assignmentLabel}</span> :
            <select aria-label="Assignment model" value={edit?.providerId ?? edit?.workerId ?? ''} disabled={locked} onChange={event => {
              const id = event.target.value || undefined
              update(pool ? { workerId: id } : { providerId: id })
            }}>
              <option value="">Default · {assignmentLabel}</option>
              {modelOptions(pool)}
            </select>}</label>
        </div>
        <label>Assignment brief<textarea aria-label="Assignment brief" rows={5} maxLength={8000} value={current.brief} disabled={locked}
          onChange={event => update({ brief: event.target.value })} /></label>
        <div className="assignment-revision">
          <button className="quiet" type="button" aria-expanded={showRevision} aria-controls="assignment-revision" disabled={locked}
            onClick={() => setShowRevision(value => !value)}><MessageSquare size={15} /> {inline ? 'Suggest a change' : 'Ask coordinator'}</button>
          <section id="assignment-revision" hidden={!showRevision} aria-label="Ask coordinator">
            {suggestion ? <section ref={revisionPreview} tabIndex={-1} className="assignment-revision-preview" aria-label="Proposed assignment changes">
              <div className="assignment-revision-actions">
                <button className="quiet" type="button" onClick={() => setSuggestion(undefined)}>Discard suggestion</button>
                <button className="primary" type="button" onClick={() => {
                  update(suggestion)
                  setSuggestion(undefined)
                  setShowRevision(false)
                  setRevisionRequest({ taskId: '', text: '' })
                }}>Apply suggestion</button>
              </div>
              {revisionLabels.map(([key, field]) => {
                const value = suggestion[key]
                if (value === undefined) return null
                return <div key={key}><strong>{field}</strong><dl>
                  <div><dt>Current</dt><dd>{current[key] || 'None'}</dd></div>
                  <div><dt>Suggested</dt><dd>{value ?? 'None'}</dd></div>
                </dl></div>
              })}
            </section> : <>
              <label>What should change in this assignment?
                <textarea value={request} onChange={event => setRevisionRequest({ taskId: task.id, text: event.target.value })}
                  rows={2} maxLength={assignmentRevisionRequestLimit} disabled={locked} />
              </label>
              <button className="quiet" type="button" disabled={locked || !request.trim()} onClick={() => void requestRevision()}>Suggest revision</button>
              {(revising || revisionNote) && <p role="status">{revising ? 'Coordinator is drafting a suggestion…' : revisionNote}</p>}
            </>}
          </section>
        </div>
        {task.dependsOn.length > 0 && <details className="swarm-plan-dependencies">
          <summary>{task.dependsOn.length} input {task.dependsOn.length === 1 ? 'assignment' : 'assignments'}</summary>
          <ul>{task.dependsOn.map(id => <li key={id}>{label(id, tasks.find(candidate => candidate.id === id)?.title ?? id)}</li>)}</ul>
        </details>}
      </>}
      </>}
      {error && <p className="callout warning" role="alert">{error}</p>}
    </div>
    <footer className="modal-footer">
      {inline && <button type="button" className="quiet" aria-expanded={editingPlan} disabled={locked} onClick={() => setEditingPlan(value => !value)}>{editingPlan ? 'Hide plan details' : 'Edit plan'}</button>}
      <button className="quiet" disabled={busy} onClick={close}>{inline ? 'Dismiss' : 'Back to objective'}</button>
      <button className="primary" disabled={locked || unusedLanes.length > 0 || unavailableLanes.length > 0} onClick={() => void approve()}>{busy ? 'Starting…' : inline ? 'Start work' : 'Start reviewed swarm'} <ArrowRight size={15} /></button>
    </footer>
  </>
  return inline ? <section className="assistant-inline-plan" aria-label="Proposed work"><h2>Proposed work</h2>{content}</section>
    : <Modal title="Review swarm plan" wide close={() => { if (!busy) close() }}>{content}</Modal>
}
