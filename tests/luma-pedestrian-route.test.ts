import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Raycaster, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { advancePedestrianRoute, pedestrianBeltSpeed, planWalkwayRoutes, samplePedestrianRoute } from "@merocosm/worlds/shared/luma-pedestrian-route"
import { lumaAssetFiles } from "@merocosm/worlds/shared/luma-assets"
import { createTransitGarden } from '../src/shared/survey-campus.js'
import type { SiteLayout } from '../src/shared/society.js'
import { stampSitePreset } from "@merocosm/worlds/shared/luma-site-presets"

test('A saved branching promenade connects its three real landings through its curve and main junction', () => {
  const items = stampSitePreset('canopied-promenade',0,0,0,'walk',20)!
  const graph = planWalkwayRoutes([{ floor: 0, items }])
  assert.equal(graph.endpoints.length,3)
  assert.ok(graph.endpoints.every(end => end.label.startsWith('Landing')))
  for (const start of graph.endpoints) {
    const others = graph.destinations(start)
    assert.equal(others.length,2)
    for (const end of others) {
      const route = graph.route(start,end)!
      const backward = graph.route(end,start)!
      assert.ok(Math.abs(route.length-backward.length)<1e-9)
      assert.ok(Math.abs(route.points[0].y-.039)<1e-9)
      assert.ok(Math.abs(route.points.at(-1)!.y-.039)<1e-9)
      assert.ok(route.points.some(point => point.y>.26))
      assert.ok(route.points.some(point => point.x===0 && point.z===-.5),'uses the actual junction')
      assert.ok(route.length>12 && route.length<36)
      for (let metres = 0; metres <= route.length; metres += .41) assert.ok(Number.isFinite(samplePedestrianRoute(route,metres).yaw))
    }
  }
  assert.ok(graph.endpoints.some(start => graph.destinations(start).some(end => graph.route(start,end)!.points.length>24)), 'a branch follows the circular path')
})

test('Ramps and corner samples sit on the authored Blender GLB surfaces after placement', async () => {
  for (const shape of ['corner','landing'] as const) {
    const asset = `luma/walkway-${shape}` as const
    const bytes = await readFile(`public/luma-assets/walkway-${shape}.glb`)
    const { scene } = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),'')
    scene.rotation.y = Math.PI/2
    scene.position.set(13,14.03,-7)
    scene.updateMatrixWorld(true)
    const graph = planWalkwayRoutes([{ floor: 2, items: [{ id: shape, asset, x:13, z:-7, rotation:1 }] }])
    const route = graph.route(graph.endpoints[0],graph.endpoints[1])!
    for (let metres=.11; metres<route.length-.11; metres+=.17) {
      const point = samplePedestrianRoute(route,metres)
      const ray = new Raycaster(new Vector3(point.x,point.y+.09,point.z),new Vector3(0,-1,0))
      const surface = ray.intersectObject(scene,true)[0]
      assert.ok(surface && Math.abs(surface.point.y-point.y)<.023,`${shape} foot height at ${metres}`)
    }
  }
})

test('Separated, ambiguous, and other-floor sections cannot become a phantom bridge', () => {
  const a = { id: 'a', asset:'luma/walkway-straight', x:0, z:0, rotation:0 } as const
  const b = { ...a, id:'b', z:4 }
  const gap = planWalkwayRoutes([{ floor:0, items:[a,{ ...b, z:4.2 }] }])
  assert.equal(gap.destinations(gap.endpoints[0]).length,1)
  assert.equal(gap.route(gap.endpoints[0],gap.endpoints[3]),undefined)
  const levels = planWalkwayRoutes([{ floor:0, items:[a] },{ floor:1,items:[b] }])
  assert.equal(levels.route(levels.endpoints[0],levels.endpoints[2]),undefined)
  const overlapping = planWalkwayRoutes([{ floor:0,items:[a,b,{ ...b,id:'duplicate' }] }])
  assert.equal(overlapping.destinations(overlapping.endpoints[0]).length,1)
})

test('A closed run exposes a traversable preview on the correct floor', () => {
  const items: SiteLayout['items'] = [[0,0,0],[4.2,0,3],[4.2,4.2,2],[0,4.2,1]].map(([x,z,rotation],index) => ({
    id: 'corner-'+index,x,z,rotation,asset:'luma/walkway-corner',
  }))
  const graph = planWalkwayRoutes([{ floor:3,items }])
  assert.equal(graph.endpoints.length,2)
  const route = graph.route(graph.endpoints[0],graph.endpoints[1])!
  assert.ok(route.length>7 && route.length<9)
  assert.ok(route.points.every(point => Math.abs(point.y-21.265)<1e-6))
})

test('The two moving belts carry pedestrians along an assembled promenade on every rotation', () => {
  for (const turn of [0, 1, 2, 3] as const) {
    const items = stampSitePreset('moving-promenade', turn, 8.81, -1.45, 'transit', 20)!
    const graph = planWalkwayRoutes([{ floor: 2, items }])
    assert.equal(graph.endpoints.length, 2)
    const [south, north] = graph.endpoints
    assert.equal(south.floor, 2)
    const forward = graph.route(south, north)!, reverse = graph.route(north, south)!
    assert.equal(forward.belts!.filter(speed => speed > 0).length, 2)
    assert.equal(reverse.belts!.filter(speed => speed < 0).length, 2)
    assert.ok(Math.abs(forward.length - reverse.length) < 1e-8)
    assert.equal(pedestrianBeltSpeed(forward, 0), 0)
    assert.ok(Math.abs(pedestrianBeltSpeed(forward, 6) - .6) < 1e-8)
    assert.equal(pedestrianBeltSpeed(forward, 11), 0)
    assert.ok(Math.abs(pedestrianBeltSpeed(reverse, 6) + .6) < 1e-8)
    const assistedTime = (forward.length - 10) / 1.52 + 10 / 2.12
    assert.equal(advancePedestrianRoute(forward, 0, assistedTime + 1e-8, 1.52), forward.length)
    assert.ok(advancePedestrianRoute(reverse, 0, assistedTime, 1.52) < reverse.length - 4)
    const firstBoarding = forward.distances[forward.belts!.findIndex(speed => speed > 0)]
    assert.ok(Math.abs(advancePedestrianRoute(forward, firstBoarding - .152, .2, 1.52) - firstBoarding - .212) < 1e-8)
  }
})

test('The Transit Garden saves its finish variants and the Blender tread matches the route speed', async () => {
  const world = createTransitGarden('Transit garden', 'transit-test')
  const walk = 'luma/promenade-moving-walk'
  const items = world.nodes[0].appearance!.sites![0].items
  assert.deepEqual(items.filter(item => item.asset === walk).map(item => item.finish), ['celadon', 'iris'])
  const checked = [walk, 'luma/promenade-transfer-deck', 'luma/promenade-landing'] as const
  for (const asset of checked) {
    const bytes = await readFile('public/luma-assets/' + lumaAssetFiles[asset])
    const { scene, animations } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
    scene.updateMatrixWorld(true)
    const depth = asset === walk ? 2.96 : asset === 'luma/promenade-transfer-deck' ? 1.44 : 1.92
    const probe = new Raycaster(new Vector3(0, .38, depth), new Vector3(0, -1, 0))
    assert.ok(Math.abs(probe.intersectObject(scene, true)[0].point.y - .235) < .018, asset)
    if (asset === walk) {
      const clip = animations.find(value => value.name === 'Circulating tread')!
      const motion = clip.tracks.find(track => track.name === 'PromenadeTreads.position')!
      const dz = motion.values[2] - motion.values.at(-1)!
      assert.ok(Math.abs(dz / clip.duration - .6) < 1e-5)
    }
  }
})
