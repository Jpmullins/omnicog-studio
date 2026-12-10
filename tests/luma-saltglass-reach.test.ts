import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Euler, InstancedMesh, Matrix4, Mesh, SpotLight, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { lumaAssetFiles, publishedAssetMotion } from "@merocosm/worlds/shared/luma-assets"
import saltglass from "@merocosm/worlds/shared/luma-saltglass.json" with { type: 'json' }
import { planWalkwayRoutes } from "@merocosm/worlds/shared/luma-pedestrian-route"
import { createSaltglassReach } from '../src/shared/survey-campus.js'
import { makeSiteInstances, templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"
import { canalWaterCuts, sitePropElevation, siteWaterCuts } from "@merocosm/worlds/ui/luma-site-layout"
import { coastalFlightRoutes, coastalTern, sampleCoastalFlight } from "@merocosm/worlds/ui/luma-coastal-flock"

const lighthouse = 'luma/saltglass-lighthouse'

test('Saltglass Reach has a cut tidal basin and a joined coastal walk', () => {
  const { sites, lighting } = createSaltglassReach('Saltglass', 'saltglass-test').nodes[0].appearance!
  assert.equal(lighting, 'blue-hour')
  assert.deepEqual(siteWaterCuts(sites!), [{ x: -10.14, z: 1.2, width: 17.4, depth: 22, floor: 0 }])
  assert.deepEqual(canalWaterCuts(sites!), [])
  assert.equal(sitePropElevation('luma/saltglass-inlet'), saltglass.bed)
  const route = planWalkwayRoutes(sites!)
  assert.equal(route.endpoints.length, 2)
  const crossing = route.route(route.endpoints[0], route.endpoints[1])!
  assert.ok(crossing.length > 22)
  assert.ok(crossing.points.some(point => Math.abs(point.z - 5.4) < .001 && Math.abs(point.y - .265) < .001))
})

test('A limited pool of real spotlights follows the authored rotating lanterns through placed transforms', async () => {
  const bytes = await readFile('public/luma-assets/' + lumaAssetFiles[lighthouse])
  const model = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
  const aperture = model.scene.getObjectByName('BeaconBeamOrigin')!
  const lens = model.scene.getObjectByName('BeaconBeamEnd')!
  assert.equal(aperture.parent?.name, 'FresnelRotor')
  assert.equal(lens.parent, aperture.parent)
  assert.equal(model.animations[0].duration, 12)
  const library = new Map([[lighthouse, templatesForPlace(model.scene, model.animations, publishedAssetMotion(lighthouse))]] as const)
  const modelled = makeSiteInstances([{ floor: 1, items: Array.from({ length: 6 }, (_, index) => ({
    id: 'tower-' + index, asset: lighthouse, x: 7 + index * 13, z: 9, rotation: index % 4,
  })) }], library)
  try {
    const beams = modelled.beams!
    assert.deepEqual(beams.status, { fixtures: 6, active: 0 })
    beams.update(new Vector3(7, 12, 9), 1)
    assert.deepEqual(beams.status, { fixtures: 6, active: 2 })
    const sources = beams.group.children.filter(child => child instanceof SpotLight) as SpotLight[]
    const [front] = sources
    const direction = (source: SpotLight) => source.target.position.clone().sub(source.position).normalize()
    const original = direction(front)
    assert.ok(Math.abs(front.position.y - 13.782) < .01)
    assert.ok(direction(sources[1]).distanceTo(original.clone().applyAxisAngle(new Vector3(0, 1, 0), Math.PI / 2)) < .001)
    modelled.ambient!.update(3, true)
    beams.update(new Vector3(7, 12, 9), 1)
    assert.ok(Math.abs(direction(front).dot(original)) < .04)
    beams.update(new Vector3(72, 12, 9), 1)
    assert.ok(front.position.x > 71)
    beams.update(new Vector3(72, 12, 9), 0)
    assert.equal(beams.status.active, 0)
  } finally { modelled.dispose() }
})

test('A Saltglass inlet hosts seven articulated terns in bounds with independent wingbeats', async () => {
  const bytes = await readFile('public/luma-assets/' + lumaAssetFiles[coastalTern])
  const model = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
  const wrist = model.scene.getObjectByName('TernLeftWrist')!
  assert.equal(wrist.parent?.name, 'TernLeftShoulder')
  assert.ok(model.scene.getObjectByName('TernBodyCenter'))
  assert.equal(model.animations[0].name, 'Low tide flight')
  assert.ok(Math.abs(model.animations[0].duration - 8 / 3) < .001)
  assert.ok(model.animations[0].tracks.some(track => track.name === 'TernLeftWrist.quaternion'))
  const nodes: Mesh[] = []
  model.scene.traverse(node => { if (node instanceof Mesh) nodes.push(node) })
  const feathers = nodes.findIndex(node => node.parent === wrist || node.parent?.parent === wrist)
  assert.ok(feathers >= 0)
  assert.ok(nodes[feathers].geometry.getAttribute('color'), 'the batched wing preserves its painted feather colors')
  const parts = templatesForPlace(model.scene, model.animations, publishedAssetMotion(coastalTern))
  const layout = createSaltglassReach('Saltglass', 'saltglass-birds').nodes[0].appearance!.sites!
  const [inlet] = layout[0].items.filter(item => item.asset === 'luma/saltglass-inlet')
  const routes = coastalFlightRoutes(layout)
  assert.equal(routes.length, 7)
  const rotation = new Euler()
  for (let step = 0; step <= 175; step++) {
    const points = routes.map(route => {
      const point = new Vector3()
      sampleCoastalFlight(route, step / 10, point, rotation)
      assert.ok(point.y > 2.1 && point.y < 5)
      assert.ok(Math.abs(point.x - inlet.x) < 7.5 && Math.abs(point.z - inlet.z) < 10)
      assert.ok(rotation.z < 0, 'the starboard wing banks into the turn')
      return point
    })
    points.forEach((point, i) => {
      for (const peer of points.slice(i + 1)) assert.ok(point.distanceTo(peer) > 1.20)
    })
  }
  const rotated = coastalFlightRoutes([{ floor: 2, items: [{ ...inlet, x: 21, z: -25, rotation: 1 }] }])
  const start = new Vector3(), relocated = new Vector3()
  sampleCoastalFlight(routes[0], 0, start, rotation)
  sampleCoastalFlight(rotated[0], 0, relocated, rotation)
  assert.ok(relocated.distanceTo(new Vector3(21 + start.z - inlet.z, 14 + start.y, -25 - start.x + inlet.x)) < 1e-6)
  assert.equal(coastalFlightRoutes([{ floor: 0, items: [inlet, inlet, inlet] }]).length, 14)
  assert.equal(coastalFlightRoutes([{ floor: 0, items: [] }]).length, 0)

  const site = makeSiteInstances(layout, new Map([[coastalTern, parts]] as const))
  try {
    const birds = site.seabirds!
    assert.equal(birds.status.count, 7)
    assert.ok(birds.status.draws <= 14)
    assert.equal(site.ambient, undefined, 'only the flying batch owns the bird animation')
    const meshes = birds.group.children as InstancedMesh[]
    const relative = (slot: number) => {
      const wing = new Matrix4(), body = new Matrix4()
      meshes[feathers].getMatrixAt(slot, wing)
      meshes[0].getMatrixAt(slot, body)
      return body.invert().multiply(wing).elements
    }
    const resting = relative(0)
    assert.ok(relative(1).some((value, index) => Math.abs(value - resting[index]) > .01))
    birds.tick(.23)
    assert.ok(relative(0).some((value, index) => Math.abs(value - resting[index]) > .01))
    assert.ok(birds.status.leadFrame > 0)
    assert.notDeepEqual(birds.status.lead, start.toArray())
  } finally { site.dispose() }
})
