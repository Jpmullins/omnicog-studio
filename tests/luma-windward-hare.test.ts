import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { AnimationMixer, Box3, SkinnedMesh, Texture, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { lumaAssetFiles } from "@merocosm/worlds/shared/luma-assets"
import published from "@merocosm/worlds/shared/luma-published-assets.json" with { type: 'json' }
import type { SiteLayout } from '../src/shared/society.js'
import { createWindwardStation } from '../src/shared/survey-campus.js'
import { hareRefuge, makeMeadowHares, meadowHare, meadowHareLimit } from "@merocosm/worlds/ui/luma-meadow-hares"

async function loadHare() {
  const bytes = await readFile('public/luma-assets/' + lumaAssetFiles[meadowHare])
  const loader = new GLTFLoader().register(() => ({ name: 'Test texture bindings', loadTexture: async () => new Texture() }))
  const { scene, animations: [clip] } = await loader.parseAsync(Uint8Array.from(bytes).buffer, '')
  const document = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)))
  return { scene, clip, document }
}

test('The published hare keeps its coat, ground contact and bounds through the Blender clip', async () => {
  const { scene, clip, document } = await loadHare()
  assert.equal(document.skins.length, 1)
  assert.equal(document.skins[0].joints.length, 21)
  assert.ok(document.meshes.some((mesh: { primitives: { attributes: { COLOR_0?: number } }[] }) =>
    mesh.primitives.some(primitive => Number.isInteger(primitive.attributes.COLOR_0))))
  assert.ok(document.images.length > 0)
  assert.ok(document.images.every((image: { bufferView?: number }) => Number.isInteger(image.bufferView)))
  assert.equal(clip.name, 'Graze and bound')
  assert.equal(clip.duration, 14)

  const mixer = new AnimationMixer(scene)
  mixer.clipAction(clip).play()
  const track = scene.getObjectByName('WindwardHareTrack')!
  const ear = scene.getObjectByName('EarBaseL')!
  const bounds = new Box3()
  mixer.setTime(0)
  scene.updateMatrixWorld(true)
  const start = track.getWorldPosition(new Vector3())
  const earGrazing = ear.quaternion.clone()
  const { x: width, y: height, z: depth } = bounds.setFromObject(scene, true).getSize(new Vector3())
  const record = published.wildlife[meadowHare]
  assert.ok(Math.abs(bounds.min.y) < .02)
  assert.ok(Math.abs(width - record.width) < .02 && Math.abs(height - record.height) < .02 && Math.abs(depth - record.depth) < .02)

  let maxTravel = 0
  let maxLift = 0
  let earTurn = 0
  for (let frame = 1; frame <= 168; frame++) {
    mixer.setTime(frame / 12)
    scene.updateMatrixWorld(true)
    maxTravel = Math.max(maxTravel, track.getWorldPosition(new Vector3()).distanceTo(start))
    maxLift = Math.max(maxLift, bounds.setFromObject(scene, true).min.y)
    earTurn = Math.max(earTurn, ear.quaternion.angleTo(earGrazing))
    assert.ok(bounds.min.y > -.02, 'The paws stay above the turf')
    assert.ok([bounds.min.x, bounds.max.x, bounds.min.z, bounds.max.z].every(value => Math.abs(value) < 1.75),
      'The animated hare fits in the refuge')
  }
  assert.ok(maxTravel > .92 && maxLift > .17 && earTurn > .25)
  assert.ok(track.getWorldPosition(new Vector3()).distanceTo(start) < .002)
})

test('Meadow refuges share meshes, animate independently and cap nearby rigs', async () => {
  const { scene, clip } = await loadHare()
  const rig = { model: scene, clip }
  const [root] = createWindwardStation('Windward', 'test-windward-hares').nodes
  const layout = root.appearance!.sites!
  const locations = makeMeadowHares(rig, layout)!
  const camera = new Vector3(0, 2, 9)
  try {
    locations.tick(0, camera)
    assert.equal(locations.status.sites, 2)
    assert.equal(locations.status.visible, 2)
    const meshes = locations.group.children.map(mount => mount.getObjectsByProperty('isSkinnedMesh', true)[0] as SkinnedMesh)
    assert.equal(meshes[0].geometry, meshes[1].geometry)
    assert.notEqual(meshes[0].skeleton, meshes[1].skeleton)
    const ears = locations.group.children.map(mount => mount.getObjectByName('EarBaseL')!.quaternion)
    assert.ok(ears[0].angleTo(ears[1]) > .08)

    const ground = locations.status.lead![1]
    locations.tick(5.04, camera)
    const moving = locations.status
    assert.ok(moving.lead![1] - ground > .12)
    locations.tick(5.04, camera)
    assert.deepEqual(locations.status, moving, 'The pose holds when the site clock is paused')
  } finally { locations.dispose() }

  const meadow: SiteLayout = { floor: 2, items: Array.from({ length: 20 }, (_, n) => ({
    id: 'refuge-' + n, asset: hareRefuge, x: n * 4, z: 0, rotation: 0,
  })) }
  const nearby = makeMeadowHares(rig, [meadow])!
  try {
    nearby.tick(2, new Vector3(0, 15, 0))
    assert.equal(nearby.status.sites, 20)
    assert.equal(nearby.status.visible, meadowHareLimit)
    assert.equal(nearby.group.children.length, meadowHareLimit)
    assert.ok(nearby.status.lead![1] > 14)
    nearby.tick(2, new Vector3(500, 15, 0))
    assert.equal(nearby.status.visible, 0)
    assert.ok(nearby.group.children.every(mount => !mount.visible))
  } finally { nearby.dispose() }
})
