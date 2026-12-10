import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { LineSegments, Matrix4, Scene } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { lumaAssetFiles, publishedAssetMotion } from "@merocosm/worlds/shared/luma-assets"
import { planWalkwayRoutes } from "@merocosm/worlds/shared/luma-pedestrian-route"
import { createRainGarden } from '../src/shared/survey-campus.js'
import { advanceRainAmount, makeCampusRain } from "@merocosm/worlds/ui/luma-campus-rain"
import { makeSiteInstances, templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"
import type { PlaceLibrary } from "@merocosm/worlds/ui/organization-place-models"

test('Weather moves one particle batch and keeps overcast lighting with motion reduced', () => {
  const scene = new Scene()
  const rain = makeCampusRain(scene, 'clear')
  assert.equal(scene.children.length, 1)
  assert.ok(scene.children[0] instanceof LineSegments)
  const partial = advanceRainAmount(0, 'rain', .1, false)
  assert.ok(partial > 0 && partial < 1)
  rain.update('rain', .1, false)
  assert.ok(rain.status.streaks > 1000)
  const elapsed = rain.status.seconds
  rain.update('rain', .1, true)
  assert.deepEqual(rain.status, { wetness: 1, streaks: 0, seconds: elapsed })
  rain.update('clear', .1, true)
  assert.equal(rain.status.wetness, 0)
  rain.dispose()
  assert.equal(scene.children.length, 0)
})

test('The Rain Garden starts in light rain and the Rainharp only plays its Blender runoff during rain', async () => {
  const world = createRainGarden('LUMA Rain Garden', 'rain-garden-test')
  const appearance = world.nodes[0].appearance!
  assert.equal(appearance.weather, 'rain')
  const routes = planWalkwayRoutes(appearance.sites!)
  const [entrance, exit] = routes.endpoints
  assert.ok(routes.route(entrance, exit)!.length > 20)
  const collector = 'luma/rainharp-collector', basin = 'luma/rainharp-basin'
  const library: PlaceLibrary = new Map(await Promise.all(([collector, basin] as const).map(async asset => {
    const data = await readFile('public/luma-assets/' + lumaAssetFiles[asset])
    const { scene, animations } = await new GLTFLoader().parseAsync(Uint8Array.from(data).buffer, '')
    return [asset, templatesForPlace(scene, animations, { ...publishedAssetMotion(asset), preciseBounds: true })] as const
  })))
  assert.equal(library.get(collector)?.[0].ambient?.clip.duration, 3)
  const site = makeSiteInstances(appearance.sites!, library)
  try {
    const frames = () => site.objects.filter(mesh => mesh.userData.assetId === collector).map(mesh => {
      const matrix = new Matrix4()
      mesh.getMatrixAt(0, matrix)
      return matrix
    })
    const rest = frames(), weather = site.ambient!
    assert.equal(site.basinFinishes, 2)
    assert.equal(weather.status.weatherCount, 1)
    assert.equal(weather.update(.5, true), false)
    assert.deepEqual(frames(), rest)
    assert.ok(weather.update(.69, true, true))
    const shower = frames()
    assert.ok(shower.some((matrix, index) => !matrix.equals(rest[index])))
    assert.equal(weather.update(.25, false, true), false)
    assert.deepEqual(frames(), shower)
    assert.ok(weather.update(.25, true, false))
    assert.ok(frames().every((matrix, index) => matrix.elements.every((value, axis) => Math.abs(value - rest[index].elements[axis]) < 1e-6)))
    assert.equal(weather.status.rainSeconds, .69)
  } finally { site.dispose() }
})
