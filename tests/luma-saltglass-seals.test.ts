import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { AnimationMixer, Box3, Texture, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { lumaAssetFiles } from "@merocosm/worlds/shared/luma-assets"
import saltglass from "@merocosm/worlds/shared/luma-saltglass.json" with { type: 'json' }
import { createSaltglassReach } from '../src/shared/survey-campus.js'
import { harborSeal, harborSealPerches, makeHarborSeals, sealLedge } from "@merocosm/worlds/ui/luma-harbor-seals"
import { harborDock, harborSkiffRoutes } from "@merocosm/worlds/ui/luma-harbor-skiffs"
import { sitePropBounds, sitePropElevation, siteWaterCuts } from "@merocosm/worlds/ui/luma-site-layout"

async function loadSeal() {
  const bytes = await readFile('public/luma-assets/' + lumaAssetFiles[harborSeal])
  const loader = new GLTFLoader().register(() => ({ name: 'Test texture bindings', loadTexture: async () => new Texture() }))
  const { scene, animations: [clip] } = await loader.parseAsync(Uint8Array.from(bytes).buffer, '')
  const asset = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)))
  return { scene, clip, asset }
}

test('The exported seal preserves the mottled coat and holds its belly and flippers on the rock through the clip', async () => {
  const { scene, clip, asset } = await loadSeal()
  assert.equal(asset.skins[0].joints.length, 9)
  assert.equal(clip.name, 'Breathe and listen')
  assert.equal(clip.duration, 14)
  assert.ok(asset.images.length >= 3 && asset.images.every((image: { bufferView?: number }) => Number.isInteger(image.bufferView)))
  assert.ok(asset.materials.some((mat: { normalTexture?: object; pbrMetallicRoughness?: { baseColorTexture?: object; metallicRoughnessTexture?: object } }) =>
    mat.normalTexture && mat.pbrMetallicRoughness?.baseColorTexture && mat.pbrMetallicRoughness.metallicRoughnessTexture))
  const mixer = new AnimationMixer(scene)
  mixer.clipAction(clip).play()
  const head = scene.getObjectByName('SealHead')!
  const flipper = scene.getObjectByName('SealForeL')!
  mixer.setTime(0)
  const bounds = new Box3()
  scene.updateMatrixWorld(true)
  const size = bounds.setFromObject(scene, true).getSize(new Vector3())
  assert.ok(Math.abs(bounds.min.y) < .006 && size.z > 1.9 && size.z < 2.15)
  const initialHead = head.getWorldPosition(new Vector3())
  const initialFin = flipper.quaternion.clone()
  let lift = 0, extension = 0
  for (let sample = 1; sample <= 168; sample++) {
    mixer.setTime(sample / 12)
    scene.updateMatrixWorld(true)
    lift = Math.max(lift, head.getWorldPosition(new Vector3()).y - initialHead.y)
    extension = Math.max(extension, flipper.quaternion.angleTo(initialFin))
    assert.ok(bounds.setFromObject(scene, true).min.y > -.02)
  }
  assert.ok(lift > .08 && extension > .32)
  assert.ok(initialHead.distanceTo(head.getWorldPosition(new Vector3())) < .001)
})

test('The Saltglass ledge keeps both seals above the tide and clears the dock and the skiff’s entire circuit', async () => {
  const { scene, clip } = await loadSeal()
  const layout = createSaltglassReach('Saltglass', 'test-seal-ledge').nodes[0].appearance!.sites!
  const [[ledge, dock]] = layout.map(({ floor, items }) => [sealLedge, harborDock].map(id => sitePropBounds(items.find(item => item.asset === id)!, floor)))
  const [inlet] = siteWaterCuts(layout)
  for (const [axis, span] of [['x', 'width'], ['z', 'depth']] as const) {
    assert.ok(Math.abs(ledge[axis] - inlet[axis]) + ledge[span] / 2 < inlet[span] / 2)
  }
  assert.ok(Math.abs(ledge.z - dock.z) > (ledge.depth + dock.depth) / 2)
  assert.equal(sitePropElevation(sealLedge), saltglass.bed)
  const route = harborSkiffRoutes(layout)[0].course
  const { halfBeam, halfLength, portOffset } = saltglass.skiff.hull
  for (let frame = 0; frame < 240; frame++) {
    const point = route.getPointAt(frame / 240)
    const tangent = route.getTangentAt(frame / 240)
    const halfX = Math.abs(tangent.x) * halfLength + Math.abs(tangent.z) * halfBeam
    const halfZ = Math.abs(tangent.z) * halfLength + Math.abs(tangent.x) * halfBeam
    assert.ok(Math.abs(ledge.x - point.x + tangent.z * portOffset) > ledge.width / 2 + halfX ||
      Math.abs(ledge.z - point.z - tangent.x * portOffset) > ledge.depth / 2 + halfZ)
  }

  const perches = harborSealPerches(layout)
  assert.equal(perches.length, 2)
  assert.ok(perches.every(perch => perch.position.y > saltglass.tide + .5))
  assert.ok(perches[0].position.distanceTo(perches[1].position) > 1)
  const models = makeHarborSeals({ model: scene, clip }, layout)!
  const eye = new Vector3(0, 1.7, 12)
  try {
    models.tick(0, eye)
    assert.equal(models.status.visible, 2)
    assert.deepEqual(models.group.children.map(mount => mount.scale.x).sort(), [.73, 1])
    const necks = models.group.children.map(mount => mount.getObjectByName('SealNeck')!.quaternion.clone())
    assert.ok(necks[0].angleTo(necks[1]) > .3)
    const before = models.status.lead!
    models.tick(1.55, eye)
    const after = models.status
    assert.ok(Math.abs(after.lead![1] - before[1]) > .008)
    models.tick(1.55, eye)
    assert.deepEqual(models.status, after)
    models.tick(1.55, new Vector3(120, 30, 50))
    assert.equal(models.status.visible, 0)
    assert.ok(models.group.children.every(mount => !mount.visible))
  } finally {
    models.dispose()
  }
})
