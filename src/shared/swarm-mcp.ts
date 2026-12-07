import { z } from 'zod'
import { swarmToolArguments } from "@omnicog/core/shared/mcp-apps"
import { sourceSchema, taskSchema } from './protocol.js'

export const swarmMcpRequest = z.strictObject({
  type: z.literal('swarm-mcp-call'), id: z.uuid(), grant: z.uuid(), run: z.uuid(),
  task: taskSchema.shape.id, agent: z.string().min(1).max(120), title: z.string().min(1).max(100), args: swarmToolArguments,
})
export type SwarmMcpRequest = z.infer<typeof swarmMcpRequest>

export const swarmMcpMessage = z.discriminatedUnion('type', [
  swarmMcpRequest,
  z.strictObject({ type: z.literal('swarm-mcp-cancel'), id: z.uuid() }),
  z.strictObject({ type: z.literal('swarm-mcp-release'), id: z.uuid() }),
])

const outcome = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('captured'), source: sourceSchema }),
  z.strictObject({ status: z.enum(['declined', 'unavailable']), detail: z.string().max(200) }),
])
export type SwarmMcpOutcome = z.infer<typeof outcome>
export const swarmMcpResult = z.strictObject({ type: z.literal('swarm-mcp-result'), id: z.uuid(), outcome })
export type SwarmMcpResult = z.infer<typeof swarmMcpResult>

export type SwarmMcpReader = {
  call(request: Omit<SwarmMcpRequest, 'type' | 'id'>, signal: AbortSignal): Promise<SwarmMcpOutcome>
  release(grant: string): void
}
