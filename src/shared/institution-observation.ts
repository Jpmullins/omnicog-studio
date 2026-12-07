import { z } from 'zod'
import { decisionReasonSchema, degradedQuorumSchema, docketRulingSchema, forkOriginSchema, memoryFactSchema, operatorGuidanceSchema, viabilitySignalsSchema } from '../kernel/events.js'
import { degradedQuorumPolicySchema, draftSourcesSchema, phaseVisibilitySchema } from '../kernel/spec.js'

const timestamp = z.number().int().min(0).max(8_640_000_000_000_000)
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const id = z.string().min(1).max(96)
const counts = z.strictObject({
  inputTokens: z.number().int().nonnegative(), outputTokens: z.number().int().nonnegative(),
  costMicros: z.number().int().nonnegative(), inferenceCalls: z.number().int().nonnegative(),
  toolCalls: z.number().int().nonnegative(),
})
const artifact = z.strictObject({ ref: z.string().min(1).max(2048), sha256: digest })
const approvalRule = z.strictObject({
  minimumApprovals: z.number().int().positive(), minimumFamilies: z.number().int().positive(), requireSupportingEvidence: z.boolean(),
  humanReview: z.enum(['counterexample', 'nonapproval']).optional(),
  degradedQuorum: degradedQuorumPolicySchema.optional(),
})
const phases = z.array(z.strictObject({
  id, kind: z.enum(['draft', 'review', 'falsify']), visibility: phaseVisibilitySchema,
  draftSources: draftSourcesSchema.optional(),
  participants: z.number().int().positive(), openedAt: timestamp.optional(), closedAt: timestamp.optional(),
})).min(1).max(32)
export const institutionObservationSchema = z.strictObject({
  startedAt: timestamp,
  journalHead: digest,
  specHash: digest,
  artifact,
  forkedFrom: forkOriginSchema.optional(),
  approvalRule,
  phases,
  budget: counts,
  charterHistory: z.array(z.strictObject({ until: timestamp, specHash: digest, approvalRule, phases, budget: counts })).max(64).optional(),
  spending: z.array(z.strictObject({ at: timestamp, total: counts })).max(200_000),
  memory: z.array(memoryFactSchema).max(256),
  evidence: z.array(z.strictObject({
    id, at: timestamp, kind: z.enum(['document', 'computation', 'test', 'human-review']),
    finding: z.enum(['supports', 'contradicts', 'inconclusive']),
    summary: z.string().min(1).max(16_384), sourceHash: digest, independentCheck: z.boolean(),
  })).max(50_000),
  citations: z.array(z.strictObject({
    sequence: z.number().int().positive(), at: timestamp, phase: id, participant: z.string().min(1).max(160),
    disposition: z.enum(['claim', 'approve', 'reject', 'abstain']), evidence: z.array(id).min(1).max(64),
  })).max(32_768).optional(),
  dissent: z.array(z.strictObject({
    sequence: z.number().int().positive(), at: timestamp, reviewer: z.string().min(1).max(160),
    verdict: z.enum(['reject', 'abstain']), text: z.string().min(1).max(16_384), evidence: z.array(id).max(64),
  })).max(32_768),
  steering: z.array(operatorGuidanceSchema.extend({ sequence: z.number().int().positive(), at: timestamp })).max(31).optional(),
  viabilityPauses: z.array(z.strictObject({ sequence: z.number().int().positive(), at: timestamp, phase: id, signals: viabilitySignalsSchema }))
    .max(65).optional(),
  docket: z.strictObject({
    id: digest, openedAt: timestamp, verdict: z.enum(['rejected', 'inconclusive']), evidence: z.array(id).max(65_536),
    canceledAt: timestamp.optional(),
    resolution: z.strictObject({ at: timestamp, operator: id, rationale: z.string().min(1).max(16_384), ruling: docketRulingSchema }).optional(),
  }).optional(),
  decision: z.strictObject({
    at: timestamp,
    verdict: z.enum(['approved', 'rejected', 'inconclusive']),
    reason: decisionReasonSchema,
    approvals: z.number().int().nonnegative(), families: z.number().int().nonnegative(), evidence: z.array(id).max(65_536),
    degradedQuorum: degradedQuorumSchema.optional(),
  }).optional(),
})
export type InstitutionObservation = z.infer<typeof institutionObservationSchema>

export function institutionAt(observation: InstitutionObservation, time: number): InstitutionObservation {
  const previous = observation.charterHistory?.find(entry => time < entry.until)
  const charter = previous ?? observation
  return {
    ...observation,
    specHash: charter.specHash, approvalRule: charter.approvalRule, budget: charter.budget,
    charterHistory: observation.charterHistory?.filter(entry => entry.until <= time),
    phases: charter.phases.map(phase => ({ ...phase,
      openedAt: phase.openedAt !== undefined && phase.openedAt <= time ? phase.openedAt : undefined,
      closedAt: phase.closedAt !== undefined && phase.closedAt <= time ? phase.closedAt : undefined,
    })),
    memory: time >= observation.startedAt ? observation.memory : [],
    forkedFrom: time >= observation.startedAt ? observation.forkedFrom : undefined,
    evidence: observation.evidence.filter(item => item.at <= time),
    citations: observation.citations?.filter(item => item.at <= time),
    dissent: observation.dissent.filter(item => item.at <= time),
    steering: observation.steering?.filter(item => item.at <= time),
    viabilityPauses: observation.viabilityPauses?.filter(item => item.at <= time),
    spending: observation.spending.filter(item => item.at <= time),
    docket: observation.docket && observation.docket.openedAt <= time ? {
      ...observation.docket,
      canceledAt: observation.docket.canceledAt !== undefined && observation.docket.canceledAt <= time ? observation.docket.canceledAt : undefined,
      resolution: observation.docket.resolution && observation.docket.resolution.at <= time ? observation.docket.resolution : undefined,
    } : undefined,
    decision: observation.decision && observation.decision.at <= time ? observation.decision : undefined,
  }
}
