import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { lumaAssetFiles } from "@merocosm/worlds/shared/luma-assets"
import { planWalkwayRoutes } from "@merocosm/worlds/shared/luma-pedestrian-route"
import { stampSitePreset } from "@merocosm/worlds/shared/luma-site-presets"
import { attachedSweeperDock, makeSweepers, sweeperAsset, sweeperClip, sweeperCourt, sweeperCourts,
  sweeperDock } from "@merocosm/worlds/ui/luma-sweeper-court"
import { templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"

test('Pebble courts retain their dock and connected crossings through all four rotations', () => {
  for (const turn of [0, 1, 2, 3] as const) {
    const items = stampSitePreset('pebble-service-court', turn, 27.1, -12.4, 'sweep', 10)!
    const routes = sweeperCourts([{ floor: 0, items }])
    assert.equal(routes.length, 1)
    const { court, dock } = routes[0]
    assert.equal(court.asset, sweeperCourt)
    assert.equal(dock.asset, sweeperDock)
    assert.equal(attachedSweeperDock(court, { ...dock, x: dock.x + .4 }), false)
    assert.equal(attachedSweeperDock(court, { ...dock, rotation: (dock.rotation + 1) % 4 }), false)
    assert.equal(sweeperCourts([{ floor: 0, items: [court] }, { floor: 1, items: [dock] }]).length, 0)
    const graph = planWalkwayRoutes([{ floor: 0, items }])
    assert.equal(graph.endpoints.length, 2)
    const route = graph.route(graph.endpoints[0], graph.endpoints[1])!
    assert.ok(route.length > 16.7 && route.length < 17)
  }
})

test('The Blender sweeper raises its brushes and yields to a pedestrian before finishing the lap', async () => {
  const data = await readFile('public/luma-assets/' + lumaAssetFiles[sweeperAsset])
  const { scene, animations } = await new GLTFLoader().parseAsync(Uint8Array.from(data).buffer, '')
  const clip = animations.find(clip => clip.name === sweeperClip)!
  assert.equal(clip.duration, 8)
  for (const joint of ['PebbleWheelLeft', 'PebbleWheelRight', 'PebbleBrushLeft', 'PebbleBrushRight', 'PebbleSensor']) {
    assert.ok(clip.tracks.some(track => track.name === joint + '.quaternion'), joint)
  }
  const templates = templatesForPlace(scene, [clip], { rigClip: sweeperClip, preciseBounds: true })
  const layouts = [0, 1].map(floor => ({
    floor, items: stampSitePreset('pebble-service-court', 0, 0, 0, 'court-' + floor, 10)!,
  }))
  const fleet = makeSweepers(templates[0].rig!, sweeperCourts(layouts), .03)!
  try {
    const brush = fleet.group.children[0].getObjectByName('PebbleBrushLeft')!
    const park = fleet.status.robots[0]
    assert.equal(park.stage, 'charging')
    for (let step = 0; step < 43; step++) fleet.update(.05, true)
    const sweeping = fleet.status.robots[0]
    const lowBrush = brush.position.y
    assert.equal(sweeping.stage, 'sweeping')
    const walker = { x: 0, z: -2.57, floor: 0, y: .265 }
    for (let step = 0; step < 145; step++) fleet.update(.05, true, walker)
    const [waiting, upstairs] = fleet.status.robots
    assert.equal(waiting.stage, 'yielding')
    assert.ok(waiting.x < -.9 && waiting.x > -2)
    assert.equal(upstairs.stage, 'sweeping')
    assert.ok(brush.position.y > lowBrush + .035)
    for (let i = 0; i < 6; i++) fleet.update(.1, true, walker)
    assert.deepEqual(fleet.status.robots[0], waiting)
    assert.equal(fleet.update(.1, false), false)
    assert.deepEqual(fleet.status.robots[0], waiting)
    fleet.update(.05, true, { ...walker, y: 2 })
    assert.ok(fleet.status.robots[0].progress > waiting.progress)
    for (let i = 0; i < 700 && fleet.status.robots[0].laps === 0; i++) fleet.update(.05, true)
    assert.deepEqual(fleet.status.robots[0], {
      ...park, laps: 1, brush: fleet.status.robots[0].brush,
    })
  } finally { fleet.dispose() }
})
