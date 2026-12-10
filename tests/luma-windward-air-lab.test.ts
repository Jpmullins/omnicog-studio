import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { AnimationMixer, Box3, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { lumaAssetFiles, publishedAssetMotion } from "@merocosm/worlds/shared/luma-assets"
import { roomFurnishingCatalog } from "@merocosm/worlds/shared/room-furnishing-catalog"
import { createWindwardStation } from '../src/shared/survey-campus.js'
import { lumaRoomLayout, roomLayoutForPlace } from "@merocosm/worlds/ui/luma-room-layout"
import { makeLumaRoomWork } from "@merocosm/worlds/ui/luma-room-work"
import { templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"

const chamber = 'luma/windward-filter-chamber'
const recorder = 'luma/windward-profile-recorder'
const island = 'luma/windward-cassette-island'
const tunnel = 'luma/scout-wind-tunnel'
const room = createWindwardStation('Windward', 'air-lab-test').nodes.find(node => node.id === 'windward-lab')!

test('Windward saves the atmospheric lab as an editable layout with clearance around its instruments', () => {
  assert.equal(room.appearance?.roomStyle, 'habitat-air-lab')
  const saved = room.appearance!.furnishings![0]
  assert.equal(saved.includePreset, false)
  assert.deepEqual(saved.items.slice(0, 3).map(item => item.asset), [chamber, recorder, island])
  assert.equal(saved.items.find(item => item.asset === tunnel)?.rotation, 3)
  const plotted = roomLayoutForPlace(room, 0)
  assert.deepEqual(plotted.map(({ furnishingId, ...part }) => part), lumaRoomLayout('habitat-air-lab', 0))
  assert.deepEqual(plotted.flatMap(part => part.furnishingId ?? []), saved.items.map(item => item.id))
  const occupied = saved.items.map(({ asset, rotation, x, z, scale }) => {
    const entry = roomFurnishingCatalog[asset]
    const depth = 'depth' in entry ? entry.depth : entry.width
    const [halfX, halfZ] = (rotation % 2 ? [depth, entry.width] : [entry.width, depth]).map(size => size * scale / 2)
    assert.ok(Math.abs(x) + halfX < 4.65 && Math.abs(z) + halfZ < 4.65)
    return { x, z, halfX, halfZ }
  })
  for (const [index, part] of occupied.entries()) for (const other of occupied.slice(index + 1)) {
    assert.ok(Math.abs(part.x - other.x) > part.halfX + other.halfX || Math.abs(part.z - other.z) > part.halfZ + other.halfZ)
  }
})

test('The working filter clears its hatch and reader, and the chart cursor follows the rotating printed profile', async () => {
  const loader = new GLTFLoader()
  const entries = await Promise.all(([chamber, recorder, island, tunnel] as const).map(async id => {
    const bytes = await readFile('public/luma-assets/' + lumaAssetFiles[id])
    return [id, await loader.parseAsync(Uint8Array.from(bytes).buffer, '')] as const
  }))
  const library = new Map(entries.map(([id, model]) =>
    [id, templatesForPlace(model.scene, model.animations, { ...publishedAssetMotion(id), preciseBounds: true })]))
  assert.equal(library.get(chamber)?.[0].ambient?.clip.duration, 12)
  assert.ok(library.get(recorder)?.[0].ambient?.clip.duration)
  assert.equal(library.get(island)?.[0].ambient, undefined)
  const equipment = makeLumaRoomWork(room, 0, library)!
  try {
    assert.equal(equipment.ambience?.fixtures, 3)
    const tray = equipment.group.getObjectByName('WindwardFilterCarrier')!
    const head = equipment.group.getObjectByName('WindwardFilterHead')!
    const hatch = equipment.group.getObjectByName('WindwardFilterHatch')!
    const trayStart = tray.getWorldPosition(new Vector3())
    const headStart = head.getWorldPosition(new Vector3())
    const closed = hatch.quaternion.clone()
    equipment.tickEquipment(2.4, true)
    assert.ok(hatch.quaternion.angleTo(closed) > 1.5)
    assert.ok(tray.getWorldPosition(new Vector3()).y > trayStart.y + .08)
    equipment.tickEquipment(3.9, true)
    assert.ok(hatch.quaternion.angleTo(closed) < .001)
    assert.ok(tray.getWorldPosition(new Vector3()).distanceTo(trayStart) > .74)
    assert.ok(head.getWorldPosition(new Vector3()).y < headStart.y - .14)
    const trayBox = new Box3().setFromObject(tray, true)
    const headBox = new Box3().setFromObject(head, true)
    assert.ok(headBox.min.y - trayBox.max.y > .025)
    const held = tray.getWorldPosition(new Vector3())
    equipment.tickEquipment(.8, false)
    assert.ok(tray.getWorldPosition(new Vector3()).distanceTo(held) < .001)
    equipment.tickEquipment(5.71, true)
    assert.ok(tray.getWorldPosition(new Vector3()).distanceTo(trayStart) < .001)
  } finally { equipment.dispose() }

  const { scene, animations: [clip] } = entries[1][1]
  const mixer = new AnimationMixer(scene)
  mixer.clipAction(clip).play()
  const drum = scene.getObjectByName('WindwardChartDrum')!
  const cursor = scene.getObjectByName('WindwardChartCursor')!
  const rest = cursor.position.x
  const trace = (angle: number) => .294 * Math.sin(angle * 2 - .43) + .109 * Math.sin(3 * angle + .28) + .039 * Math.cos(7 * angle)
  let excursion = 0
  for (const time of [.6, 1.37, 2.73, 4.21, 5.56, 6.71, 8.35, 9.3, clip.duration]) {
    mixer.setTime(time)
    const { x, w } = drum.quaternion
    const angle = Math.atan2(2 * w * x, 1 - 2 * x * x)
    const expected = trace(angle + .47) - trace(.47)
    const travelled = cursor.position.x - rest
    assert.ok(Math.abs(travelled - expected) < .0075)
    excursion = Math.max(excursion, Math.abs(travelled))
  }
  assert.ok(excursion > .35)
  assert.ok(Math.abs(cursor.position.x - rest) < .001)
})

test('The Scout test bench closes its visor before the rotors move and parks each mechanism between runs', async () => {
  const bytes = await readFile('public/luma-assets/' + lumaAssetFiles[tunnel])
  const { scene, animations: [clip] } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
  assert.equal(clip.name, 'Run the Scout airflow test')
  assert.equal(clip.duration, 14)
  const mixer = new AnimationMixer(scene)
  mixer.clipAction(clip).play()
  mixer.setTime(0)
  const visor = scene.getObjectByName('TunnelVisor')!
  const fan = scene.getObjectByName('TunnelAxialFan')!
  const portRotor = scene.getObjectByName('TunnelScoutRotor1')!
  const starboardRotor = scene.getObjectByName('TunnelScoutRotor2')!
  const cradle = scene.getObjectByName('TunnelScoutCradle')!
  const needle = scene.getObjectByName('TunnelAirflowNeedle')!
  const ribbon = scene.getObjectByName('TunnelTelltale1')!
  const movingParts = [visor, fan, portRotor, starboardRotor, cradle, needle, ribbon]
  const rest = movingParts.map(part => part.quaternion.clone())
  mixer.setTime(2.33)
  assert.ok(visor.quaternion.angleTo(rest[0]) > .85)
  assert.ok(fan.quaternion.angleTo(rest[1]) < .001)
  assert.ok(portRotor.quaternion.angleTo(rest[2]) < .001)
  assert.ok(starboardRotor.quaternion.angleTo(rest[3]) < .001)
  mixer.setTime(4.56)
  assert.ok(visor.quaternion.angleTo(rest[0]) < .001)
  assert.ok(fan.quaternion.angleTo(rest[1]) < .001)
  mixer.setTime(7.5)
  const spinning = [fan, portRotor, starboardRotor].map(part => part.quaternion.clone())
  assert.ok(cradle.quaternion.angleTo(rest[4]) > .17)
  assert.ok(needle.quaternion.angleTo(rest[5]) > 1.5)
  assert.ok(ribbon.quaternion.angleTo(rest[6]) > .9)
  mixer.setTime(7.54)
  assert.ok([fan, portRotor, starboardRotor].every((part, index) => part.quaternion.angleTo(spinning[index]) > .24))
  mixer.setTime(13.95)
  assert.ok(movingParts.every((part, index) => part.quaternion.angleTo(rest[index]) < .002))
})
