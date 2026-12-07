import { z } from 'zod'
import { binomialUpper } from '../bench/statistics.js'
import { hashJson } from '../kernel/canonical.js'
import type { CompilationReceipt } from '../kernel/events.js'
import { digest, identifier, orgSpecSchema, usageKeys, usageSchema } from '../kernel/spec.js'
import { charterPolicySchema, chooseCharterPolicy } from './org-policy.js'

const risk = z.number().min(0).max(1)
const total = z.number().int().min(1).max(100_000)
const cohort = z.strictObject({ count: total, errors: z.number().int().nonnegative() })
  .refine(samples => samples.errors <= samples.count)
export const orgCompilationSchema = z.strictObject({
  version: z.literal(1),
  workload: identifier,
  evidenceProfile: digest,
  availableRoutes: z.array(identifier).min(1).max(1024),
  budget: usageSchema,
  maxP95LatencyMs: z.number().int().positive(),
  maxFalseApproval: risk,
  maxFalseRejection: risk,
  routing: z.strictObject({ policy: charterPolicySchema, policyHash: digest, featureProfile: digest, context: identifier }).optional(),
  candidates: z.array(z.strictObject({
    spec: orgSpecSchema,
    calibration: z.strictObject({
      specHash: digest,
      workload: identifier,
      evidenceProfile: digest,
      datasetHash: digest,
      clean: cohort,
      flawed: cohort,
      p95LatencyMs: z.number().int().nonnegative(),
      meanCostMicros: z.number().nonnegative().max(100_000_000_000),
    }).optional(),
  })).min(1).max(256),
})
type Compilation = z.infer<typeof orgCompilationSchema>
export const pinnedCompilationSchema = z.strictObject({ plan: orgCompilationSchema, planHash: digest })

export function compileOrganization(plan: Compilation, confidenceFamilySize?: number) {
  const routing = plan.routing
  if (routing && (hashJson(routing.policy) !== routing.policyHash || routing.policy.featureProfile !== routing.featureProfile)) {
    throw new Error('The learned policy does not match the pinned digest and feature profile.')
  }
  if (routing?.policy.trainingWorkloads.includes(plan.workload)) {
    throw new Error('Use a target workload outside the learned policy training families.')
  }
  // An adaptive decision can select any candidate. Control the family-wise error across both risk bounds.
  const simultaneous = confidenceFamilySize !== undefined || routing !== undefined
  const alpha = simultaneous ? 0.05 / (2 * Math.max(confidenceFamilySize ?? 0, plan.candidates.length)) : 0.05
  const routes = new Set(plan.availableRoutes)
  const ranked = plan.candidates.map(({ spec, calibration }) => {
    const specHash = hashJson(spec)
    const reasons: string[] = []
    if (usageKeys.some(key => spec.budget[key] > plan.budget[key])) reasons.push('budget')
    if (spec.roles.some(role => !routes.has(role.route))) reasons.push('unavailable-route')
    if (!calibration || calibration.specHash !== specHash || calibration.workload !== plan.workload
      || calibration.evidenceProfile !== plan.evidenceProfile) {
      return { id: spec.id, specHash, reasons: [...reasons, 'calibration'] }
    }
    const falseApprovalUpper95 = binomialUpper(calibration.flawed.errors, calibration.flawed.count, alpha)
    const falseRejectionUpper95 = binomialUpper(calibration.clean.errors, calibration.clean.count, alpha)
    if (falseApprovalUpper95 > plan.maxFalseApproval) reasons.push('false-approval')
    if (falseRejectionUpper95 > plan.maxFalseRejection) reasons.push('false-rejection')
    if (calibration.p95LatencyMs > plan.maxP95LatencyMs) reasons.push('latency')
    return { id: spec.id, specHash, reasons, datasetHash: calibration.datasetHash,
      falseApprovalUpper95, falseRejectionUpper95, meanCostMicros: calibration.meanCostMicros, p95LatencyMs: calibration.p95LatencyMs }
  })
  if (simultaneous && new Set(ranked.map(candidate => candidate.specHash)).size !== ranked.length) {
    throw new Error('Provide a single calibration per charter candidate.')
  }
  const candidates = ranked.flatMap((candidate, index) => candidate.reasons.length ? []
    : [{ candidate, spec: plan.candidates[index].spec }])
  candidates.sort((a, b) => a.candidate.meanCostMicros! - b.candidate.meanCostMicros!
    || a.candidate.p95LatencyMs! - b.candidate.p95LatencyMs!
    || a.candidate.falseApprovalUpper95! - b.candidate.falseApprovalUpper95!
    || (a.candidate.specHash < b.candidate.specHash ? -1 : a.candidate.specHash > b.candidate.specHash ? 1 : 0))
  const learned = routing && chooseCharterPolicy(routing.policy, routing.context, new Set(candidates.map(({ candidate }) => candidate.specHash)))
  const selection = candidates.find(({ candidate }) => candidate.specHash === learned) ?? candidates[0]
  return { version: 1 as const, planHash: hashJson(plan), assessed: ranked,
    result: selection ? 'selected' as const : 'no-qualified-candidate' as const,
    ...(simultaneous && { calibrationAlpha: alpha }),
    ...(routing && { routing: { policyHash: routing.policyHash, context: routing.context, learned: learned !== undefined } }),
    selection: selection && { spec: selection.spec, specHash: selection.candidate.specHash } }
}

export function compileRunSpecification(plan: Compilation, expectedPlanHash: string, confidenceFamilySize?: number,
  observe?: (report: ReturnType<typeof compileOrganization>) => void) {
  if (hashJson(plan) !== expectedPlanHash) throw new Error('The compilation plan differs from its pinned digest.')
  const report = compileOrganization(plan, confidenceFamilySize)
  observe?.(structuredClone(report))
  if (!report.selection) throw new Error('No charter qualifies for execution under the compilation plan.')
  const compilation: CompilationReceipt = {
    planHash: expectedPlanHash, reportHash: hashJson(report), specHash: report.selection.specHash, routing: report.routing,
  }
  return { spec: report.selection.spec, compilation }
}
