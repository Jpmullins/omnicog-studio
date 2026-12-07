import { z } from 'zod'
import { digest, identifier, usageSchema } from '../kernel/spec.js'
import type { Usage } from '../kernel/spec.js'
export const adaptiveImportBytes = 16 * 1024 * 1024
export const adaptiveReviewLimits = 'Checks the supplied plan, pinned hashes, reported calibration counts, statistical qualification and permitted charter changes. It does not authenticate an experiment, inspect the underlying dataset, prove model independence or guarantee real-world error rates. Changes to the saved charter or run allocation require a matching plan. Execution caps and pricing are not independently authenticated by this calibration input. Launch checks the current allocation and connections again.'
export type AdaptiveCharterReview = {
  nodeId: string; name: string; revision: number; state: 'off' | 'valid' | 'invalid'; inputHash: string;
  initialSpecHash?: string; planHash?: string; maximumChanges?: number; candidateCount?: number; problem?: string; limits: string;
  rejections?: { rule: string; name: string; reasons: string[]; falseApprovalUpper?: number; falseRejectionUpper?: number }[]; rejectionCount?: number;
  rules: {
    id: string; sourceHash: string; targetHash: string; after: string; trigger: string; candidateCount: number;
    frozenPhases: number; frozenWork: { label: string; kind: string; participants: number }[];
    future: { id: string; label: string; kind: string; participants: number; visibility: string; deliberation: string }[];
    retired: string[]; retiredCount: number; sourceBudget: Usage; targetBudget: Usage;
    criteria: { falseApproval: number; falseRejection: number; p95LatencyMs: number; alpha: number };
    calibration: { workload: string; datasetHash: string; clean: { count: number; errors: number }; flawed: { count: number; errors: number };
      falseApprovalUpper: number; falseRejectionUpper: number; p95LatencyMs: number; meanCostMicros: number };
  }[]
}

/** Validate saved results before presenting them as application-checked facts in chat. */
const count = z.number().int().nonnegative()
const boundedText = z.string().max(8000)
const phase = z.object({ label: boundedText, kind: z.enum(['draft', 'review', 'falsify']), participants: count })
const cohort = z.object({ count, errors: count })
export const adaptiveCharterReviewSchema: z.ZodType<AdaptiveCharterReview> = z.object({
  nodeId: identifier, name: boundedText, revision: count, state: z.enum(['off', 'valid', 'invalid']), inputHash: digest,
  initialSpecHash: digest.optional(), planHash: digest.optional(), maximumChanges: count.optional(), candidateCount: count.optional(), problem: boundedText.optional(), limits: boundedText,
  rejections: z.array(z.object({ rule: identifier, name: boundedText, reasons: z.array(boundedText).max(32), falseApprovalUpper: z.number().finite().optional(), falseRejectionUpper: z.number().finite().optional() })).max(16).optional(), rejectionCount: count.optional(),
  rules: z.array(z.object({ id: identifier, sourceHash: digest, targetHash: digest, after: boundedText, trigger: boundedText, candidateCount: count,
    frozenPhases: count, frozenWork: z.array(phase).max(256), future: z.array(phase.extend({ id: identifier, visibility: boundedText, deliberation: boundedText })).max(256),
    retired: z.array(boundedText).max(8), retiredCount: count, sourceBudget: usageSchema, targetBudget: usageSchema,
    criteria: z.object({ falseApproval: z.number().min(0).max(1), falseRejection: z.number().min(0).max(1), p95LatencyMs: z.number().nonnegative(), alpha: z.number().min(0).max(1) }),
    calibration: z.object({ workload: boundedText, datasetHash: digest, clean: cohort, flawed: cohort, falseApprovalUpper: z.number().min(0).max(1), falseRejectionUpper: z.number().min(0).max(1), p95LatencyMs: z.number().nonnegative(), meanCostMicros: z.number().nonnegative() })
  })).max(16)
}).refine(report => report.state !== 'valid' || !!(report.planHash && report.initialSpecHash && report.maximumChanges && report.rules.length), 'A valid saved adaptive result needs its pins, rules and change limit.')
export function savedAdaptiveReview(details: string): AdaptiveCharterReview | undefined {
  if (details.length > 1000000) return
  try { const parsed = JSON.parse(details);const result = adaptiveCharterReviewSchema.safeParse(parsed?.adaptive);return result.success ? result.data : undefined } catch { return }
}
