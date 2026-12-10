import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Box3, Matrix4, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { lumaAssetFiles } from "@merocosm/worlds/shared/luma-assets"
import tideFerry from "@merocosm/worlds/shared/luma-tide-ferry.json" with { type: 'json' }
import { advancePedestrianRoute, ferryBoardingLimit, pedestrianFerryAt, planWalkwayRoutes,
  samplePedestrianRoute, walkwayFerryPosition } from "@merocosm/worlds/shared/luma-pedestrian-route"
import { createTideFerry } from '../src/shared/survey-campus.js'
import { makeWalkwaySnap } from "@merocosm/worlds/shared/luma-walkways"
import { makeSiteInstances, templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"
import { siteMountHeight, siteWaterCuts } from "@merocosm/worlds/ui/luma-site-layout"
import { tideFerryAsset, tideFerryClip } from "@merocosm/worlds/ui/luma-tide-ferry"
import type { WalkwayPreview } from "@merocosm/worlds/ui/luma-walkway-preview"

const world = createTideFerry('Tide Ferry', 'tide-demo')
const layouts = world.nodes[0].appearance!.sites!
const crossing = layouts[0].items.find(item => item.asset === tideFerryAsset)!
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < .005, `${a} vs ${b}`)

test('The garden paths snap to both ferry landings and keep the rider on deck in either direction', () => {
  const cuts = siteWaterCuts(layouts)
  assert.deepEqual(cuts, [{ x: 0, z: 0, floor: 0, width: tideFerry.waterWidth, depth: tideFerry.waterDepth }])
  const snap = makeWalkwaySnap([crossing])
  assert.equal(snap('luma/walkway-straight', .14, -12.43).z, -12.55)

  const graph = planWalkwayRoutes(layouts)
  assert.equal(graph.endpoints.length, 2)
  for (const from of graph.endpoints) {
    const route = graph.route(from, graph.destinations(from)[0])!
    const ride = route.ferries?.[0]
    assert.ok(ride)
    assert.equal(route.ferries!.length, 1)
    const start = route.distances[ride.segment], finish = route.distances[ride.segment + 1]
    near(finish - start, tideFerry.berthZ * 2)
    assert.equal(pedestrianFerryAt(route,start), ride)
    const halfway = start + (finish - start) * .38
    const state = walkwayFerryPosition(route,ride,halfway)
    const point = samplePedestrianRoute(route,halfway)
    near(point.z,state.offset)
    near(point.y,siteMountHeight + tideFerry.deckY)
    assert.equal(state.south + state.north,0)
    assert.ok((ride.bank > 0 ? state.wakeSouth : state.wakeNorth) > .8)
    assert.ok((ride.bank > 0 ? state.wakeNorth : state.wakeSouth) === 0)
    const exit = walkwayFerryPosition(route,ride,finish+.80)
    assert.equal(ride.bank > 0 ? exit.north : exit.south,1)
    near(advancePedestrianRoute(route,start,1,1.52),start+tideFerry.voyageSpeed)
  }
})

test('The published ferry repositions empty and opens the correct ramp before the rotated upper-floor rider can board', async () => {
  const bytes = await readFile('public/luma-assets/' + lumaAssetFiles[tideFerryAsset])
  const gltf = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset+bytes.byteLength),'')
  const gallery = gltf.animations.find(clip => clip.name === tideFerryClip)!
  assert.ok(gallery.duration > 14)
  const boat = gltf.scene.getObjectByName('TideFerryBoat')!
  const wake = gltf.scene.getObjectByName('TideFerryWakeSouth')!
  assert.ok(wake.scale.x > 0 && wake.scale.x < .03)
  assert.ok(gallery.tracks.some(track => track.name === boat.name + '.position'))
  const ramp = gltf.scene.getObjectByName('TideFerryRampSouth')!
  const rest = new Box3().setFromObject(ramp,true)
  const dockZ = new Box3().setFromObject(gltf.scene.getObjectByName('FerryGateSouthLeft')!,true).getCenter(new Vector3()).z
  assert.ok(rest.min.z < dockZ && rest.max.z > dockZ,'the extended ramp reaches the boarding threshold')
  const templates = templatesForPlace(gltf.scene,gltf.animations,{ rigClip: tideFerryClip, preciseBounds: true })
  const rotated = [{ floor: 2, items: [{ ...crossing, x: 2, z: 4, rotation: 1 as const }] }]
  const graph = planWalkwayRoutes(rotated)
  const route = graph.route(graph.endpoints[1],graph.endpoints[0])!
  const ride = route.ferries![0]
  assert.equal(ride.bank,-1)
  const model = makeSiteInstances(rotated,new Map([[tideFerryAsset,templates]]))
  const ferry = model.tideFerries!
  const walk: WalkwayPreview = { route, character: 'luma-field', metres: 0, paused: false, follow: false, report() {} }
  const start = route.distances[ride.segment]
  const hold = start - tideFerry.boardingDistance
  assert.equal(ferry.ready(ride.key,-1),false)
  near(advancePedestrianRoute(route,0,20,1.52,ferryBoardingLimit(route,0,ferry.ready)),hold)
  walk.metres = hold
  ferry.update(.1,walk,true)
  assert.equal(ferry.status.waiting,true)
  const frozen = ferry.status
  ferry.update(.1,walk,false)
  assert.deepEqual(ferry.status,frozen)
  const matrix = new Matrix4()
  let sailedEmpty = false
  for (let i = 0; i < 80 && !ferry.ready(ride.key,-1); i++) {
    ferry.update(.1,walk,true)
    sailedEmpty ||= ferry.status.offset < tideFerry.berthZ && ferry.status.offset > -tideFerry.berthZ
  }
  assert.ok(sailedEmpty && ferry.ready(ride.key,-1))
  const deck = samplePedestrianRoute(route,start)
  near(deck.x,2-tideFerry.berthZ)
  near(deck.z,4)
  near(deck.y,14+siteMountHeight+tideFerry.deckY)
  walk.metres = start + tideFerry.berthZ*.6
  ferry.update(.1,walk,true)
  assert.ok(ferry.status.moving && ferry.status.wakeNorth > 0)
  near(samplePedestrianRoute(route,walk.metres).x,2+ferry.status.offset)
  for (const mesh of model.objects) {
    mesh.getMatrixAt(0,matrix)
    assert.ok(matrix.elements.every(Number.isFinite))
  }
  model.dispose()
})
