import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Box3, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { lumaAssetFiles, publishedAssetMotion } from "@merocosm/worlds/shared/luma-assets"
import { createSaltglassReach } from '../src/shared/survey-campus.js'
import { lumaRoomLayout, roomLayoutForPlace } from "@merocosm/worlds/ui/luma-room-layout"
import { makeLumaRoomWork } from "@merocosm/worlds/ui/luma-room-work"
import { templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"
import { fitOrganizationCamera } from "@merocosm/worlds/ui/organization-map-layout"

const bench = 'luma/saltglass-optical-bench'
const archive = 'luma/saltglass-sample-archive'
const table = 'luma/saltglass-chart-table'
const room = createSaltglassReach('Saltglass', 'field-lab-test').nodes.find(node => node.id === 'saltglass-field-lab')!

test('The coastal survey room shares its preset and stores each furnishing as an editable placement', () => {
  assert.equal(room.appearance?.roomStyle, 'habitat-coastal-lab')
  const saved = room.appearance.furnishings![0]
  assert.equal(saved.includePreset, false)
  assert.deepEqual(saved.items.map(item => item.asset), [bench, archive, table, 'luma/waiting-bench', 'luma/planter'])
  const parts = roomLayoutForPlace(room, 0)
  assert.deepEqual(parts.map(({ furnishingId, ...part }) => part), lumaRoomLayout('habitat-coastal-lab', 0))
  assert.deepEqual(parts.flatMap(part => part.furnishingId ?? []), saved.items.map(item => item.id))
  const view = fitOrganizationCamera([], new Map(), 1.66, room)
  assert.ok(view.position[0] < view.target[0], 'the default camera looks into the west-facing lab')
})

test('The installed laboratory animates both original rigs and keeps the ampoules below the reading head', async () => {
  const library = new Map(await Promise.all(([bench, archive, table] as const).map(async id => {
    const bytes = await readFile('public/luma-assets/' + lumaAssetFiles[id])
    const gltf = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
    return [id, templatesForPlace(gltf.scene, gltf.animations, publishedAssetMotion(id))] as const
  })))
  assert.equal(library.get(bench)?.[0].ambient?.clip.name, 'Read water samples')
  assert.equal(library.get(archive)?.[0].ambient?.clip.name, 'Index the sample carousel')
  assert.equal(library.get(table)?.[0].ambient, undefined)
  const equipment = makeLumaRoomWork(room, 0, library)!
  try {
    assert.deepEqual([...equipment.riggedAssets], [bench, archive])
    assert.equal(equipment.ambience?.fixtures, 2)
    const tray = equipment.group.getObjectByName('SaltglassOpticalTray')!
    const head = equipment.group.getObjectByName('SaltglassReadingHead')!
    const carousel = equipment.group.getObjectByName('SaltglassArchiveRotor')!
    const trayRest = tray.getWorldPosition(new Vector3())
    const headRest = head.getWorldPosition(new Vector3())
    const rotorRest = carousel.quaternion.clone()
    equipment.tickEquipment(3.42, true)
    const reading = tray.getWorldPosition(new Vector3())
    assert.ok(reading.distanceTo(trayRest) > 1.45)
    assert.ok(head.getWorldPosition(new Vector3()).distanceTo(headRest) > .08)
    assert.ok(carousel.quaternion.angleTo(rotorRest) > .65)
    const trayBox = new Box3().setFromObject(tray), headBox = new Box3().setFromObject(head)
    assert.ok(headBox.min.y - trayBox.max.y > .02)
    equipment.tickEquipment(2, false)
    assert.deepEqual(tray.getWorldPosition(new Vector3()).toArray(), reading.toArray())
    equipment.tickEquipment(4.59, true)
    assert.ok(tray.getWorldPosition(new Vector3()).distanceTo(trayRest) < .001)
  } finally { equipment.dispose() }
})
