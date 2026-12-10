import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Matrix4, Scene } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { lumaAssetFiles, publishedAssetMotion } from "@merocosm/worlds/shared/luma-assets"
import { planWalkwayRoutes } from "@merocosm/worlds/shared/luma-pedestrian-route"
import { createMeridianDeck } from '../src/shared/survey-campus.js'
import { makeCampusLighting } from "@merocosm/worlds/ui/luma-campus-lighting"
import { makeSiteInstances, templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"

const moonwatch = 'luma/moonwatch-refractor'
const console = 'luma/meridian-chart-console'

test('The Meridian starter connects both walkway landings through the shared viewing deck', () => {
  const { sites, lighting } = createMeridianDeck('Meridian', 'meridian-test').nodes[0].appearance!
  assert.equal(lighting, 'blue-hour')
  const planner = planWalkwayRoutes(sites!)
  const [entry, exit] = planner.endpoints
  assert.equal(planner.endpoints.length, 2)
  const crossing = planner.route(entry, exit)!
  assert.ok(crossing.length > 22)
  assert.ok(crossing.points.some(point => point.x === 0 && point.z === 3.2 && Math.abs(point.y - .265) < .001))
})

test('The published doors follow the pitched barrel and the refractor finishes parking when daylight returns', async () => {
  const assets = [moonwatch, console, 'luma/meridian-deck'] as const
  const models = new Map(await Promise.all(assets.map(async asset => {
    const bytes = await readFile('public/luma-assets/' + lumaAssetFiles[asset])
    return [asset, await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')] as const
  })))
  const rig = models.get(moonwatch)!.scene
  const head = rig.getObjectByName('OpticsElevation')!
  assert.equal(head.parent?.name, 'OpticsAzimuth')
  assert.equal(rig.getObjectByName('AperturePort')?.parent, head)
  assert.equal(rig.getObjectByName('ApertureStarboard')?.parent, head)
  assert.equal(models.get(moonwatch)!.animations[0].duration, 10)

  const library = new Map([...models].map(([asset, { scene, animations }]) => [asset,
    templatesForPlace(scene, animations, { ...publishedAssetMotion(asset), preciseBounds: true })]))
  const { sites } = createMeridianDeck('Meridian', 'meridian-model-test').nodes[0].appearance!
  const placed = makeSiteInstances(sites!, library)
  try {
    const motion = placed.ambient!
    const instance = new Matrix4()
    const optics = placed.objects.filter(mesh => mesh.userData.assetId === moonwatch)
    const pose = () => optics.map(mesh => { mesh.getMatrixAt(0, instance); return instance.toArray() })
    const parked = pose()
    assert.equal(placed.lighting?.status.fixtures, 5)
    assert.equal(motion.status.mixers, 2)
    assert.equal(motion.status.duskCount, 1)
    motion.update(1, true, false, false)
    assert.deepEqual(pose(), parked, 'the chart moves while the telescope waits for dusk')
    motion.update(4.3, true, false, true)
    assert.equal(motion.status.duskParked, 0)
    assert.notDeepEqual(pose(), parked)
    const observing = pose()
    motion.update(.1, false, false, true)
    assert.deepEqual(pose(), observing)
    motion.update(.1, true, false, false)
    assert.equal(motion.status.duskParked, 0)
    assert.notDeepEqual(pose(), parked, 'the night clip continues towards rest instead of snapping closed')
    motion.update(2, true, false, false)
    assert.equal(motion.status.duskParked, 1)
    pose().forEach((matrix, i) => matrix.forEach((value, j) => assert.ok(Math.abs(value - parked[i][j]) < 1e-6)))
    assert.equal(motion.status.duskSeconds, 4.3)
  } finally { placed.dispose() }
})

test('Campus stars fade with the sky clock and cloud cover', () => {
  const lighting = makeCampusLighting(new Scene(), 512)
  try {
    lighting.update(0, 0)
    assert.equal(lighting.starVisibility, 0)
    lighting.update(1.5, 0)
    assert.equal(lighting.starVisibility, .5)
    lighting.update(2, 0)
    assert.equal(lighting.starVisibility, 1)
    lighting.update(2, 0, true, 1)
    assert.ok(lighting.starVisibility < .11)
  } finally { lighting.dispose() }
})
