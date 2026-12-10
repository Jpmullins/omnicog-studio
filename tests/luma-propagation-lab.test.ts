import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { AnimationMixer, Group, Mesh, Quaternion, Texture, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { lumaAssetFiles, publishedAssetMotion } from "@merocosm/worlds/shared/luma-assets"
import type { LumaAssetId } from "@merocosm/worlds/shared/luma-assets"
import { createArcadeDistrict, createLivingCampus, createOrchard, createSurveyCampus, createWaterfront } from '../src/shared/survey-campus.js'
import { roomLayoutForPlace } from "@merocosm/worlds/ui/luma-room-layout"
import { makeLumaRoomWork } from "@merocosm/worlds/ui/luma-room-work"
import { templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"

const wheelAsset = 'luma/seedling-propagator'
const benchAsset = 'luma/seedling-inspection-bench'
const wheelMotion = 'Index and mist the seedling trays'
const benchMotion = 'Inspect a seedling'

async function load(id: LumaAssetId) {
  const bytes = await readFile('public/luma-assets/' + lumaAssetFiles[id])
  const loader = new GLTFLoader().register(() => ({ name: 'Headless room textures', loadTexture: async () => new Texture() }))
  return loader.parseAsync(Uint8Array.from(bytes).buffer, '')
}

test('The authored wheel indexes six cradles while each tray remains upright and mist stays at the loading stop', async () => {
  const { scene, animations: [clip] } = await load(wheelAsset)
  assert.equal(clip.name, wheelMotion)
  assert.equal(clip.duration, 15)
  const trays = Array.from({ length: 6 }, (_, i) => scene.getObjectByName('SeedlingTray0' + (i + 1))!)
  const wheel = scene.getObjectByName('SeedlingWheel')!
  const mist = scene.getObjectByName('SeedlingMist')!
  assert.ok(trays.every(tray => tray.parent === wheel))
  assert.ok(trays.some(tray => {
    let pigment = false
    tray.traverse(node => { if (node instanceof Mesh && node.geometry.hasAttribute('color')) pigment = true })
    return pigment
  }))
  const mixer = new AnimationMixer(scene)
  mixer.clipAction(clip).play()
  mixer.setTime(0)
  const upright = trays.map(tray => tray.getWorldQuaternion(new Quaternion()))
  const landing = trays[0].getWorldPosition(new Vector3())
  const start = wheel.quaternion.clone()
  mixer.setTime(.54)
  assert.ok(mist.scale.x > .90)
  assert.ok(wheel.quaternion.angleTo(start) < .003)
  mixer.setTime(1.82)
  assert.ok(wheel.quaternion.angleTo(start) > .27)
  assert.ok(mist.scale.x < .004)
  for (const seconds of [1.81, 2.91, 4.22, 6.93, 11.87, 14.42]) {
    mixer.setTime(seconds)
    assert.ok(trays.every((tray, index) => tray.getWorldQuaternion(new Quaternion()).angleTo(upright[index]) < .008))
  }
  mixer.setTime(2.5)
  assert.ok(trays[1].getWorldPosition(new Vector3()).distanceTo(landing) < .002)
  mixer.setTime(15)
  assert.ok(trays[0].getWorldPosition(new Vector3()).distanceTo(landing) < .002)
})

test('The inspection bench moves its sample under the lens, turns it, and resets', async () => {
  const { scene, animations: [clip] } = await load(benchAsset)
  assert.equal(clip.name, benchMotion)
  assert.equal(clip.duration, 10)
  const sled = scene.getObjectByName('SeedlingInspectionSled')!
  const turntable = scene.getObjectByName('SeedlingInspectionTurntable')!
  const lens = scene.getObjectByName('SeedlingLensHead')!
  assert.equal(turntable.parent, sled)
  const mixer = new AnimationMixer(scene)
  mixer.clipAction(clip).play()
  mixer.setTime(0)
  const sledHome = sled.getWorldPosition(new Vector3())
  const lensHome = lens.getWorldPosition(new Vector3())
  const seedlingHome = turntable.quaternion.clone()
  mixer.setTime(4.8)
  const sample = sled.getWorldPosition(new Vector3())
  const head = lens.getWorldPosition(new Vector3())
  assert.ok(Math.abs(sample.distanceTo(sledHome) - .67) < .003)
  assert.ok(Math.abs(head.y - lensHome.y + .123) < .003)
  assert.ok(Math.hypot(head.x - sample.x, head.z - sample.z) < .004)
  assert.ok(turntable.quaternion.angleTo(seedlingHome) > 2)
  mixer.setTime(9.99)
  assert.ok(sled.getWorldPosition(new Vector3()).distanceTo(sledHome) < .002)
  assert.ok(lens.getWorldPosition(new Vector3()).distanceTo(lensHome) < .002)
})

test('The seedling lab loads two ambient fixtures and preserves access to its cultivation stations', async () => {
  const starts = [
    [createArcadeDistrict, 'arcade-terraces'], [createLivingCampus, 'west-garden'], [createSurveyCampus, 'west-garden'],
    [createOrchard, 'orchard-nursery'], [createWaterfront, 'quay-greenhouse'],
  ] as const
  for (const [build, place] of starts) {
    assert.equal(build('Seedling test', 'seedling-test').nodes.find(node => node.id === place)?.appearance?.roomStyle, 'habitat-seed-lab')
  }
  const room = createArcadeDistrict('Terraces', 'terraces-test').nodes.find(node => node.id === 'arcade-terraces')!
  const parts = roomLayoutForPlace(room, 1)
  const ids = new Set(parts.map(part => part.asset))
  const library = new Map(await Promise.all([...ids].map(async id => {
    const { scene, animations } = await load(id)
    return [id, templatesForPlace(scene, animations, {
      ambientClip: publishedAssetMotion(id)?.ambientClip, rigClip: 'Operate', preciseBounds: true,
    })] as const
  })))
  const roomWork = makeLumaRoomWork(room, 1, library)!
  try {
    assert.deepEqual(roomWork.ambience, { fixtures: 2, elapsed: 0 })
    assert.equal(roomWork.consoleCount, 2)
    const wheel = roomWork.group.getObjectByName('SeedlingWheel')!
    const home = new Vector3(0, .22, 3.6).applyAxisAngle(new Vector3(0, 1, 0), (room.appearance?.rotation ?? 0) * Math.PI / 2)
      .add(new Vector3(room.position!.x, 0, room.position!.z))
    const station = new Group()
    station.position.copy(home)
    const worker = { station, character: { assetId: 'luma-field' as const, motion: 'Idle' as const, touchPoint: () => undefined } }
    for (let i = 0; i < 360; i++) roomWork.update('gardener', worker, home, 'running', true, 1 / 60)
    assert.equal(roomWork.operating, 1)

    roomWork.tickEquipment(1.82, true)
    const hold = wheel.quaternion.clone()
    roomWork.tickEquipment(1.79, false)
    assert.equal(roomWork.ambience?.elapsed, 1.82)
    assert.ok(wheel.quaternion.angleTo(hold) < .001)
    roomWork.tickEquipment(.4, true)
    assert.ok(wheel.quaternion.angleTo(hold) > .16)
  } finally { roomWork.dispose() }
})
