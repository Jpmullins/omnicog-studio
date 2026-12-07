import { z } from 'zod'
import { identifier } from '../kernel/spec.js'

export const resourceParticipation = z.strictObject({
  demand: z.number().int().min(0).max(100_000).optional(),
  representative: identifier.optional(),
  specialistSavings: z.number().int().min(1).max(100_000).optional(),
})
