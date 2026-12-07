import { resourceParticipation } from '@omnicog/core/shared/resource-participation'
import { storedCharacterAssetIds, skinToneIds } from "@omnicog/worlds/shared/character-assets"
import { storedPlaceAssetIds } from "@omnicog/worlds/shared/place-assets"
import { architectureModuleIds, isModularFacade, maxFacadeColumns, maxFacadeLevels, maxFacadeReplacements, validFacadeModules } from "@omnicog/worlds/shared/luma-architecture-kit"
import { facadeFinishIds } from "@omnicog/worlds/shared/luma-facade-finishes"
import { lumaRoomStyles } from "@omnicog/worlds/shared/luma-assets"
import { roomFurnishingIds, roomFurnishingLimit } from "@omnicog/worlds/shared/room-furnishing-catalog"
import { siteKitIds, sitePropLimit } from "@omnicog/worlds/shared/luma-site-kit"
import { generatedMotionInputs, generatedObject, generatedObjectLimit, generatedObjectRevision, reviseGeneratedObject } from "@omnicog/worlds/shared/generated-design"
import { roomObjectIssue } from "@omnicog/worlds/shared/generated-room"
import { applyArtifactDisplayAction,applyArtifactInputs,artifactDisplayAction,artifactInputChanges,worldArtifact } from "@omnicog/worlds/shared/world-artifact"
import { motionLinkIssues,motionObjectKey,worldMotionConnections,worldMotionLinks } from "@omnicog/worlds/shared/world-motion"
import { campusWeatherModes } from "@omnicog/worlds/shared/luma-weather"
import { campusLightingModes } from "@omnicog/worlds/shared/luma-lighting"
import { hashJson } from "@omnicog/core/kernel/canonical"
import { institutionProgram, workflowConfiguration, workflowSequenceConfiguration } from "@omnicog/core/shared/institution-program"
import type { AdaptiveCharterReview } from "@omnicog/core/shared/adaptive-charter"
import type { ProgramSummary } from "@omnicog/core/shared/institution-program"
import { z } from 'zod'
import { analyzeKnowledge } from "@omnicog/core/shared/institution-analysis"
import { digest, identifier, usageSchema, usageKeys } from "@omnicog/core/kernel/spec"

import type { OrgSpec } from "@omnicog/core/kernel/spec"
import { ancestry, descendants, effectiveBudget, institutionalGraphSchema, institutionalNode, institutionPolicy, societyLink, verifySocietySafety } from '@omnicog/core/shared/institutional-graph'
export { ancestry, descendants, compileSociety, defaultInstitutionPolicy, effectiveBudget, effectivePolicy, institutionPolicy, societyLink, verifySocietySafety } from '@omnicog/core/shared/institutional-graph'

export const roomStyles = ['studio', 'library', 'meeting', 'office', 'lounge', ...lumaRoomStyles] as const
export const roomFurnishing = z.strictObject({
  id: identifier, asset: z.enum(roomFurnishingIds),
  x: z.number().min(-4.5).max(4.5), z: z.number().min(-4.5).max(4.5),
  rotation: z.number().int().min(0).max(3).default(0), scale: z.number().min(.5).max(2).default(1),
})
export const roomFurnishings = z.strictObject({
  floor: z.number().int().min(0).max(100),
  includePreset: z.boolean().default(true),
  items: z.array(roomFurnishing).max(roomFurnishingLimit),
}).refine(value => new Set(value.items.map(item => item.id)).size === value.items.length, 'Each furnishing needs its own ID.')
export type RoomFurnishing = z.infer<typeof roomFurnishing>
export type RoomFurnishings = z.infer<typeof roomFurnishings>
export const siteProp = z.strictObject({
  id: identifier, asset: z.enum(siteKitIds),
  x: z.number().min(-10000).max(10000), z: z.number().min(-10000).max(10000),
  rotation: z.number().int().min(0).max(3).default(0),
  finish: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/).optional(),
})
export const siteLayout = z.strictObject({ floor: z.number().int().min(0).max(100), items: z.array(siteProp).max(sitePropLimit),
  generated:z.array(generatedObject).max(generatedObjectLimit).optional() })
  .refine(value => {
    const ids = [...value.items,...value.generated ?? []].map(item => item.id)
    return new Set(ids).size === ids.length
  }, 'Each site prop needs its own ID on this floor.')
export type SiteProp = z.infer<typeof siteProp>
export type SiteLayout = z.infer<typeof siteLayout>
const siteLayouts = z.array(siteLayout).max(101).refine(value => new Set(value.map(layout => layout.floor)).size === value.length &&
  value.reduce((count,layout) => count + layout.items.length,0) <= sitePropLimit &&
  value.reduce((count,layout) => count + (layout.generated?.length ?? 0),0) <= generatedObjectLimit,
'Save one site layout per floor within the place limit.')
const roomSites = siteLayouts.superRefine((sites,ctx)=>{
  for (const [index,site] of sites.entries()) {
    if (site.items.length) ctx.addIssue({code:'custom',path:[index,'items'],message:'Use the room furniture library for bundled indoor furnishings.'})
    for (const [slot,object] of (site.generated??[]).entries()) {
      const message = roomObjectIssue(object)
      if (message) ctx.addIssue({code:'custom',path:[index,'generated',slot],message})
    }
  }
})
const roomSpace = z.literal('room').optional()
const facadeModules = z.array(z.strictObject({
  column: z.int().min(0).max(maxFacadeColumns - 1),
  level: z.union([z.int().min(0).max(maxFacadeLevels - 1), z.literal('roof')]),
  asset: z.enum(architectureModuleIds),
})).max(maxFacadeReplacements)

export const placeAppearance = z.strictObject({ facadeModules: facadeModules.optional(), facadeFinish: z.enum(facadeFinishIds).optional(), character: z.enum(storedCharacterAssetIds).optional(), skinTone: z.enum(skinToneIds).optional(), asset: z.enum(storedPlaceAssetIds).optional(), layout: z.enum(['district', 'building', 'room']).optional(), landscape: z.enum(['city', 'garden', 'bare']).optional(), weather: z.enum(campusWeatherModes).optional(), lighting: z.enum(campusLightingModes).optional(), roomStyle: z.enum(roomStyles).optional(), rotation: z.number().int().min(0).max(3).optional() })
const appearanceSchema = placeAppearance.extend({
    rotation: z.number().int().min(0).max(3).default(0),
    furnishings: z.array(roomFurnishings).max(101).refine(value => new Set(value.map(room => room.floor)).size === value.length, 'Save one furniture layout per floor.').optional(),
    sites:siteLayouts.optional(),roomSites:roomSites.optional(),
    motionLinks:worldMotionLinks.optional(),roomMotionLinks:worldMotionLinks.optional(),
  }).refine(appearance => validFacadeModules(appearance.asset, appearance.facadeModules ?? []), {
    path: ['facadeModules'], message: 'Choose one compatible module per slot on the selected modular building.',
  }).refine(appearance => !appearance.facadeFinish || isModularFacade(appearance.asset), {
    path: ['facadeFinish'], message: 'Choose a modular building to apply a facade finish.',
  }).superRefine((appearance,ctx) => {
    for (const {index,message} of motionLinkIssues(appearance.sites??[],appearance.motionLinks??[])) {
      ctx.addIssue({ code:'custom',path:['motionLinks',index],message })
    }
    for (const {index,message} of motionLinkIssues(appearance.roomSites??[],appearance.roomMotionLinks??[])) {
      ctx.addIssue({ code:'custom',path:['roomMotionLinks',index],message })
    }
  })
export const societyNode = institutionalNode.extend({ appearance: appearanceSchema.optional() })
export type SocietyNode = z.infer<typeof societyNode>
export const entityChanges = z.strictObject({
  name: societyNode.shape.name.optional(), purpose: z.string().max(4000).optional(), parentId: identifier.optional(),
  resources: resourceParticipation.extend({ representative: identifier.nullable().optional(),
    specialistSavings: resourceParticipation.shape.specialistSavings.unwrap().nullable().optional() }).nullable().optional(),
  policy: institutionPolicy.partial().extend({ communication: institutionPolicy.shape.communication.nullable().optional(),
    decision: institutionPolicy.shape.decision.nullable().optional() }).nullable().optional(),
  agent: societyNode.shape.agent.unwrap().partial().extend({
    maxInputTokens: societyNode.shape.agent.unwrap().shape.maxInputTokens.unwrap().optional(),
    maxOutputTokens: societyNode.shape.agent.unwrap().shape.maxOutputTokens.unwrap().optional(),
    inputMicrosPerMillion: societyNode.shape.agent.unwrap().shape.inputMicrosPerMillion.unwrap().optional(),
    outputMicrosPerMillion: societyNode.shape.agent.unwrap().shape.outputMicrosPerMillion.unwrap().optional(),
  }).optional(),
  position: societyNode.shape.position.unwrap().optional(),
  appearance: placeAppearance.extend({ furnishings: societyNode.shape.appearance.unwrap().shape.furnishings }).optional(),
  budget: usageSchema.nullable().optional(), program: institutionProgram.nullable().optional(),
  analysis: societyNode.shape.analysis.unwrap().nullable().optional(), kernel: societyNode.shape.kernel.unwrap().nullable().optional(),
}).refine(value => Object.keys(value).length > 0, 'Specify an entity setting to change.')
export type EntityChanges = z.infer<typeof entityChanges>
export function furnishingsOnFloor(node: SocietyNode, floor = node.position?.floor ?? 0) {
  return node.appearance?.furnishings?.find(room => room.floor === floor)
}
export const societySchema = institutionalGraphSchema(appearanceSchema).superRefine(({ nodes }, ctx) => {
  const fail = (message: string) => ctx.addIssue({ code: 'custom', message })
  for (const node of nodes) {
    if (node.kind !== 'agent') continue
    if (node.appearance?.furnishings?.length) fail(`${node.name}: furnishings belong to a place.`)
    if (node.appearance?.facadeModules?.length || node.appearance?.facadeFinish) fail(`${node.name}: facade options belong to a place.`)
    if (node.appearance?.sites?.length) fail(`${node.name}: site props belong to a place.`)
  }
})
export type Society = z.infer<typeof societySchema>
export function initialSociety(name: string, id: string = crypto.randomUUID()): Society {
  return societySchema.parse({ version: 1, id, name, revision: 0, nodes: [{ id: 'community', name, kind: 'community', purpose: '', budget: { inputTokens: 10000000, outputTokens: 1000000, costMicros: 10000000, inferenceCalls: 1000, toolCalls: 128 } }], links: [] })
}
export function effectiveLandscape(society: Society, id: string) { return ancestry(society, id).findLast(node => node.appearance?.landscape)?.appearance?.landscape ?? 'city' }
const agentFields = societyNode.shape.agent.unwrap().shape
const agentLimitsPatch = z.strictObject({ maxInputTokens: agentFields.maxInputTokens.removeDefault().optional(),
  maxOutputTokens: agentFields.maxOutputTokens.removeDefault().optional(),
  inputMicrosPerMillion: agentFields.inputMicrosPerMillion.removeDefault().optional(),
  outputMicrosPerMillion: agentFields.outputMicrosPerMillion.removeDefault().optional() })
  .refine(value => Object.values(value).some(amount => amount !== undefined), 'Supply at least one agent limit or configured price.')
const allocationPatch = usageSchema.partial().refine(value => Object.values(value).some(amount => amount !== undefined), 'Supply at least one allocation amount.')
const outdoorObjectDesign = z.strictObject({ type:z.literal('designOutdoorObject'),target:identifier,floor:siteLayout.shape.floor,object:generatedObject })
const outdoorObjectRevision = z.strictObject({ type:z.literal('reviseOutdoorObject'),target:identifier,floor:siteLayout.shape.floor,
  objectId:identifier,changes:generatedObjectRevision })
export const societyOperation = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('putNode'), node: societyNode }),
  z.strictObject({ type: z.literal('removeNode'), id: identifier }),
  z.strictObject({ type: z.literal('putLink'), link: societyLink }),
  z.strictObject({ type: z.literal('removeLink'), id: identifier }),
  z.strictObject({ type: z.literal('setAuthorityReach'), linkId: identifier, reach: z.enum(['place', 'subtree']) }),
  z.strictObject({ type: z.literal('setAgentLimits'), target: identifier, scope: z.enum(['self', 'subtree']).default('self'), limits: agentLimitsPatch }),
  z.strictObject({ type: z.literal('setAllocation'), target: identifier, allocation: allocationPatch }),
  z.strictObject({ type: z.literal('clearAdaptive'), target: identifier }),
  z.strictObject({ type: z.literal('setWorkflow'), target: identifier, program: workflowConfiguration.nullable() }),
  z.strictObject({ type: z.literal('setWorkflowSequence'), target: identifier, program: workflowSequenceConfiguration }),
  z.strictObject({ type: z.literal('rename'), name: z.string().trim().min(1).max(160) }),
  z.strictObject({ type: z.literal('stylePlaces'), target: identifier, scope: z.enum(['self', 'subtree']).default('self'), kinds: z.array(z.enum(['community', 'company', 'department', 'council', 'team', 'office'])).min(1).max(6).optional(), appearance: placeAppearance, automaticAsset: z.boolean().default(false) }),
  z.strictObject({ type: z.literal('furnishRoom'), target: identifier, room: roomFurnishings }),
  z.strictObject({ type: z.literal('arrangeSite'), target: identifier, site: siteLayout,space:roomSpace }),
  outdoorObjectDesign,outdoorObjectDesign.extend({type:z.literal('designRoomObject')}),
  outdoorObjectRevision,outdoorObjectRevision.extend({type:z.literal('reviseRoomObject')}),
  z.strictObject({ type:z.literal('setWorldArtifactInputs'),target:identifier,floor:siteLayout.shape.floor,space:roomSpace,
    objectId:identifier,changes:artifactInputChanges }),
  z.strictObject({ type:z.literal('activateWorldDisplay'),target:identifier,floor:siteLayout.shape.floor,space:roomSpace,
    objectId:identifier,action:artifactDisplayAction }),
  z.strictObject({ type:z.literal('setWorldArtifactDefinition'),target:identifier,floor:siteLayout.shape.floor,space:roomSpace,
    objectId:identifier,artifact:worldArtifact,motionInputs:generatedMotionInputs.nullable().optional() }),
  z.strictObject({ type:z.literal('setWorldMotionLinks'),target:identifier,floor:siteLayout.shape.floor,space:roomSpace,
    objectId:identifier,links:worldMotionConnections }),
  z.strictObject({ type: z.literal('instantiate'), parentId: identifier, prefix: identifier, count: z.number().int().min(1).max(1000), start: z.number().int().min(1).max(10000).default(1),
    columns: z.number().int().min(1).max(1000).default(10), gap: z.number().min(1).max(1000).default(22),
    origin: z.strictObject({ x: z.number().min(-10000).max(10000), z: z.number().min(-10000).max(10000), floor: z.number().int().min(0).max(100) }).default({ x: 0, z: 0, floor: 0 }),
    families: z.enum(['shared', 'per-instance']).default('shared'), nodes: z.array(societyNode).min(1).max(64), links: z.array(societyLink).max(128).default([]) }),
])
const builderNode = societyNode.extend({ kernel: z.strictObject({ safetyGate: z.boolean().optional() }).optional() })
const builderOperation = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('putNode'), node: builderNode }),
  ...societyOperation.options.filter(option => option.shape.type.value !== 'putNode' && option.shape.type.value !== 'instantiate'),
  societyOperation.options.find(option => option.shape.type.value === 'instantiate')!.extend({ nodes: z.array(builderNode).min(1).max(64) }),
])
export const societyBuildReply = z.object({ summary: z.string().trim().min(1).max(1000), operations: z.array(builderOperation).max(32), done: z.boolean(), needsConnection: z.boolean().default(false), inspect: z.array(identifier).max(32).default([]), search: z.string().trim().min(1).max(200).optional() })
export type SocietyOperation = z.infer<typeof societyOperation>
export function validateKnowledgeConfiguration(node: SocietyNode) {
  if (node.analysis?.knowledge) { try { analyzeKnowledge(node.analysis.knowledge) } catch (cause) { throw new Error(node.name + ': ' + (cause as Error).message) } }
}
type BasicSocietyOperation = Exclude<SocietyOperation, { type: 'instantiate' | 'stylePlaces' | 'furnishRoom' | 'setAuthorityReach' | 'setAgentLimits' | 'setAllocation' | 'setWorkflow' | 'setWorkflowSequence' | 'clearAdaptive' }>
export function prepareSocietyOperations(society: Society, operations: SocietyOperation[]) {
  const next = structuredClone(society); const nodes = new Map(next.nodes.map(node => [node.id, node])); const links = new Map(next.links.map(link => [link.id, link]))
  const originalNodes = new Map(society.nodes.map(node => [node.id, node])); const originalLinks = new Map(society.links.map(link => [link.id, link])); const touchedNodes = new Set<string>(); const touchedLinks = new Set<string>()
  const expanded: BasicSocietyOperation[] = []; let templateBytes = 0
  const validatedKnowledge = new Set<string>()
  function emit(op: BasicSocietyOperation) {
    if (expanded.length >= 30000) throw new Error('A construction batch can change at most 30,000 definitions and relationships.')
    if (op.type === 'putNode') {
      touchedNodes.add(op.node.id)
      if (op.node.analysis?.knowledge) { const key = hashJson(op.node.analysis.knowledge); if (!validatedKnowledge.has(key)) { validateKnowledgeConfiguration(op.node); validatedKnowledge.add(key) } }
      nodes.set(op.node.id, op.node)
    }
    if (op.type === 'removeNode') {
      const removed = new Set([op.id, ...descendants({ ...next, nodes: [...nodes.values()] }, op.id).map(node => node.id)])
      for (const id of removed) { touchedNodes.add(id); nodes.delete(id) }
      for (const [id, link] of links) if (removed.has(link.from) || removed.has(link.to)) { touchedLinks.add(id); links.delete(id) }
    }
    if (op.type === 'putLink') { touchedLinks.add(op.link.id); links.set(op.link.id, op.link) }
    if (op.type === 'removeLink') { touchedLinks.add(op.id); links.delete(op.id) }
    if (op.type === 'rename') next.name = op.name
    if (nodes.size > 10000 || links.size > 20000) throw new Error('An organization can contain at most 10,000 definitions and 20,000 relationships.')
    expanded.push(op)
  }
  for (const op of operations) {
    if (op.type === 'clearAdaptive') {
      const target = nodes.get(op.target)
      if (!target) throw new Error('Choose an existing component to disable adaptive changes.')
      if (target.kernel?.reorganization !== undefined) emit({ type: 'putNode', node: { ...target, kernel: { ...target.kernel, reorganization: undefined } } })
      continue
    }
    if (op.type === 'setWorkflow' || op.type === 'setWorkflowSequence') {
      const target = nodes.get(op.target)
      if (!target || target.kind === 'agent') throw new Error('Choose an existing place to configure its workflow.')
      const changed = societyNode.parse({ ...target, program: op.program ?? undefined })
      if (hashJson(changed) !== hashJson(target)) emit({ type: 'putNode', node: changed })
      continue
    }
    if (op.type === 'setAgentLimits') {
      const target = nodes.get(op.target)
      if (!target) throw new Error('Choose an existing agent or place to change agent limits.')
      const targets = op.scope === 'subtree' ? [target, ...descendants({ ...next, nodes: [...nodes.values()] }, target.id)] : [target]
      const agents = targets.filter(node => node.agent)
      if (!agents.length) throw new Error('Choose an agent, or use subtree to change the agents inside a place.')
      const limits = Object.fromEntries(Object.entries(op.limits).filter(([, amount]) => amount !== undefined))
      for (const node of agents) {
        const changed = societyNode.parse({ ...node, agent: { ...node.agent, ...limits } })
        if (hashJson(changed) !== hashJson(node)) emit({ type: 'putNode', node: changed })
      }
      continue
    }
    if (op.type === 'setAllocation') {
      const target = nodes.get(op.target)
      if (!target) throw new Error('Choose an existing place or agent to change its allocation.')
      const allocation = Object.fromEntries(Object.entries(op.allocation).filter(([, amount]) => amount !== undefined))
      const changed = societyNode.parse({ ...target, budget: { ...effectiveBudget({ ...next, nodes: [...nodes.values()] }, target.id), ...allocation } })
      if (hashJson(changed) !== hashJson(target)) emit({ type: 'putNode', node: changed })
      continue
    }
    if (op.type === 'setAuthorityReach') {
      const link = links.get(op.linkId)
      if (!link || link.kind !== 'governs') throw new Error('Choose an existing governing relationship to change its authority reach.')
      if ((link.reach ?? 'place') !== op.reach) emit({ type: 'putLink', link: { ...link, reach: op.reach } })
      continue
    }
    if (op.type === 'stylePlaces') {
      const target = nodes.get(op.target)
      if (!target || target.kind === 'agent') throw new Error('Choose an existing place to style.')
      const targets = op.scope === 'self' ? [target] : [target, ...descendants({ ...next, nodes: [...nodes.values()] }, target.id)]
      for (const node of targets) if (node.kind !== 'agent' && (!op.kinds || op.kinds.includes(node.kind))) {
        const appearance = { ...node.appearance, ...op.appearance }
        if (op.automaticAsset) {
          delete appearance.asset
          delete appearance.facadeModules
        } else if (appearance.asset !== node.appearance?.asset && !op.appearance.facadeModules) {
          delete appearance.facadeModules
        }
        if (!appearance.facadeModules?.length) delete appearance.facadeModules
        if (appearance.facadeFinish === 'original' || !isModularFacade(appearance.asset)) delete appearance.facadeFinish
        if (!node.appearance && !Object.keys(appearance).length) continue
        const styled = societyNode.parse({ ...node, appearance })
        if (hashJson(styled) !== hashJson(node)) emit({ type: 'putNode', node: styled })
      }
      continue
    }
    if (op.type === 'furnishRoom') {
      const target = nodes.get(op.target)
      if (!target || target.kind === 'agent') throw new Error('Choose an existing place to furnish.')
      const furnishings = (target.appearance?.furnishings ?? []).filter(room => room.floor !== op.room.floor)
      if (op.room.items.length || !op.room.includePreset) furnishings.push(op.room)
      furnishings.sort((a, b) => a.floor - b.floor)
      const appearance: SocietyNode['appearance'] = { ...target.appearance, rotation: target.appearance?.rotation ?? 0 }
      if (furnishings.length) appearance.furnishings = furnishings
      else delete appearance.furnishings
      const furnished = societyNode.parse({ ...target,
        appearance: Object.keys(appearance).length === 1 && appearance.rotation === 0 ? undefined : appearance })
      if (hashJson(furnished) !== hashJson(target)) emit({ type: 'putNode', node: furnished })
      continue
    }
    const inRoom = op.type==='designRoomObject' || op.type==='reviseRoomObject' || 'space' in op && op.space==='room'
    const sitesField = inRoom ? 'roomSites' : 'sites'
    const linksField = inRoom ? 'roomMotionLinks' : 'motionLinks'
    if (op.type === 'setWorldMotionLinks') {
      const target = nodes.get(op.target)
      const appearance = target?.appearance
      const source = { floor:op.floor,objectId:op.objectId }
      if (!target || target.kind==='agent' || !appearance?.[sitesField]?.find(site=>site.floor===op.floor)
        ?.generated?.some(item=>item.id===op.objectId && item.artifact)) throw new Error('Choose an existing world artifact to link.')
      const original = appearance[linksField]??[]
      const owned = original.filter(link=>link.source.floor===op.floor && link.source.objectId===op.objectId)
      const replacement = op.links.map(link=>({ ...link,source }))
      if (hashJson(owned)===hashJson(replacement)) continue
      const links = original.filter(link=>link.source.floor!==op.floor || link.source.objectId!==op.objectId)
      links.push(...replacement)
      emit({ type:'putNode',node:societyNode.parse({ ...target,appearance:{
        ...appearance,[linksField]:links.length ? links : undefined,
      } }) })
      continue
    }
    if (op.type === 'arrangeSite' || op.type === 'designOutdoorObject' || op.type === 'designRoomObject' ||
        op.type === 'reviseOutdoorObject' || op.type === 'reviseRoomObject' ||
        op.type === 'setWorldArtifactInputs' || op.type === 'activateWorldDisplay' || op.type === 'setWorldArtifactDefinition') {
      const target = nodes.get(op.target)
      if (!target || target.kind === 'agent') throw new Error('Choose an existing place for the site props.')
      const floor = op.type === 'arrangeSite' ? op.site.floor : op.floor
      const previous = target.appearance?.[sitesField]?.find(layout => layout.floor === floor)
      let site:SiteLayout
      if (op.type === 'arrangeSite') site = { ...previous,...op.site }
      else if (op.type === 'designOutdoorObject' || op.type === 'designRoomObject') site = {
        floor,items:previous?.items ?? [],generated:[...previous?.generated?.filter(item=>item.id!==op.object.id)??[],op.object],
      }
      else {
        const object = previous?.generated?.find(item=>item.id===op.objectId)
        if (!previous || !object) throw new Error('Choose an existing generated object.')
        let updated:typeof object
        if (op.type==='reviseOutdoorObject' || op.type==='reviseRoomObject') updated = reviseGeneratedObject(object,op.changes)
        else if (op.type === 'setWorldArtifactInputs' || op.type==='activateWorldDisplay') {
          if (!object.artifact) throw new Error('Choose an existing world artifact.')
          const artifact = op.type==='activateWorldDisplay' ? applyArtifactDisplayAction(object.artifact,op.action) :
            applyArtifactInputs(object.artifact,op.changes)
          if (artifact===object.artifact) continue
          updated = { ...object,artifact }
        } else {
          const motionInputs = op.motionInputs === undefined ? object.motionInputs : op.motionInputs ?? undefined
          updated = generatedObject.parse({ ...object,artifact:op.artifact,motionInputs })
        }
        site = { ...previous,generated:previous.generated!.map(item=>item.id===object.id?updated:item) }
      }
      const sites = (target.appearance?.[sitesField] ?? []).filter(layout => layout.floor !== floor)
      if (site.items.length || site.generated?.length) sites.push(site)
      sites.sort((a, b) => a.floor - b.floor)
      const appearance: SocietyNode['appearance'] = { ...target.appearance, rotation: target.appearance?.rotation ?? 0 }
      if (sites.length) appearance[sitesField] = sites
      else delete appearance[sitesField]
      const motionLinks = appearance[linksField]
      if (op.type==='arrangeSite' && motionLinks?.length) {
        const retained = new Set(site.generated?.map(item=>item.id))
        const removed = new Set(previous?.generated?.filter(item=>!retained.has(item.id)).map(item=>motionObjectKey(floor,item.id)))
        const retainedLinks = motionLinks.filter(({source,target})=>!removed.has(motionObjectKey(source.floor,source.objectId)) &&
          !removed.has(motionObjectKey(target.floor,target.objectId)))
        if (retainedLinks.length) appearance[linksField] = retainedLinks
        else delete appearance[linksField]
      }
      const changed = societyNode.parse({ ...target,
        appearance: Object.keys(appearance).length === 1 && appearance.rotation === 0 ? undefined : appearance })
      if (hashJson(changed) !== hashJson(target)) emit({ type: 'putNode', node: changed })
      continue
    }
    if (op.type !== 'instantiate') { emit(op); continue }
    const parent = nodes.get(op.parentId)
    if (!parent || parent.kind === 'agent') throw new Error('Choose an existing container for the institution template.')
    if (op.nodes.length * op.count > 10000 || op.links.length * op.count > 20000) throw new Error('This template exceeds the organization definition or relationship limit.')
    templateBytes += (new TextEncoder().encode(JSON.stringify({ nodes: op.nodes, links: op.links })).byteLength + op.nodes.length * 1024) * op.count
    if (templateBytes > 16 * 1024 * 1024) throw new Error('Use smaller template batches: expanded definitions have a 16 MiB construction limit.')
    if (op.nodes.some(node => node.kernel?.reorganization !== undefined)) throw new Error('Adaptive charters must be recalibrated for new agent identities; they cannot be copied in a template.')
    const root = op.nodes.find(node => !node.parentId)
    if (!root || root.kind === 'agent' || op.nodes.filter(node => !node.parentId).length !== 1) throw new Error('A template needs exactly one container root with no parent.')
    const known = new Set(op.nodes.map(node => node.id))
    if (op.nodes.some(node => node.parentId && !known.has(node.parentId)) || op.links.some(link => !known.has(link.from) || !known.has(link.to))) throw new Error('Template parents and relationships must reference its own definitions.')
    const allocation = effectiveBudget({ ...next, nodes: [...nodes.values()] }, parent.id)
    societySchema.parse({ version: 1, id: 'template', name: 'Institution template', revision: 0, nodes: op.nodes.map(node => node.id === root.id ? { ...node, budget: node.budget ?? allocation } : node), links: op.links })
    for (let offset = 0; offset < op.count; offset++) {
      const number = op.start + offset; const id = (local: string) => identifier.parse(op.prefix + '-' + number + '-' + local)
      const text = (value: string) => value.replaceAll('{n}', String(number))
      const generated = op.nodes.map(original => {
        const node = structuredClone(original); node.id = id(original.id); node.name = text(node.name); node.purpose = text(node.purpose)
        node.parentId = original.parentId ? id(original.parentId) : parent.id
        if (original.id === root.id) { const p = original.position ?? { x: 0, z: 0, floor: 0 }; node.position = { x: p.x + op.origin.x + (number - 1) % op.columns * op.gap, z: p.z + op.origin.z + Math.floor((number - 1) / op.columns) * op.gap, floor: p.floor + op.origin.floor } }
        if (node.agent) { node.agent.instruction = text(node.agent.instruction); if (op.families === 'per-instance') node.agent.family = id(node.agent.family) }
        if (node.program) { node.program.name = text(node.program.name); for (const step of node.program.steps) { if (!known.has(step.target)) throw new Error('Template workflow targets must reference definitions inside the template.'); step.target = id(step.target); step.objective = text(step.objective) } }
        return societyNode.parse(node)
      })
      const generatedLinks = op.links.map(link => societyLink.parse({ ...link, id: id(link.id), from: id(link.from), to: id(link.to), description: text(link.description) }))
      const existing = generated.filter(node => nodes.has(node.id)); const existingLinks = generatedLinks.filter(link => links.has(link.id))
      if (existing.length || existingLinks.length) {
        if (existing.length !== generated.length || existingLinks.length !== generatedLinks.length || generated.some(node => hashJson(node) !== hashJson(nodes.get(node.id))) || generatedLinks.some(link => hashJson(link) !== hashJson(links.get(link.id)))) throw new Error('Template instance ' + number + ' collides with existing or customized definitions. Choose a new prefix or starting number; existing work was not replaced.')
        continue
      }
      for (const node of generated) emit({ type: 'putNode', node })
      for (const link of generatedLinks) emit({ type: 'putLink', link })
    }
  }
  next.nodes = [...nodes.values()]; next.links = [...links.values()]
  if (next.nodes.find(node => !node.parentId)?.id !== society.nodes.find(node => !node.parentId)?.id) throw new Error('The root identity is permanent. Rename it instead of replacing it.')
  const changed = <T>(before: Map<string, T>, after: Map<string, T>, ids: Set<string>) => [...ids].filter(id => before.has(id) !== after.has(id) || before.has(id) && hashJson(before.get(id)) !== hashJson(after.get(id)))
  return { society: societySchema.parse({ ...next, revision: society.revision + 1 }), operations: expanded, nodeIds: changed(originalNodes, nodes, touchedNodes), linkIds: changed(originalLinks, links, touchedLinks) }
}
export function applySocietyOperations(society: Society, operations: SocietyOperation[]) { return prepareSocietyOperations(society, operations).society }

export const organizationLocation = z.strictObject({ scopeId: identifier.optional(), selectedId: identifier.optional(), floor: z.union([z.literal('all'), z.number().int().min(0).max(100)]).default('all'), followBuild: z.boolean().default(true) })
export const societyCommand = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('configureEntity'), id: identifier, revision: z.number().int().nonnegative(), target: identifier, changes: entityChanges }),
  z.strictObject({ type: z.literal('list') }),
  z.strictObject({ type: z.literal('read'), id: identifier, sinceRevision: z.number().int().nonnegative().optional(), runId: identifier.optional(), agentId: identifier.optional() }),
  z.strictObject({ type: z.literal('create'), ifMissing: z.boolean().optional(), society: societySchema }),
  z.strictObject({ type: z.literal('edit'), id: identifier, revision: z.number().int().nonnegative(), operations: z.array(societyOperation).min(1).max(1000) }),
  z.strictObject({ type: z.literal('inspectAdaptive'), id: identifier, target: identifier, input: z.unknown().optional() }),
  z.strictObject({ type: z.literal('configureAdaptive'), id: identifier, target: identifier, revision: z.number().int().nonnegative(), input: z.unknown().refine(value => value !== undefined, 'Choose a calibration input.'), expectedHash: digest }),
  z.strictObject({ type: z.literal('disableAdaptive'), id: identifier, target: identifier, revision: z.number().int().nonnegative(), expectedHash: digest }),
  z.strictObject({ type: z.literal('build'), requestId: z.uuid().optional(), id: identifier, focusId: identifier.optional(), scopeRoot: identifier.optional(), revision: z.number().int().nonnegative(), providerId: z.string().min(1), instruction: z.string().trim().min(1).max(12000) }),
  z.strictObject({ type: z.literal('restore'), id: identifier, revision: z.number().int().nonnegative(), targetRevision: z.number().int().nonnegative() }),
  z.strictObject({ type: z.literal('resumeBuild'), requestId: z.uuid().optional(), id: identifier }),
  z.strictObject({ type: z.literal('stopBuild'), id: identifier }),
  z.strictObject({ type: z.literal('launchProgram'), id: identifier, target: identifier, revision: z.number().int().nonnegative(), requestId: z.uuid().optional(), artifactText: z.string().min(1).max(200000) }),
  z.strictObject({ type: z.literal('rerunWorkflow'), id: identifier, programId: z.uuid(), revision: z.number().int().nonnegative(), requestId: z.uuid() }),
  z.strictObject({ type: z.literal('rerunDecision'), id: identifier, runId: identifier, revision: z.number().int().nonnegative(), requestId: z.uuid() }),
  z.strictObject({ type: z.literal('exportProgramAudit'), id: identifier, programId: z.uuid() }),
  z.strictObject({ type: z.literal('controlProgram'), id: identifier, programId: z.uuid(), action: z.enum(['pause', 'resume', 'cancel']) }),
  z.strictObject({ type: z.literal('preview'), id: identifier, target: identifier }),
  z.strictObject({ type: z.literal('launch'), budget: usageSchema.optional(), requestId: z.uuid().optional(), id: identifier, revision: z.number().int().nonnegative(), target: identifier, objective: z.string().trim().min(1).max(12000), artifactText: z.string().min(1).max(200000), checks: z.array(z.unknown()).max(128).default([]), concurrency: z.number().int().min(1).max(64) }),
  z.strictObject({ type: z.literal('control'), id: identifier, runId: identifier, action: z.enum(['pause', 'resume', 'cancel']) }),
  z.strictObject({ type: z.literal('journal'), id: identifier, runId: identifier }),
  z.strictObject({ type: z.literal('steer'), id: identifier, runId: identifier, head: z.string().length(64), phase: identifier, operator: identifier, guidance: z.string().trim().min(1).max(1024) }),
  z.strictObject({ type: z.literal('rule'), id: identifier, runId: identifier, head: z.string().length(64), operator: identifier, rationale: z.string().trim().min(1).max(4000), ruling: z.enum(['uphold', 'dismiss-counterexample', 'inconclusive']) }),
])
export type SocietyCommand = z.infer<typeof societyCommand>
export type SocietyExecution = { previousRunId?: string; programId?: string; id: string; target: string; revision: number; status: string; phase?: string; futurePhases?: string[]; spent: z.infer<typeof usageSchema>; reserved: z.infer<typeof usageSchema>;
  decision?: { verdict: string; reason: string; approvals: number; families: number }; head?: string; error?: string;
  agents: { id: string; state: string; verdict?: 'approve' | 'reject' | 'abstain'; text?: string }[]; docket?: string; reorganizations?: { rule: string; phase: string; from: string; specHash: string }[] }
export type SocietyBuild = {
  id: string; state: 'running' | 'complete' | 'stopped' | 'failed' | 'interrupted' | 'needs-model'; message?: string; instruction: string; providerId: string; focusId?: string; scopeRoot?: string;
  initialRevision?: number; startedAt: string; finishedAt?: string; error?: string; batches: number;
  changes: { revision: number; summary: string; nodeIds: string[]; nodeCount?: number; relationshipCount?: number; at: string }[]
}
export type SocietyResult = { societies: { id: string; name: string; revision: number; nodes: number }[]; society?: Society; unchanged?: { id: string; revision: number }; executions?: SocietyExecution[]; programs?: ProgramSummary[];
  build?: SocietyBuild; building?: boolean; buildError?: string; spec?: OrgSpec; adaptive?: AdaptiveCharterReview; safetyCertificates?: ReturnType<typeof verifySocietySafety>; journal?: string; auditBundle?: string; auditHash?: string; history?: { revision: number; at: string; summary: string }[] }
