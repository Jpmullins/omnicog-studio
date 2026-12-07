import { useId, useMemo } from 'react'
import { Archive, BookOpen, ShieldCheck, Workflow } from 'lucide-react'
import type { Observation } from "@omnicog/core/shared/observation"
import type { InstitutionObservation } from "@omnicog/core/shared/institution-observation"
import type { ReplayPosition } from './ReplayTransport.js'

const number = new Intl.NumberFormat()
const currency = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 6 })
const visibility = { 'self-only': 'Isolated', 'anonymized-claims': 'Anonymized prior claims', 'evidence-only': 'Evidence only', 'evidence-packets': 'Checked evidence packets' }
const budgetUnits = { inputTokens: 'input tokens', outputTokens: 'output tokens', costMicros: 'millionths of a dollar',
  inferenceCalls: 'inference calls', toolCalls: 'tool calls' }
const decisionReason = {
  quorum: 'Approval quorum reached',
  'degraded-quorum': 'Degraded approval quorum reached',
  counterexample: 'Counterexample verified',
  'no-claim': 'No claim reached review',
  'insufficient-quorum': 'Approval quorum fell short',
  'human-adjudication': 'Human ruling recorded',
}
const citationDisposition = { claim: 'Draft claim', approve: 'Approval', reject: 'Rejection', abstain: 'Abstention' }

export function Institution({ history, displayed, position }: { history: Observation; displayed: Observation; position: ReplayPosition }) {
  const receiptPrefix = useId() + '-receipt-'
  const institution = displayed.institution
  const citations = institution?.citations
  const citedBy = useMemo(() => {
    const index = new Map<string, NonNullable<InstitutionObservation['citations']>>()
    for (const citation of citations ?? []) {
      for (const id of citation.evidence) {
        const entries = index.get(id) ?? []
        entries.push(citation)
        index.set(id, entries)
      }
    }
    return index
  }, [citations])
  if (!institution) return null
  const { decision, docket, forkedFrom, approvalRule, artifact, phases, evidence, dissent, memory, budget, steering } = institution
  const used = institution.spending.at(-1)?.total
  const tokens = (used?.inputTokens ?? 0) + (used?.outputTokens ?? 0)
  const limit = budget.inputTokens + budget.outputTokens
  const visibleReceipts = new Set(evidence.map(receipt => receipt.id))
  const roleNames = new Map(history.agents.map(agent => [agent.id, agent.name]))

  function receiptLinks(ids: string[]) {
    return ids.map((id, index) => <span key={id}>{index > 0 && ', '}{visibleReceipts.has(id)
      ? <a href={'#' + receiptPrefix + id} onClick={event => {
        const details = event.currentTarget.ownerDocument.getElementById(receiptPrefix + id)
        if (!(details instanceof HTMLDetailsElement)) return
        event.preventDefault()
        details.open = true
        details.querySelector('summary')?.focus({ preventScroll: true })
        details.scrollIntoView({ block: 'nearest' })
      }}>{id}</a> : id}</span>)
  }

  return <div className="institution-view">
    <div className="institution-transport">
    </div>
    <section className="panel" aria-labelledby="institution-decision">
      <div className="panel-title"><span id="institution-decision"><ShieldCheck size={16} /> Decision</span></div>
      <div className="institution-decision">
        <div>
          <h2>{decision ? decisionReason[decision.reason] : docket?.canceledAt !== undefined ? 'Adjudication canceled'
            : docket ? 'Awaiting human adjudication' : 'Awaiting a recorded decision'}</h2>
          {docket && !docket.resolution && <p>Proposed verdict <strong>{docket.verdict}</strong>. {docket.evidence.length > 0 && <>Receipts {receiptLinks(docket.evidence)}.</>}</p>}
          {docket?.resolution && <p><strong>{docket.resolution.operator}</strong> · {docket.resolution.rationale}</p>}
          {decision && <p>{decision.approvals} {decision.approvals === 1 ? 'approval' : 'approvals'} across {decision.families} {decision.families === 1 ? 'model family' : 'model families'}.</p>}
          {decision?.degradedQuorum && <p>Normal quorum requires {decision.degradedQuorum.expectedApprovals} approvals across {decision.degradedQuorum.expectedFamilies} families.
            Unavailable families <strong>{decision.degradedQuorum.unavailableFamilies.join(', ')}</strong>.</p>}
          {decision?.evidence.length ? <p>Decision evidence {receiptLinks(decision.evidence)}</p> : null}
        </div>
        {decision && <span className={'institution-verdict ' + decision.verdict}>{decision.verdict}</span>}
      </div>
      <dl className="institution-resources">
        <div><dt>Tokens used</dt><dd>{number.format(tokens)} <small>of {number.format(limit)}</small></dd></div>
        <div><dt>Inference calls</dt><dd>{number.format(used?.inferenceCalls ?? 0)} <small>of {number.format(budget.inferenceCalls)}</small></dd></div>
        <div><dt>Tool calls</dt><dd>{number.format(used?.toolCalls ?? 0)} <small>of {number.format(budget.toolCalls)}</small></dd></div>
        <div><dt>Metered cost</dt><dd>{currency.format((used?.costMicros ?? 0) / 1_000_000)}</dd></div>
      </dl>
    </section>
    <div className="institution-columns">
      <section className="panel" aria-labelledby="institution-charter">
        <div className="panel-title"><span id="institution-charter"><Workflow size={16} /> Charter</span></div>
        <div className="institution-content">
          <p>{approvalRule.minimumApprovals} {approvalRule.minimumApprovals === 1 ? 'approval' : 'approvals'} across at least {approvalRule.minimumFamilies} {approvalRule.minimumFamilies === 1 ? 'model family' : 'model families'}.
            {approvalRule.requireSupportingEvidence ? ' Approval requires a supporting receipt.' : ''}</p>
          {forkedFrom && <p>Forked from <strong>{forkedFrom.run}</strong> after event {forkedFrom.sequence}. {forkedFrom.rationale}</p>}
          <ol className="institution-phases">
            {phases.map(phase => <li key={phase.id}>
              <div className="institution-phase">
                <span><strong>{phase.id}</strong><small>{visibility[phase.visibility]} · {phase.participants} {phase.participants === 1 ? 'participant' : 'participants'}</small></span>
                <small>{phase.closedAt !== undefined ? 'Closed' : phase.openedAt !== undefined ? 'Open' : 'Pending'}</small>
              </div>
              {phase.draftSources && <details className="institution-receipt">
                <summary>Draft sharing</summary>
                <dl>{Object.entries(phase.draftSources).map(([participant, authors]) => <div key={participant}>
                  <dt>{roleNames.get(participant) ?? participant}</dt>
                  <dd>{authors.length ? authors.map(author => roleNames.get(author) ?? author).join(', ') : 'Independent review'}</dd>
                </div>)}</dl>
              </details>}
            </li>)}
          </ol>
          {steering?.map(entry => <details key={entry.sequence} className="institution-receipt">
            <summary><strong>Guidance for {entry.phase}</strong><small>{entry.operator}</small></summary>
            <p>{entry.guidance}</p>
          </details>)}
          {institution.viabilityPauses?.map(entry => <details key={entry.sequence} className="institution-receipt">
            <summary><strong>Viability pause</strong><small>{entry.phase}</small></summary>
            <ul>{entry.signals.map(signal => <li key={signal.kind}>{signal.kind === 'budget-burn'
              ? `${number.format(signal.spent)} of ${number.format(signal.budget)} ${budgetUnits[signal.unit]} used at a ${number.format(signal.basisPoints / 100)}% threshold.`
              : `${signal.count} ${signal.kind === 'phase-failures' ? 'failed assignments' : 'rejections'} at a threshold of ${signal.limit}.`}</li>)}</ul>
          </details>)}
          <details className="institution-digests"><summary>Artifact and journal pins</summary>
            <dl><dt>{artifact.ref}</dt><dd><code>{artifact.sha256}</code></dd>
              <dt>Charter SHA-256</dt><dd><code>{institution.specHash}</code></dd>
              {forkedFrom && <><dt>Parent journal SHA-256</dt><dd><code>{forkedFrom.head}</code></dd></>}
              <dt>Recording journal head</dt><dd><code>{institution.journalHead}</code></dd></dl>
          </details>
        </div>
      </section>
      <section className="panel" aria-labelledby="institution-evidence">
        <div className="panel-title"><span id="institution-evidence"><BookOpen size={16} /> Evidence and dissent</span></div>
        <div className="institution-content">
          {!evidence.length && !dissent.length && <p className="muted">No evidence or dissent at this point in the run.</p>}
          {evidence.map(receipt => <details key={receipt.id} id={receiptPrefix + receipt.id} className="institution-receipt">
            <summary><strong>{receipt.id}</strong><small>{receipt.finding}</small></summary>
            <p>{receipt.summary}</p>
            <small>{receipt.independentCheck ? 'Independent check' : receipt.kind}</small>
            <dl><dt>Source SHA-256</dt><dd><code>{receipt.sourceHash}</code></dd></dl>
            {citedBy.has(receipt.id) && <ul aria-label="Submissions citing this receipt" className="institution-citations">
              {citedBy.get(receipt.id)!.map(citation => <li key={citation.sequence}>
                <strong>{citation.participant}</strong><small>{citationDisposition[citation.disposition]} · {citation.phase} · event {citation.sequence}</small>
              </li>)}
            </ul>}
          </details>)}
          {dissent.map(item => <details key={item.sequence} className="institution-receipt">
            <summary><strong>{item.reviewer}</strong><small>{item.verdict === 'reject' ? 'Rejection' : 'Abstention'}</small></summary>
            <p>{item.text}</p>
            {item.evidence.length > 0 && <small>Evidence {receiptLinks(item.evidence)}</small>}
          </details>)}
        </div>
      </section>
    </div>
    {memory.length > 0 && <section className="panel" aria-labelledby="institution-memory">
      <div className="panel-title"><span id="institution-memory"><Archive size={16} /> Inherited evidence</span></div>
      <div className="institution-content">
        {memory.map(fact => <details key={fact.id} className="institution-receipt">
          <summary><strong>{fact.predicate === 'csv-integer-total' ? `${fact.column} total = ${fact.value}`
            : fact.predicate === 'junit-tests' ? `JUnit · ${fact.counts.executed} executed, ${fact.counts.failed} failed`
            : fact.predicate === 'npm-node-engine-range' ? `${fact.packageName}@${fact.packageVersion} · Node.js ${fact.nodeRange}`
            : fact.predicate === 'wpt-handoff-citation' ? `${fact.scope.browser} · ${fact.nonpassing} nonpassing`
            : `SARIF · ${fact.counts.errors} errors, ${fact.counts.warnings} warnings`}</strong><small>{fact.artifact.ref}</small></summary>
          <dl><dt>Source SHA-256</dt><dd><code>{fact.artifact.sha256}</code></dd>
            {fact.predicate === 'wpt-handoff-citation' && <><dt>Browser test</dt><dd><code>{fact.scope.path}</code></dd>
              <dt>Execution</dt><dd><code>{fact.scope.run}</code></dd>
              <dt>Source revision</dt><dd><code>{fact.scope.revision}</code></dd></>}
            {fact.predicate === 'junit-tests' && <><dt>Approved test policy</dt>
              <dd>{fact.policy.minimumExecuted} minimum executed · {fact.policy.maximumFailed} maximum failed · {fact.counts.skipped} skipped</dd></>}
            {fact.predicate === 'sarif-findings' && <><dt>Approved findings policy</dt>
              <dd>{fact.policy.maximumErrors} maximum errors · {fact.policy.maximumWarnings} maximum warnings · {fact.counts.runs} tool runs</dd></>}
            <dt>Verifying journal head</dt><dd><code>{fact.journalHead}</code></dd></dl>
        </details>)}
      </div>
    </section>}
  </div>
}
