import { z } from 'zod'

const grant = z.discriminatedUnion('access', [
  z.strictObject({ access: z.literal('run'), providerId: z.string().min(1).max(100), a2ui: z.boolean().optional(), workspaceId: z.uuid().optional() }),
  z.strictObject({ access: z.literal('observe'), runId: z.union([z.uuid(), z.literal('sample')]), a2ui: z.boolean().optional(), workspaceId: z.uuid().optional() }),
])

export const agUiCommandSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('status') }),
  z.strictObject({ type: z.literal('start'), grant }),
  z.strictObject({ type: z.literal('stop') }),
])
export type AgUiCommand = z.infer<typeof agUiCommandSchema>
export type AgUiGrant = z.infer<typeof grant>
export type AgUiConnection = { url: string; token: string; grant: AgUiGrant }
