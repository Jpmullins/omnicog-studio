import { hashJson } from "@omnicog/core/kernel/canonical"
import { compileSociety, effectiveBudget } from './society.js'
import type { Society } from './society.js'

type Models = Parameters<typeof compileSociety>[2]
export function institutionControls(society: Society, selectedId: string, providers: Models) {
  const selected = society.nodes.find(node => node.id === selectedId)
  if (!selected) throw new Error('Choose an existing place or person.')
  const target = selected.agent ? society.nodes.find(node => node.id === selected.parentId)! : selected
  const budget = effectiveBudget(society, target.id)
  const base = { targetId: target.id, targetName: target.name, revision: society.revision, budget }
  try {
    const spec = compileSociety(society, target.id, providers)
    const authors = spec.roles.filter(role => role.kind === 'author')
    const reviewers = spec.roles.filter(role => role.kind === 'reviewer')
    const phases = spec.phases.map(phase => ({
      id: phase.id, kind: phase.kind, participants: phase.participants.length, visibility: phase.visibility,
      deliberation: phase.deliberation ?? 'independent',
      // These are configured permissions, not evidence that a message was sent.
      recipientsWithoutClaimText: phase.kind === 'draft' || phase.visibility !== 'anonymized-claims' ? phase.participants.length
        : phase.draftSources ? phase.participants.filter(id => !phase.draftSources![id].length).length : 0,
      directedDrafts: Boolean(phase.draftSources), directedDiscussion: Boolean(phase.discussionSources),
    }))
    const scheduledCalls = spec.phases.reduce((total, phase) => total + phase.participants.length, 0)
    const warnings: string[] = []
    const blockedRecipients = new Set(spec.phases.filter(phase => phase.kind !== 'draft').flatMap(phase => phase.participants.filter(id => phase.visibility !== 'anonymized-claims' || phase.draftSources?.[id].length === 0))).size
    if (blockedRecipients) warnings.push(`${blockedRecipients} review or falsification participant(s) cannot see author claim text in at least one phase. They can still receive the pinned source and permitted evidence.`)
    if (budget.inferenceCalls < scheduledCalls) warnings.push(`A full pass through the configured phases schedules ${scheduledCalls} model calls, while this allocation allows ${budget.inferenceCalls}. Budget exhaustion can stop the decision.`)
    const nodes = new Map(society.nodes.map(node => [node.id, node]))
    const outside = spec.roles.filter(role => !isInside(nodes, role.id, target.id)).length
    const decision = spec.adjudication
    const bodies = (decision.bodies ?? []).map(body => ({ id: body.id, name: nodes.get(body.id)?.name ?? body.id,
      reviewers: body.members.length, approvals: body.minimumApprovals, families: body.minimumFamilies, supportingEvidence: body.requireSupportingEvidence }))
    return { ...base, compiled: true as const, specHash: hashJson(spec), authors: authors.length, reviewers: reviewers.length,
      falsifiers: spec.roles.filter(role => role.kind === 'falsifier').length, externalParticipants: outside,
      decision: { approvals: decision.minimumApprovals, families: decision.minimumFamilies, supportingEvidence: decision.requireSupportingEvidence, humanReview: decision.humanReview ?? 'none' },
      governingBodies: bodies.slice(0, 8), governingBodyCount: bodies.length, phases, scheduledCalls, warnings,
      limits: 'This is the saved configuration, not an execution result. Model availability and shared resource reservations are checked at launch. Trust families are declared boundaries, not proof that agents cannot collude. Collaboration links alone do not authorize disclosure.' }
  } catch (cause) {
    const message = cause instanceof Error && 'issues' in cause && Array.isArray(cause.issues)
      ? cause.issues.slice(0, 3).map((issue: { message: string }) => issue.message).join(' ')
      : cause instanceof Error ? cause.message : 'The decision configuration could not be compiled.'
    return { ...base, compiled: false as const, problem: message, limits: 'Reading these rules does not run agents. Ask the assistant to repair this configuration before launching a decision.' }
  }
}
function isInside(nodes: Map<string, Society['nodes'][number]>, id: string, target: string) {
  // Bounded by the validated hierarchy depth; avoid a descendant scan for each role.
  let node = nodes.get(id)
  for (let depth = 0; node && depth <= 32; depth++, node = node.parentId ? nodes.get(node.parentId) : undefined) if (node.id === target) return true
  return false
}
