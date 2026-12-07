import { z } from 'zod'
import { digest, identifier } from "@omnicog/core/kernel/spec"
import { constructionReceipt } from './construction-receipt.js'

export const workLaunch = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('workflow'), target: identifier }),
  z.strictObject({ kind: z.literal('decision'), target: identifier, objective: z.string().trim().min(1).max(12000),
    csvTotal: z.strictObject({ column: z.string().trim().min(1).max(120), expected: z.string().max(40).regex(/^-?(0|[1-9][0-9]*)$/) }).optional() }),
])
export const workExecution = z.strictObject({ revision: z.number().int().nonnegative(), bindingHash: digest, state: z.string().min(1).max(40), error: z.string().max(2000).optional(), verdict: z.string().max(40).optional() })
export const assistantWork = z.strictObject({
  title: z.string().max(160), id: z.uuid(), sessionId: z.uuid(), societyId: identifier, providerId: z.string().min(1).max(100), intentHash: digest,
  originalRequest: z.string().min(1).max(12000).optional(), instruction: z.string().trim().min(1).max(12000), focusId: identifier.optional(), scopeRoot: identifier.optional(), launch: workLaunch,
  artifactText: z.string().min(1).max(200000), sourceHash: digest,
  state: z.enum(['creating', 'constructing', 'dispatching', 'executing', 'paused', 'blocked', 'interrupted', 'complete', 'canceled']),
  checkpoint: z.enum(['build', 'launch', 'execution']), buildId: identifier.optional(), buildRequestId: z.uuid(),
  initialRevision: z.number().int().nonnegative().optional(), expectedRevision: z.number().int().nonnegative().optional(),
  construction: constructionReceipt.optional(), execution: workExecution.optional(), error: z.string().max(2000).optional(),
  createdAt: z.string().max(100), updatedAt: z.string().max(100),
})
export type AssistantWork = z.infer<typeof assistantWork>
export type WorkLaunch = z.infer<typeof workLaunch>
export type WorkExecution = z.infer<typeof workExecution>
export type WorkSummary = Omit<AssistantWork, 'instruction' | 'originalRequest' | 'artifactText' | 'sourceHash' | 'intentHash' | 'providerId' | 'focusId' | 'buildRequestId'>
export function workSummary({ originalRequest: _original, instruction: _instruction, artifactText: _source, sourceHash: _hash, intentHash: _intent, providerId: _provider, focusId: _focus, buildRequestId: _buildRequest, ...summary }: AssistantWork): WorkSummary { return summary }
