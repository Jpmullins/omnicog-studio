import { z } from 'zod'

export const swarmTopologySchema = z.enum(['mesh', 'hub', 'lanes', 'pipeline'])
export const swarmRoutingSchema = swarmTopologySchema.exclude(['pipeline'])
export type SwarmTopology = z.infer<typeof swarmTopologySchema>
export type SwarmRouting = z.infer<typeof swarmRoutingSchema>

export const swarmTeamLimits = { flat: 32, grouped: 896, groupSize: 8, directGroupReviews: 16, sectionSize: 8 } as const
export const swarmTeamSizeSchema = z.number().int().min(1).max(swarmTeamLimits.grouped)
export const swarmSizeTimeout = 90_000

export type SwarmPlanningProgress = {
  id: string
  phase: 'drafting' | 'outline' | 'scopes' | 'rosters'
  completedGroups: number
  totalGroups: number
}

export function swarmPlanningTimeout(workers: number) {
  return Math.max(480_000, 180_000 + 15_000 * Math.ceil(workers / swarmTeamLimits.groupSize))
}

export function flatRosterTimeout(workers: number) {
  return Math.max(90_000, 60_000 + 9_000 * workers)
}

export function balancedLaneNames(workers: number, lanes: number) {
  return Array.from({ length: workers }, (_, index) => 'Lane ' + (Math.floor(index * lanes / workers) + 1))
}

export const swarmTopologies: Record<SwarmTopology, { name: string; description: string }> = {
  mesh: { name: 'Peer mesh', description: 'Agents work in parallel and can message other agents directly.' },
  hub: { name: 'Coordinator hub', description: 'Agents work in parallel and route their posts through the coordinator.' },
  lanes: { name: 'Team lanes', description: 'Agents work in parallel and message teammates in their own lane or the coordinator.' },
  pipeline: { name: 'Pipeline', description: 'Stages run in order. Each stage receives evidence from earlier work.' },
}
