import { z } from 'zod'
import { identifier } from '@omnicog/core/kernel/spec'

export const worldLaws = z.strictObject({
  capacity: z.number().int().min(0).max(100_000),
  resourceName: z.string().trim().min(1).max(60).optional(),
  allianceSavings: z.number().int().min(1).max(100_000).optional(),
  alliances: z.boolean(),
  appointments: z.boolean(),
  agreementSeconds: z.number().int().min(10).max(86400),
  monitorSeconds: z.number().int().min(5).max(86400),
})
export type WorldLaws = z.infer<typeof worldLaws>
import { resourceParticipation } from '@omnicog/core/shared/resource-participation'
export { resourceParticipation }
export const worldEvolutionSettings = z.strictObject({ laws: worldLaws.partial().extend({
  resourceName: worldLaws.shape.resourceName.unwrap().nullable().optional(),
  allianceSavings: worldLaws.shape.allianceSavings.unwrap().nullable().optional(),
}).optional(), enabled: z.boolean().optional(),
  providerId: z.string().min(1).max(100).nullable().optional() }).refine(value => Object.keys(value).length > 0, 'Specify a world setting to change.')
export type WorldEvolutionSettings = z.infer<typeof worldEvolutionSettings>
export const initialWorldLaws: Readonly<WorldLaws> = {
  capacity: 8, alliances: true, appointments: true, agreementSeconds: 180, monitorSeconds: 15,
}
export const worldEvolutionCommand = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('create'), requestId: z.uuid(), name: z.string().trim().min(1).max(160), providerId: z.string().min(1).max(100).optional() }),
  z.strictObject({ type: z.literal('read'), worldId: identifier, before: z.number().int().positive().optional() }),
  z.strictObject({ type: z.literal('laws'), worldId: identifier, revision: z.number().int().nonnegative(), laws: worldLaws }),
  z.strictObject({ type: z.literal('configure'), worldId: identifier, revision: z.number().int().nonnegative(), settings: worldEvolutionSettings }),
  z.strictObject({ type: z.literal('control'), worldId: identifier, action: z.enum(['pause', 'resume']) }),
  z.strictObject({ type: z.literal('shortage'), worldId: identifier, available: z.number().int().nonnegative().optional() }),
  z.strictObject({ type: z.literal('restoreSupply'), worldId: identifier }),
  z.strictObject({ type: z.literal('signal'), worldId: identifier, requestId: z.uuid(), name: z.string().trim().min(1).max(60), value: z.number().finite() }),
  z.strictObject({ type: z.literal('watch'), worldId: identifier, revision: z.number().int().nonnegative(),
    watch: z.strictObject({ name: z.string().trim().min(1).max(60), atOrBelow: z.number().finite() }).nullable() }),
  z.strictObject({ type: z.literal('resolveTask'), worldId: identifier, taskId: z.uuid() }),
])
export type WorldEvolutionCommand = z.infer<typeof worldEvolutionCommand>

export const reorganizationChoice = z.strictObject({ action: z.enum(['alliance', 'appointment', 'wait']), target: identifier.optional(), reason: z.string().trim().min(1).max(480) })
export const reorganizationConsent = z.strictObject({ accept: z.boolean(), reason: z.string().trim().min(1).max(480) })
export type ReorganizationKind = Exclude<z.infer<typeof reorganizationChoice>['action'], 'wait'>
export type WorldParticipant = { id: string; name: string; demand: number; agentId?: string }
export type WorldOffer = { id: string; kind: ReorganizationKind; proposer: string; proposerAgent: string; target: string;
  recipient: string; relief: { id: string; slots: number }[]; origin?: string; graphRevision: number; reason: string }
export type WorldAgreement = WorldOffer & { expiresAt: number; acceptedBy: string; linkId?: string }
export type WorldEvolutionEvent = { sequence: number; at: number; lawsRevision: number; kind: 'world' | 'law' | 'proposal' | 'decision' | 'monitor' | 'task'; text: string; actor?: string; worldSequence: number; laws?: { before: WorldLaws; after: WorldLaws } }
export type WorldSignal = { name: string; value: number; at: number }
export type WorldSignalWatch = { name: string; atOrBelow: number }
export type WorldTaskRequest = { id: string; at: number; subject: string; detail: string; resolved: boolean }
export type WorldEvolutionState = {
  worldId: string; revision: number; lawsRevision: number; laws: WorldLaws; paused: boolean;
  enabled: boolean; providerId?: string; shortageAt?: number; nextCheck: number; checks: number;
  supplyLoss: number;
  nextDecision?: number; decisionEpoch: number; offer?: WorldOffer; agreements: WorldAgreement[]; attempts: number;
  modelCalls: number; signal?: WorldSignal; watch?: WorldSignalWatch; task?: WorldTaskRequest;
  signalWasLow: boolean; rosterKey?: string; legacyProfiles?: Record<string, z.infer<typeof resourceParticipation>>;
}
export type WorldEvolutionResult = {
  state?: WorldEvolutionState; events: WorldEvolutionEvent[]; hasEarlier: boolean;
  participants?: WorldParticipant[];
  allocation?: { demand: number[]; granted: number[]; unmet: number };
}

export function availableWorldCapacity(state: Pick<WorldEvolutionState, 'laws' | 'supplyLoss'>) {
  return Math.max(0, state.laws.capacity - state.supplyLoss)
}

export function worldAllocation(capacity: number, participants: readonly Pick<WorldParticipant, 'id' | 'demand'>[], agreements: readonly Pick<WorldAgreement, 'relief'>[] = []) {
  const reductions = new Map<string, number>()
  for (const { relief } of agreements) for (const { id, slots } of relief) reductions.set(id, (reductions.get(id) ?? 0) + slots)
  const demand = participants.map(item => Math.max(0, item.demand - (reductions.get(item.id) ?? 0)))
  const total = demand.reduce((sum, slots) => sum + slots, 0)
  if (total <= capacity) return { demand, granted: [...demand], unmet: 0 }
  // Give each claimant an equal share up to its demand, then divide any
  // remainder in stable graph order. Work is independent of pool size.
  let low = 0, high = Math.max(0, ...demand)
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (demand.reduce((sum, slots) => sum + Math.min(slots, middle), 0) <= capacity) low = middle
    else high = middle - 1
  }
  const granted = demand.map(slots => Math.min(slots, low))
  let spare = capacity - granted.reduce((sum, slots) => sum + slots, 0)
  for (let index = 0; index < granted.length && spare > 0; index++) if (demand[index] > granted[index]) { granted[index]++; spare-- }
  return { demand, granted, unmet: total - capacity }
}
