import { z } from 'zod'
import { inferenceFailureSchema } from '../kernel/events.js'
import { digest, identifier, usageSchema } from '../kernel/spec.js'
import { actions } from './memory-environment.js'

export const memoryCallReceiptSchema = z.strictObject({
  usage: usageSchema, measured: z.boolean(), requestHash: digest, responseHash: digest.optional(),
  providerRequestId: z.string().optional(),
  failure: inferenceFailureSchema.optional(),
  judgment: z.strictObject({ action: z.enum(actions), reason: z.string().trim().min(1).max(240).optional() }).optional(),
  assignment: z.strictObject({ route: identifier, model: z.string(), revision: z.string().regex(/^[a-f0-9]{40}$/) }).optional(),
})
export type MemoryCallReceipt = z.infer<typeof memoryCallReceiptSchema>
