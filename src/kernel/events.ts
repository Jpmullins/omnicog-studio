import { z } from 'zod'
import { artifactSchema, digest, identifier, orgSpecSchema, summary, usageKeys, usageSchema } from './spec.js'
import { wptCount, wptSourceScope } from './wpt-scope.js'

export const evidenceSchema = z.strictObject({
  id: identifier,
  kind: z.enum(['document', 'computation', 'test', 'human-review']),
  artifactHash: digest,
  sourceHash: digest,
  finding: z.enum(['supports', 'contradicts', 'inconclusive']),
  summary,
})
export type EvidenceReceipt = z.infer<typeof evidenceSchema>

const memoryFactBase = z.strictObject({
  id: digest,
  subject: identifier,
})
const memoryReferences = {
  artifact: artifactSchema,
  journalHead: digest,
  sourceHash: digest,
}
const reportPolicyCount = z.number().int().min(0).max(100_000)
export const junitPolicySchema = z.strictObject({ minimumExecuted: reportPolicyCount.min(1), maximumFailed: reportPolicyCount })
export const sarifPolicySchema = z.strictObject({ maximumErrors: reportPolicyCount, maximumWarnings: reportPolicyCount })
export const npmPackageName = z.string().max(214).regex(/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i)
export const npmPackageVersion = z.string().max(128).regex(/^[0-9][0-9A-Za-z.+-]*$/)
export const npmNodeRange = z.string().trim().min(1).max(128).regex(/^[0-9A-Za-z.*+~^<>=| \t-]+$/)
const sarifResultCount = z.number().int().min(0).max(1024 * 100_000)
export const memoryFactSchema = z.discriminatedUnion('predicate', [
  memoryFactBase.extend({ predicate: z.literal('csv-integer-total'), column: z.string().min(1).max(120),
    value: z.string().max(44).regex(/^-?[0-9]+$/), ...memoryReferences }),
  memoryFactBase.extend({ predicate: z.literal('junit-tests'), policy: junitPolicySchema,
    counts: z.strictObject({ executed: reportPolicyCount, failed: reportPolicyCount, skipped: reportPolicyCount }), ...memoryReferences }),
  memoryFactBase.extend({ predicate: z.literal('sarif-findings'), policy: sarifPolicySchema,
    counts: z.strictObject({ runs: z.number().int().min(1).max(1024), errors: sarifResultCount, warnings: sarifResultCount }), ...memoryReferences }),
  memoryFactBase.extend({ predicate: z.literal('npm-node-engine-range'), packageName: npmPackageName, packageVersion: npmPackageVersion,
    nodeRange: npmNodeRange, ...memoryReferences }),
  memoryFactBase.extend({ predicate: z.literal('wpt-handoff-citation'), scope: wptSourceScope, nonpassing: wptCount, ...memoryReferences }),
])
export type MemoryFact = z.infer<typeof memoryFactSchema>

export const compilationReceiptSchema = z.strictObject({
  planHash: digest, reportHash: digest, specHash: digest,
  routing: z.strictObject({ policyHash: digest, context: identifier, learned: z.boolean() }).optional(),
})
export type CompilationReceipt = z.infer<typeof compilationReceiptSchema>

export const reorganizationTriggerSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('disagreement'), minimumPerSide: z.number().int().min(1).max(512) }),
  z.strictObject({ kind: z.literal('budget-burn'), unit: z.enum(usageKeys),
    plannedBasisPoints: z.number().int().min(0).max(9_999), excessBasisPoints: z.number().int().min(1).max(10_000) }),
])
export const reorganizationRuleSchema = z.strictObject({
  id: identifier, from: digest, afterPhase: identifier, trigger: reorganizationTriggerSchema,
})
export const reorganizationLimit = 8
export const reorganizationPlanSchema = z.strictObject({
  version: z.literal(1), planHash: digest,
  maximumChanges: z.number().int().min(1).max(reorganizationLimit),
  rules: z.array(reorganizationRuleSchema.extend({ spec: orgSpecSchema, compilation: compilationReceiptSchema }))
    .min(1).max(reorganizationLimit),
})
export type ReorganizationPlan = z.infer<typeof reorganizationPlanSchema>

const citedEvidence = z.array(identifier).max(64).refine(ids => new Set(ids).size === ids.length, 'Each citation must be unique.')
export const claimSchema = z.strictObject({ kind: z.literal('claim'), text: summary, evidence: citedEvidence })
export const assessmentSchema = z.strictObject({
  kind: z.literal('assessment'),
  verdict: z.enum(['approve', 'reject', 'abstain']),
  text: summary,
  evidence: citedEvidence,
})
export const submissionSchema = z.discriminatedUnion('kind', [claimSchema, assessmentSchema])
export type Submission = z.infer<typeof submissionSchema>
export const docketRulingSchema = z.enum(['uphold', 'inconclusive', 'dismiss-counterexample'])
export const operatorGuidanceSchema = z.strictObject({
  phase: identifier, operator: identifier, guidance: z.string().trim().min(1).max(1_024),
})
const viabilityCount = z.number().int().min(1).max(1024)
const viabilityUsage = z.number().int().min(1).max(100_000_000_000)
export const viabilitySignalsSchema = z.array(z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('phase-failures'), count: viabilityCount, limit: viabilityCount }),
  z.strictObject({ kind: z.literal('phase-dissent'), count: viabilityCount, limit: viabilityCount }),
  z.strictObject({ kind: z.literal('budget-burn'), unit: z.enum(usageKeys), spent: viabilityUsage, budget: viabilityUsage,
    basisPoints: z.number().int().min(1).max(10_000) }),
])).min(1).max(3)
export const decisionReasonSchema = z.enum(['quorum', 'degraded-quorum', 'counterexample', 'no-claim', 'insufficient-quorum', 'human-adjudication'])
export type DecisionReason = z.infer<typeof decisionReasonSchema>
export const degradedQuorumSchema = z.strictObject({
  expectedApprovals: z.number().int().min(2).max(1024), expectedFamilies: z.number().int().min(3).max(1024),
  unavailableFamilies: z.array(identifier).min(1).max(1024),
})
export const routeUnavailableSchema = z.enum(['provider-status', 'timeout', 'connection'])
export type RouteUnavailable = z.infer<typeof routeUnavailableSchema>
export const forkOriginSchema = z.strictObject({
  run: identifier,
  head: digest,
  sequence: z.number().int().positive(),
  rationale: summary,
})
export type ForkOrigin = z.infer<typeof forkOriginSchema>

const measuredCounter = z.number().int().min(0).max(100_000_000_000)
export const inferenceFailureSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('provider-http'), status: z.number().int().min(300).max(599) }),
  z.strictObject({ kind: z.enum(['connection', 'timeout', 'invalid-provider-response', 'execution-error', 'missing-metering',
    'incomplete-model-output', 'invalid-model-output', 'interrupted', 'unconfirmed-dispatch', 'budget-overrun']) }),
])
export type InferenceFailure = z.infer<typeof inferenceFailureSchema>

export const inferenceReceiptSchema = z.strictObject({
  provider: identifier,
  model: z.string().trim().min(1).max(256),
  providerRequestId: z.string().min(1).max(256).optional(),
  executor: z.strictObject({ instanceId: z.uuid(), taskId: z.string().min(1).max(256) }).optional(),
  requestHash: digest,
  responseHash: digest.optional(),
  failure: inferenceFailureSchema.optional(),
  durationMs: measuredCounter,
  reasoningTokens: measuredCounter.optional(),
  cachedTokens: measuredCounter.optional(),
})
export type InferenceReceipt = z.infer<typeof inferenceReceiptSchema>
const inferenceResult = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('report'), submission: submissionSchema }),
  z.strictObject({ kind: z.literal('failure'), reason: summary, unavailable: routeUnavailableSchema.optional() }),
  z.strictObject({ kind: z.literal('interrupted') }),
])

export const orgEventSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('run.opened'), spec: orgSpecSchema, artifact: artifactSchema, objective: summary,
    configurationHash: digest.optional(), compilation: compilationReceiptSchema.optional(),
    reorganization: reorganizationPlanSchema.optional(), forkMode: z.literal('reconfigure-at-cutoff').optional(),
    memory: z.array(memoryFactSchema).max(256).optional(), forkedFrom: forkOriginSchema.optional() }),
  z.strictObject({ type: z.literal('evidence.recorded'), receipt: evidenceSchema, role: identifier.optional() }),
  z.strictObject({ type: z.literal('input.checked'), receipt: evidenceSchema }),
  z.strictObject({ type: z.literal('role.submitted'), role: identifier, submission: submissionSchema }),
  z.strictObject({ type: z.literal('role.failed'), role: identifier, reason: summary }),
  z.strictObject({ type: z.literal('phase.closed'), phase: identifier, reorganization: identifier.optional() }),
  z.strictObject({ type: z.literal('fork.configured'), spec: orgSpecSchema }),
  z.strictObject({ type: z.literal('budget.reserved'), id: identifier, role: identifier, limit: usageSchema, requestHash: digest.optional() }),
  z.strictObject({ type: z.literal('budget.settled'), id: identifier, usage: usageSchema, accounting: z.enum(['measured', 'conservative', 'unstarted']) }),
  z.strictObject({ type: z.literal('inference.completed'), id: identifier, usage: usageSchema,
    accounting: z.enum(['measured', 'conservative', 'unstarted']), receipt: inferenceReceiptSchema, result: inferenceResult }),
  z.strictObject({ type: z.literal('run.paused'), reason: summary }),
  operatorGuidanceSchema.extend({ type: z.literal('run.steered') }),
  z.strictObject({ type: z.literal('viability.paused'), phase: identifier, signals: viabilitySignalsSchema }),
  z.strictObject({ type: z.literal('run.resumed') }),
  z.strictObject({ type: z.literal('run.canceled'), reason: summary }),
  z.strictObject({ type: z.literal('docket.resolved'), docket: digest, operator: identifier,
    ruling: docketRulingSchema, rationale: summary }),
])

export type OrgEvent = z.infer<typeof orgEventSchema>
