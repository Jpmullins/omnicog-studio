import { inspectInstitutionAudit } from './institution-audit.js'
import { contentHash } from '../kernel/canonical.js'
import { replayJournal } from '../kernel/journal.js'
import type { JournalSnapshot } from '../kernel/journal.js'
import type { AuditSummary, AuditDetail, AuditEntry } from '../shared/audit-review.js'
import { auditPageSize } from '../shared/audit-review.js'
const phaseName = (kind: string) => kind === 'draft' ? 'Drafting' : kind === 'review' ? 'Review' : kind === 'falsify' ? 'Falsification' : kind
export class AuditDocument {
  private readonly document
  private cached?: { stepId: string; snapshot?: JournalSnapshot; entries: AuditEntry[] }
  constructor(text: string, expectedHash?: string) { this.document = inspectInstitutionAudit(text, expectedHash) }
  summary(): AuditSummary {
    const { payload, verification } = this.document
    return { hash: verification.hash, organization: payload.organization.name, revision: payload.organization.revision, workflow: payload.workflow.definition.name,
      workflowState: payload.workflow.state, startedAt: payload.workflow.startedAt, limits: verification.limits,
      units: payload.units.map(unit => { const result = verification.units.find(result => result.step === unit.stepId)!
        const path = payload.workflow.composition?.units.find(item => item.id === unit.stepId)?.path.map(entry => payload.workflow.composition!.groups.find(group => group.id === entry.group)!.name)
        return { id: unit.stepId, ...(path && { path }),
        name: payload.organization.nodes.find(node => node.id === unit.target)?.name ?? unit.target, status: result.status, decision: result.decision?.verdict, skipped: result.skipped, error: Boolean(unit.error), records: unit.records.length } }) }
  }
  detail(stepId: string, requestedPage: number, query: string): AuditDetail {
    const { payload } = this.document, unit = payload.units.find(unit => unit.stepId === stepId)
    if (!unit) throw new Error('Choose a step from this audit.')
    if (this.cached?.stepId !== stepId) {
      const entries: AuditEntry[] = []
      const snapshot = unit.head ? replayJournal(unit.records, unit.head, (previous, current) => {
        const record = current.head, event = record.event, spec = previous?.state.spec ?? current.state.spec
        const phase = spec.phases[previous?.state.phase ?? 0]
        const base = { sequence: record.sequence, at: record.at, phase: phase ? `Phase ${(previous?.state.phase ?? 0) + 1} · ${phaseName(phase.kind)}` : undefined }
        for (const { role, outcome } of current.state.outcomes.slice(previous?.state.outcomes.length ?? 0)) {
          const member = spec.roles.find(member => member.id === role), person = member?.name ?? role, model = member?.model
          if (outcome.kind === 'failure') entries.push({ ...base, kind: 'failure', person, model, label: 'Assignment failed', text: outcome.reason })
          else entries.push({ ...base, kind: 'report', person, model, label: outcome.kind === 'claim' ? 'Draft' : ({ approve: 'Approve', reject: 'Reject', abstain: 'Abstain' })[outcome.verdict], text: outcome.text, evidence: outcome.evidence })
        }
        if (event.type === 'inference.completed' && event.result.kind === 'interrupted') entries.push({ ...base, kind: 'control', label: 'Assignment interrupted', text: 'An assignment was interrupted. Its resource accounting remains in the journal.' })
        if (event.type === 'viability.paused') entries.push({ ...base, kind: 'control', label: 'Paused by an institutional limit', text: current.state.reason ?? 'The configured viability limit paused this execution.' })
        if (event.type === 'docket.resolved') entries.push({ ...base, kind: 'ruling', label: 'Human ruling', person: event.operator, text: `${event.ruling}: ${event.rationale}` })
        if (event.type === 'run.steered') entries.push({ ...base, kind: 'guidance', label: 'Human guidance', person: event.operator, text: event.guidance })
        if (event.type === 'phase.closed') entries.push({ ...base, kind: 'phase', label: 'Phase finished', text: phase ? phaseName(phase.kind) : event.phase })
        if (event.type === 'run.paused' || event.type === 'run.canceled') entries.push({ ...base, kind: 'control', label: event.type === 'run.paused' ? 'Paused' : 'Canceled', text: event.reason })
        if (event.type === 'run.resumed') entries.push({ ...base, kind: 'control', label: 'Continued', text: 'The recorded execution continued.' })
        if (previous && previous.state.specHash !== current.state.specHash) entries.push({ ...base, kind: 'charter', label: 'Institutional rules changed', text: 'The journal records a verified change to the active charter.' })
      }) : undefined
      this.cached = { stepId, snapshot, entries }
    }
    const { snapshot, entries } = this.cached, step = payload.workflow.definition.steps.find(step => step.id === stepId)!
    const phrase = query.trim().toLocaleLowerCase(), matches = phrase ? entries.filter(entry => [entry.label, entry.person, entry.phase, entry.text].filter(Boolean).join(' ').toLocaleLowerCase().includes(phrase)) : entries
    const pages = Math.max(1, Math.ceil(matches.length / auditPageSize)), page = Math.min(requestedPage, pages - 1), metadata = payload.workflow.steps.find(entry => entry.id === stepId)!
    return { stepId, name: payload.organization.nodes.find(node => node.id === unit.target)?.name ?? unit.target, objective: unit.objective,
      status: snapshot?.state.status ?? 'not-started', decision: snapshot?.state.decision?.verdict, reason: snapshot?.state.decision?.reason,
      skipped: metadata.skipped, error: unit.error, spent: snapshot?.state.spent, budget: unit.spec.budget,
      sourceText: payload.workflow.sourceText, deliveredText: unit.artifactText, sourceHash: contentHash(unit.artifactText), head: unit.head,
      stepBinding: !unit.head ? 'Controller metadata only (no execution journal)' : unit.programStepId ? 'Journal-bound step' : 'Legacy controller mapping', checks: unit.checks,
      handoffs: step.after.map(edge => { const source = payload.workflow.definition.steps.find(step => step.id === edge.step)!;return { stepId: edge.step,
        name: payload.organization.nodes.find(node => node.id === source.target)?.name ?? source.target, gate: edge.require, sharing: edge.share } }),
      rules: { approvals: unit.spec.adjudication.minimumApprovals, families: unit.spec.adjudication.minimumFamilies, evidenceRequired: unit.spec.adjudication.requireSupportingEvidence,
        humanReview: unit.spec.adjudication.humanReview ?? 'none', phases: unit.spec.phases.map(phase => ({ name: phaseName(phase.kind), participants: phase.participants.length, visibility: phase.visibility, deliberation: phase.deliberation ?? 'independent' })),
        councils: (unit.spec.adjudication.bodies ?? []).map(body => ({ name: payload.organization.nodes.find(node => node.id === body.id)?.name ?? body.id, approvals: body.minimumApprovals, families: body.minimumFamilies })) },
      page, pages, matched: matches.length, total: entries.length, entries: matches.slice(page * auditPageSize, (page + 1) * auditPageSize) }
  }
}
