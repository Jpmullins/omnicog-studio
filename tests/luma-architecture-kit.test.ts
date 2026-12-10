import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Box3, Color, Mesh, MeshStandardMaterial, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { arcadeFacadeIds, architectureModuleFiles, architectureModuleIds, configuredFacade, facadeSlots, forumFacadeIds, isModularFacade, marketFacadeIds, modularFacades, modularFootprint } from "@merocosm/worlds/shared/luma-architecture-kit"
import { lumaRoomForPlace } from "@merocosm/worlds/shared/luma-assets"
import { facadeFinishColor, facadeFinishIds } from "@merocosm/worlds/shared/luma-facade-finishes"
import { createArcadeDistrict, createForum, createMarketQuarter } from '../src/shared/survey-campus.js'
import { planWalkwayRoutes } from "@merocosm/worlds/shared/luma-pedestrian-route"
import { campusLayout, landscapeLayout } from "@merocosm/worlds/ui/organization-landscape"
import { makePlaceInstances, requiredPlaceAssets, templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"
import type { PlaceLibrary } from "@merocosm/worlds/ui/organization-place-models"
import { siteKit } from "@merocosm/worlds/shared/luma-site-kit"
import type { FacadeModuleReplacement } from "@merocosm/worlds/shared/luma-architecture-kit"
import { applySocietyOperations, societySchema } from '../src/shared/society.js'
import { organizationBounds } from "@merocosm/worlds/ui/organization-map-layout"
import { organizationSceneKey } from "@merocosm/worlds/ui/organization-scene-key"
import { planCampusSurvey } from "@merocosm/worlds/ui/luma-campus-survey"
import { flightYardLayout } from "@merocosm/worlds/ui/luma-flight-yard"


const nodes = createArcadeDistrict('Arcade District', 'test-arcade').nodes.slice(1)
const forum = createForum('LUMA Forum', 'test-forum')
const forumNodes = forum.nodes.slice(1)
const market = createMarketQuarter('LUMA Market Quarter', 'test-market')
const marketNodes = market.nodes.slice(1)
const empty = new Map()

test('The arcade buildings have distinct assembled footprints and paths connect their actual entrances', () => {
  assert.deepEqual(nodes.map(node => node.appearance?.asset).sort(), [...arcadeFacadeIds].sort())
  assert.equal(new Set(nodes.map(node => lumaRoomForPlace(node.appearance))).size, 4)
  const grounds = campusLayout(nodes, 'garden')!
  const { roads } = landscapeLayout(nodes, 'garden')
  assert.equal(grounds.routes.length, 3)
  for (const [index, node] of nodes.entries()) {
    const id = node.appearance?.asset
    assert.ok(isModularFacade(id))
    const footprint = grounds.footprints[index]
    assert.deepEqual(footprint, { ...node.position, ...modularFootprint(id, node.appearance?.rotation ?? 0) })
    assert.ok([...roads, ...grounds.walks].every(path => Math.abs(path.x - footprint.x) >= (path.width + footprint.width)/2 ||
      Math.abs(path.z - footprint.z) >= (path.depth + footprint.depth)/2))
  }
  const draft = createArcadeDistrict('Arcade', 'another-arcade').nodes[0].appearance!.sites![0]
  for (const prop of draft.items) {
    const size = siteKit[prop.asset]
    const [width, depth] = prop.rotation%2 ? [size.depth, size.width] : [size.width, size.depth]
    assert.ok(grounds.footprints.every(rect => Math.abs(rect.x-prop.x) >= (rect.width+width)/2 ||
      Math.abs(rect.z-prop.z) >= (rect.depth+depth)/2), prop.id)
  }
})

test('The Forum recipes place entrances against clear routes and share foundations across both packs', () => {
  assert.deepEqual(forumNodes.map(node => node.appearance?.asset).sort(), [...forumFacadeIds].sort())
  assert.equal(new Set(forumNodes.map(node => lumaRoomForPlace(node.appearance))).size, 4)
  const grounds = campusLayout(forumNodes, 'garden')!
  assert.equal(grounds.routes.length, 3)
  for (const id of forumFacadeIds) assert.ok(modularFacades[id].parts.some(part => part.asset === 'luma/arcade-plinth'))
  assert.ok(modularFacades['luma/lantern-exchange'].parts.some(part => part.asset === 'luma/arcade-gallery-link'))
  assert.ok(modularFacades['luma/canopy-conservatory'].parts.some(part => part.asset === 'luma/forum-atrium' && part.turn === 3))
  for (const item of forum.nodes[0].appearance!.sites![0].items) {
    const size = siteKit[item.asset]
    const [width, depth] = item.rotation % 2 ? [size.depth, size.width] : [size.width, size.depth]
    assert.ok(grounds.footprints.every(rect => Math.abs(rect.x-item.x) >= (rect.width+width)/2 ||
      Math.abs(rect.z-item.z) >= (rect.depth+depth)/2), item.id)
  }
})

test('The architecture packs batch distinct finishes and geometry across a 1,024-building district', async () => {
  const library: PlaceLibrary = new Map()
  const metrics = await Promise.all(architectureModuleIds.map(async id => {
    return Promise.all(([id, `${id}-overview`] as const).map(async key => {
      const bytes = await readFile('public/luma-assets/' + architectureModuleFiles[key])
      const model = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset+bytes.byteLength), '')
      const box = new Box3().setFromObject(model.scene, true)
      assert.ok(Math.abs(box.min.y) < .008, key)
      let triangles = 0
      model.scene.traverse(object => {
        if (object instanceof Mesh) triangles += (object.geometry.index?.count ?? object.geometry.attributes.position.count) / 3
      })
      library.set(key, templatesForPlace(model.scene))
      return triangles
    }))
  }))
  for (const [index, [detail, overview]] of metrics.entries()) {
    assert.ok(overview < detail / 2, architectureModuleIds[index] + ' has a lighter overview')
  }
  const sampleNodes = [...nodes, ...forumNodes, ...marketNodes]
  const large = Array.from({ length: 1024 }, (_, index) => ({ ...sampleNodes[index % sampleNodes.length], id: 'building-' + index,
    position: { floor: 0, x: (index%32)*16, z: Math.floor(index/32)*16 } }))
  const moduleSlots = large.reduce((sum, node) => {
    const id = node.appearance?.asset
    return sum + (isModularFacade(id) ? modularFacades[id].parts.length : 0)
  }, 0)
  assert.deepEqual(requiredPlaceAssets(large, empty, empty, true), requiredPlaceAssets(sampleNodes, empty, empty, true))
  const variants = Array.from({ length: 1024 }, (_, index) => {
    const facadeModules = variantsForAssembly(index)
    return { ...forumNodes[0], id: 'variant-' + index, position: large[index].position,
      appearance: { ...forumNodes[0].appearance!, facadeModules, facadeFinish: facadeFinishIds[index % facadeFinishIds.length] } }
  })
  assert.equal(new Set(variants.map(variant => configuredFacade('luma/assembly-hall', variant.appearance.facadeModules).parts
    .map(part => part.asset).join(','))).size, variants.length)
  const variantGraph = societySchema.parse({ ...forum, nodes: [forum.nodes[0], ...variants] })
  const variantNodes = variantGraph.nodes.slice(1)
  const variantAssets = requiredPlaceAssets(variantNodes, empty, empty, true)
  const optimizedVariants = makePlaceInstances(variantNodes, empty, empty, library, true)
  const models = makePlaceInstances(large, empty, empty, library, true)
  const sample = makePlaceInstances(sampleNodes, empty, empty, library, true)
  const detailed = makePlaceInstances(sampleNodes, empty, empty, library)
  try {
    assert.ok(variantAssets.has('luma/forum-breeze-canopy-overview'))
    assert.equal(optimizedVariants.instances, variants.length * modularFacades['luma/assembly-hall'].parts.length)
    assert.equal(optimizedVariants.objects.length, [...variantAssets].reduce((sum, id) => sum + library.get(id)!.length, 0))
    assert.equal(models.instances, moduleSlots)
    assert.equal(models.objects.length, sample.objects.length)
    assert.equal(new Set(models.objects.map(mesh => mesh.userData.assetId)).size, requiredPlaceAssets(sampleNodes, empty, empty, true).size)
    assert.ok(models.objects.length < detailed.objects.length)
    const hall = marketNodes[0]
    const finishes = facadeFinishIds.map(facadeFinish => ({
      ...hall, id: facadeFinish, appearance: { ...hall.appearance!, facadeFinish },
    }))
    const painted = [false, true].map(overview => makePlaceInstances(finishes, empty, empty, library, overview))
    try {
      for (const models of painted) {
        const tint = new Color('#ffe6a0')
        models.tint('original', new Color('#ffffff'))
        models.tint('iris', tint)
        const touched = new Set()
        for (const mesh of models.objects) {
          const material = mesh.material
          if (!(material instanceof MeshStandardMaterial)) continue
          if (facadeFinishColor('iris', material.name)) touched.add(material.name)
          const color = new Color()
          mesh.userData.placeOwners.forEach((finish: typeof facadeFinishIds[number], slot: number) => {
            mesh.getColorAt(slot, color)
            color.multiply(material.color)
            const paint = facadeFinishColor(finish, material.name)
            const target = paint ? new Color(paint) : material.color.clone()
            if (finish === 'iris') target.multiply(tint)
            assert.ok(new Vector3(color.r, color.g, color.b).distanceTo(new Vector3(target.r, target.g, target.b)) < .00001,
              `${mesh.userData.assetId} · ${material.name} · ${finish}`)
          })
        }
        assert.ok(touched.size >= 3)
      }
    } finally {
      painted.forEach(models => models.dispose())
    }
    const sunroom = nodes[0]
    detailed.transform(sunroom.id, sunroom.position!)
    const plinth = detailed.objects.find(mesh => mesh.userData.assetId === 'luma/arcade-plinth')!
    const matrix = plinth.instanceMatrix.array
    const expected = new Vector3(sunroom.position!.x, .03, sunroom.position!.z + 3.6)
    assert.ok(new Vector3(matrix[12], matrix[13], matrix[14]).distanceTo(expected) < .0001)
  } finally {
    optimizedVariants.dispose()
    models.dispose()
    sample.dispose()
    detailed.dispose()
  }
})

test('Facade finishes persist across edits and refresh exterior and miniature districts', () => {
  const [root, hall] = market.nodes
  const edited = applySocietyOperations(market, [{
    type: 'stylePlaces', target: root.id, scope: 'subtree', appearance: { facadeFinish: 'iris' }, automaticAsset: false,
  }])
  const saved = societySchema.parse(JSON.parse(JSON.stringify(edited)))
  const [, updated] = saved.nodes
  assert.equal(saved.nodes[0].appearance?.facadeFinish, undefined)
  assert.ok(saved.nodes.slice(1).every(node => node.appearance?.facadeFinish === 'iris'))
  const key = (nodes: typeof market.nodes, contents = empty, interior = false) =>
    organizationSceneKey(nodes, empty, contents, [], { interior, landscape: 'garden' })
  assert.notEqual(key([hall]), key([updated]))
  assert.notEqual(key([root], new Map([[root.id, [hall]]])), key([root], new Map([[root.id, [updated]]])))
  assert.equal(key([hall], empty, true), key([updated], empty, true))
  assert.deepEqual(organizationBounds([hall], empty), organizationBounds([updated], empty))
  assert.deepEqual(requiredPlaceAssets([hall], empty, empty), requiredPlaceAssets([updated], empty, empty))
  for (const op of [
    { appearance: { facadeFinish: 'original' as const }, automaticAsset: false },
    { appearance: { asset: 'luma/observatory' as const }, automaticAsset: false },
    { appearance: {}, automaticAsset: true },
  ]) {
    const next = applySocietyOperations(saved, [{ type: 'stylePlaces', target: hall.id, scope: 'self', ...op }])
    assert.equal(next.nodes[1].appearance?.facadeFinish, undefined)
  }
  const switched = applySocietyOperations(saved, [{
    type: 'stylePlaces', target: hall.id, scope: 'self', appearance: { asset: 'luma/meridian-observatory' }, automaticAsset: false,
  }])
  assert.equal(switched.nodes[1].appearance?.facadeFinish, 'iris')
  assert.equal(societySchema.safeParse({ ...saved, nodes: [root, { ...updated, appearance: { ...updated.appearance, asset: undefined } }] }).success, false)
})

test('The Market Quarter shares construction slots and keeps a clear, connected path through its court', () => {
  assert.deepEqual(marketNodes.map(place => place.appearance?.asset).sort(), [...marketFacadeIds].sort())
  assert.equal(new Set(marketNodes.map(place => lumaRoomForPlace(place.appearance))).size, 3)
  const grounds = campusLayout(marketNodes, 'garden')!
  assert.equal(grounds.routes.length, 2)
  const layouts = market.nodes[0].appearance!.sites!
  for (const item of layouts[0].items) {
    const size = siteKit[item.asset]
    const [width, depth] = item.rotation % 2 ? [size.depth, size.width] : [size.width, size.depth]
    assert.ok(grounds.footprints.every(rect => Math.abs(rect.x-item.x) >= (rect.width+width)/2 ||
      Math.abs(rect.z-item.z) >= (rect.depth+depth)/2), item.id)
  }
  const path = planWalkwayRoutes(layouts)
  assert.equal(path.endpoints.length, 2)
  assert.ok(path.route(path.endpoints[0], path.endpoints[1])!.length > 16)
  const marketHall = facadeSlots('luma/market-hall')
  assert.ok(marketHall.find(slot => slot.column === 1 && slot.level === 0)?.choices.includes('luma/forum-colonnade'))
  assert.ok(marketHall.find(slot => slot.column === 0 && slot.level === 'roof')?.choices.includes('luma/arcade-lantern'))
  assert.ok(facadeSlots('luma/sunroom-pavilion').find(slot => slot.column === 1 && slot.level === 0)?.choices.includes('luma/market-ribbon-entry'))
})

function variantsForAssembly(index: number) {
  return facadeSlots('luma/assembly-hall').flatMap(slot => {
    const asset = slot.choices[index % slot.choices.length]
    index = Math.floor(index / slot.choices.length)
    return asset === slot.asset ? [] : [{ column: slot.column, level: slot.level, asset }]
  })
}

test('Compatible facade replacements persist and inform the district, overview and survey clearance', () => {
  const assembly = forumNodes.find(node => node.id === 'forum-assembly')!
  const id = 'luma/assembly-hall'
  const modules: FacadeModuleReplacement[] = [
    { column: 0, level: 0, asset: 'luma/arcade-service-bay' },
    { column: 0, level: 'roof', asset: 'luma/forum-breeze-canopy' },
    { column: 1, level: 'roof', asset: 'luma/forum-meridian-dome' },
  ]
  const style = (facadeModules: FacadeModuleReplacement[]) => applySocietyOperations(forum, [{
    type: 'stylePlaces', target: assembly.id, scope: 'self', appearance: { facadeModules }, automaticAsset: false,
  }])
  const edited = style(modules), reloaded = societySchema.parse(JSON.parse(JSON.stringify(edited)))
  const replacement = reloaded.nodes.find(node => node.id === assembly.id)!
  assert.deepEqual(replacement.appearance?.facadeModules, modules)
  const before = modularFacades[id], after = configuredFacade(id, modules)
  assert.equal(after.width, before.width)
  assert.equal(after.depth, before.depth)
  assert.deepEqual(after.entrance, before.entrance)
  assert.equal(after.room, before.room)
  assert.ok(after.height > before.height)
  assert.equal(organizationBounds([replacement], empty).maxY, after.height + 3)
  assert.deepEqual(requiredPlaceAssets([replacement], empty, empty).has('luma/forum-breeze-canopy'), true)
  const root = forum.nodes[0]
  const originalContents = new Map([[root.id, [assembly]]]), changedContents = new Map([[root.id, [replacement]]])
  assert.ok(requiredPlaceAssets([root], empty, changedContents).has('luma/forum-breeze-canopy-overview'))
  assert.notEqual(organizationSceneKey([root], empty, originalContents, [], { interior: false, landscape: 'garden' }),
    organizationSceneKey([root], empty, changedContents, [], { interior: false, landscape: 'garden' }))
  assert.notEqual(organizationSceneKey([assembly], empty, empty, [], { interior: false, landscape: 'garden' }),
    organizationSceneKey([replacement], empty, empty, [], { interior: false, landscape: 'garden' }))
  const flight = flightYardLayout({ x: 0, z: 0, floor: 0 }, 0)
  const elevated = { ...replacement, position: { x: 0, z: 0, floor: 2 } }
  assert.equal(planCampusSurvey(flight, [], [elevated], empty).altitude, 14 + after.height + 3)
  assert.throws(() => style([modules[0], modules[0]]), /compatible module/)
  assert.throws(() => style([{ column: 1, level: 0, asset: 'luma/arcade-service-bay' }]), /compatible module/)
  assert.throws(() => style([{ column: 7, level: 0, asset: 'luma/arcade-service-bay' }]), /column/)
  for (const appearance of [{ facadeModules: [] }, { asset: 'luma/meridian-observatory' as const }]) {
    const next = applySocietyOperations(edited, [
      { type: 'stylePlaces', target: assembly.id, scope: 'self', appearance: { ...appearance }, automaticAsset: false },
    ])
    assert.equal(next.nodes.find(node => node.id === assembly.id)!.appearance?.facadeModules, undefined)
  }
})
