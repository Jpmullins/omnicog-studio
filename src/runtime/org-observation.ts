import { applyRecord, parseRecord, readJournalLines, replayJournal } from '../kernel/journal.js'
import type { JournalRecord, JournalSnapshot } from '../kernel/journal.js'
import { usageKeys } from '../kernel/spec.js'
import type { OrgRole, OrgSpec } from '../kernel/spec.js'
import type { Observation, ObservedAgent, ObservedMessage, ObservedState, StateEvent } from '../shared/observation.js'
import type { InstitutionObservation } from '../shared/institution-observation.js'

const coordinator = 'institution:coordinator'
const board = 'institution'
const evidenceBoard = 'evidence'

const observedPhases = (spec: OrgSpec): InstitutionObservation['phases'] => spec.phases.map(phase => ({
  id: phase.id, kind: phase.kind, visibility: phase.visibility, participants: phase.participants.length,
  ...(phase.draftSources && { draftSources: phase.draftSources }),
}))
const observeRole = (role: OrgRole, at: number): ObservedAgent => ({
  id: role.id, name: role.name, group: role.kind, state: 'queued', model: role.model,
  role: role.kind, kind: role.kind === 'author' ? 'worker' : 'verifier', joinedAt: at,
})

export function projectOrganizationJournal(text: string, expectedHead?: string): Observation {
  return projectOrganization(Array.from(readJournalLines(text), parseRecord), expectedHead)
}

export function projectOrganization(records: JournalRecord[], expectedHead?: string): Observation {
  const { head, state } = replayJournal(records, expectedHead)
  const opening = records[0]
  const startedAt = opening.at
  const initial = applyRecord(undefined, opening).state
  const agents = new Map(initial.spec.roles.map(role => [role.id, observeRole(role, startedAt)]))
  const states: StateEvent[] = [...agents.values()].map(agent => ({
    at: startedAt, agent: agent.id, state: agent.state, model: agent.model,
  }))
  const messages: ObservedMessage[] = []
  const reservations = new Map<string, string>()
  let frame: JournalSnapshot | undefined
  const governance: InstitutionObservation = {
    startedAt, journalHead: head.hash, specHash: initial.specHash, artifact: state.artifact, approvalRule: initial.spec.adjudication,
    forkedFrom: state.forkedFrom,
    budget: initial.spec.budget, spending: [], evidence: [], dissent: [], phases: observedPhases(initial.spec),
    memory: [...(state.memory ?? [])],
  }
  governance.phases[0].openedAt = startedAt

  function update(role: string, next: ObservedState, at: number) {
    const agent = agents.get(role)!
    if (agent.state === next) return
    agent.state = next
    states.push({ at, agent: role, state: next, model: agent.model })
  }
  function post(record: JournalRecord, from: string, text: string, channel = board) {
    messages.push({ id: 'org-' + record.sequence, at: record.at,
      from, author: agents.get(from)?.name ?? 'Institution', channel, text })
  }
  function rememberSubmission(record: JournalRecord, phase: string, role: string, outcome: JournalSnapshot['state']['outcomes'][number]['outcome'] | undefined) {
    if (!outcome || outcome.kind === 'failure') return
    const participant = agents.get(role)!.name
    if (outcome.evidence.length) {
      governance.citations ??= []
      governance.citations.push({ sequence: record.sequence, at: record.at, phase, participant,
        disposition: outcome.kind === 'claim' ? 'claim' : outcome.verdict, evidence: outcome.evidence })
    }
    if (outcome.kind !== 'assessment' || outcome.verdict === 'approve') return
    governance.dissent.push({ sequence: record.sequence, at: record.at, reviewer: participant,
      verdict: outcome.verdict, text: outcome.text, evidence: outcome.evidence })
  }
  function changeCharter(next: JournalSnapshot['state'], at: number) {
    const { specHash, approvalRule, phases, budget } = governance
    governance.charterHistory ??= []
    governance.charterHistory.push({ until: at, specHash, approvalRule, phases, budget })
    governance.specHash = next.specHash
    governance.approvalRule = next.spec.adjudication
    governance.budget = next.spec.budget
    governance.phases = [...phases.slice(0, next.phase), ...observedPhases(next.spec).slice(next.phase)]
    const active = new Set(next.spec.roles.map(role => role.id))
    for (const role of agents.keys()) if (!active.has(role)) update(role, 'retired', at)
    for (const role of next.spec.roles) {
      const existing = agents.get(role.id)
      if (!existing || existing.model !== role.model) {
        const agent = { ...observeRole(role, at), joinedAt: existing?.joinedAt ?? at }
        agents.set(role.id, agent)
        states.push({ at, agent: agent.id, state: agent.state, model: agent.model })
      } else if (existing.state === 'retired') update(role.id, 'queued', at)
    }
  }
  function openPhase(next: JournalSnapshot['state'], at: number) {
    governance.phases[next.phase].openedAt = at
    for (const id of next.spec.phases[next.phase].participants) update(id, 'queued', at)
  }
  for (const record of records) {
    const spending = frame?.state.spent
    const previousPhase = frame?.state.phase
    frame = applyRecord(frame, record)
    const spent = frame.state.spent
    if (!spending || usageKeys.some(unit => spending[unit] !== spent[unit])) {
      governance.spending.push({ at: record.at, total: spent })
    }
    const event = record.event
    switch (event.type) {
      case 'run.opened':
        post(record, coordinator, event.objective)
        break
      case 'budget.reserved':
        reservations.set(event.id, event.role)
        update(event.role, 'running', record.at)
        break
      case 'budget.settled': {
        const role = reservations.get(event.id)!
        reservations.delete(event.id)
        if (![...reservations.values()].includes(role)) update(role, 'queued', record.at)
        break
      }
      case 'input.checked':
      case 'evidence.recorded':
        governance.evidence.push({ id: event.receipt.id, kind: event.receipt.kind, at: record.at,
          finding: event.receipt.finding, summary: event.receipt.summary, sourceHash: event.receipt.sourceHash,
          independentCheck: event.type === 'input.checked' })
        post(record, (event.type === 'evidence.recorded' && event.role) || coordinator,
          event.receipt.id + ' · ' + event.receipt.finding + '\n' + event.receipt.summary, evidenceBoard)
        break
      case 'role.submitted':
      case 'role.failed':
        update(event.role, event.type === 'role.failed' ? 'blocked' : 'complete', record.at)
        if (event.type === 'role.submitted') rememberSubmission(record, frame.state.spec.phases[frame.state.phase].id, event.role, event.submission)
        post(record, event.role, event.type === 'role.failed' ? event.reason : event.submission.text)
        break
      case 'inference.completed': {
        const role = reservations.get(event.id)!
        reservations.delete(event.id)
        const phase = frame.state.phase
        const outcome = frame.state.outcomes.find(entry => entry.phase === phase && entry.role === role)?.outcome
        rememberSubmission(record, frame.state.spec.phases[phase].id, role, outcome)
        update(role, outcome?.kind === 'failure' ? 'blocked' : outcome ? 'complete' : 'interrupted', record.at)
        if (outcome) post(record, role, outcome.kind === 'failure' ? outcome.reason : outcome.text)
        break
      }
      case 'phase.closed':
        governance.phases[previousPhase!].closedAt = record.at
        if (event.reorganization) changeCharter(frame.state, record.at)
        post(record, coordinator, 'Closed phase ' + event.phase + '.'
          + (event.reorganization ? ' Applied reorganization ' + event.reorganization + '.' : ''))
        if (frame.state.status === 'running') {
          openPhase(frame.state, record.at)
        }
        if (frame.state.status === 'awaiting-adjudication' && frame.state.docket) {
          const { id, proposed } = frame.state.docket
          governance.docket = { id, openedAt: record.at, verdict: proposed.verdict === 'rejected' ? 'rejected' : 'inconclusive', evidence: proposed.evidence }
          post(record, coordinator, 'Opened a human adjudication docket.')
        }
        break
      case 'fork.configured':
        changeCharter(frame.state, record.at)
        openPhase(frame.state, record.at)
        post(record, coordinator, 'Applied the counterfactual charter at the captured boundary.')
        break
      case 'docket.resolved':
        if (governance.docket) governance.docket.resolution = {
          at: record.at, operator: event.operator, ruling: event.ruling, rationale: event.rationale,
        }
        post(record, coordinator, event.rationale)
        break
      case 'run.steered': {
        const { phase, operator, guidance } = event
        governance.steering ??= []
        governance.steering.push({ sequence: record.sequence, at: record.at, phase, operator, guidance })
        post(record, coordinator, 'Recorded operator guidance for phase ' + phase + '.')
        break
      }
      case 'viability.paused':
        governance.viabilityPauses ??= []
        governance.viabilityPauses.push({ sequence: record.sequence, at: record.at, phase: event.phase, signals: event.signals })
        post(record, coordinator, 'Paused at an institutional viability limit in ' + event.phase + '.')
        break
      case 'run.paused':
      case 'run.canceled':
        if (event.type === 'run.canceled' && governance.docket && !governance.docket.resolution) governance.docket.canceledAt = record.at
        post(record, coordinator, event.reason)
        break
      case 'run.resumed':
        post(record, coordinator, 'Resumed saved execution.')
        break
    }
  }
  const decision = state.decision
  if (decision) governance.decision = { ...decision, at: head.at }
  const decisionText = decision && [
    'Decision: ' + decision.verdict,
    'Basis: ' + decision.reason,
    'Approvals: ' + decision.approvals + ' across ' + decision.families + ' model families',
    'Evidence: ' + (decision.evidence.join(', ') || 'none cited'),
    'Artifact SHA-256: ' + state.artifact.sha256,
  ].join('\n')
  if (decisionText) {
    messages.push({ id: 'org-verdict', at: head.at, from: coordinator, author: 'Institution', channel: board, text: decisionText })
  }
  return {
    id: head.run, title: state.spec.name, source: 'recorded', live: false, updatedAt: head.at,
    agents: [...agents.values()], messages, states,
    institution: governance,
    channels: [{ id: board, name: 'Institution' }, { id: evidenceBoard, name: 'Evidence' }], currentChannel: board,
    deliverable: decision?.verdict === 'approved' && decisionText
      ? { taskId: coordinator, title: 'Institutional decision', text: decisionText, publishedAt: head.at } : undefined,
    stats: { queued: [...agents.values()].filter(agent => agent.state === 'queued').length, workers: agents.size,
      cost: state.spent.costMicros / 1_000_000, alerts: state.reason ? [state.reason] : [] },
  }
}
