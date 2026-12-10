import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { AnimationMixer, Box3, Mesh, Raycaster, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { lumaAssetFiles } from "@merocosm/worlds/shared/luma-assets"
import { advancePedestrianRoute, pedestrianLiftAt, planWalkwayRoutes, samplePedestrianRoute, walkwayLiftPosition } from "@merocosm/worlds/shared/luma-pedestrian-route"
import skyGarden from "@merocosm/worlds/shared/luma-sky-garden.json" with { type: 'json' }
import { makeWalkwaySnap } from "@merocosm/worlds/shared/luma-walkways"
import { createSkyGarden } from '../src/shared/survey-campus.js'
import type { SiteLayout } from '../src/shared/society.js'
import { makeSiteInstances, templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"
import type { PlaceLibrary } from "@merocosm/worlds/ui/organization-place-models"
import { skyLift, skyLiftClip } from "@merocosm/worlds/ui/luma-sky-garden-lift"
import type { WalkwayPreview } from "@merocosm/worlds/ui/luma-walkway-preview"

test('Sky Garden routes in both directions between saved floors and snaps only to the actual landing', () => {
  const layouts = createSkyGarden('Sky Garden', 'lift-route').nodes[0].appearance!.sites!
  assert.deepEqual(layouts.map(layout => layout.floor), [0, 1])
  const graph = planWalkwayRoutes(layouts)
  const [lower, upper] = graph.endpoints
  assert.equal(lower.floor, 0)
  assert.equal(upper.floor, 1)
  assert.match(upper.label, /Sky garden/)
  for (const [from, to, rising] of [[lower, upper, true], [upper, lower, false]] as const) {
    const route = graph.route(from, to)!
    const ride = route.lifts![0]
    const start = route.distances[ride.segment], end = route.distances[ride.segment + 1]
    assert.ok(Math.abs(end - start - skyGarden.rise) < 1e-8)
    assert.equal(pedestrianLiftAt(route, start - .02), undefined)
    assert.equal(pedestrianLiftAt(route, start + .1), ride)
    const before = walkwayLiftPosition(route, ride, start - 1)
    const after = walkwayLiftPosition(route, ride, end + 1)
    assert.equal(rising ? before.lower : before.upper, 1)
    assert.equal(rising ? after.upper : after.lower, 1)
    const moved = advancePedestrianRoute(route, start, 1, 1.52)
    assert.ok(Math.abs(moved - start - skyGarden.rideSpeed) < 1e-8)
    const halfway = samplePedestrianRoute(route, (start + end) / 2)
    assert.ok(Math.abs(halfway.y - ride.baseY - skyGarden.rise / 2) < 1e-8)
    assert.ok(Math.abs(Math.cos(halfway.yaw) - (rising ? -1 : 1)) < 1e-8)
    assert.deepEqual(walkwayLiftPosition(route, ride, (start + end) / 2),
      { y: halfway.y, height: 3.5, lower: 0, upper: 0 })
  }

  const floors: SiteLayout[] = [{ floor: 3, items: [{ id: 'lift', asset: skyLift, x: 9, z: 20, rotation: 0 }] }]
  const upperSnap = makeWalkwaySnap([], undefined, 4, floors)('luma/walkway-straight', 9.3, 15.71, 0)
  assert.deepEqual(upperSnap.join, { x: 9, z: 20 - skyGarden.portZ })
  assert.ok(Math.abs(upperSnap.z - 15.55) < .001)
  const wrongFloor = makeWalkwaySnap([], undefined, 3, floors)('luma/walkway-straight', 9.3, 15.71, 0)
  assert.equal(wrongFloor.join, undefined)
  assert.equal(planWalkwayRoutes([{ ...floors[0], floor: 100 }]).endpoints.length, 0)
})

test('The exported lift moves its real cabin and counterweight and synchronizes to the walking preview', async () => {
  const bytes = await readFile('public/luma-assets/' + lumaAssetFiles[skyLift])
  const { scene, animations: [clip] } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
  assert.equal(clip.name, skyLiftClip)
  const cabin = scene.getObjectByName('SkyLiftCabin')!
  const counterweight = scene.getObjectByName('SkyLiftCounterweight')!
  const groundDoor = scene.getObjectByName('SkyLiftGroundRight')!
  const upperDoor = scene.getObjectByName('SkyLiftGardenRight')!
  const mixer = new AnimationMixer(scene)
  mixer.clipAction(clip).play()
  mixer.setTime(0)
  scene.updateMatrixWorld(true)
  const back = scene.getObjectByName('SkyLiftBackRight')!
  const sight = new Raycaster(new Vector3(.28, skyGarden.deckY + 1.62, 0), new Vector3(0, 0, -1))
  const hits = sight.intersectObject(back, true)
  assert.ok(hits.length)
  for (const hit of hits) {
    assert.ok(hit.object instanceof Mesh)
    const material = Array.isArray(hit.object.material) ? hit.object.material[hit.face!.materialIndex] : hit.object.material
    assert.equal(material.transparent, true)
  }
  const rest = { cabin: cabin.position.y, counterweight: counterweight.position.y, groundDoor: groundDoor.position.x, upperDoor: upperDoor.position.x }
  mixer.setTime(1.6)
  assert.ok(Math.abs(groundDoor.position.x - rest.groundDoor - skyGarden.doorTravel) < .0001)
  assert.ok(Math.abs(upperDoor.position.x - rest.upperDoor) < .0001)
  mixer.setTime(10.9)
  assert.ok(Math.abs(cabin.position.y - rest.cabin - skyGarden.rise) < .0001)
  assert.ok(Math.abs(counterweight.position.y - rest.counterweight + skyGarden.rise) < .0001)
  assert.ok(Math.abs(upperDoor.position.x - rest.upperDoor - skyGarden.doorTravel) < .0001)
  assert.ok(new Box3().setFromObject(cabin).max.y < new Box3().setFromObject(scene).max.y - .10)
  mixer.setTime(0)
  const layouts = createSkyGarden('Sky Garden', 'lift-animation').nodes[0].appearance!.sites!
  const library: PlaceLibrary = new Map([[skyLift, templatesForPlace(scene, [clip], { rigClip: skyLiftClip })]])
  const site = makeSiteInstances(layouts, library)
  try {
    const graph = planWalkwayRoutes(layouts)
    const route = graph.route(graph.endpoints[0], graph.endpoints[1])!
    const { segment } = route.lifts![0]
    const end = route.distances[segment + 1]
    const walk: WalkwayPreview = { route, character: 'luma-guide', metres: (route.distances[segment] + end) / 2,
      paused: false, follow: false, report() {} }
    const rig = site.skyLifts!
    assert.equal(rig.update(.05, walk, true), true)
    assert.deepEqual(rig.status, { count: 1, height: 3.5, lower: 0, upper: 0, moving: true })
    assert.equal(rig.update(.05, walk, false), false)
    assert.equal(rig.status.moving, false)
    walk.metres = end + 1
    assert.equal(rig.update(.05, walk, true), true)
    assert.deepEqual(rig.status, { count: 1, height: 7, lower: 0, upper: 1, moving: false })
    assert.equal(rig.update(.05, undefined, true), true)
    assert.deepEqual(rig.status, { count: 1, height: 7, lower: 0, upper: 0, moving: false })
  } finally { site.dispose() }
})
