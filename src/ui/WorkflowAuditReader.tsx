import { useEffect, useRef, useState } from 'react'
import type { DesktopBridge } from '../shared/protocol.js'
import { auditReviewLimit } from "@omnicog/core/shared/audit-review"
import type { AuditSummary, AuditDetail } from "@omnicog/core/shared/audit-review"
import { Modal } from "@omnicog/worlds/ui/Modal"
export type AuditRequest = { key: string; name: string; text?: string }
const label = (value: string) => ({ approved: 'Approved', rejected: 'Rejected', inconclusive: 'Inconclusive', complete: 'Complete', 'not-started': 'Not started', 'awaiting-adjudication': 'Awaiting a human ruling', running: 'In progress', paused: 'Paused', canceled: 'Canceled', blocked: 'Needs attention', interrupted: 'Interrupted', 'budget-breached': 'Budget exceeded' })[value] ?? value
const visibility = (value: string) => ({ 'self-only': 'no shared drafts', 'anonymized-claims': 'anonymous claims', 'evidence-only': 'evidence references only', 'evidence-packets': 'checked evidence packets' })[value] ?? value
const humanReview = (value: string) => ({ none: 'not required', nonapproval: 'when approval is not reached', counterexample: 'when contradictory evidence is recorded' })[value] ?? value
const reasonLabel = (value: string) => ({ quorum: 'Required approvals received.', 'insufficient-quorum': 'Not enough required approvals.', 'no-claim': 'No draft was recorded.', counterexample: 'Recorded evidence contradicted the claim.', 'human-adjudication': 'Recorded human ruling.', 'degraded-quorum': 'The configured outage fallback applied.' })[value] ?? value
const problem = (cause: unknown) => (cause instanceof Error ? cause.message : 'This audit could not be opened.').replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
export function WorkflowAuditReader({ desktop, initial, consumed, close }: { desktop?: DesktopBridge; initial: AuditRequest; consumed: () => void; close: () => void }) {
  const [name, setName] = useState(initial.name), [summary, setSummary] = useState<AuditSummary>(), [detail, setDetail] = useState<AuditDetail>()
  const [selected, setSelected] = useState(''), [page, setPage] = useState(0), [query, setQuery] = useState(''), [search, setSearch] = useState('')
  const [expectedHash, setExpectedHash] = useState(''), [error, setError] = useState(''), [loading, setLoading] = useState(false), [loadingDetail, setLoadingDetail] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const generation = useRef(0), active = useRef<string | undefined>(undefined), detailRequest = useRef(0)
  const api = useRef(desktop?.auditReview);api.current = desktop?.auditReview
  function stop() { generation.current++;detailRequest.current++;const id = active.current;active.current = undefined;if (id) void api.current?.({ type: 'close', id }).catch(() => undefined) }
  useEffect(() => () => stop(), [])
  async function openDocument(fileName: string, read: () => Promise<string>) {
    stop();const current = generation.current, id = crypto.randomUUID();active.current = id
    setName(fileName);setSummary(undefined);setDetail(undefined);setSelected('');setExpectedHash('');setQuery('');setSearch('');setPage(0);setError('');setLoading(true)
    try {
      if (!api.current) throw new Error('Open the latest Omnicog desktop app to review audit files.')
      const text = await read();if (current !== generation.current) return
      const reply = await api.current({ type: 'open', id, text });if (current !== generation.current || reply.canceled) return
      if (!reply.summary) throw new Error('The audit reader returned no verified snapshot.')
      setSummary(reply.summary);setSelected(reply.summary.units[0]?.id ?? '')
    } catch (cause) { if (current === generation.current) setError(problem(cause)) }
    finally { if (current === generation.current) { setLoading(false);consumed() } }
  }
  useEffect(() => { if (initial.text) void openDocument(initial.name, async () => initial.text!) }, [initial.key])
  useEffect(() => {
    if (query === search) return
    const timer = setTimeout(() => { setSearch(query);setPage(0) }, 250)
    return () => clearTimeout(timer)
  }, [query, search])
  useEffect(() => {
    if (!summary || !selected || !active.current || !api.current) return
    const request = ++detailRequest.current;setLoadingDetail(true);setError('')
    void api.current({ type: 'detail', id: active.current, stepId: selected, page, query: search }).then(reply => {
      if (request !== detailRequest.current || reply.canceled) return
      if (reply.detail) setDetail(reply.detail)
    }, cause => { if (request === detailRequest.current) { setDetail(undefined);setError(problem(cause)) } }).finally(() => { if (request === detailRequest.current) setLoadingDetail(false) })
    return () => { detailRequest.current++ }
  }, [summary, selected, page, search])
  const pin = expectedHash.trim().toLowerCase(), pinValid = /^[a-f0-9]{64}$/.test(pin), pinMatches = pinValid && pin === summary?.hash
  function choose(stepId: string) { setSelected(stepId);setDetail(undefined);setQuery('');setSearch('');setPage(0) }
  return <Modal title="Review workflow audit" wide close={close}>
    <div className="audit-reader">
      <div className="audit-reader-open"><button type="button" className="quiet" disabled={!api.current} onClick={() => fileInput.current?.click()}>Open an audit file</button><input ref={fileInput} hidden type="file" aria-label="Open workflow audit file" accept=".json,application/json" disabled={!api.current} onChange={event => {
        const file = event.currentTarget.files?.[0];event.currentTarget.value = ''
        if (file) void openDocument(file.name, async () => { if (!file.size || file.size > auditReviewLimit) throw new Error('Choose an Omnicog workflow audit up to 64 MiB.');return file.text() })
      }} /><span>{name}</span></div>
      <p className="muted">Read-only, on this Mac. Opening an audit does not import its organization, contact a model, or run agents.</p>
      <p role="status">{loading ? 'Verifying this snapshot… You can close this window to cancel.' : summary ? `Record checks passed. ${summary.units.length} workflow steps available to review.` : ''}</p>
      {error && <p role="alert" className="callout warning">{error}</p>}
      {summary && <div data-audit-hash={summary.hash}>
        <section className="audit-reader-summary"><div><small>Record checks passed · revision {summary.revision}</small><h3>{summary.workflow}</h3><p>{summary.organization} · Workflow state: {label(summary.workflowState)}</p></div><details><summary>What was verified</summary><p>{summary.limits}</p><p>This snapshot may be older than work continuing in the original workspace.</p><code>{summary.hash}</code></details></section>
        <details className="audit-reader-pin"><summary>Compare a separately saved hash (optional)</summary><label>Expected content hash<input aria-label="Expected audit hash" value={expectedHash} maxLength={100} spellCheck={false} onChange={event => setExpectedHash(event.target.value)} /></label>
          {pin && <p role="status" className={pinMatches ? 'muted' : 'callout warning'}>{!pinValid ? 'A content hash has 64 hexadecimal characters.' : pinMatches ? 'Matches the supplied hash.' : 'Does not match the supplied hash. Check the file and hash before relying on it.'}</p>}
          {!pin && <small>The file is internally consistent. That alone does not identify its author or prove its claims are true.</small>}
        </details>
        <div className="audit-reader-grid"><nav aria-label="Audit workflow steps">{summary.units.map(unit => <button className="quiet" aria-pressed={selected === unit.id} key={unit.id} onClick={() => choose(unit.id)}><strong>{unit.name}</strong>{unit.path && <small>{unit.path.join(' / ')}</small>}<small>{unit.skipped ? 'Skipped' : unit.decision ? label(unit.decision) + (unit.error ? ' · needs attention' : '') : unit.error ? 'Needs attention' : label(unit.status)} · {unit.records} journal records</small></button>)}</nav>
          <section className="audit-reader-detail" aria-label="Audit step details" aria-busy={loadingDetail}>
            {loadingDetail && <p role="status">Loading verified history…</p>}
            {detail && detail.stepId === selected && <><header><h3>{detail.name}</h3><p>{detail.objective}</p><strong>{detail.decision ? label(detail.decision) : detail.error ? 'Needs attention' : label(detail.status)}</strong>{detail.reason && <p>{reasonLabel(detail.reason)}</p>}{detail.skipped && <p>{detail.skipped}</p>}{detail.error && <p className="callout warning">Recorded error: {detail.error}</p>}</header>
              <p className="audit-reader-usage">{detail.spent ? `${detail.spent.inferenceCalls} of ${detail.budget.inferenceCalls} allocated model calls · ${detail.spent.inputTokens.toLocaleString()} input / ${detail.spent.outputTokens.toLocaleString()} output tokens · ${detail.spent.toolCalls} tool calls` : 'No execution journal exists for this step. Its status comes from the workflow controller.'}</p>
              <details><summary>Source and evidence checks</summary><h4>Original pinned source</h4>{!!detail.checks.length && <p>The configured source checks were recomputed when verifying this file.</p>}<pre>{detail.sourceText}</pre>{detail.checks.map(check => <p key={check.id}><strong>{check.finding}</strong> · {check.summary}</p>)}{!detail.checks.length && <p>No deterministic input check was configured for this step.</p>}
                <details><summary>Exact input received by this step</summary><pre>{detail.deliveredText}</pre><small>Source digest: {detail.sourceHash}</small></details>
              </details>
              {!!detail.handoffs.length && <section aria-label="Authorized audit handoffs"><h4>Upstream work</h4>{detail.handoffs.map(handoff => <p key={handoff.stepId}><button className="plain-link" onClick={() => choose(handoff.stepId)}>{handoff.name}</button> · requires {handoff.gate === 'approved' ? 'approval' : 'completion'} · {handoff.sharing === 'reports' ? 'decision and reports shared' : handoff.sharing === 'decision' ? 'decision shared' : 'no material shared'}</p>)}</section>}
              <details><summary>Rules at launch</summary><p>{detail.rules.approvals} approvals from {detail.rules.families} declared review groups.{detail.rules.evidenceRequired ? ' Supporting evidence required.' : ''} Human review: {humanReview(detail.rules.humanReview)}.</p>{detail.rules.councils.map((council, index) => <p key={index}>{council.name} · {council.approvals} approvals from {council.families} families.</p>)}<ol>{detail.rules.phases.map((phase, index) => <li key={index}>{phase.name} · {phase.participants} participants · {visibility(phase.visibility)} · {phase.deliberation === 'independent' ? 'no peer deliberation' : phase.deliberation + ' earlier-round discussion'}</li>)}</ol><p>Recorded cost: ${((detail.spent?.costMicros ?? 0) / 1000000).toFixed(6)} at configured prices. This does not verify a provider bill.</p><p>Groups describe declared trust boundaries; they do not prove independence or prevent collusion.</p>{detail.stepBinding === 'Legacy controller mapping' && <p>This older export links the step through saved controller metadata rather than a journal-bound step ID.</p>}<small>{detail.stepBinding} · Journal head: {detail.head ?? 'none'}</small></details>
              <section aria-label="Audit reports and rulings"><h4>Reports and rulings</h4><label>Find a report, person or ruling<input aria-label="Search audit history" value={query} maxLength={200} onChange={event => setQuery(event.target.value)} /></label><p>{detail.matched} matching entries of {detail.total}</p>
                {detail.entries.map(entry => <article className={'audit-entry audit-entry-' + entry.kind} key={entry.sequence + '-' + entry.kind + '-' + (entry.person ?? '')}><header><strong>{entry.person ? entry.person + ' · ' : ''}{entry.label}</strong><small>{entry.phase}</small></header><pre>{entry.text}</pre>{entry.model && <small>Configured model: {entry.model}</small>}{!!entry.evidence?.length && <small>Cites: {entry.evidence.join(', ')}</small>}</article>)}
                {!detail.entries.length && <p>{detail.total ? 'No entries match this search.' : 'No reports or rulings were recorded.'}</p>}
                <div className="audit-reader-pages"><button className="quiet" disabled={loadingDetail || !detail.page} onClick={() => setPage(detail.page - 1)}>Previous page</button><span>Page {detail.page + 1} of {detail.pages}</span><button className="quiet" disabled={loadingDetail || detail.page + 1 >= detail.pages} onClick={() => setPage(detail.page + 1)}>Next page</button></div>
              </section>
            </>}
          </section>
        </div>
      </div>}
    </div>
  </Modal>
}
