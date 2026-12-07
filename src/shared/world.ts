import { z } from 'zod'
import { digest, identifier } from "@omnicog/core/kernel/spec"
import type { SocietyNode, SocietyExecution, institutionPolicy } from './society.js'
import type { Usage } from "@omnicog/core/kernel/spec"
import type { WorldCommission } from './world-work.js'

import { designBrief } from "@omnicog/worlds/shared/generated-design"
import { generatedScene } from "@omnicog/worlds/shared/generated-scene"
import { worldSceneBlueprint } from './world-scene-file.js'

export const worldProject = z.strictObject({
  id: z.uuid(), worldId: identifier, rootId: identifier,
  title: z.string().trim().min(1).max(160),
  access: z.enum(['isolated', 'world']).default('isolated'),
})
export type WorldProject = z.infer<typeof worldProject>
const requestId = z.uuid()
const worldStarter = z.enum(['generated-district', 'survey-campus', 'living-campus', 'survey-range', 'arcade-district', 'market-quarter', 'pebble-court', 'transit-garden', 'sky-garden', 'tide-ferry', 'waterfront', 'orchard', 'forum', 'estuary', 'trailhead', 'rain-garden', 'lantern-court', 'alder-run', 'alder-canopy', 'meridian-deck', 'saltglass-reach', 'windward-station'])
export type WorldStarter = z.infer<typeof worldStarter>
export const worldCommand = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('list') }),
  z.strictObject({ type: z.literal('read'), worldId: identifier }),
  z.strictObject({ type: z.literal('wiki'), worldId: identifier, nodeId: identifier.optional(), targetHash: digest.optional(),
    query: z.string().trim().max(160).optional(), offset: z.number().int().min(0).max(10000).optional() }),
  z.strictObject({ type: z.literal('createWorld'), requestId, name: z.string().trim().min(1).max(160), template: worldStarter.optional(),
    designBrief:designBrief.optional(),scene:generatedScene.optional(),blueprint:worldSceneBlueprint.optional(),
  }).refine(command=>[command.template,command.scene,command.blueprint].filter(Boolean).length<=1,
    'Choose one source for the new world.'),
  z.strictObject({ type: z.literal('createProject'), requestId, worldId: identifier,
    revision: z.number().int().nonnegative(), title: z.string().trim().min(1).max(160),
    kind: z.enum(['company', 'community', 'team']), access: z.enum(['isolated', 'world']).default('isolated') }),
  z.strictObject({ type: z.literal('launchDecision'), requestId, projectId: z.uuid(), revision: z.number().int().nonnegative(),
    objective: z.string().trim().min(1).max(12000), artifactText: z.string().min(1).max(200000),
    checks: z.array(z.unknown()).max(128).default([]), target: identifier.optional() }),
])
export type WorldCommand = z.infer<typeof worldCommand>
export type WorldSnapshot = { worldId: string; revision: number; projects: WorldProject[];
  head: string; sequence: number; wiki: { state: 'pending' | 'current'; targetHash: string; revision: number } }
export type WorldRunScope = { worldId: string; projectId?: string }
export type WorldRunLink = WorldRunScope & { runId: string }
export type WikiEntity = Pick<SocietyNode, 'id' | 'name' | 'kind' | 'purpose'> & { role?: NonNullable<SocietyNode['agent']>['role'] }
export type WorldWikiPage = {
  worldId: string
  worldName: string
  revision: number
  targetHash: string
  latest: boolean
  revisions: { revision: number; targetHash: string; summary: string }[]
  node: SocietyNode
  path: WikiEntity[]
  project?: WorldProject
  memberCounts: { places: number; agents: number }
  index: { entities: WikiEntity[]; count: number; offset: number; query: string }
  relationships: { id: string; kind: 'communicates' | 'governs' | 'collaborates'; from: WikiEntity; to: WikiEntity;
    reach?: 'place' | 'subtree'; description: string }[]
  policy: z.infer<typeof institutionPolicy>
  policySources: { node: WikiEntity; settings: Partial<z.infer<typeof institutionPolicy>> }[]
  budget: { source: WikiEntity; limits: Usage }
  executions: Pick<SocietyExecution, 'id' | 'target' | 'revision' | 'status' | 'decision' | 'head' | 'programId' | 'spent'>[]
  runs: { id: string; title: string; status: string; verified: boolean }[]
  commissions?: Pick<WorldCommission, 'id' | 'from' | 'to' | 'title' | 'deliveredCommit' | 'status' | 'checks' | 'runId'>[]
}
export type WorldResult = { worlds: { id: string; name: string; revision: number }[]; runLinks?: WorldRunLink[]; snapshot?: WorldSnapshot; project?: WorldProject; executionId?: string; wiki?: WorldWikiPage }
