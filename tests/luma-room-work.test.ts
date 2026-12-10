import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { AnimationMixer, Box3, BoxGeometry, Group, MeshBasicMaterial, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { createAssetCharacter } from "@merocosm/worlds/ui/agent-character-assets"
import type { CharacterLibrary } from "@merocosm/worlds/ui/agent-character-assets"
import { canopyDriftClip, lumaAssetFiles, lumaConservatoryFiles, lumaRoomForPlace, publishedAssetMotion } from "@merocosm/worlds/shared/luma-assets"
import type { LumaAssetId } from "@merocosm/worlds/shared/luma-assets"
import { roomFurnishingCatalog } from "@merocosm/worlds/shared/room-furnishing-catalog"
import { intersectsFurniture, routeAcrossRoom } from "@merocosm/worlds/ui/luma-room-routing"
import { makeLumaRoomWork } from "@merocosm/worlds/ui/luma-room-work"
import { roomLayoutForPlace } from "@merocosm/worlds/ui/luma-room-layout"
import { makePlaceInstances, templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"
import type { PlaceLibrary } from "@merocosm/worlds/ui/organization-place-models"
import { createArcadeDistrict } from '../src/shared/survey-campus.js'
import { societyNode } from '../src/shared/society.js'

const loader = new GLTFLoader()
async function glb(name: string) {
  const bytes = await readFile(name)
  return loader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '')
}

test('Crew routes detour around inflated furniture and stay within the deck', () => {
  const floor = { minX: -4.65, maxX: 4.65, minZ: -4.65, maxZ: 4.65 }
  const furniture = { minX: -.8, maxX: .8, minZ: -1.55, maxZ: 1.55 }
  const start = { x: -3, z: 0 }, aim = { x: 3, z: .25 }
  const route = routeAcrossRoom(start, aim, floor, [furniture])!
  assert.ok(route.length > 1)
  const points = [start, ...route]
  assert.deepEqual(route.at(-1), aim)
  assert.ok(points.slice(1).every((point, i) => !intersectsFurniture(points[i], point, furniture)))
  assert.equal(routeAcrossRoom(start, { x: 0, z: 0 }, floor, [furniture]), undefined)
  assert.equal(routeAcrossRoom(start, aim, floor, [{ ...furniture, minZ: -4.8, maxZ: 4.8 }]), undefined)
})

test('The conservatory has editable furnishings and loops the Blender mobile even when the room is empty', async () => {
  const room = societyNode.parse({ id: 'lounge', name: 'Cedar commons', kind: 'team', position: { x: 0, z: 0, floor: 2 },
    appearance: { roomStyle: 'habitat-conservatory', rotation: 1 } })
  assert.equal(lumaRoomForPlace({ roomStyle: 'lounge' }), 'habitat-conservatory')
  assert.equal(lumaRoomForPlace({ asset: 'luma/commons-hall' }), 'habitat-review')
  const parts = roomLayoutForPlace(room, 0)
  const library: PlaceLibrary = new Map()
  for (const id of Object.keys(lumaConservatoryFiles) as (keyof typeof lumaConservatoryFiles)[]) {
    const { scene, animations } = await glb('public/luma-assets/' + lumaAssetFiles[id])
    const bounds = new Box3().setFromObject(scene, true), size = bounds.getSize(new Vector3())
    assert.ok(Math.abs(bounds.min.y) < .001)
    assert.ok(Math.abs(Math.max(size.x, size.z) - roomFurnishingCatalog[id].width) < .002, id)
    assert.ok(Math.abs(size.y - roomFurnishingCatalog[id].height) < .002, id)
    assert.ok(parts.some(part => part.asset === id))
    library.set(id, templatesForPlace(scene, animations))
  }
  const rig = library.get('luma/canopy-mobile')![0].ambient!
  assert.equal(rig.clip.name, canopyDriftClip)
  assert.equal(rig.clip.tracks.length, 5)
  const work = makeLumaRoomWork(room, 0, library)!
  const instance = work.group.children[0]
  const placement = parts.find(part => part.asset === 'luma/canopy-mobile')!
  const expected = new Vector3(placement.z, 14.22, -placement.x)
  assert.ok(instance.position.distanceTo(expected) < 1e-9)
  const mobile = instance.getObjectByName('Mobile_balance_arm')!
  const rest = mobile.quaternion.clone()
  const staticRoom = makePlaceInstances([room], new Map(), new Map(), library, false, true, 'garden', work.riggedAssets)
  try {
    assert.equal(work.consoleCount, 0)
    assert.equal(work.ambience?.fixtures, 1)
    assert.ok(staticRoom.objects.every(mesh => mesh.userData.assetId !== 'luma/canopy-mobile'))
    assert.ok(staticRoom.objects.some(mesh => mesh.userData.assetId === 'luma/reading-rug'))
    work.tickEquipment(1.7, true)
    const pose = mobile.quaternion.clone()
    assert.ok(pose.angleTo(rest) > .1)
    work.tickEquipment(2, false)
    assert.ok(pose.equals(mobile.quaternion))
    assert.equal(work.ambience?.elapsed, 1.7)
    work.tickEquipment(rig.clip.duration, true)
    assert.ok(pose.angleTo(mobile.quaternion) < .0001)
    work.tickEquipment(.4, true)
    assert.ok(pose.angleTo(mobile.quaternion) > .05)
  } finally {
    work.dispose()
    staticRoom.dispose()
  }
  const mobileAsset: LumaAssetId = 'luma/canopy-mobile'
  const furnished = societyNode.parse({ ...room, appearance: { ...room.appearance,
    furnishings: [{ floor: 2, includePreset: false, items: [{ id: 'new-mobile', asset: mobileAsset, x: 1, z: -2, rotation: 1, scale: .7 }] }] } })
  assert.deepEqual(roomLayoutForPlace(furnished, 0).map(part => part.asset), ['luma/floor-deck', 'luma/panoramic-wall', mobileAsset])
  const customWork = makeLumaRoomWork(furnished, 0, library)!
  assert.equal(customWork.ambience?.fixtures, 1)
  assert.ok(customWork.group.children[0].position.distanceTo(new Vector3(-2, 14.22, -1)) < 1e-9)
  customWork.dispose()
})

test('The exported stance and touch markers align the live crew with its console', async () => {
  const console = await glb('public/luma-assets/standing-console.glb')
  const [control] = templatesForPlace(console.scene)
  assert.ok(control.markers?.has('LumaWorkStance'))
  assert.ok(control.markers?.has('LumaWorkTouch'))
  const studio = societyNode.parse({ id: 'studio', name: 'Studio', kind: 'team', appearance: { roomStyle: 'habitat' } })
  const gltf = await glb('public/character-assets/luma-studio.glb')
  const motions = new Map(gltf.animations.map(clip => [clip.name, clip]))
  const rigs: CharacterLibrary = new Map([['luma-studio', { scene: gltf.scene, idle: motions.get('Idle')!, motions }]])
  const asset = createAssetCharacter(rigs, 'operator', { character: 'luma-studio' })
  const station = new Group(), home = new Vector3(-3.4, .22, 1.2)
  station.position.copy(home)
  asset.figure.position.set(0, 0, 0)
  asset.figure.scale.setScalar(.77)
  station.add(asset.figure)
  const furniture = new BoxGeometry(), material = new MeshBasicMaterial()
  const library: PlaceLibrary = new Map([
    ['luma/standing-console', [control]],
    ['luma/workstation', [{ geometry: furniture, material, width: 1, height: .74, depth: .45 }]],
    ['luma/task-chair', [{ geometry: furniture, material, width: 1, height: 1, depth: .74 }]],
  ])
  const work = makeLumaRoomWork(studio, 1, library)!
  const worker = { station, character: asset }, tip = new Vector3()
  const pad = work.group.children[0]
  let walked = false, tapped = Infinity, acknowledged = false
  function step(status: string) {
    const motion = work.update('operator', worker, home, status, true, 1/60)
    if (motion) asset.setMotion(motion)
    asset.tick(1/60)
    walked ||= motion === 'Walk'
    acknowledged ||= motion === 'Acknowledge'
    if (motion === 'Operate') {
      const hand = asset.touchPoint(tip)!
      tapped = Math.min(tapped, hand.distanceTo(pad.position))
    }
  }
  try {
    for (let i = 0; i < 480; i++) step('running')
    assert.ok(walked)
    assert.equal(work.operating, 1)
    assert.ok(tapped < .16, 'nearest fingertip ' + tapped.toFixed(3) + ' meters from the authored touch point')
    for (let i = 0; i < 420; i++) step('claim')
    assert.ok(acknowledged)
    assert.equal(work.operating, 0)
    assert.ok(station.position.distanceTo(home) < 1e-7)
    assert.equal(asset.motion, 'Idle')
  } finally {
    asset.dispose()
    work.dispose()
    control.geometry.dispose()
    furniture.dispose()
    material.dispose()
  }
})

test('Each specialty workplace uses its own animated equipment and plays it on crew contact', async () => {
  const gltf = await glb('public/character-assets/luma-field.glb')
  const motions = new Map(gltf.animations.map(clip => [clip.name, clip]))
  const crew: CharacterLibrary = new Map([['luma-field', { scene: gltf.scene, idle: motions.get('Idle')!, motions }]])
  for (const [assetId, machine, trackCount, custom] of [
    ['luma/greenhouse', 'luma/cultivation-station', 1, false],
    ['luma/supply-depot', 'luma/dispatch-station', 1, false],
    ['luma/observatory', 'luma/optics-station', 2, false],
    ['luma/observatory', 'luma/optics-station', 2, true],
    ['luma/flight-hangar', 'luma/drone-inspection-bench', 3, false],
  ] as const) {
    const room = societyNode.parse({ id: 'room', name: 'Specialty workplace', kind: 'team', appearance: custom ? {
      asset: assetId, roomStyle: 'habitat-review', furnishings: [{
        floor: 0, includePreset: false, items: [{ id: 'custom-optics', asset: machine, x: .3, z: -.5, rotation: 1, scale: 1 }],
      }],
    } : { asset: assetId } })
    const style = lumaRoomForPlace(room.appearance)
    assert.ok(style)
    assert.equal(lumaRoomForPlace({ asset: assetId, roomStyle: 'meeting' }), 'habitat-review', 'The saved meeting room keeps precedence through its LUMA alias')
    const parts = roomLayoutForPlace(room, 1)
    const library: PlaceLibrary = new Map()
    for (const id of new Set(parts.map(part => part.asset))) {
      if (['luma/floor-deck', 'luma/panoramic-wall', 'luma/service-cart', 'luma/planter', 'luma/waiting-bench'].includes(id)) continue
      assert.ok(id.startsWith('luma/'))
      const asset = await glb('public/luma-assets/' + lumaAssetFiles[id as keyof typeof lumaAssetFiles])
      library.set(id, templatesForPlace(asset.scene, asset.animations))
    }
    const operatingModel = library.get(machine)?.[0]?.rig
    assert.equal(operatingModel?.clip.tracks.length, trackCount, machine)
    const work = makeLumaRoomWork(room, 1, library)!
    assert.equal(work.consoleCount, custom ? 1 : 2)
    assert.deepEqual(work.riggedAssets, new Set([machine]))
    const furnished = makePlaceInstances([room], new Map(), new Map(), library, false, true, 'garden', work.riggedAssets)
    assert.ok(furnished.objects.every(mesh => mesh.userData.assetId !== machine), 'Animated equipment occupies the same slot once')

    const asset = createAssetCharacter(crew, 'operator', { character: 'luma-field' })
    const station = new Group()
    const home = new Vector3(-3.14, .22, 1.18)
    station.position.copy(home)
    asset.figure.position.set(0, 0, 0)
    asset.figure.scale.setScalar(.77)
    station.add(asset.figure)
    const worker = { station, character: asset }
    const mechanisms = operatingModel!.clip.tracks.map(track => {
      const object = work.group.getObjectByName(track.name.split('.')[0])!
      return { object, position: object.position.clone(), rotation: object.quaternion.clone(), moved: false }
    })
    let acknowledged = false
    try {
      for (let i = 0; i < 540; i++) {
        const motion = work.update('operator', worker, home, 'running', true, 1/60)
        if (motion) asset.setMotion(motion)
        asset.tick(1/60)
        work.tickEquipment(1/60, true)
        for (const part of mechanisms) part.moved ||= part.object.position.distanceTo(part.position) > .035 || part.object.quaternion.angleTo(part.rotation) > .035
        assert.ok(work.activeEquipment <= 1, 'A second vacant station stays idle')
      }
      assert.equal(work.operating, 1, machine)
      assert.ok(mechanisms.every(part => part.moved), machine + ' must move every authored mechanism after the key is touched')
      work.tickEquipment(1/60, false)
      assert.equal(work.activeEquipment, 0, 'Reduced motion stops the operating cycle')
      assert.ok(mechanisms.every(part => part.object.position.distanceTo(part.position) < 1e-6 && part.object.quaternion.angleTo(part.rotation) < .001))
      for (let i = 0; i < 420; i++) {
        const motion = work.update('operator', worker, home, 'claim', true, 1/60)
        if (motion) asset.setMotion(motion)
        asset.tick(1/60)
        work.tickEquipment(1/60, true)
        acknowledged ||= motion === 'Acknowledge'
      }
      assert.ok(acknowledged && station.position.distanceTo(home) < 1e-6, machine)
    } finally {
      asset.dispose()
      furnished.dispose()
      work.dispose()
    }
  }
})

test('The hangar’s workshop furnishings keep their Blender dimensions and the coordinated inspection cycle', async () => {
  const room = societyNode.parse({ id: 'hangar', name: 'Flight yard', kind: 'team', appearance: { asset: 'luma/flight-hangar' } })
  assert.equal(lumaRoomForPlace(room.appearance), 'habitat-airframe')
  const placements = roomLayoutForPlace(room, 2)
  for (const [id, count] of [
    ['luma/drone-inspection-bench', 2], ['luma/drone-component-wall', 2], ['luma/drone-service-trolley', 1],
  ] as const) {
    const model = await glb('public/luma-assets/' + lumaAssetFiles[id])
    const { width, height } = roomFurnishingCatalog[id]
    const size = new Box3().setFromObject(model.scene, true).getSize(new Vector3())
    assert.ok(Math.abs(size.x - width) < .015 && Math.abs(size.y - height) < .015, id)
    assert.equal(placements.filter(part => part.asset === id).length, count)
    if (id === 'luma/drone-inspection-bench') {
      assert.deepEqual(model.animations[0].tracks.map(track => track.name).sort(), [
        'CradleLift.position', 'GantryTraverse.position', 'OpticalProbe.position',
      ])
      assert.ok(model.scene.getObjectByName('OpticalProbe')?.parent === model.scene.getObjectByName('GantryTraverse'))
    }
  }
})

test('The Switchback workshop runs the Blender-authored rotor transfer and balance cycle', async () => {
  const room = createArcadeDistrict('Maintenance district', 'maintenance-district').nodes.find(node => node.id === 'arcade-workshop')!
  assert.equal(lumaRoomForPlace(room.appearance), 'habitat-maintenance')
  const deck = roomLayoutForPlace(room, 0)
  const assets = ['luma/rotor-balancing-cell', 'luma/rotor-wash-cabinet', 'luma/acoustic-workshop-screen'] as const
  const library: PlaceLibrary = new Map()
  for (const id of assets) {
    const placed = deck.find(part => part.asset === id)!
    const model = await glb('public/luma-assets/' + lumaAssetFiles[id])
    const footprint = new Box3().setFromObject(model.scene, true).getSize(new Vector3())
    assert.ok(Math.abs(Math.max(footprint.x, footprint.z) - placed.width) < .001)
    assert.ok(Math.abs(footprint.y - placed.height) < .001)
    const motion = publishedAssetMotion(id)
    library.set(id, templatesForPlace(model.scene, model.animations, { ambientClip: motion?.ambientClip, preciseBounds: true }))
  }

  const [machine] = assets
  const rig = library.get(machine)?.[0]?.ambient
  assert.ok(rig)
  assert.equal(rig.clip.name, 'Rotor balancing')
  assert.equal(rig.clip.duration, 11)
  const mixer = new AnimationMixer(rig.model)
  mixer.clipAction(rig.clip).play()
  const rotor = rig.model.getObjectByName('Transfer_impeller')!
  const contact = rig.model.getObjectByName('Balancer_contact')!
  const locate = (frame: number) => {
    mixer.setTime((frame - 1) / 24)
    return rotor.getWorldPosition(new Vector3())
  }
  const tray = locate(1)
  for (const [first, last] of [[49, 101], [188, 224]]) {
    for (let frame = first; frame <= last; frame += .5) {
      assert.ok(locate(frame).distanceTo(contact.getWorldPosition(new Vector3())) < .003,
        'The tool and payload stay joined through transfer, including interpolated poses')
    }
  }
  const spindle = locate(101)
  assert.ok(tray.distanceTo(spindle) > .8)
  assert.ok(locate(117).distanceTo(spindle) < .001)
  const rotorTurn = rotor.quaternion.clone()
  assert.ok(locate(134).distanceTo(spindle) < .001)
  assert.ok(rotorTurn.angleTo(rotor.quaternion) > .15, 'The spindle holds the center while the blades turn')
  assert.ok(locate(265).distanceTo(tray) < .001, 'The cycle ends at its starting tray')
  mixer.stopAllAction()
  mixer.uncacheRoot(rig.model)

  const work = makeLumaRoomWork(room, 0, library)!
  const staticRoom = makePlaceInstances([room], new Map(), new Map(), library, false, true, 'garden', work.riggedAssets)
  try {
    assert.equal(work.ambience?.fixtures, 1)
    assert.ok(staticRoom.objects.every(mesh => mesh.userData.assetId !== machine), 'The animated cell replaces its static instance')
    const moving = work.group.getObjectByName('Transfer_impeller')!
    const before = moving.getWorldPosition(new Vector3())
    work.tickEquipment(3, true)
    const raised = moving.getWorldPosition(new Vector3())
    assert.ok(raised.distanceTo(before) > .12)
    work.tickEquipment(1, false)
    assert.ok(moving.getWorldPosition(new Vector3()).distanceTo(raised) < .001, 'Reduced motion holds the rotor in place')
  } finally {
    work.dispose()
    staticRoom.dispose()
  }
})
