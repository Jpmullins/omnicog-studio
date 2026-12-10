import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { AnimationMixer, Matrix4, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { lumaAssetFiles } from "@merocosm/worlds/shared/luma-assets"
import { stampSitePreset } from "@merocosm/worlds/shared/luma-site-presets"
import { createSaltglassReach } from '../src/shared/survey-campus.js'
import { harborSkiff, harborSkiffRoutes, skiffLapSeconds } from "@merocosm/worlds/ui/luma-harbor-skiffs"
import { planHarborTransfers, transferCassette, transferClip, transferGantry, transferPreset, transferRack } from "@merocosm/worlds/ui/luma-harbor-transfer"
import { makeSiteInstances, retainPlaceLibrary, templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"
import type { PlaceLibrary } from "@merocosm/worlds/ui/organization-place-models"

async function load(asset: typeof transferGantry | typeof transferRack | typeof transferCassette | typeof harborSkiff) {
  const bytes = await readFile('public/luma-assets/' + lumaAssetFiles[asset])
  return new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
}

test('Each rotated berth pairs a skiff with one aligned gantry and receiving rack', () => {
  for (const turn of [0, 1, 2, 3] as const) {
    const items = stampSitePreset(transferPreset, turn, 19.9, -32.6, 'berth', 4)!
    const layouts = [{ floor: 2, items }]
    const routes = harborSkiffRoutes(layouts)
    assert.equal(routes.length, 1)
    const transfers = planHarborTransfers(layouts, routes)
    assert.equal(transfers.length, 1)
    assert.ok(Math.abs(transfers[0].rackReach - 1.06) < .001)
    assert.equal(transfers[0].origin.y, 14.255)
    const strayRack = items.map(item => item.asset === transferRack ? { ...item, x: item.x + 1.2 } : item)
    assert.equal(planHarborTransfers([{ floor: 2, items: strayRack }], routes).length, 0)
  }
})

test('The authored hoist clip slides the trolley, pays out both cables and lowers the coupling head', async () => {
  const { scene, animations: [clip] } = await load(transferGantry)
  assert.equal(clip.name, transferClip)
  const trolley = scene.getObjectByName('SaltglassWinchCarriage')!
  const head = scene.getObjectByName('SaltglassCassetteCoupler')!
  const cables = scene.getObjectByName('SaltglassTwinCables')!
  const mixer = new AnimationMixer(scene)
  mixer.clipAction(clip).play()
  mixer.setTime(0)
  const start = trolley.position.z, up = head.position.y
  assert.ok(Math.abs(start - 1.06) < .003)
  mixer.setTime(1.04)
  assert.ok(start - trolley.position.z > 2.9)
  assert.ok(up - head.position.y > 1.4)
  assert.ok(cables.scale.y > 3)
  mixer.setTime(4.2)
  assert.ok(Math.abs(trolley.position.z - start) < .002)
  assert.ok(Math.abs(head.position.y - up) < .002)
  assert.ok(Math.abs(cables.scale.y - 1) < .002)
})

test('A skiff cassette follows its stern to the berth, transfers to the hook and lands in the rack', async () => {
  const library: PlaceLibrary = new Map()
  for (const asset of [transferGantry, transferRack, transferCassette, harborSkiff] as const) {
    const { scene, animations } = await load(asset)
    library.set(asset, templatesForPlace(scene, animations, {
      preciseBounds: true, ...(asset === harborSkiff ? { ambientClip: animations[0].name }
        : asset === transferGantry ? { rigClip: transferClip } : {}),
    }))
  }
  const release = retainPlaceLibrary(library)
  const layouts = createSaltglassReach('Saltglass', 'test-transfer').nodes[0].appearance!.sites!
  const site = makeSiteInstances(layouts, library)
  try {
    const transfer = site.harborTransfers!, patrol = site.skiffs!
    assert.equal(transfer.status.count, 1)
    assert.ok(transfer.previewBounds.min.y < -.84)
    assert.equal(transfer.status.position, undefined)
    const drive = (seconds: number) => { patrol.update(seconds); transfer.update() }
    drive(skiffLapSeconds - .1)
    const seat = patrol.frames[0].cassette.clone()
    assert.equal(transfer.status.stage, 'returning')
    const position = () => new Vector3().fromArray(transfer.status.position!)
    assert.ok(position().distanceTo(seat) < 1e-7)
    const seen = new Set<string>()
    let previous = position()
    for (let tick = 0; tick <= 80; tick++) {
      drive(skiffLapSeconds + tick / 20)
      const next = position()
      assert.ok(previous.distanceTo(next) < .25)
      previous = next
      seen.add(transfer.status.stage)
    }
    assert.ok(['coupling', 'lifting', 'travelling', 'lowering', 'stowed'].every(stage => seen.has(stage)))
    assert.equal(transfer.status.completed, 1)
    assert.ok(position().distanceTo(new Vector3(-4.96, .735, 5.27)) < .003)
    const visibleCase = transfer.group.children[0] as import('three').InstancedMesh
    const matrix = new Matrix4()
    visibleCase.getMatrixAt(0, matrix)
    assert.ok(position().distanceTo(new Vector3().setFromMatrixPosition(matrix)) < .001)
    drive(skiffLapSeconds + 7)
    assert.equal(transfer.status.completed, 1)
    assert.equal(transfer.status.stage, 'stowed')
  } finally { site.dispose(); release() }
})
