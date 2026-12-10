import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { AnimationMixer, Box3, Matrix4, MeshStandardMaterial, Raycaster, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import alder from "@merocosm/worlds/shared/luma-alder-run.json" with { type: 'json' }
import walkways from "@merocosm/worlds/shared/luma-walkways.json" with { type: 'json' }
import { siteKit } from "@merocosm/worlds/shared/luma-site-kit"
import { stampSitePreset } from "@merocosm/worlds/shared/luma-site-presets"
import { planWalkwayRoutes } from "@merocosm/worlds/shared/luma-pedestrian-route"
import { makeWalkwaySnap, walkwayPorts } from "@merocosm/worlds/shared/luma-walkways"
import { createAlderCanopy, createAlderRun } from '../src/shared/survey-campus.js'
import { makeEnvironmentFinishes, isChannelWater } from "@merocosm/worlds/ui/luma-environment-finishes"
import { canalWaterCuts, cutLandRects, siteWaterCuts, sitePropElevation } from "@merocosm/worlds/ui/luma-site-layout"
import { makeSiteInstances, templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"

test('Alder Run cuts one continuous 20-meter channel and supports a raised walking route under rotation', () => {
  const { sites } = createAlderRun('Alder Run', 'alder-test').nodes[0].appearance!
  const cut = siteWaterCuts(sites!)
  assert.deepEqual(cut, [{ x: 0, z: 1.5, floor: 0, width: 3.72, depth: 20 }])
  assert.deepEqual(canalWaterCuts(sites!), [], 'the creek has no floating canal sampler surface')
  const turf = cutLandRects([{ x: 0, z: 0, width: 40, depth: 40, floor: 0 }], cut)
  assert.ok(Math.abs(turf.reduce((sum, rect) => sum + rect.width * rect.depth, 0) - (1600 - 3.72 * 20)) < .001)
  const rotated = [{ floor: 2, items: stampSitePreset('alder-stream-crossing', 1, 20, 30, 'rotated', 50)! }]
  assert.deepEqual(siteWaterCuts(rotated), [{ x: 21.5, z: 30, floor: 2, width: 20, depth: 3.72 }])
  for (const layout of [sites!, rotated]) {
    const planner = planWalkwayRoutes(layout)
    assert.equal(planner.endpoints.length, 2)
    const [entry, exit] = planner.endpoints
    const route = planner.route(entry, exit)!
    assert.ok(route.length > 22)
    const crest = Math.max(...route.points.map(point => point.y))
    assert.ok(Math.abs(crest - (layout[0].floor * 7 + .03 + alder.bridge[6].y)) < .001)
  }
})

test('Alder Canopy connects the creek to a named elevated lookout and snaps only equal-height walkway ports', () => {
  const { nodes } = createAlderCanopy('Alder Canopy', 'canopy-test')
  const sites = nodes[0].appearance!.sites!
  assert.equal(siteWaterCuts(sites).length, 1)
  assert.ok(nodes.some(node => node.appearance?.asset === 'luma/field-outpost'))
  assert.ok(sites[0].items.some(item => item.asset === 'luma/orchard-scanner'))
  const world = planWalkwayRoutes(sites)
  assert.equal(world.endpoints.length, 2)
  const [start, lookout] = world.endpoints
  assert.match(start.label, /^Landing/)
  assert.match(lookout.label, /^Canopy overlook/)
  const route = world.route(start, lookout)!
  assert.ok(route.length > 39 && route.length < 44)
  const end = route.points.at(-1)!
  assert.ok(Math.hypot(end.x - 23.65, end.y - 3.03, end.z - 2.1) < .001)

  const rotated = stampSitePreset('alder-canopy-ascent', 1, 20, 30, 'rotated-canopy', 20)!
  const graph = planWalkwayRoutes([{ floor: 2, items: rotated }])
  assert.equal(graph.endpoints.length, 2)
  const raised = graph.route(graph.endpoints[0], graph.endpoints[1])!
  assert.ok(Math.abs(Math.max(...raised.points.map(point => point.y)) - 17.03) < .001)
  const x = 12.4
  const snap = makeWalkwaySnap(rotated.filter(item => item.asset === 'luma/alder-canopy-ramp'))
  const joined = snap('luma/alder-canopy-overlook', x - 3.3, 30.15, 1)
  assert.ok(joined.join && Math.abs(joined.join.x - x) < .001 && joined.join.z === 30)
  assert.equal(snap('luma/walkway-straight', x - 2, 30, 1).join, undefined)
})

test('The exported ramp and overlook support authored walking samples and a looping leaf vane', async () => {
  for (const [asset, marker] of [['luma/alder-canopy-ramp', 'Ramp'], ['luma/alder-canopy-overlook', 'Overlook']] as const) {
    const bytes = await readFile('public/luma-assets/' + siteKit[asset].file)
    const { scene, animations } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
    scene.updateMatrixWorld(true)
    for (const port of walkwayPorts(asset, 0, 0, 0)) {
      const actual = scene.getObjectByName(`${marker}WalkwayPort_${port.face}`)!.getWorldPosition(new Vector3())
      assert.ok(actual.distanceTo(new Vector3(port.x, port.y ?? walkways.deckHeight, port.z)) < .003)
    }
    const ray = new Raycaster()
    for (const point of walkways.courses[asset].path.slice(1, -1)) {
      ray.set(new Vector3(point.x, point.y + .15, point.z), new Vector3(0, -1, 0))
      const surface = ray.intersectObject(scene)[0]
      assert.ok(surface && Math.abs(surface.point.y - point.y) < .02, `Missing deck at ${JSON.stringify(point)}`)
    }
    if (asset === 'luma/alder-canopy-ramp') {
      assert.equal(animations.length, 0)
    } else {
      const [clip] = animations
      assert.equal(clip.name, 'Woodland vane turn')
      assert.equal(clip.duration, 8)
      const vane = scene.getObjectByName('AlderCanopyVane')!
      const rest = vane.quaternion.clone()
      const mixer = new AnimationMixer(scene)
      mixer.clipAction(clip).play()
      mixer.setTime(2)
      assert.ok(Math.abs(vane.quaternion.angleTo(rest) - Math.PI / 2) < .001)
      mixer.setTime(8)
      assert.ok(vane.quaternion.angleTo(rest) < .001)
    }
  }
})

test('Alder damselflies clear the bank, fold their wings at rest, and pause in rain', async () => {
  const id = 'luma/alder-damselfly-pool'
  const source = siteKit[id]
  const bytes = await readFile('public/luma-assets/' + source.file)
  const { scene, animations: [clip] } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
  assert.equal(clip.name, source.ambientClip)
  assert.equal(clip.duration, 10)
  const body = ['Azure', 'Citrine'].map(name => scene.getObjectByName(name + 'Body')!)
  const wing = ['Azure', 'Citrine'].flatMap(name => ['LeftFore', 'RightFore', 'LeftHind', 'RightHind']
    .map(joint => scene.getObjectByName(name + joint)!))
  assert.ok(wing.every(joint => body.some(insect => joint.parent === insect)))
  const rest = body.map(node => node.getWorldPosition(new Vector3()))
  const folded = wing.map(node => node.quaternion.clone())
  const mixer = new AnimationMixer(scene)
  mixer.clipAction(clip).play()
  mixer.setTime(3.7)
  assert.ok(body.every((node, index) => {
    const flight = node.getWorldPosition(new Vector3()).sub(rest[index])
    return flight.x < -1.25 && flight.y > .27 && flight.y < .85
  }))
  assert.ok(wing.every((node, index) => node.quaternion.angleTo(folded[index]) > .6))
  mixer.setTime(10)
  body.forEach((node, index) => assert.ok(node.getWorldPosition(new Vector3()).distanceTo(rest[index]) < .001))
  wing.forEach((node, index) => assert.ok(node.quaternion.angleTo(folded[index]) < .001))
  mixer.stopAllAction()

  const item = createAlderCanopy('Alder Canopy', 'canopy-pool-test').nodes[0].appearance!.sites![0].items.find(prop => prop.asset === id)!
  const library = new Map([[id, templatesForPlace(scene, [clip], source)] as const])
  const instances = makeSiteInstances([{ floor: 0, items: [item] }], library)
  const ambient = instances.ambient!
  const matrices = () => instances.objects.map(mesh => {
    const matrix = new Matrix4()
    mesh.getMatrixAt(0, matrix)
    return matrix
  })
  const original = matrices()
  try {
    assert.equal(ambient.status.dryParked, 1)
    assert.equal(ambient.update(3.7, true), true)
    assert.equal(ambient.status.dryParked, 0)
    const moving = matrices()
    const moved = moving.filter((matrix, index) => !matrix.equals(original[index])).length
    assert.ok(moved >= 10 && moved < moving.length)
    assert.equal(ambient.update(1, false), false)
    assert.deepEqual(matrices(), moving)
    assert.equal(ambient.update(.5, true, true), true)
    assert.equal(ambient.status.dryParked, 1)
    assert.equal(ambient.status.drySeconds, 3.7)
    for (const [index, matrix] of matrices().entries()) {
      assert.ok(matrix.elements.every((value, axis) => Math.abs(value - original[index].elements[axis]) < .0001))
    }
    assert.equal(ambient.update(.5, true, true), false)
    assert.equal(ambient.update(1.7, true, false), true)
    assert.equal(ambient.status.dryParked, 0)
  } finally {
    instances.dispose()
  }
})

test('Published creek pieces align at the waterline and the Blender bridge agrees with its deck dimensions', async () => {
  function modelJson(bytes: Buffer) { return JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12))) }
  for (const asset of ['luma/alder-cascade', 'luma/alder-reach', 'luma/alder-eddy'] as const) {
    const entry = siteKit[asset]
    const model = modelJson(await readFile('public/luma-assets/' + entry.file))
    assert.ok(Math.abs(entry.depth - 5) < .001)
    assert.equal(sitePropElevation(asset), alder.bed)
    const water = model.materials.findIndex(({ name }: { name: string }) => name === 'LUMA alder stream')
    assert.ok(water >= 0)
    assert.ok(model.images.length > 0, 'the source moss texture is embedded in the asset')
    if (asset === 'luma/alder-cascade') {
      assert.equal(model.animations[0].name, 'Spring foam drift')
      const bones = model.animations[0].channels.filter(({ target }: { target: { path: string } }) => target.path === 'translation')
      assert.equal(bones.length, 3)
    }
  }
  const file = await readFile('public/luma-assets/' + siteKit['luma/alder-footbridge'].file)
  const { scene } = await new GLTFLoader().parseAsync(Uint8Array.from(file).buffer, '')
  const box = new Box3().setFromObject(scene, true)
  assert.ok(box.getSize(new Vector3()).x >= 6.198)
  assert.ok(Math.abs(box.min.y) < .001)
  assert.ok(Math.abs(box.getCenter(new Vector3()).x) < .001)
})

test('Stream finishes share the site clock and keep separate shader programs for flat water and the cascade', () => {
  const clock = { value: .65 }
  const finishes = makeEnvironmentFinishes(clock)
  const sources = ['LUMA alder stream', 'LUMA alder cascade.001'].map(name => new MeshStandardMaterial({ name }))
  try {
    const materials = sources.map(source => finishes.map(source) as MeshStandardMaterial)
    assert.equal(finishes.waterFinishes, 2)
    assert.notEqual(materials[0].customProgramCacheKey(), materials[1].customProgramCacheKey())
    for (const [slot, material] of materials.entries()) {
      assert.equal(isChannelWater(sources[slot].name), true)
      const shader = { vertexShader: '#include <begin_vertex>', fragmentShader: '#include <color_fragment>', uniforms: {} }
      material.onBeforeCompile(shader as Parameters<typeof material.onBeforeCompile>[0], {} as Parameters<typeof material.onBeforeCompile>[1])
      assert.equal((shader.uniforms as { lumaFlow?: object }).lumaFlow, clock)
      assert.match(shader.vertexShader, /normalize\(placement\[2\]\.xz\)/)
    }
  } finally {
    finishes.dispose()
    sources.forEach(source => source.dispose())
  }
})
