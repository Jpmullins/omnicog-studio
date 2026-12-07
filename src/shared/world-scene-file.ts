import { z } from 'zod'
import { canonicalJson } from "@omnicog/core/kernel/canonical"
import { generatedObjectLimit } from "@omnicog/worlds/shared/generated-design"
import { generatedDesignEntry,generatedDesignRegistry,referencedGeneratedObject,resolveGeneratedObject } from "@omnicog/worlds/shared/generated-design-library"
import type { GeneratedDesignEntry } from "@omnicog/worlds/shared/generated-design-library"
import { initialSociety,placeAppearance,siteLayout,societyNode,societySchema } from './society.js'
import type { SiteLayout,Society } from './society.js'

export const worldSceneFileByteLimit = 16*1024*1024
const portableSite = z.strictObject({
  floor:siteLayout.shape.floor,items:siteLayout.shape.items,
  generated:z.array(referencedGeneratedObject).max(generatedObjectLimit).optional(),
})
const portableAppearance = placeAppearance.omit({ character:true,skinTone:true }).extend({
  furnishings:societyNode.shape.appearance.unwrap().shape.furnishings,
  motionLinks:societyNode.shape.appearance.unwrap().shape.motionLinks,
  roomMotionLinks:societyNode.shape.appearance.unwrap().shape.roomMotionLinks,
  sites:z.array(portableSite).max(101).optional(),roomSites:z.array(portableSite).max(101).optional(),
})
const portablePlace = societyNode.pick({ id:true,parentId:true,name:true,purpose:true,position:true }).extend({
  kind:societyNode.shape.kind.exclude(['agent']),
  appearance:portableAppearance.optional(),
})
export const worldSceneBlueprint = z.strictObject({
  title:societySchema.shape.name,places:z.array(portablePlace).min(1).max(10_000),
  designs:z.array(generatedDesignEntry),
})
export type WorldSceneBlueprint = z.infer<typeof worldSceneBlueprint>
const worldSceneFile = z.strictObject({ format:z.literal('omnicog.world-scene.v1'),scene:worldSceneBlueprint })

export function instantiateWorldScene(scene:WorldSceneBlueprint,name:string,worldId:string):Society {
  const library = generatedDesignRegistry(scene.designs)
  const world = initialSociety(name,worldId)
  const realize = (sites?:z.infer<typeof portableSite>[])=>sites?.map(site=>({
    ...site,generated:site.generated?.map(item=>resolveGeneratedObject(item,library)),
  }))
  const nodes = scene.places.map(({ appearance,...place })=>({
    ...place,
    ...(!place.parentId && { name,budget:world.nodes[0].budget }),
    appearance:appearance && { ...appearance,sites:realize(appearance.sites),
      ...(appearance.roomSites && {roomSites:realize(appearance.roomSites)}) },
  }))
  return societySchema.parse({ ...world,nodes })
}

export function writeWorldScene(world:Society) {
  const byGeometry = new Map<string,GeneratedDesignEntry>()
  const reference = (sites?:SiteLayout[])=>sites?.map(site=>({
    ...site,generated:site.generated?.map(({ design,...placement })=>{
      const key = canonicalJson(design)
      let entry = byGeometry.get(key)
      if (!entry) {
        entry = { id:'design-'+(byGeometry.size+1),design }
        byGeometry.set(key,entry)
      }
      return { ...placement,designId:entry.id }
    }),
  }))
  const places = world.nodes.flatMap(node=>{
    if (node.kind==='agent') return []
    const { id,parentId,kind,name,purpose,position,appearance } = node
    const { character:_,skinTone:__,sites,roomSites,...visuals } = appearance ?? {}
    return [{ id,parentId,kind,name,purpose,position,appearance:appearance && { ...visuals,sites:reference(sites),roomSites:reference(roomSites) } }]
  })
  const scene:WorldSceneBlueprint = { title:world.name,places,designs:[...byGeometry.values()] }
  const text = JSON.stringify({ format:'omnicog.world-scene.v1',scene })+'\n'
  if (new TextEncoder().encode(text).byteLength>worldSceneFileByteLimit) throw new Error('This scene exceeds the 16 MiB scene file limit.')
  return text
}

export function readWorldScene(source:string):WorldSceneBlueprint {
  if (source.length>worldSceneFileByteLimit || new TextEncoder().encode(source).byteLength>worldSceneFileByteLimit) {
    throw new Error('This scene exceeds the 16 MiB scene file limit.')
  }
  let json:unknown
  try { json = JSON.parse(source) }
  catch { throw new Error('Choose a readable Omnicog scene JSON file.') }
  try {
    const { scene } = worldSceneFile.parse(json)
    instantiateWorldScene(scene,scene.title,'preview-scene')
    return scene
  } catch (cause) {
    if (!(cause instanceof z.ZodError)) throw cause
    if (cause.issues.some(issue=>issue.path[0]==='format')) throw new Error('Choose an Omnicog world scene export.')
    const issue = cause.issues[0]
    const path = issue?.path.join('.')
    throw new Error(path ? `${path} — ${issue.message}` : issue?.message ?? 'Review the scene file.')
  }
}

export function sceneContents(scene:WorldSceneBlueprint) {
  const floors = scene.places.flatMap(place=>[...place.appearance?.sites??[],...place.appearance?.roomSites??[]])
  const objects = floors.flatMap(floor=>floor.generated??[])
  return { places:scene.places.length,objects:objects.length,designs:scene.designs.length,
    artifacts:objects.filter(item=>item.artifact).length }
}
