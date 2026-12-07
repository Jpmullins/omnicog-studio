import { z } from 'zod'
import type { Run, TaskDefinition } from './protocol.js'
import { workerId } from './workers.js'

const providerId = z.string().min(1).max(100)
export const modelRouteSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('provider'), providerId }),
  z.strictObject({ kind: z.literal('worker'), workerId }),
])
export const laneNameSchema = z.string().trim().min(1).max(80)
export const laneModelSchema = z.strictObject({ lane: laneNameSchema, route: modelRouteSchema })
export const assignmentModelsSchema = z.strictObject({
  workerProviderId: providerId.optional(),
  reviewer: modelRouteSchema.optional(),
})
export type AssignmentModels = z.infer<typeof assignmentModelsSchema>
export type LaneModel = z.infer<typeof laneModelSchema>
export type ProviderReceipt = { id: string; name: string; model: string }

type LaneAssignment = Pick<TaskDefinition, 'role' | 'purpose' | 'lane'>

export function canChangeReviewModel(run: Run) {
  return !run.sample && !run.repository && run.status === 'paused' && Boolean(run.mode === 'swarm' || run.dataset)
    && run.definition.tasks.some(task => task.role === 'verifier' && !['complete', 'retired'].includes(run.tasks[task.id].status))
}

export function modelLane(task: LaneAssignment) {
  return task.role === 'worker' && !task.purpose ? task.lane : undefined
}

export function laneRoute(run: Pick<Run, 'laneModels'>, task: LaneAssignment) {
  const lane = modelLane(task)
  return lane ? run.laneModels?.find(model => model.lane === lane)?.route : undefined
}

export function assignmentWorkers(run: Pick<Run, 'execution' | 'assignmentModels' | 'laneModels'>, task: LaneAssignment & Pick<TaskDefinition, 'workerId'>) {
  if (task.workerId) return [task.workerId]
  const routed = laneRoute(run, task)
  if (routed?.kind === 'worker') return [routed.workerId]
  const reviewer = run.assignmentModels?.reviewer
  if (task.role === 'verifier' && reviewer) return reviewer.kind === 'worker' ? [reviewer.workerId] : undefined
  return reviewer?.kind === 'worker' ? run.execution?.workers.filter(id => id !== reviewer.workerId) : run.execution?.workers
}

export function assignmentProvider(run: Pick<Run, 'providerId' | 'assignmentModels' | 'laneModels'>, task: LaneAssignment & Pick<TaskDefinition, 'providerId'>) {
  if (task.providerId) return task.providerId
  const routed = laneRoute(run, task)
  if (routed?.kind === 'provider') return routed.providerId
  const reviewer = run.assignmentModels?.reviewer
  const selected = task.role === 'worker' ? run.assignmentModels?.workerProviderId : reviewer?.kind === 'provider' ? reviewer.providerId : undefined
  return selected ?? run.providerId
}
