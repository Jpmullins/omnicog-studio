import { hashJson } from './canonical.js'
import type { CompilationReceipt, DecisionReason, EvidenceReceipt, ForkOrigin, MemoryFact, OrgEvent, ReorganizationPlan, RouteUnavailable, Submission } from './events.js'
import { nextReorganization, validateReorganizationPlan, verifyFutureSpecification } from './reorganization.js'
import { usageKeys, zeroUsage } from './spec.js'
import type { ArtifactPin, OrgSpec, Usage } from './spec.js'

type Outcome = Submission | { kind: 'failure'; reason: string; unavailable?: RouteUnavailable }
type RoleOutcome = { phase: number; role: string; outcome: Outcome }
type RecordedEvidence = { phase: number; role?: string; receipt: EvidenceReceipt; checked?: true }
type Reservation = { role: string; limit: Usage; settled: boolean; requestHash?: string }
type Steering = Omit<Extract<OrgEvent, { type: 'run.steered' }>, 'type'> & { phaseIndex: number; binding: string }
type ViabilityPause = Omit<Extract<OrgEvent, { type: 'viability.paused' }>, 'type'>
export type Decision = {
  verdict: 'approved' | 'rejected' | 'inconclusive'
  reason: DecisionReason
  approvals: number
  families: number
  evidence: string[]
  degradedQuorum?: { expectedApprovals: number; expectedFamilies: number; unavailableFamilies: string[] }
}

export type OrgState = {
  status: 'running' | 'paused' | 'awaiting-adjudication' | 'complete' | 'canceled' | 'budget-breached'
  spec: OrgSpec
  specHash: string
  configurationSpecHash: string
  artifact: ArtifactPin
  objective: string
  configurationHash?: string
  compilation?: CompilationReceipt
  reorganization?: ReorganizationPlan
  reorganizationHistory: readonly { rule: string; phase: string; from: string; specHash: string }[]
  memory?: readonly MemoryFact[]
  steering?: readonly Steering[]
  viabilityPauses?: readonly ViabilityPause[]
  forkedFrom?: ForkOrigin
  forkMode?: 'reconfigure-at-cutoff'
  phase: number
  outcomes: readonly RoleOutcome[]
  evidence: ReadonlyMap<string, RecordedEvidence>
  reservations: ReadonlyMap<string, Reservation>
  spent: Usage
  reserved: Usage
  decision?: Decision
  docket?: {
    id: string
    proposed: Decision
    resolution?: Omit<Extract<OrgEvent, { type: 'docket.resolved' }>, 'type' | 'docket'>
  }
  reason?: string
}

const reservationLimit = 10_000
const sum = (left: Usage, right: Usage): Usage => ({
  inputTokens: left.inputTokens + right.inputTokens,
  outputTokens: left.outputTokens + right.outputTokens,
  costMicros: left.costMicros + right.costMicros,
  inferenceCalls: left.inferenceCalls + right.inferenceCalls,
  toolCalls: left.toolCalls + right.toolCalls,
})
const subtract = (left: Usage, right: Usage): Usage => ({
  inputTokens: left.inputTokens - right.inputTokens,
  outputTokens: left.outputTokens - right.outputTokens,
  costMicros: left.costMicros - right.costMicros,
  inferenceCalls: left.inferenceCalls - right.inferenceCalls,
  toolCalls: left.toolCalls - right.toolCalls,
})
const fits = (usage: Usage, limit: Usage) => usageKeys.every(key => usage[key] <= limit[key])
const sameUsage = (left: Usage, right: Usage) => usageKeys.every(key => left[key] === right[key])

export function canReserve(state: OrgState, limit: Usage): boolean {
  return state.status === 'running' && state.reservations.size < reservationLimit
    && fits(sum(state.spent, sum(state.reserved, limit)), state.spec.budget) && !nextViabilityPause(state)
}

function currentRole(state: OrgState, id: string) {
  const phase = state.spec.phases[state.phase]
  const role = state.spec.roles.find(role => role.id === id)
  if (!role || !phase.participants.includes(id)) throw new Error('The role does not participate in the current phase.')
  return role
}

function requireOpenRole(state: OrgState, id: string) {
  const role = currentRole(state, id)
  if (state.outcomes.some(outcome => outcome.phase === state.phase && outcome.role === id)) {
    throw new Error('The role has already completed the current phase.')
  }
  return role
}

function hasReservation(state: OrgState, role?: string) {
  return [...state.reservations.values()].some(reservation => !reservation.settled && (role === undefined || reservation.role === role))
}

export function nextViabilityPause(state: OrgState): ViabilityPause | undefined {
  const policy = state.spec.viability
  if (!policy || state.status !== 'running' || hasReservation(state)) return undefined
  const phase = state.spec.phases[state.phase].id
  const earlier = state.viabilityPauses ?? []
  const seen = (kind: ViabilityPause['signals'][number]['kind']) => earlier.some(item =>
    (kind === 'budget-burn' || item.phase === phase) && item.signals.some(signal => signal.kind === kind))
  const signals: ViabilityPause['signals'] = []
  const outcomes = state.outcomes.filter(outcome => outcome.phase === state.phase).map(outcome => outcome.outcome)
  if (policy.phaseFailureLimit && !seen('phase-failures')) {
    const count = outcomes.filter(outcome => outcome.kind === 'failure').length
    if (count >= policy.phaseFailureLimit) signals.push({ kind: 'phase-failures', count, limit: policy.phaseFailureLimit })
  }
  if (policy.phaseDissentLimit && !seen('phase-dissent')) {
    const count = outcomes.filter(outcome => outcome.kind === 'assessment' && outcome.verdict === 'reject').length
    if (count >= policy.phaseDissentLimit) signals.push({ kind: 'phase-dissent', count, limit: policy.phaseDissentLimit })
  }
  if (policy.burn && !seen('budget-burn')) {
    const { unit, basisPoints } = policy.burn
    const spent = state.spent[unit]
    const budget = state.spec.budget[unit]
    if (spent * 10_000 >= budget * basisPoints) signals.push({ kind: 'budget-burn', unit, spent, budget, basisPoints })
  }
  if (signals.length) return { phase, signals }
}

function evidenceVisible(state: OrgState, evidence: RecordedEvidence, role: string) {
  const { visibility, draftSources } = state.spec.phases[state.phase]
  if (visibility === 'evidence-packets') return evidence.checked === true
  if (state.spec.phases[state.phase].checkedEvidenceOnly && !evidence.checked) return false
  if (evidence.role === undefined || evidence.role === role) return true
  if (evidence.phase >= state.phase || visibility === 'self-only') return false
  return !draftSources || (evidence.phase === 0 && draftSources[role].includes(evidence.role))
}

function phaseBinding(spec: OrgSpec, index: number) {
  const phase = spec.phases[index]
  return hashJson({ phase, roles: phase.participants.map(id => spec.roles.find(role => role.id === id)) })
}

export function peerView(state: OrgState, role: string) {
  if (state.status !== 'running') throw new Error('The run is not accepting participant work.')
  requireOpenRole(state, role)
  const phase = state.spec.phases[state.phase]
  const evidence = [...state.evidence.values()].filter(value => evidenceVisible(state, value, role)).map(value => value.receipt)
  const draftSources = phase.draftSources?.[role]
  const visibleDrafts = () => state.outcomes.flatMap(({ phase: index, role: author, outcome }) =>
    index < state.phase && outcome.kind === 'claim' && (!draftSources || draftSources.includes(author)) ? [outcome] : [])
  const claims = phase.visibility === 'anonymized-claims'
    ? visibleDrafts().map(outcome => ({ text: outcome.text, evidence: outcome.evidence, order: hashJson(outcome) }))
      .sort((a, b) => a.order < b.order ? -1 : a.order > b.order ? 1 : 0)
      .map(({ text, evidence }, index) => ({ slot: index + 1, text, evidence }))
    : []
  let packets: { artifactHash: string; finding: EvidenceReceipt['finding']; receiptId: string }[] | undefined
  if (phase.visibility === 'evidence-packets') {
    const cited = new Set(visibleDrafts().flatMap(outcome => outcome.evidence))
    packets = evidence.filter(receipt => cited.has(receipt.id))
      .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
      .map(receipt => ({ artifactHash: receipt.artifactHash, finding: receipt.finding, receiptId: receipt.id }))
  }
  const discussionSources = phase.discussionSources?.[role]
  const discussion = phase.deliberation ? state.outcomes.flatMap(entry => {
    if (entry.phase >= state.phase || entry.outcome.kind !== 'assessment' || discussionSources && !discussionSources.includes(entry.role)) return []
    // Deliberation cannot launder a receipt that this recipient is not authorized to see.
    const visible = new Set(evidence.map(receipt => receipt.id))
    return [{ phase: state.spec.phases[entry.phase].id, verdict: entry.outcome.verdict, text: entry.outcome.text,
      evidence: entry.outcome.evidence.filter(id => visible.has(id)), ...(phase.deliberation === 'attributed' && { role: entry.role }) }]
  }).sort((a, b) => hashJson(a).localeCompare(hashJson(b))) : undefined
  const steering = state.steering?.find(entry => entry.phaseIndex === state.phase)
  const operatorGuidance = steering && steering.binding === phaseBinding(state.spec, state.phase) ? steering.guidance : undefined
  return structuredClone({ objective: state.objective, artifact: state.artifact, phase: phase.id, claims, evidence,
    ...(packets && { packets }),
    ...(discussion && { discussion }),
    ...(operatorGuidance && { operatorGuidance }),
    ...(state.memory?.length ? { memory: state.memory } : {}) })
}

function recordOutcome(state: OrgState, roleId: string, outcome: Outcome): OrgState {
  const role = requireOpenRole(state, roleId)
  if (hasReservation(state, roleId)) throw new Error('Settle the role’s outstanding usage before recording its outcome.')
  if (outcome.kind !== 'failure') {
    if ((role.kind === 'author') !== (outcome.kind === 'claim')) throw new Error('The submission does not match the role.')
    if (outcome.kind === 'assessment' && role.kind === 'falsifier' && outcome.verdict === 'approve') {
      throw new Error('A falsifier cannot approve an artifact.')
    }
    const cited = outcome.evidence.map(id => {
      const entry = state.evidence.get(id)
      if (!entry || !evidenceVisible(state, entry, roleId)) throw new Error('The role cited unavailable evidence.')
      return entry.receipt
    })
    if (outcome.kind === 'assessment' && outcome.verdict === 'approve'
      && (state.spec.adjudication.requireSupportingEvidence || state.spec.adjudication.bodies?.some(body => body.members.includes(roleId) && body.requireSupportingEvidence)) && !cited.some(receipt => receipt.finding === 'supports')) {
      throw new Error('Approval requires a supporting evidence receipt.')
    }
  }
  return { ...state, outcomes: [...state.outcomes, { phase: state.phase, role: roleId, outcome }] }
}

function outageFallback(state: OrgState, latest: ReadonlyMap<string, Outcome>, approvals: number, families: number): Decision['degradedQuorum'] {
  const { degradedQuorum, minimumApprovals, minimumFamilies } = state.spec.adjudication
  if (!degradedQuorum || approvals < degradedQuorum.minimumApprovals || families < degradedQuorum.minimumFamilies
    || [...latest.values()].some(outcome => outcome.kind === 'assessment' && outcome.verdict === 'reject')) return undefined
  const groups = new Map<string, string[]>()
  for (const role of state.spec.roles) {
    if (role.kind !== 'reviewer') continue
    const roles = groups.get(role.family) ?? []
    roles.push(role.id)
    groups.set(role.family, roles)
  }
  const unavailableFamilies = [...groups].flatMap(([family, roles]) => roles.every(role => {
    const outcome = latest.get(role)
    return outcome?.kind === 'failure' && outcome.unavailable
  }) ? [family] : []).sort()
  const unavailableReviewers = unavailableFamilies.reduce((count, family) => count + groups.get(family)!.length, 0)
  if (unavailableFamilies.length && approvals + unavailableReviewers >= minimumApprovals && families + unavailableFamilies.length >= minimumFamilies) {
    return { expectedApprovals: minimumApprovals, expectedFamilies: minimumFamilies, unavailableFamilies }
  }
}

function adjudicate(state: OrgState, dismissModelCounterexamples = false): Decision {
  const latest = new Map(state.outcomes.map(({ role, outcome }) => [role, outcome]))
  const approvers = state.spec.roles.filter(role => {
    const outcome = latest.get(role.id)
    return role.kind === 'reviewer' && outcome?.kind === 'assessment' && outcome.verdict === 'approve'
  })
  const families = new Set(approvers.map(role => role.family)).size
  const counterexamples = new Set(dismissModelCounterexamples ? [] : state.outcomes.flatMap(({ outcome }) =>
    outcome.kind === 'assessment' && outcome.verdict === 'reject'
      ? outcome.evidence.filter(id => state.evidence.get(id)?.receipt.finding === 'contradicts')
      : []))
  for (const { receipt, checked } of state.evidence.values()) {
    if (checked && receipt.finding === 'contradicts') counterexamples.add(receipt.id)
  }
  if (counterexamples.size) {
    return { verdict: 'rejected', reason: 'counterexample', approvals: approvers.length, families, evidence: [...counterexamples] }
  }
  if (!state.outcomes.some(({ outcome }) => outcome.kind === 'claim')) {
    return { verdict: 'inconclusive', reason: 'no-claim', approvals: 0, families: 0, evidence: [] }
  }
  const bodiesApprove = (state.spec.adjudication.bodies ?? []).every(body => { const votes = approvers.filter(role => body.members.includes(role.id)); return votes.length >= body.minimumApprovals && new Set(votes.map(role => role.family)).size >= body.minimumFamilies })
  const quorum = bodiesApprove && approvers.length >= state.spec.adjudication.minimumApprovals && families >= state.spec.adjudication.minimumFamilies
  const degradedQuorum = quorum || !bodiesApprove ? undefined : outageFallback(state, latest, approvers.length, families)
  const evidence = new Set(approvers.flatMap(role => {
    const outcome = latest.get(role.id)
    return outcome?.kind === 'assessment' ? outcome.evidence : []
  }))
  return { verdict: quorum || degradedQuorum ? 'approved' : 'inconclusive', reason: quorum ? 'quorum' : degradedQuorum ? 'degraded-quorum' : 'insufficient-quorum',
    approvals: approvers.length, families, evidence: [...evidence], ...(degradedQuorum && { degradedQuorum }) }
}

function closeDecision(state: OrgState): OrgState {
  const proposed = adjudicate(state)
  const escalation = state.spec.adjudication.humanReview
  if ((escalation === 'counterexample' && proposed.reason === 'counterexample')
    || (escalation === 'nonapproval' && proposed.verdict !== 'approved')) {
    const id = hashJson({ spec: state.specHash, artifact: state.artifact, phase: state.phase, proposed })
    return { ...state, status: 'awaiting-adjudication', docket: { id, proposed } }
  }
  return { ...state, status: 'complete', decision: proposed }
}

function resolveDocket(state: OrgState, event: Extract<OrgEvent, { type: 'docket.resolved' }>): OrgState {
  if (state.status !== 'awaiting-adjudication' || !state.docket || state.docket.id !== event.docket) {
    throw new Error('The adjudication docket is no longer open.')
  }
  let decision = state.docket.proposed
  if (event.ruling === 'dismiss-counterexample') {
    const reviewed = adjudicate(state, true)
    if (decision.reason !== 'counterexample' || reviewed.reason !== 'quorum' || !reviewed.evidence.some(id => {
      const receipt = state.evidence.get(id)
      return receipt?.checked && receipt.receipt.finding === 'supports'
    })) throw new Error('Dismissing a model counterexample requires approval quorum and supporting independent computation.')
    decision = reviewed
  } else if (event.ruling === 'inconclusive') {
    decision = { ...decision, verdict: 'inconclusive' }
  }
  const { operator, ruling, rationale } = event
  return { ...state, status: 'complete', decision: { ...decision, reason: 'human-adjudication' },
    docket: { ...state.docket, resolution: { operator, ruling, rationale } } }
}

export function reduceOrg(state: OrgState | undefined, event: OrgEvent): OrgState {
  if (event.type === 'run.opened') {
    if (state) throw new Error('The run is already open.')
    if (event.memory?.some(fact => fact.artifact.ref === event.artifact.ref && fact.artifact.sha256 !== event.artifact.sha256)) {
      throw new Error('A memory fact refers to an older revision of the run artifact.')
    }
    const specHash = hashJson(event.spec)
    if (event.compilation && (event.compilation.specHash !== specHash || event.forkedFrom)) {
      throw new Error('A compiler receipt must match the specification of an original run.')
    }
    if ((event.forkMode && !event.forkedFrom) || (event.forkedFrom && event.reorganization && !event.forkMode)) {
      throw new Error('Replaying a fork with a reorganization plan requires its captured boundary.')
    }
    if (event.reorganization) validateReorganizationPlan(event.spec, event.reorganization)
    return {
      status: 'running', spec: event.spec, specHash, artifact: event.artifact, objective: event.objective,
      configurationSpecHash: specHash, reorganization: event.reorganization, reorganizationHistory: [],
      configurationHash: event.configurationHash, compilation: event.compilation, memory: event.memory,
      forkedFrom: event.forkedFrom, forkMode: event.forkMode,
      phase: 0, outcomes: [], evidence: new Map(), reservations: new Map(), spent: { ...zeroUsage }, reserved: { ...zeroUsage },
    }
  }
  if (!state) throw new Error('Open the run before recording another event.')
  if (event.type === 'budget.settled' || event.type === 'inference.completed') {
    const reservation = state.reservations.get(event.id)
    if (!reservation || reservation.settled) throw new Error('The reservation is absent or already settled.')
    if ((event.accounting === 'conservative' && !sameUsage(event.usage, reservation.limit))
      || (event.accounting === 'unstarted' && !sameUsage(event.usage, zeroUsage))) {
      throw new Error('Settlement must account for the reserved or unstarted work.')
    }
    const spent = sum(state.spent, event.usage)
    const reserved = subtract(state.reserved, reservation.limit)
    const reservations = new Map(state.reservations).set(event.id, { ...reservation, settled: true })
    const breach = !fits(event.usage, reservation.limit)
    const settled: OrgState = { ...state, spent, reserved, reservations, ...(breach ? {
      status: 'budget-breached', reason: 'Measured usage exceeded its reservation.',
    } : {}) }
    if (event.type === 'budget.settled') return settled
    const role = state.spec.roles.find(role => role.id === reservation.role)
    if (!role || event.receipt.provider !== role.route || event.receipt.model !== role.model || reservation.limit.inferenceCalls !== 1
      || reservation.limit.toolCalls !== 0 || (reservation.requestHash && event.receipt.requestHash !== reservation.requestHash)
      || (event.accounting === 'measured' && (event.usage.inferenceCalls !== 1 || event.usage.toolCalls !== 0))) {
      throw new Error('The inference receipt does not match its reserved model and operation.')
    }
    if (event.result.kind === 'failure' && event.result.unavailable
      && (event.accounting !== 'conservative' || event.receipt.responseHash || event.receipt.providerRequestId)) {
      throw new Error('A route outage requires an attempted call without a model response.')
    }
    if (event.receipt.failure && (event.result.kind === 'report'
      || (event.receipt.failure.kind === 'interrupted') !== (event.result.kind === 'interrupted'))) {
      throw new Error('The inference failure diagnosis disagrees with the result.')
    }
    if (settled.status !== 'running' || event.result.kind === 'interrupted') return settled
    if (event.result.kind === 'failure') return recordOutcome(settled, role.id, event.result)
    try {
      return recordOutcome(settled, role.id, event.result.submission)
    } catch {
      return recordOutcome(settled, role.id, { kind: 'failure', reason: 'The model report did not satisfy the institutional rules.' })
    }
  }
  if (event.type === 'run.resumed') {
    if (state.status !== 'paused') throw new Error('Only a paused run can resume.')
    return { ...state, status: 'running', reason: undefined }
  }
  if (event.type === 'docket.resolved') return resolveDocket(state, event)
  if (event.type === 'run.steered') {
    if (state.status !== 'paused' || hasReservation(state)) throw new Error('Pause the run and settle its assignments before steering.')
    const { phase, operator, guidance } = event
    const phaseIndex = state.spec.phases.findIndex(item => item.id === phase)
    if (phaseIndex <= state.phase) throw new Error('Choose a future phase of the current charter.')
    const steering = state.steering ?? []
    if (steering.some(entry => entry.phaseIndex === phaseIndex)) throw new Error('This phase slot already has operator guidance.')
    return { ...state, steering: [...steering, { phase, operator, guidance, phaseIndex, binding: phaseBinding(state.spec, phaseIndex) }] }
  }
  if (event.type === 'run.canceled' && (state.status === 'running' || state.status === 'paused' || state.status === 'awaiting-adjudication')) {
    return { ...state, status: 'canceled', reason: event.reason }
  }
  if (state.status !== 'running') throw new Error('The run is not accepting participant work.')
  if ((event.type === 'role.submitted' || event.type === 'role.failed' || event.type === 'budget.reserved' || event.type === 'phase.closed')
    && nextViabilityPause(state)) throw new Error('Record the required viability pause before continuing the phase.')

  switch (event.type) {
    case 'run.paused':
      return { ...state, status: 'paused', reason: event.reason }
    case 'viability.paused': {
      const { type: _, ...pause } = event
      if (hashJson(pause) !== hashJson(nextViabilityPause(state) ?? null)) throw new Error('The viability pause differs from the settled run signals.')
      return { ...state, status: 'paused', reason: 'An institutional viability limit was reached.', viabilityPauses: [...(state.viabilityPauses ?? []), pause] }
    }
    case 'input.checked':
    case 'evidence.recorded': {
      const role = event.type === 'evidence.recorded' ? event.role : undefined
      if (role) requireOpenRole(state, role)
      else if (state.phase !== 0 || state.outcomes.length || state.reservations.size) {
        throw new Error('Record shared input evidence before the first assignment starts.')
      }
      if (event.receipt.artifactHash !== state.artifact.sha256) throw new Error('Evidence refers to a different artifact revision.')
      if (state.evidence.has(event.receipt.id)) throw new Error('This evidence receipt has already been recorded.')
      const checked = event.type === 'input.checked'
      const spent = checked ? { ...state.spent, toolCalls: state.spent.toolCalls + 1 } : state.spent
      if (!fits(spent, state.spec.budget)) throw new Error('The check exceeds the remaining tool-call budget.')
      const evidence = new Map(state.evidence).set(event.receipt.id, {
        role, phase: state.phase, receipt: event.receipt, ...(checked ? { checked: true } : {}),
      })
      return { ...state, evidence, spent }
    }
    case 'role.submitted':
      return recordOutcome(state, event.role, event.submission)
    case 'role.failed':
      return recordOutcome(state, event.role, { kind: 'failure', reason: event.reason })
    case 'budget.reserved': {
      requireOpenRole(state, event.role)
      if (state.reservations.has(event.id)) throw new Error('This reservation ID is already in use.')
      if (state.reservations.size >= reservationLimit) throw new Error('The run reached its reservation limit.')
      if (!event.limit.inferenceCalls && !event.limit.toolCalls) throw new Error('Reserve at least one metered operation.')
      if (event.requestHash && (event.limit.inferenceCalls !== 1 || event.limit.toolCalls !== 0)) {
        throw new Error('A request digest must bind a single inference reservation.')
      }
      const reserved = sum(state.reserved, event.limit)
      if (!fits(sum(state.spent, reserved), state.spec.budget)) throw new Error('The reservation would exceed the remaining run budget.')
      const reservations = new Map(state.reservations).set(event.id, { role: event.role, limit: event.limit, settled: false,
        ...(event.requestHash && { requestHash: event.requestHash }) })
      return { ...state, reserved, reservations }
    }
    case 'phase.closed': {
      const phase = state.spec.phases[state.phase]
      if (event.phase !== phase.id) throw new Error('The event does not close the current phase.')
      const recorded = state.outcomes.filter(outcome => outcome.phase === state.phase)
      if (recorded.length !== phase.participants.length || hasReservation(state)) {
        throw new Error('Wait for every role and outstanding reservation before closing a phase.')
      }
      const change = nextReorganization(state)
      if (event.reorganization !== change?.id) throw new Error('The phase event differs from the eligible reorganization rule.')
      if (state.phase + 1 === state.spec.phases.length || (phase.kind === 'draft' && recorded.every(({ outcome }) => outcome.kind === 'failure'))) {
        return closeDecision(state)
      }
      if (change) return { ...state, phase: state.phase + 1, spec: change.spec, specHash: change.compilation.specHash,
        reorganizationHistory: [...state.reorganizationHistory, { rule: change.id, phase: phase.id, from: state.specHash, specHash: change.compilation.specHash }] }
      return { ...state, phase: state.phase + 1 }
    }
    case 'fork.configured': {
      if (!state.forkMode || state.phase === 0 || state.outcomes.some(outcome => outcome.phase === state.phase) || hasReservation(state)) {
        throw new Error('Configure the counterfactual only at a settled fork boundary.')
      }
      verifyFutureSpecification(state.spec, event.spec, state.phase)
      if (!fits(state.spent, event.spec.budget)) throw new Error('The fork budget must cover inherited spend.')
      const specHash = hashJson(event.spec)
      return { ...state, spec: event.spec, specHash, configurationSpecHash: specHash, reorganization: undefined }
    }
    case 'run.canceled':
      throw new Error('The run is already terminal.')
  }
}
