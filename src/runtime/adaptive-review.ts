import { hashJson } from '../kernel/canonical.js'
import type { OrgSpec } from '../kernel/spec.js'
import type { AdaptiveCharterReview } from '../shared/adaptive-charter.js'
import { adaptiveReviewLimits } from '../shared/adaptive-charter.js'
import { inspectReorganizationCompilation, reorganizationInputSchema } from './org-reorganization.js'

export type AdaptiveReviewInput = { initial: OrgSpec; input: unknown; nodeId: string; name: string; revision: number }
const unitNames = { inputTokens: 'input tokens', outputTokens: 'output tokens', inferenceCalls: 'model calls', toolCalls: 'tool calls', costMicros: 'configured cost' }
const kindNames = { draft: 'Drafting', review: 'Review', falsify: 'Falsification' }
export function inspectAdaptiveCharter(value: AdaptiveReviewInput) {
  const base = { nodeId: value.nodeId, name: value.name, revision: value.revision, inputHash: hashJson(value.input), initialSpecHash: hashJson(value.initial), limits: adaptiveReviewLimits }
  const rejections: NonNullable<AdaptiveCharterReview['rejections']> = []
  try {
    const input = reorganizationInputSchema.parse(value.input)
    const names = new Map(input.rules.flatMap(rule => rule.compilation.plan.candidates.map(candidate => [hashJson(candidate.spec), candidate.spec.name] as const)))
    const { plan, reports } = inspectReorganizationCompilation(value.initial, input, new Set(value.initial.roles.map(role => role.route)), (rule, report) => {
      for (const candidate of report.assessed) if (candidate.reasons.length) rejections.push({ rule, name: names.get(candidate.specHash) ?? candidate.id,
        reasons: candidate.reasons, falseApprovalUpper: candidate.falseApprovalUpper95, falseRejectionUpper: candidate.falseRejectionUpper95 })
    })
    const bindings = new Map(value.initial.roles.map(role => [role.id, hashJson(role)]))
    for (const rule of plan.rules) for (const role of rule.spec.roles) if (bindings.get(role.id) !== hashJson(role)) {
      throw new Error('Adaptive charters must retain agent bindings from the executed organization. Define and calibrate matching agents before importing this plan.')
    }
    const catalog = new Map([[hashJson(value.initial), value.initial], ...plan.rules.map(rule => [hashJson(rule.spec), rule.spec] as const)])
    const rules = plan.rules.map((rule, index) => {
      const source = catalog.get(rule.from)!, at = source.phases.findIndex(phase => phase.id === rule.afterPhase)
      const report = reports[index], selected = report.assessed.find(candidate => candidate.specHash === rule.compilation.specHash)!
      const supplied = input.rules[index].compilation.plan
      const calibration = supplied.candidates.find(candidate => hashJson(candidate.spec) === rule.compilation.specHash)!.calibration!
      const retained = new Set(rule.spec.roles.map(role => role.id)), retired = source.roles.filter(role => !retained.has(role.id))
      const trigger = rule.trigger.kind === 'disagreement' ? `At least ${rule.trigger.minimumPerSide} approve and ${rule.trigger.minimumPerSide} reject assessments in that phase.`
        : `Settled ${unitNames[rule.trigger.unit]} reach ${(rule.trigger.plannedBasisPoints + rule.trigger.excessBasisPoints) / 100}% of the source allocation (${rule.trigger.plannedBasisPoints / 100}% planned plus ${rule.trigger.excessBasisPoints / 100}% excess).`
      const kind = source.phases[at].kind, kindIndex = source.phases.slice(0, at + 1).filter(phase => phase.kind === kind).length
      return { id: rule.id, sourceHash: rule.from, targetHash: rule.compilation.specHash, after: `overall phase ${at + 1} · ${kindNames[kind]} phase ${kindIndex}`, trigger,
        candidateCount: supplied.candidates.length, frozenPhases: at + 1,
        frozenWork: source.phases.slice(0, at + 1).map((phase, index) => ({ label: `Phase ${index + 1} · ${kindNames[phase.kind]}`, kind: phase.kind, participants: phase.participants.length })),
        future: rule.spec.phases.slice(at + 1).map((phase, index) => ({ id: phase.id, label: `Phase ${at + index + 2} · ${kindNames[phase.kind]}`, kind: phase.kind,
          participants: phase.participants.length, visibility: phase.visibility, deliberation: phase.deliberation ?? 'independent' })),
        retired: retired.slice(0, 8).map(role => role.name), retiredCount: retired.length, sourceBudget: source.budget, targetBudget: rule.spec.budget,
        criteria: { falseApproval: supplied.maxFalseApproval, falseRejection: supplied.maxFalseRejection, p95LatencyMs: supplied.maxP95LatencyMs, alpha: report.calibrationAlpha! },
        calibration: { workload: calibration.workload, datasetHash: calibration.datasetHash, clean: calibration.clean, flawed: calibration.flawed,
          falseApprovalUpper: selected.falseApprovalUpper95!, falseRejectionUpper: selected.falseRejectionUpper95!, p95LatencyMs: calibration.p95LatencyMs, meanCostMicros: calibration.meanCostMicros } }
    })
    const review: AdaptiveCharterReview = { ...base, state: 'valid', planHash: plan.planHash, maximumChanges: plan.maximumChanges,
      candidateCount: input.rules.reduce((sum, rule) => sum + rule.compilation.plan.candidates.length, 0), rules }
    return { review, input }
  } catch (error) {
    const problem = error instanceof Error && 'issues' in error && Array.isArray(error.issues)
      ? error.issues.slice(0, 3).map((issue: { message: string }) => issue.message).join(' ')
      : error instanceof Error ? error.message : 'This adaptive plan could not be checked.'
    const review: AdaptiveCharterReview = { ...base, state: 'invalid', rules: [], problem,
      ...(rejections.length && { rejections: rejections.slice(0, 16), rejectionCount: rejections.length }) }
    return { review }
  }
}
