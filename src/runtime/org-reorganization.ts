import { z } from 'zod'
import { hashJson } from '../kernel/canonical.js'
import { reorganizationLimit, reorganizationRuleSchema } from '../kernel/events.js'
import type { ReorganizationPlan } from '../kernel/events.js'
import { validateReorganizationPlan } from '../kernel/reorganization.js'
import { digest, identifier, orgSpecSchema } from '../kernel/spec.js'
import type { OrgSpec } from '../kernel/spec.js'
import { compileRunSpecification, pinnedCompilationSchema } from './org-compiler.js'
import type { compileOrganization } from './org-compiler.js'

export const reorganizationInputSchema = z.strictObject({
  version: z.literal(1), evidenceProfile: digest,
  maximumChanges: z.number().int().min(1).max(reorganizationLimit),
  rules: z.array(reorganizationRuleSchema.extend({ compilation: pinnedCompilationSchema })).min(1).max(reorganizationLimit),
})
type ReorganizationInput = z.infer<typeof reorganizationInputSchema>

export const reorganizationRegistrySchema = z.strictObject({
  version: z.literal(1),
  plans: z.array(z.strictObject({ id: identifier, initial: orgSpecSchema, reorganization: reorganizationInputSchema })).min(1).max(16),
}).refine(registry => new Set(registry.plans.map(item => item.id)).size === registry.plans.length, 'Reorganization registry IDs must be unique.')

export function reorganizationEvidenceProfile(evidenceProfile: string, { from, afterPhase, trigger }: z.infer<typeof reorganizationRuleSchema>) {
  return hashJson({ version: 1, evidenceProfile, from, afterPhase, trigger })
}

export function compileReorganization(initial: OrgSpec, input: ReorganizationInput, availableRoutes?: ReadonlySet<string>): ReorganizationPlan {
  return inspectReorganizationCompilation(initial, input, availableRoutes).plan
}

export function inspectReorganizationCompilation(initial: OrgSpec, input: ReorganizationInput, availableRoutes?: ReadonlySet<string>,
  observe?: (rule: string, report: ReturnType<typeof compileOrganization>) => void) {
  const candidates = input.rules.reduce((total, rule) => total + rule.compilation.plan.candidates.length, 0)
  const reports: ReturnType<typeof compileOrganization>[] = []
  const rules = input.rules.map(({ compilation, ...rule }) => {
    const { plan, planHash } = compilation
    if (plan.evidenceProfile !== reorganizationEvidenceProfile(input.evidenceProfile, rule)) {
      throw new Error('The compilation must be calibrated for the exact reorganization source, phase and trigger.')
    }
    if (availableRoutes && plan.availableRoutes.some(route => !availableRoutes.has(route))) {
      throw new Error('The reorganization plan names unavailable routes.')
    }
    return { ...rule, ...compileRunSpecification(plan, planHash, candidates, report => { reports.push(report);observe?.(rule.id, report) }) }
  })
  const prepared: ReorganizationPlan = { version: 1, planHash: hashJson(input), maximumChanges: input.maximumChanges, rules }
  validateReorganizationPlan(initial, prepared)
  return { plan: prepared, reports }
}
