import { z } from 'zod'
import { defineOrg, identifier, summary, usageSchema, viabilityPolicySchema } from './spec.js'
import type { OrgRole } from './spec.js'

const archetype = z.enum(['living-research-institute', 'living-codebase-guild', 'persistent-operations-council'])
type Archetype = z.infer<typeof archetype>
type CharterRole = Pick<OrgRole, 'id' | 'name' | 'kind' | 'instruction'>
const blueprints: Record<Archetype, { name: string; roles: CharterRole[] }> = {
  'living-research-institute': {
    name: 'Living Research Institute',
    roles: [
      { id: 'analyst', kind: 'author', name: 'Research analyst', instruction: 'Evaluate the scientific claim using the pinned sources and check receipts. Separate analysis from unsupported assumptions.' },
      { id: 'reproducer', kind: 'author', name: 'Independent reproducer', instruction: 'Attempt to reproduce the result from the supplied data. State the scope of the check.' },
      { id: 'source-reviewer', kind: 'reviewer', name: 'Source reviewer', instruction: 'Validate the source revisions and the evidence cited for the original claim.' },
      { id: 'methods-reviewer', kind: 'reviewer', name: 'Methods reviewer', instruction: 'Verify the calculation and whether the evidence answers the original objective.' },
      { id: 'falsifier', kind: 'falsifier', name: 'Counterexample reviewer', instruction: 'Review grounded contradictions in the supplied evidence. Abstain when no counterexample is supported.' },
    ],
  },
  'living-codebase-guild': {
    name: 'Living Codebase Guild',
    roles: [
      { id: 'maintainer', kind: 'author', name: 'Maintainer', instruction: 'Assess the pinned change for correctness using the supplied requirements and check results.' },
      { id: 'regression-reviewer', kind: 'reviewer', name: 'Regression reviewer', instruction: 'Evaluate compatibility and read the pinned regression check results.' },
      { id: 'requirements-reviewer', kind: 'reviewer', name: 'Requirements reviewer', instruction: 'Judge whether the change meets the original objective and cite the supporting checks.' },
      { id: 'falsifier', kind: 'falsifier', name: 'Counterexample reviewer', instruction: 'Report a contradiction supported by a supplied test receipt. Abstain if there is none.' },
    ],
  },
  'persistent-operations-council': {
    name: 'Persistent Operations Council',
    roles: [
      { id: 'operator', kind: 'author', name: 'Service analyst', instruction: 'Assess the current service report and its pinned measurements. Mark uncertainty and rollover risks clearly.' },
      { id: 'capacity-reviewer', kind: 'reviewer', name: 'Capacity reviewer', instruction: 'Review the measured capacity and whether it supports the proposed decision.' },
      { id: 'continuity-reviewer', kind: 'reviewer', name: 'Continuity reviewer', instruction: 'Review recovery conditions and evidence that upstream operating assumptions still hold.' },
      { id: 'falsifier', kind: 'falsifier', name: 'Counterexample reviewer', instruction: 'Check for grounded contradictions in the service measurements and recorded recovery outcomes.' },
    ],
  },
}
const binding = z.strictObject({ route: identifier, family: identifier, model: z.string().trim().min(1).max(256) })
export const charterPlanSchema = z.strictObject({
  version: z.literal(1), archetype, id: identifier.optional(), name: summary.max(160).optional(),
  bindings: z.record(identifier, binding), budget: usageSchema, minimumFamilies: z.number().int().min(1).max(2).default(2),
  viability: viabilityPolicySchema.optional(),
  checkedEvidenceHandoff: z.boolean().optional(),
})

export function listCharters() {
  return archetype.options.map(id => ({ id, name: blueprints[id].name, requiredBindings: blueprints[id].roles.map(role => ({ id: role.id, kind: role.kind })) }))
}

/** Three institutional templates adapted from Antigravity’s blueprint families. */
export function createCharter(plan: z.infer<typeof charterPlanSchema>) {
  const template = blueprints[plan.archetype]
  const extra = new Set(Object.keys(plan.bindings))
  const roles = template.roles.map(role => {
    const model = plan.bindings[role.id]
    if (!model) throw new Error('Bind a model and route for ' + role.id + '.')
    extra.delete(role.id)
    return { ...role, ...model }
  })
  if (extra.size) throw new Error('The charter contains unknown role bindings.')
  const participants = (kind: OrgRole['kind']) => roles.filter(role => role.kind === kind).map(role => role.id)
  return defineOrg({
    version: 1, id: plan.id ?? plan.archetype, name: plan.name ?? template.name, roles, budget: plan.budget,
    ...(plan.viability && { viability: plan.viability }),
    phases: [
      { id: 'draft', kind: 'draft', visibility: 'self-only', participants: participants('author') },
      { id: 'review', kind: 'review', visibility: plan.checkedEvidenceHandoff ? 'evidence-packets' : 'anonymized-claims', participants: participants('reviewer') },
      { id: 'falsify', kind: 'falsify', visibility: plan.checkedEvidenceHandoff ? 'evidence-packets' : 'evidence-only', participants: participants('falsifier') },
    ],
    adjudication: { minimumApprovals: 2, minimumFamilies: plan.minimumFamilies, requireSupportingEvidence: true, humanReview: 'nonapproval' },
  })
}
