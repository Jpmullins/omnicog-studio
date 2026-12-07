import { z } from 'zod'
import { assignmentModelsSchema, laneModelSchema, laneNameSchema } from './assignment-models.js'
import type { Run } from './protocol.js'
import { swarmTeamLimits, swarmTeamSizeSchema, swarmTopologySchema } from './topology.js'
import { executionSchema } from './workers.js'

export const swarmSetupName = z.string().trim().min(1).max(100)
export const swarmLaneLayout = z.array(laneNameSchema.nullable()).min(1).max(swarmTeamLimits.grouped)
const settings = z.strictObject({
  providerId: z.string().min(1).max(100),
  teamSize: swarmTeamSizeSchema.optional(),
  topology: swarmTopologySchema.optional(),
  execution: executionSchema.optional(),
  assignmentModels: assignmentModelsSchema.optional(),
  workerLanes: swarmLaneLayout.optional(),
  laneModels: z.array(laneModelSchema).max(swarmTeamLimits.grouped).optional(),
})

export type SwarmTeamSettings = z.infer<typeof settings>
export type SwarmSetup = { id: string; name: string; settings: SwarmTeamSettings }

export function teamSettingsFromRun(run: Run): SwarmTeamSettings | undefined {
  if (run.sample || (!run.mode && !run.dataset) || !run.providerId) return
  const workers = run.definition.tasks.filter(task => task.role === 'worker' && !task.purpose
    && run.tasks[task.id]?.status !== 'retired')
  const teamSize = run.dataset ? undefined : workers.length || undefined
  const lanes = workers.map(task => task.lane ?? null)
  const workerLanes = teamSize && (run.topology === 'lanes' || run.laneModels?.length)
    && lanes.some(lane => lane !== null) ? lanes : undefined
  const laneModels = workerLanes ? run.laneModels?.filter(model => workerLanes.includes(model.lane)) : undefined
  return settings.parse({
    providerId: run.providerId, teamSize, topology: run.topology,
    execution: run.execution && { ...run.execution, teamSize: undefined },
    assignmentModels: run.assignmentModels, workerLanes, laneModels: laneModels?.length ? laneModels : undefined,
  })
}
