import { z } from 'zod'

const profileId = z.string().min(1).max(100)
export const chatgptCommandSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('list') }),
  z.strictObject({ type: z.literal('usage') }),
  z.strictObject({ type: z.literal('start'), id: profileId.optional() }),
  z.strictObject({ type: z.literal('cancel') }),
  z.strictObject({ type: z.literal('models'), id: profileId }),
  z.strictObject({ type: z.literal('model'), id: profileId, model: z.string().min(1).max(200) }),
  z.strictObject({ type: z.literal('signOut'), id: profileId }),
])
export type ChatgptCommand = z.infer<typeof chatgptCommandSchema>
export type ChatgptAccount = {
  id: string; label: string; status: 'ready' | 'consent' | 'reconnect'; model?: string; canSignOut: boolean;
}
export type ChatgptResult = {
  accounts: ChatgptAccount[]; models?: { id: string; name: string }[]; message?: string;
}
