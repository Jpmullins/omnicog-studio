import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Matrix4 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { publishedAssetMotion, lumaAssetFiles } from "@merocosm/worlds/shared/luma-assets"
import { planWalkwayRoutes, samplePedestrianRoute } from "@merocosm/worlds/shared/luma-pedestrian-route"
import { createTrailhead } from '../src/shared/survey-campus.js'
import { keepWalkwaysClear, lumaGrounds } from "@merocosm/worlds/ui/luma-grounds"
import { siteWalkwayBounds } from "@merocosm/worlds/ui/luma-site-layout"
import { walkCameraFrame, walkEyeHeight } from "@merocosm/worlds/ui/luma-walk-camera"
import { makeSiteInstances, templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"

test('The Trailhead joins both landings and keeps the eye camera above the deck in either direction', () => {
  const world = createTrailhead('Trailhead', 'trailhead-test')
  const sites = world.nodes[0].appearance?.sites ?? []
  assert.ok(sites[0].items.some(item => item.asset === 'luma/trail-field-desk'))
  const graph = planWalkwayRoutes(sites)
  assert.equal(graph.endpoints.length, 2)
  const [start, finish] = graph.endpoints
  const route = graph.route(start, finish)!, reverse = graph.route(finish, start)!
  assert.ok(route.length > 21 && route.length < 23)
  assert.ok(route.points[0].z > 11 && route.points.at(-1)!.z < -9)
  const landing = walkCameraFrame(route, 0)
  const centre = walkCameraFrame(route, route.length / 2)
  const backwards = walkCameraFrame(reverse, reverse.length / 2)
  assert.ok(centre.position[1] > landing.position[1] + .15)
  assert.equal(centre.position[1] - samplePedestrianRoute(route, route.length / 2).y, walkEyeHeight)
  assert.ok(centre.target[2] < centre.position[2] - 5)
  assert.ok(backwards.target[2] > backwards.position[2] + 5)
  const arrival = walkCameraFrame(route, route.length)
  assert.ok(arrival.target[2] < arrival.position[2] - 5)
  const campus = lumaGrounds(world.nodes.slice(1))
  const clear = keepWalkwaysClear(campus, siteWalkwayBounds(sites))!
  assert.ok(campus.garden.some(part => part.asset === 'luma/garden-pavilion'))
  assert.ok(clear.garden.length > 0)
  assert.equal(clear.garden.some(part => part.asset === 'luma/garden-pavilion'), false)
  assert.equal(clear.routes, campus.routes)
})

test('Two editable Heliographs share their Blender clip and retain distinct placement transforms', async () => {
  const asset = 'luma/trail-heliograph'
  const bytes = await readFile('public/luma-assets/' + lumaAssetFiles[asset])
  const model = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
  const motion = publishedAssetMotion(asset)!
  const templates = templatesForPlace(model.scene, model.animations, { ...motion, preciseBounds: true })
  assert.equal(templates[0].ambient?.clip.duration, 8)
  const stage = makeSiteInstances([{ floor: 0, items: [
    { asset, id: 'first', x: 0, z: 0, rotation: 0 }, { asset, id: 'second', x: 7, z: 4, rotation: 1 },
  ] }], new Map([[asset, templates]]), 0)
  const ambient = stage.ambient!
  assert.deepEqual(ambient.status, { count: 2, mixers: 1, seconds: 0 })
  const read = () => stage.objects.map(mesh => {
    const first = new Matrix4(), second = new Matrix4()
    mesh.getMatrixAt(0, first); mesh.getMatrixAt(1, second)
    return { first, second }
  })
  const rest = read()
  assert.ok(ambient.update(1, true))
  const animated = read()
  const moved = animated.findIndex(({ first }, index) => !first.equals(rest[index].first))
  assert.ok(moved >= 0)
  assert.ok(animated.some(({ first }, index) => first.equals(rest[index].first)))
  assert.deepEqual(stage.objects[moved].userData.editableIds, ['first', 'second'])
  const { first, second } = animated[moved], start = rest[moved]
  const expected = start.second.clone().multiply(start.first.clone().invert()).multiply(first)
  assert.ok(second.elements.every((value, index) => Math.abs(value - expected.elements[index]) < 1e-5))
  assert.equal(ambient.update(3, false), false)
  assert.deepEqual(read(), animated)
  ambient.update(7, true)
  assert.ok(read()[moved].first.elements.every((value, index) => Math.abs(value - start.first.elements[index]) < 1e-5))
  stage.dispose()
})
