import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Euler, Mesh, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { lumaAssetFiles, publishedAssetMotion } from "@merocosm/worlds/shared/luma-assets"
import saltglass from "@merocosm/worlds/shared/luma-saltglass.json" with { type: 'json' }
import { siteKit } from "@merocosm/worlds/shared/luma-site-kit"
import { createSaltglassReach } from '../src/shared/survey-campus.js'
import { harborDock, harborSkiff, harborSkiffRoutes, harborWaterHeight, sampleSkiffRun, skiffLapSeconds } from "@merocosm/worlds/ui/luma-harbor-skiffs"
import { makeSiteInstances, templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"

const layouts = createSaltglassReach('Saltglass', 'test-skiff').nodes[0].appearance!.sites!
const inlet = layouts[0].items.find(item => item.asset === 'luma/saltglass-inlet')!
const dock = layouts[0].items.find(item => item.asset === harborDock)!
const stops = saltglass.skiff.seconds

test('The skiff turns inside the water and clears the dock throughout a complete lap', () => {
  const routes = harborSkiffRoutes(layouts)
  assert.equal(routes.length, 1)
  const [route] = routes
  const { width, depth } = saltglass.cuts['luma/saltglass-inlet']
  const pier = siteKit[harborDock]
  const { halfLength, halfBeam, portOffset } = saltglass.skiff.hull
  for (let i = 0; i <= 320; i++) {
    const p = route.course.getPointAt(i / 320), v = route.course.getTangentAt(i / 320)
    p.x -= v.z * portOffset
    p.z += v.x * portOffset
    const x = Math.abs(v.x) * halfLength + Math.abs(v.z) * halfBeam
    const z = Math.abs(v.z) * halfLength + Math.abs(v.x) * halfBeam
    assert.ok(Math.abs(p.x - inlet.x) + x < width / 2 - .55 && Math.abs(p.z - inlet.z) + z < depth / 2 - .55)
    assert.ok(Math.abs(p.x - dock.x) > pier.depth / 2 + x || Math.abs(p.z - dock.z) > pier.width / 2 + z)
  }
  assert.ok(route.course.getPointAt(0).distanceTo(route.course.getPointAt(1)) < 1e-6)
  assert.ok(route.course.getTangentAt(0).distanceTo(route.course.getTangentAt(1)) < .004)
  assert.equal(harborSkiffRoutes([{ floor: 0, items: [inlet, { ...dock, x: 18 }] }]).length, 0)
  assert.equal(harborSkiffRoutes([{ floor: 0, items: [dock] }, { floor: 1, items: [inlet] }]).length, 0)
  assert.equal(harborSkiffRoutes([{ floor: 0, items: [inlet, dock, { ...dock, id: 'duplicate' }] }]).length, 1)

  const turn = new Euler(0, Math.PI / 2, 0), offset = new Vector3(24, 0, -45)
  const rotated = [inlet, dock].map(item => {
    const p = new Vector3(item.x, 0, item.z).applyEuler(turn).add(offset)
    return { ...item, x: p.x, z: p.z, rotation: (item.rotation + 1) % 4 }
  })
  const [moved] = harborSkiffRoutes([{ floor: 2, items: rotated }])
  assert.equal(moved.floor, 2)
  assert.ok(moved.course.getPointAt(.7).distanceTo(route.course.getPointAt(.7).applyEuler(turn).add(offset)) < 1e-5)
})

test('The live skiff floats on its Blender waterline, only wakes underway, and lowers the probe while sampling', async () => {
  const bytes = await readFile('public/luma-assets/' + lumaAssetFiles[harborSkiff])
  const gltf = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
  const arm = gltf.scene.getObjectByName('SkiffSamplingHinge')!
  assert.ok(arm.children.length)
  assert.equal(gltf.animations[0].name, 'Lower the sampling arm')
  assert.ok(gltf.animations[0].tracks.some(track => track.name === 'SkiffSamplingHinge.quaternion'))
  const library = new Map([[harborSkiff, templatesForPlace(gltf.scene, gltf.animations, publishedAssetMotion(harborSkiff))]] as const)
  const site = makeSiteInstances(layouts, library)
  try {
    const patrol = site.skiffs!
    const wake = patrol.group.children.find(obj => obj instanceof Mesh)!
    const hull = patrol.group.children[0]
    const hinge = hull.getObjectByName('SkiffSamplingHinge')!
    const marker = hull.getObjectByName('SkiffWaterline')!
    const tip = hull.getObjectByName('SkiffProbeTip')!
    const initial = marker.getWorldPosition(new Vector3())
    assert.ok(Math.abs(initial.y - harborWaterHeight(0, initial.x, initial.z)) < 1e-6)
    assert.deepEqual([patrol.status.stage], ['moored'])
    assert.ok(!wake.visible)
    const rest = hinge.quaternion.clone()
    patrol.update(stops.berth + stops.outbound / 2)
    assert.deepEqual([patrol.status.stage], ['outbound'])
    assert.ok(wake.visible && patrol.status.speed > 0)
    assert.ok(marker.getWorldPosition(new Vector3()).distanceTo(initial) > 3)
    patrol.update(stops.berth + stops.outbound + stops.sampling / 2)
    assert.deepEqual([patrol.status.stage], ['sampling'])
    assert.ok(!wake.visible && hinge.quaternion.angleTo(rest) > 1)
    const sonar = tip.getWorldPosition(new Vector3())
    assert.ok(sonar.y < harborWaterHeight(stops.berth + stops.outbound + stops.sampling / 2, sonar.x, sonar.z) - .06)
    const deployed = marker.getWorldPosition(new Vector3())
    patrol.update(stops.berth + stops.outbound + stops.sampling * .68)
    assert.ok(marker.getWorldPosition(new Vector3()).distanceTo(deployed) < .1)
    patrol.update(skiffLapSeconds - .5)
    assert.deepEqual([patrol.status.stage], ['returning'])
    assert.ok(hinge.quaternion.angleTo(rest) < .001)
    patrol.update(skiffLapSeconds + .1)
    assert.deepEqual([patrol.status.stage, patrol.status.laps], ['moored', 1])
    const docked = marker.getWorldPosition(new Vector3())
    assert.ok(Math.hypot(docked.x - initial.x, docked.z - initial.z) < 1e-6)
    assert.equal(sampleSkiffRun(stops.berth + stops.outbound).progress, saltglass.skiff.sampleFraction)
  } finally { site.dispose() }
})
