import test from 'node:test'
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { AnimationMixer, Box3, Group, Mesh, SkinnedMesh, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { characterAssetIds, automaticCharacter, clipsForCharacter, lumaCharacterAssetIds } from "@merocosm/worlds/shared/character-assets"
import { createAssetCharacter, retainCharacterLibrary } from "@merocosm/worlds/ui/agent-character-assets"
import type { CharacterLibrary } from "@merocosm/worlds/ui/agent-character-assets"

async function library() {
  const assets: CharacterLibrary = new Map()
  for (const id of characterAssetIds) {
    const bytes = await readFile('public/character-assets/' + id + '.glb')
    const gltf = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '')
    const motions = new Map(gltf.animations.map(clip => [clip.name, clip]))
    assets.set(id, { scene: gltf.scene, idle: motions.get('Idle')!, motions })
  }
  return assets
}
test('The bundled character directory contains only self-contained LUMA crew', async () => {
  assert.deepEqual((await readdir('public/character-assets')).sort(), characterAssetIds.map(id => id + '.glb').sort())
  const assets = await library()
  for (const id of characterAssetIds) {
    const bytes = await readFile('public/character-assets/' + id + '.glb')
    assert.equal(bytes.readUInt32LE(0), 0x46546c67);assert.equal(bytes.readUInt32LE(8), bytes.length)
    const document = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString())
    assert([...document.buffers, ...document.images ?? []].every((resource: { uri?: string }) => !resource.uri))
    assert.deepEqual(document.animations.map((clip: { name: string }) => clip.name), clipsForCharacter(id))
    const asset = assets.get(id)!;const mixer = new AnimationMixer(asset.scene);mixer.clipAction(asset.idle).play();mixer.update(.05)
    assert(asset.scene.getObjectByName('FistR'));assert(asset.scene.getObjectByName('UpperArmR'))
    let triangles = 0;asset.scene.traverse(object => { if (object instanceof Mesh) triangles += (object.geometry.index?.count ?? object.geometry.attributes.position.count) / 3 })
    assert(triangles > 500)
  }
})
test('Character instances keep independent poses, anchored reaching hands, bounded height and explicit appearance', async () => {
  const assets = await library(), group = new Group();group.position.set(4, .16, -8)
  const a = createAssetCharacter(assets, 'person', { character: 'formal-b', skinTone: 'deep' }), b = createAssetCharacter(assets, 'person', { character: 'formal-b', skinTone: 'warm' })
  group.add(a.figure);group.updateMatrixWorld(true)
  try {
    assert.equal(a.assetId, 'luma-review');assert.equal(b.assetId, 'luma-review')
    const aMesh = a.figure.getObjectByProperty('type', 'SkinnedMesh') as SkinnedMesh, bMesh = b.figure.getObjectByProperty('type', 'SkinnedMesh') as SkinnedMesh
    assert.notEqual(aMesh.skeleton, bMesh.skeleton);assert.notEqual(aMesh.skeleton.bones[0], bMesh.skeleton.bones[0]);assert.equal(aMesh.geometry, bMesh.geometry)
    const rest = b.figure.getObjectByName('UpperArmR')!.quaternion.clone()
    a.reach(.8, .5, false);assert(b.figure.getObjectByName('UpperArmR')!.quaternion.equals(rest))
    a.reach(0, 0, false);const box = new Box3().setFromObject(a.figure);assert(Math.abs(box.getSize(new Vector3()).y - 2.75) < .03)
    const outgoing = a.handAt(-Math.PI / 2, false), incoming = a.handAt(Math.PI / 2, true)
    assert(outgoing.x < group.position.x - .4, JSON.stringify(outgoing));assert(incoming.x > group.position.x + .4, JSON.stringify(incoming))
    group.position.z += 3;assert(outgoing.clone().add(new Vector3(0, 0, 3)).distanceTo(a.handAt(-Math.PI / 2, false)) < 1e-7)
    assert.deepEqual(Array.from({ length: 500 }, (_, i) => automaticCharacter('agent-' + i)), Array.from({ length: 500 }, (_, i) => automaticCharacter('agent-' + i)))
    assert.equal(new Set(Array.from({ length: 500 }, (_, i) => automaticCharacter('agent-' + i))).size, 3)
  } finally { a.dispose();b.dispose() }
})

test('The original LUMA crew deforms on a shared rig and blends authored clips independently', async () => {
  const assets = await library()
  for (const id of lumaCharacterAssetIds) {
    const asset = assets.get(id)!
    assert.deepEqual([...asset.motions!.keys()], clipsForCharacter(id))
    assert.ok(asset.scene.getObjectByName('EyeR') && asset.scene.getObjectByName('FingersL'))
    const skinned = asset.scene.getObjectByProperty('isSkinnedMesh', true) as SkinnedMesh
    assert.ok(skinned)
    assert.ok(skinned.skeleton.bones.length >= 21)
    assert.equal(skinned.geometry.getAttribute('skinWeight').count, skinned.geometry.attributes.position.count)
  }
  const a = createAssetCharacter(assets, 'field', { character: 'luma-field' })
  const b = createAssetCharacter(assets, 'studio', { character: 'luma-field' })
  const hand = a.figure.getObjectByName('FistR')!
  const bArm = b.figure.getObjectByName('LowerArmR')!
  const prior = bArm.quaternion.clone()
  const advance = (frames: number) => { for (let i = 0; i < frames; i++) a.tick(.045) }
  try {
    const idle = hand.getWorldPosition(new Vector3())
    a.setMotion('Work'); advance(17)
    assert.equal(a.motion, 'Work')
    assert.ok(hand.getWorldPosition(new Vector3()).distanceTo(idle) > .22)
    assert.ok(bArm.quaternion.equals(prior))
    a.setMotion('Review'); advance(17); assert.equal(a.motion, 'Review')
    a.setMotion('Walk'); advance(17); assert.equal(a.motion, 'Walk')
    a.setMotion('Operate'); advance(17); assert.equal(a.motion, 'Operate')
    a.setMotion('Acknowledge'); advance(6); assert.equal(a.motion, 'Acknowledge')
    advance(55); assert.equal(a.motion, 'Idle')
  } finally { a.dispose(); b.dispose() }
})

test('The courier keeps the case in both hands during the carry and arrival poses', async () => {
  const assets = await library()
  const { scene, idle, motions } = assets.get('luma-courier')!
  const load = scene.getObjectByName('CarryLoad')!
  const right = scene.getObjectByName('FistR')!
  const left = scene.getObjectByName('FistL')!
  const mixer = new AnimationMixer(scene)
  mixer.clipAction(idle).play()
  mixer.setTime(.3)
  assert.ok(load.scale.x < .002, 'The courier can appear as an ordinary agent without carrying a case')
  for (const [name, tolerance] of [['Carry', .025], ['Hold cargo', .01]] as const) {
    const clip = motions!.get(name)!
    mixer.stopAllAction()
    mixer.clipAction(clip).reset().play()
    for (const time of [0, .13, .38, .57, .87]) {
      mixer.setTime(clip.duration * time)
      const origin = load.getWorldPosition(new Vector3())
      const a = right.getWorldPosition(new Vector3()).sub(origin)
      const b = left.getWorldPosition(new Vector3()).sub(origin)
      assert.ok(a.distanceTo(new Vector3(.332, .192, -.019)) < tolerance)
      assert.ok(b.distanceTo(new Vector3(-.332, .192, -.019)) < tolerance)
      assert.equal(load.scale.x, 1)
    }
  }
  mixer.stopAllAction()
  mixer.uncacheRoot(scene)
})

test('The garden guide gestures once and shares cached geometry with other readers', async () => {
  const assets = await library()
  const guide = assets.get('luma-guide')!
  const first = retainCharacterLibrary(assets)
  const second = retainCharacterLibrary(new Map([['luma-guide', guide]]))
  const geometry = (guide.scene.getObjectByProperty('isSkinnedMesh', true) as SkinnedMesh).geometry
  let disposals = 0
  geometry.addEventListener('dispose', () => { disposals++ })
  const actor = createAssetCharacter(assets, 'guide-trail', { character: 'luma-guide' })
  try {
    const hand = actor.figure.getObjectByName('FistR')!
    const still = hand.getWorldPosition(new Vector3())
    actor.setMotion('Guide')
    for (let i = 0; i < 26; i++) actor.tick(.05)
    assert.equal(actor.motion, 'Guide')
    assert.ok(hand.getWorldPosition(new Vector3()).distanceTo(still) > .35)
    for (let i = 0; i < 44; i++) actor.tick(.05)
    assert.equal(actor.motion, 'Idle')
    first()
    assert.equal(disposals, 0)
  } finally {
    actor.dispose()
    first()
    second()
  }
  assert.equal(disposals, 1)
})
