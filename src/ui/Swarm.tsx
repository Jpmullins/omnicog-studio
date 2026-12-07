import { useEffect, useState } from 'react'
import { Activity, ArrowRight, Check, ChevronDown, CirclePause, Clock3, Download, FileText, GitBranch, Network, Pause, Play, Radio, RotateCcw, Search, ShieldCheck, SkipForward, Users } from 'lucide-react'
import type { Run, TaskDefinition } from '../shared/protocol.js'
import { verifiedDeliverable } from "@omnicog/core/shared/deliverable"
import { download } from './Editor.js'

const colors = ['violet', 'cyan', 'green', 'amber']
const labels: Record<string, string> = {
  queued: 'Queued', running: 'Working', complete: 'Complete', blocked: 'Blocked',
  interrupted: 'Interrupted', paused: 'Paused', canceled: 'Canceled',
  waiting: 'Standing by',
  retired: 'Retired',
}
const marker = (title: string) => title.split(/\s+/).slice(0, 2).map(word => word[0]).join('').toUpperCase()
const time = (date: string) => new Date(date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })

export function Status({ status }: { status: string }) {
  return <span className={'status status-' + status}><i />{labels[status] ?? status}</span>
}

function WorkerIcon({ color, title, verify }: { color: string; title: string; verify?: boolean }) {
  return <span className={'worker-icon ' + color}>{verify ? <ShieldCheck size={16} /> : marker(title)}</span>
}

export function MemberList({ run, onSelect }: { run: Run; onSelect: (id: string) => void }) {
  return <section className="panel roster">
    <div className="panel-title"><span><Users size={16} /> Members</span><span className="count">{run.definition.tasks.length + 1}</span></div>
    <button className="member coordinator" onClick={() => onSelect('coordinator')}>
      <WorkerIcon title="Coordinator" color="violet" />
      <span><strong>Coordinator</strong><small>Plans and dispatches tasks</small></span>
      <span className={'role-dot ' + (run.status === 'running' ? 'working' : '')} />
    </button>
    <div className="roster-group">WORKERS</div>
    {run.definition.tasks.map((task, index) => (
      <button className="member" key={task.id} onClick={() => onSelect(task.id)}>
        <WorkerIcon title={task.agent ?? task.title} color={colors[index % colors.length]} verify={task.role === 'verifier'} />
        <span><strong>{task.agent ?? task.title}</strong><small>{labels[run.tasks[task.id].status]}</small></span>
        {run.tasks[task.id].status === 'complete' ? <Check size={15} className="done" /> : <span className={'role-dot ' + (run.tasks[task.id].status === 'running' ? 'working' : '')} />}
      </button>
    ))}
  </section>
}

export function Board({ run, onSelect }: { run: Run; onSelect: (id: string) => void }) {
  const [query, setQuery] = useState('')
  const [author, setAuthor] = useState('all')
  const [fromEnd, setFromEnd] = useState(run.status === 'running')
  const ordered = fromEnd ? [...run.messages].reverse() : run.messages
  const messages = ordered.filter(message =>
    (author === 'all' || message.from === author || message.to === author)
    && (message.from + ' ' + message.to + ' ' + message.text).toLowerCase().includes(query.toLowerCase()))
  const name = (id: string) => {
    const task = run.definition.tasks.find(task => task.id === id)
    return task?.agent ?? task?.title ?? ({ coordinator: 'Coordinator', all: 'All members', you: 'You', monitor: 'Monitor' }[id] || id)
  }
  return <div className="swarm-columns">
    <section className="panel board">
      <div className="panel-title"><span><Activity size={17} /> Activity board</span><span className="count">{messages.length} {messages.length === 1 ? 'post' : 'posts'}</span></div>
      <div className="board-toolbar">
        <label className="searchbox"><Search size={16} /><input aria-label="Search board" placeholder="Search posts…" value={query} onChange={event => setQuery(event.target.value)} /></label>
        <label className="select-wrap"><select aria-label="Filter board by member" value={author} onChange={event => setAuthor(event.target.value)}>
          <option value="all">All members</option><option value="coordinator">Coordinator</option>
          {run.definition.tasks.map(task => <option key={task.id} value={task.id}>{task.title}</option>)}
        </select><ChevronDown size={14} /></label>
        <button className={'quiet follow ' + (fromEnd ? 'selected' : '')} onClick={() => setFromEnd(!fromEnd)} aria-pressed={fromEnd}><Radio size={15} /> Follow</button>
      </div>
      <div className="posts">
        {messages.map(message => {
          const index = run.definition.tasks.findIndex(task => task.id === message.from)
          return <article className="post" key={message.id}>
            <WorkerIcon title={name(message.from)} color={index === -1 ? 'violet' : colors[index % colors.length]} verify={run.definition.tasks[index]?.role === 'verifier'} />
            <div className="post-content">
              <div className="post-meta"><button className="text-button" onClick={() => onSelect(message.from)}>{name(message.from)}</button><ArrowRight size={12} /><span className="mention">{name(message.to)}</span><time dateTime={message.at}>{time(message.at)}</time></div>
              <p>{message.text}</p>
            </div>
          </article>
        })}
        {!messages.length && <p className="empty">No posts match this filter.</p>}
      </div>
    </section>
    <div className="swarm-aside">
      <MemberList run={run} onSelect={onSelect} />
      <section className="panel objective">
        <div className="panel-title"><span><GitBranch size={16} /> Objective</span></div>
        <p>{run.definition.objective}</p>
      </section>
    </div>
  </div>
}

export function Artifacts({ run, onSelect }: { run: Run; onSelect: (id: string) => void }) {
  const hasReport = (id: string) => run.tasks[id].output || run.tasks[id].previousAttempts?.some(attempt => Boolean(attempt.output))
  const artifacts = run.definition.tasks.filter(task => hasReport(task.id))
  const deliverable = verifiedDeliverable(run)
  function exportRows() {
    if (!run.dataset) return
    const rows = Object.entries(run.dataset.assignments).map(([taskId, index]) => {
      const { status, output } = run.tasks[taskId]
      return { row: index + 1, status, report: output }
    })
    download(run.definition.name + '.rows.json', JSON.stringify({ source: run.dataset.name, status: run.status, rows }, null, 2), 'application/json')
  }
  return <section className="panel">
    <div className="panel-title"><span><FileText size={17} /> Run artifacts</span>
      {run.dataset && <button className="quiet" onClick={exportRows}><Download size={15} /> Export row reports</button>}</div>
    {deliverable && <button className="artifact-row" onClick={() => onSelect(deliverable.taskId)}>
      <WorkerIcon color="green" title={deliverable.title} verify />
      <span><strong>{deliverable.title}</strong><small>Verified deliverable</small></span>
      <ArrowRight size={16} />
    </button>}
    {artifacts.filter(task => task.id !== deliverable?.taskId).map((task, index) => (
      <button className="artifact-row" key={task.id} onClick={() => onSelect(task.id)}>
        <WorkerIcon color={colors[index % colors.length]} title={task.title} verify={task.role === 'verifier'} />
        <span><strong>{task.title}</strong><small>{!run.tasks[task.id].output ? 'Previous attempt' :
          task.purpose ? 'Draft awaiting approval' : task.role === 'verifier' ? 'Verification report' : 'Worker report'}</small></span>
        <ArrowRight size={16} />
      </button>
    ))}
    {!artifacts.length && <p className="empty">Worker reports will appear here as tasks finish.</p>}
  </section>
}

export function Timeline({ run, onSelect }: { run: Run; onSelect: (id: string) => void }) {
  const entries = run.definition.tasks.map(task => ({ task, state: run.tasks[task.id] }))
  const start = Date.parse(run.createdAt)
  const end = Math.max(start + 1000, ...entries.map(({ state }) => Date.parse(state.endedAt ?? (state.startedAt ? new Date().toISOString() : run.createdAt))))
  const length = end - start
  return <section className="panel">
    <div className="panel-title"><span><Clock3 size={17} /> Execution timeline</span><span className="count">{Math.round(length / 1000)}s span</span></div>
    <div className="timeline">{entries.map(({ task, state }, index) => {
      const left = state.startedAt ? (Date.parse(state.startedAt) - start) / length * 100 : 0
      const width = state.startedAt ? (Date.parse(state.endedAt ?? new Date().toISOString()) - Date.parse(state.startedAt)) / length * 100 : 0
      return <button className="timeline-row" key={task.id} onClick={() => onSelect(task.id)}>
        <span>{task.title}</span><span className="timeline-track"><i className={colors[index % colors.length]} style={{ left: left + '%', width: Math.max(width, 2) + '%' }} /></span><Status status={state.status} />
      </button>
    })}</div>
  </section>
}

type Point = { x: number; y: number; task: TaskDefinition }
export function Graph({ run, onSelect }: { run: Run; onSelect: (id: string) => void }) {
  const [mode, setMode] = useState<'workflow' | 'messages'>('messages')
  const depth = new Map<string, number>()
  const tasks = new Map(run.definition.tasks.map(task => [task.id, task]))
  const getDepth = (task: TaskDefinition): number => {
    if (!depth.has(task.id)) depth.set(task.id, Math.max(-1, ...task.dependsOn.map(id => getDepth(tasks.get(id)!))) + 1)
    return depth.get(task.id)!
  }
  const layers = new Map<number, number>()
  const points: Point[] = run.definition.tasks.map(task => {
    const rank = getDepth(task)
    const offset = layers.get(rank) ?? 0
    layers.set(rank, offset + 1)
    return { x: 34 + rank * 222, y: 45 + offset * 105, task }
  })
  const positions = new Map(points.map(point => [point.task.id, point]))
  const visible = run.messages
  const pairs = new Map<string, { from: string; to: string; count: number }>()
  for (const message of visible) {
    const key = message.from + ':' + message.to
    pairs.set(key, { from: message.from, to: message.to, count: (pairs.get(key)?.count ?? 0) + 1 })
  }
  const members = [...new Set(['coordinator', ...run.definition.tasks.map(task => task.id), ...visible.flatMap(message => [message.from, message.to])])]
  const circle = new Map(members.map((id, index) => {
    const angle = index * 2 * Math.PI / members.length - Math.PI / 2
    return [id, { x: 385 + Math.cos(angle) * 240, y: 190 + Math.sin(angle) * 135 }]
  }))
  const pointWidth = Math.max(680, Math.max(...points.map(point => point.x)) + 210)
  const pointHeight = Math.max(300, Math.max(...points.map(point => point.y)) + 104)
  return <section className="panel graph">
    <div className="panel-title">
      <span><Network size={17} /> {mode === 'workflow' ? 'Dependencies' : 'Communication graph'}</span>
      {!run.mode && <div className="segmented"><button aria-pressed={mode === 'workflow'} onClick={() => setMode('workflow')}>Workflow</button><button aria-pressed={mode === 'messages'} onClick={() => setMode('messages')}>Messages</button></div>}
    </div>
    <div className="graph-canvas">
      {mode === 'workflow' ? <svg width={pointWidth} height={pointHeight} role="img" aria-label="Task dependency diagram">
        <defs><marker id="arrow" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto"><path d="M0 0L7 3.5L0 7Z" fill="#78978a" /></marker></defs>
        {points.flatMap(point => point.task.dependsOn.map(id => {
          const from = positions.get(id)!
          const cx = (from.x + 166 + point.x) / 2
          return <path key={id + point.task.id} d={['M', from.x + 166, from.y + 26, 'C', cx, from.y + 26, cx, point.y + 26, point.x - 5, point.y + 26].join(' ')} markerEnd="url(#arrow)" stroke="#78978a" fill="none" />
        }))}
        {points.map(({ x, y, task }) => <g key={task.id} transform={'translate(' + x + ',' + y + ')'}><rect width="166" height="53" rx="8" fill="#ffffff" stroke="#cdd8cd" /><text x="13" y="22" fill="#253a31" fontSize="12">{task.title.slice(0, 23)}</text><text x="13" y="40" fill="#5f6c64" fontSize="11">{labels[run.tasks[task.id].status]}</text></g>)}
      </svg> : <svg width="770" height="380" role="img" aria-label="Worker message diagram">
        <defs><marker id="message-arrow" markerWidth="7" markerHeight="7" refX="18" refY="3.5" orient="auto"><path d="M0 0L7 3.5L0 7Z" fill="#73978a" /></marker></defs>
        {[...pairs.values()].map(pair => {
          const from = circle.get(pair.from)
          const to = circle.get(pair.to)
          return from && to && pair.from !== pair.to && <g key={pair.from + pair.to}><line x1={from.x} y1={from.y} x2={to.x} y2={to.y} stroke="#73978a" strokeWidth={Math.min(pair.count + 1, 6)} markerEnd="url(#message-arrow)" /><text x={(from.x + to.x) / 2} y={(from.y + to.y) / 2 - 4} fill="#37624f" fontSize="12">{pair.count}</text></g>
        })}
        {[...circle].map(([id, point]) => <g key={id}><circle cx={point.x} cy={point.y} r="18" fill="#e4f1e8" stroke="#769a86" /><text x={point.x} y={point.y + 4} textAnchor="middle" fill="#285941" fontSize="10">{marker(tasks.get(id)?.agent ?? id)}</text><text x={point.x} y={point.y + 34} textAnchor="middle" fill="#475e51" fontSize="11">{tasks.get(id)?.agent ?? tasks.get(id)?.title ?? id}</text></g>)}
      </svg>}
    </div>
    <div className="graph-list">{mode === 'workflow' ? run.definition.tasks.map(task => <button className="quiet" key={task.id} onClick={() => onSelect(task.id)}>{task.title}<span>{task.dependsOn.length ? 'After ' + task.dependsOn.map(id => tasks.get(id)?.title).join(', ') : 'Starts immediately'}</span></button>) : [...pairs.values()].map(pair => <p key={pair.from + pair.to}>{pair.from} → {pair.to}<span>{pair.count} posts</span></p>)}</div>
  </section>
}

export function Blocked({ run }: { run: Run }) {
  const blocked = Object.values(run.tasks).find(task => task.status === 'blocked')
  return blocked && <div className="callout warning"><CirclePause size={17} />{blocked.error ?? 'This run is waiting for attention.'}</div>
}
