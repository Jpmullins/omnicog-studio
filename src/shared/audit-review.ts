import { z } from 'zod'
import { digest, identifier } from '../kernel/spec.js'
import type { Usage } from '../kernel/spec.js'
import type { EvidenceReceipt } from '../kernel/events.js'
export const auditReviewLimit = 64 * 1024 * 1024
export const auditPageSize = 20
export const auditReviewCommand = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('open'), id: z.uuid(), text: z.string().min(1).max(auditReviewLimit), expectedHash: digest.optional() }),
  z.strictObject({ type: z.literal('detail'), id: z.uuid(), stepId: identifier, page: z.number().int().min(0).max(25000).default(0), query: z.string().max(200).default('') }),
  z.strictObject({ type: z.literal('close'), id: z.uuid() }),
])
export type AuditReviewCommand = z.infer<typeof auditReviewCommand>
export type AuditUnitSummary = { id: string; name: string; path?: string[]; status: string; decision?: string; skipped?: string; error?: boolean; records: number }
export type AuditSummary = { hash: string; organization: string; revision: number; workflow: string; workflowState: string; startedAt: string; units: AuditUnitSummary[]; limits: string }
export type AuditEntry = { sequence: number; at: number; kind: 'report' | 'failure' | 'ruling' | 'guidance' | 'phase' | 'control' | 'charter'; label: string; person?: string; model?: string; phase?: string; text: string; evidence?: string[] }
export type AuditDetail = { stepId: string; name: string; objective: string; status: string; decision?: string; reason?: string; skipped?: string; error?: string;
  spent?: Usage; budget: Usage; sourceText: string; deliveredText: string; sourceHash: string; head: string | null; stepBinding: string;
  checks: EvidenceReceipt[]; handoffs: { stepId: string; name: string; gate: string; sharing: string }[];
  rules: { approvals: number; families: number; evidenceRequired: boolean; humanReview: string; phases: { name: string; participants: number; visibility: string; deliberation: string }[];
    councils: { name: string; approvals: number; families: number }[] };
  page: number; pages: number; matched: number; total: number; entries: AuditEntry[] }
export type AuditReviewReply = { summary?: AuditSummary; detail?: AuditDetail; canceled?: boolean }
