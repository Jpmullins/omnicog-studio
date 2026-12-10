import { useEffect, useRef, useState } from 'react'
import { ArrowRight, Code, Play, Scale } from 'lucide-react'
import type { DesktopBridge } from '../shared/protocol.js'
import type { WorldCommission, WorldHandoff, WorldWorkResult } from '../shared/world-work.js'
import { Modal } from "@merocosm/worlds/ui/Modal"
import { readHandoffs } from './world-handoffs.js'
import type { HandoffCursor } from './world-handoffs.js'

type Send = NonNullable<DesktopBridge['worldWork']>
const labels: Record<WorldCommission['status'], string> = {
  research: 'Writing the brief', building: 'Building and testing', reviewing: 'Release review',
  delivered: 'Delivered', declined: 'Release held', interrupted: 'Interrupted', failed: 'Needs attention',
  stopped: 'Stopped',
}
const kernelLabels = {
  authority: 'Authority', communication: 'Message', resources: 'Resources', work: 'Work', decision: 'Decision',
}
function problem(cause: unknown) {
  return (cause instanceof Error ? cause.message : String(cause)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

export function CommissionActivity({ send, worldId, preferred, started, watch, onCommission, onHandoffs, onPlace, onDecision, onFile }: {
  send: Send
  worldId: string
  preferred?: string
  started?: HandoffCursor
  watch?: DesktopBridge['watchState']
  onFile?: (file: NonNullable<WorldWorkResult['file']>) => void
  onCommission: (work: WorldCommission) => void
  onHandoffs: (routes: WorldHandoff[]) => void
  onPlace: (id: string) => void
  onDecision: (id: string) => void
}) {
  const [data, setData] = useState<WorldWorkResult>()
  const [file, setFile] = useState<WorldWorkResult['file']>()
  const [review, setReview] = useState<WorldWorkResult['review']>()
  const [error, setError] = useState('')
  const [showAll, setShowAll] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [kind, setKind] = useState<'all' | 'messages'>('all')
  const cursor = useRef(started)
  const callbacks = useRef({ onCommission, onHandoffs })
  callbacks.current = { onCommission, onHandoffs }
  useEffect(() => {
    let live = true, loading = false, dirty = false
    let id = preferred
    setData(undefined)
    setFile(undefined)
    setReview(undefined)
    setError('')
    async function read() {
      if (loading) { dirty = true; return }
      loading = true
      do {
        dirty = false
        try {
          if (!id) id = (await send({ type: 'list', worldId })).commissions?.[0]?.id
          if (id && live) {
            const next = await send({ type: 'read', id })
            if (live) {
              setData(next)
              if (next.commission) {
                callbacks.current.onCommission(next.commission)
                if (next.events) {
                  const handoffs = readHandoffs(cursor.current, next.commission.id, next.events)
                  cursor.current = handoffs.cursor
                  if (handoffs.routes.length) callbacks.current.onHandoffs(handoffs.routes)
                }
              }
            }
          }
        } catch (cause) {
          if (live) setError(problem(cause))
        }
      } while (dirty && live)
      loading = false
    }
    void read()
    const unsubscribe = watch?.(() => { void read() })
    const timer = setInterval(() => { if (id) void read() }, 2500)
    return () => { live = false; clearInterval(timer); unsubscribe?.() }
  }, [send, worldId, preferred, watch])

  const work = data?.commission
  if (!work || work.worldId !== worldId) return error ? <p role="alert">{error}</p> : null
  const commissionId = work.id
  async function open(command: Parameters<Send>[0]) {
    setError('')
    try {
      const result = await send(command)
      if (result.file) { if (onFile) onFile(result.file); else setFile(result.file) }
      if (result.review) setReview(result.review)
      if (result.commission) { setData(result); callbacks.current.onCommission(result.commission) }
    } catch (cause) {
      setError(problem(cause))
    }
  }
  async function play() {
    setPlaying(true)
    try { await open({ type: 'play', id: commissionId }) }
    finally { setPlaying(false) }
  }

  const events = (data?.events ?? []).filter(event => kind === 'all' || event.kernel === 'communication')
  const newest = events.slice().reverse()
  const game = work.deliveredCommit ? work.commits.find(commit => commit.id === work.deliveredCommit)
    : work.commits.findLast(commit => commit.files.includes('index.html'))
  const report = work.commits.findLast(commit => commit.files.includes('review.xml'))
  return <section className="world-commission" aria-label="Project work">
    <header><span role="status">{labels[work.status]}</span><strong>{work.title ?? 'Project work'}</strong></header>
    <nav className="world-commission-people" aria-label="Participating projects">
      <button className="quiet" onClick={() => onPlace(work.from.rootId)}>{work.from.name}</button><ArrowRight size={14} />
      <button className="quiet" onClick={() => onPlace(work.to.rootId)}>{work.to.name}</button>
    </nav>
    <div className="world-commission-toolbar">
      {work.status === 'delivered' && <button onClick={() => void play()} disabled={playing}><Play size={15} /> Play game</button>}
      {work.runId && <button className="quiet" onClick={() => void open({ type: 'review', id: work.id })}><Scale size={15} /> Release decision</button>}
      {work.briefCommit && <button className="quiet" onClick={() => void open({ type: 'file', id: work.id, repo: 'brief', path: 'brief.md' })}>Research brief</button>}
      {game && <button className="quiet" onClick={() => void open({ type: 'file', id: work.id, repo: 'game', path: 'index.html', commit: game.id })}><Code size={15} /> Game source</button>}
      {report && <button className="quiet" onClick={() => void open({ type: 'file', id: work.id, repo: 'game', path: 'review.xml', commit: report.id })}>Test report</button>}
      {work.status === 'interrupted' && <button className="quiet" onClick={() => void open({ type: 'continue', id: work.id })}>Continue work</button>}
      {['research', 'building', 'reviewing'].includes(work.status) && <button className="quiet" onClick={() => void open({ type: 'stop', id: work.id })}>Stop work</button>}
    </div>
    {work.error && <p className="error" role="alert">{work.error}</p>}
    {error && <p className="error" role="alert">{error}</p>}
    <div className="world-commission-tabs" role="group" aria-label="Project work filter">
      <button className="quiet" aria-pressed={kind === 'all'} onClick={() => setKind('all')}>Activity</button>
      <button className="quiet" aria-pressed={kind === 'messages'} onClick={() => setKind('messages')}>Messages</button>
    </div>
    <ol className="world-commission-log" aria-label="Project work events">
      {newest.slice(0, showAll ? newest.length : 5).map(event => <li key={event.sequence}>
        <small>{kernelLabels[event.kernel]} · {new Date(event.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</small>
        {event.body ? <details><summary>{event.text}</summary><p>{event.from} → {event.to}</p><p>{event.body}</p></details> : <p>{event.text}</p>}
      </li>)}
    </ol>
    {!newest.length && <p className="muted">Messages appear here as the projects exchange them.</p>}
    {newest.length > 5 && <button className="quiet" onClick={() => setShowAll(value => !value)}>{showAll ? 'Show recent events' : 'Show all activity'}</button>}
    {!!work.commits.length && <details className="world-commission-repo"><summary>Git history · {work.commits.length} commits</summary>
      {work.commits.slice().reverse().map(commit => <div key={commit.id}>
        <strong>{commit.title}</strong> <code>{commit.id.slice(0, 9)}</code>
        {commit.files.map(path => <button key={path} className="quiet" onClick={() => void open({
          type: 'file', id: work.id, repo: 'game', path: path as 'index.html' | 'README.md' | 'review.xml', commit: commit.id,
        })}>{path}</button>)}
      </div>)}
    </details>}
    {file && <Modal title={file.path} close={() => setFile(undefined)} wide>
      <p>Git commit <code>{file.commit}</code></p>
      <pre className="world-commit-source">{file.text}</pre>
    </Modal>}
    {review && <Modal title="Studio release decision" close={() => setReview(undefined)} wide>
      <div className="world-release-review">
        <p role="status"><strong>{review.verdict ?? review.status}</strong>{review.reason && ' · ' + review.reason.replaceAll('-', ' ')}</p>
        <p>Git build <code>{review.commit}</code> · Rules from world revision {review.revision}</p>
        {review.approvals !== undefined && <p>Required {review.approvals} approvals from {review.families} declared model families.
          {review.requiresEvidence && ' Supporting evidence was required.'}</p>}
        {review.evidence.map(receipt => <div key={receipt.id}>
          <strong>{receipt.checked ? 'Verified evidence' : 'Evidence'} · {receipt.finding}</strong>
          <p>{receipt.summary} <code>{receipt.id}</code></p>
        </div>)}
        {review.reports.map((report, index) => <details key={index}>
          <summary>{report.name} · {report.phase} · {report.result}</summary><p>{report.text}</p>
        </details>)}
        <button className="quiet" onClick={() => { setReview(undefined); onDecision(review.runId) }}>Open run controls and journal</button>
      </div>
    </Modal>}
  </section>
}
