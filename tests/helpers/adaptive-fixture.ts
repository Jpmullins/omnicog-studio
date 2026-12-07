import { hashJson } from "@omnicog/core/kernel/canonical"
import { orgSpecSchema } from "@omnicog/core/kernel/spec"
import { compileSociety, societySchema } from '../../src/shared/society.js'
import { orgCompilationSchema } from "@omnicog/core/runtime/org-compiler"
import { reorganizationEvidenceProfile, reorganizationInputSchema } from "@omnicog/core/runtime/org-reorganization"

/** Supplied counts below are explicitly synthetic test data, not experiments. */
export function adaptiveFixture(providerId = 'local', candidates = 1, longInstructions = false, model = 'fixture-model') {
  const budget = { inputTokens: 200000, outputTokens: 20000, inferenceCalls: 10, toolCalls: 2, costMicros: 1000 }
  const society = societySchema.parse({ version: 1, id: 'adaptive-fixture', name: 'Synthetic adaptive fixture', revision: 0, links: [], nodes: [
    { id: 'root', name: 'Company', kind: 'company', budget },
    { id: 'lab', parentId: 'root', name: 'Calibration lab', kind: 'team', policy: { rounds: 2 }, kernel: { safetyGate: true },
      analysis: { safety: { initial: 'safe', states: [{ id: 'safe', name: 'Safe test state', owner: 'institution', unsafe: false, next: ['safe'] }] } } },
    ...['author', 'review-a', 'review-b'].map((id, index) => ({ id, parentId: 'lab', name: id, kind: 'agent',
      purpose: longInstructions ? 'p'.repeat(3000) : 'Synthetic fixture role',
      agent: { providerId, role: index ? 'reviewer' : 'author', family: index ? 'review' : 'work', instruction: longInstructions ? 'i'.repeat(3000) : 'Evaluate the supplied evidence.' } })),
  ] })
  const providers = [{ id: providerId, kind: 'compatible', model }]
  const initial = compileSociety(society, 'lab', providers), evidenceProfile = hashJson('synthetic adaptive calibration input')
  const rule = { id: 'split-review', from: hashJson(initial), afterPhase: initial.phases[1].id, trigger: { kind: 'disagreement' as const, minimumPerSide: 1 } }
  const profile = reorganizationEvidenceProfile(evidenceProfile, rule)
  const plan = orgCompilationSchema.parse({ version: 1, workload: 'synthetic-adaptive-calibration', evidenceProfile: profile,
    availableRoutes: [providerId], budget, maxP95LatencyMs: 5000, maxFalseApproval: .1, maxFalseRejection: .1,
    candidates: Array.from({ length: candidates }, (_, index) => {
      const spec = orgSpecSchema.parse({ ...initial, name: initial.name + ' candidate ' + (index + 1), budget: { ...budget, inferenceCalls: 8 },
        phases: [...initial.phases.slice(0, 2), { ...initial.phases[2], id: 'extra-review-' + index }] })
      return { spec, calibration: { specHash: hashJson(spec), workload: 'synthetic-adaptive-calibration', evidenceProfile: profile,
        datasetHash: hashJson({ syntheticFixture: true, candidate: index }), clean: { count: 10000, errors: 0 }, flawed: { count: 10000, errors: 0 },
        p95LatencyMs: 10, meanCostMicros: index + 1 } }
    }) })
  const input = reorganizationInputSchema.parse({ version: 1, evidenceProfile, maximumChanges: 1, rules: [{ ...rule, compilation: { plan, planHash: hashJson(plan) } }] })
  return { society, providers, initial, input }
}
