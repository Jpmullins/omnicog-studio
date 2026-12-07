import { z } from 'zod'
import { docketRulingSchema, operatorGuidanceSchema } from '../kernel/events.js'
import { digest, identifier, summary } from '../kernel/spec.js'
import type { Observation } from './observation.js'

export const institutionRunStatus = z.enum(['queued', 'running', 'paused', 'awaiting-adjudication', 'complete', 'canceled', 'budget-breached', 'failed'])
export const institutionPermissionSchema = z.enum(['read', 'submit', 'operate', 'rule', 'certify'])
const calibrationCount = z.number().int().nonnegative()
const calibrationWindow = z.object({
  window: calibrationCount, current: z.object({ count: calibrationCount, errors: calibrationCount }),
  previous: z.object({ count: calibrationCount, errors: calibrationCount }),
})
const calibrationGroup = z.object({ received: calibrationCount, pending: calibrationCount,
  latest: calibrationWindow.nullable(), firstAlert: calibrationWindow.nullable() })
export const institutionRunSchema = z.object({
  id: identifier, status: institutionRunStatus, head: digest.optional(), phase: identifier.optional(),
  name: z.string().min(1).max(160).optional(),
  futurePhases: z.array(identifier).max(31).optional(), error: summary.optional(),
  pendingAction: z.enum(['pause', 'cancel']).optional(), docket: z.object({ id: digest }).optional(),
  calibration: z.object({ profile: identifier, state: z.enum(['collecting', 'clear', 'drifted']), blocked: z.boolean(),
    windowSize: calibrationCount, groups: z.object({ clean: calibrationGroup, flawed: calibrationGroup }),
  }).optional(),
})
export const institutionRunPageSchema = z.object({
  runs: z.array(institutionRunSchema).max(25), next: z.string().regex(/^[1-9][0-9]{0,14}$/).nullable(),
  operator: identifier.optional(), permissions: z.array(institutionPermissionSchema).max(5).optional(),
})
export const institutionControlCommand = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('connect'), port: z.number().int().min(1).max(65535).optional(), token: z.string().regex(/^[\x21-\x7e]{32,1024}$/) }),
  z.strictObject({ type: z.literal('disconnect') }),
  z.strictObject({ type: z.literal('list'), before: z.string().regex(/^[1-9][0-9]{0,14}$/).optional() }),
  z.strictObject({ type: z.literal('read'), id: identifier, knownHead: digest.optional() }),
  z.strictObject({ type: z.literal('launch'), key: identifier, configuration: z.string().min(2).max(1_000_000) }),
  z.strictObject({ type: z.literal('control'), id: identifier, action: z.enum(['pause', 'resume', 'cancel']) }),
  operatorGuidanceSchema.extend({ type: z.literal('steer'), id: identifier, key: identifier, head: digest }),
  z.strictObject({ type: z.literal('rule'), id: identifier, key: identifier, head: digest, docket: digest,
    operator: identifier, ruling: docketRulingSchema, rationale: summary }),
])

export type InstitutionControlCommand = z.infer<typeof institutionControlCommand>
export type InstitutionPermission = z.infer<typeof institutionPermissionSchema>
export type InstitutionRun = z.infer<typeof institutionRunSchema>
export type InstitutionRunPage = z.infer<typeof institutionRunPageSchema>
export type InstitutionControlReply = { page?: InstitutionRunPage; run?: InstitutionRun; observation?: Observation }
