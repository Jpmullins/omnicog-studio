import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Box3, Mesh, Texture, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { lumaAssetFiles } from "@merocosm/worlds/shared/luma-assets"
import form from "@merocosm/worlds/shared/luma-alder-cableway.json" with { type: 'json' }
import { createAlderCanopy } from '../src/shared/survey-campus.js'
import { makeSiteInstances, templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"
import { alderCabin, alderCableway, boardingClip, cableGuideAt, cablewayOrigin, cablewaySeconds, sampleCableway } from "@merocosm/worlds/ui/luma-alder-cableway"

async function loadAsset(asset: typeof alderCabin | typeof alderCableway) {
  const bytes = await readFile('public/luma-assets/' + lumaAssetFiles[asset])
  const loader = new GLTFLoader().register(() => ({ name: 'Test texture bindings', loadTexture: async () => new Texture() }))
  const model = await loader.parseAsync(Uint8Array.from(bytes).buffer, '')
  const json = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)))
  model.scene.updateMatrixWorld(true)
  return { ...model, json }
}

test('The cable guide follows the exported twin ropes and the cabin keeps translucent windows and a level boarding floor', async () => {
  const station = await loadAsset(alderCableway)
  const origin = station.scene.getObjectByName(cablewayOrigin)!.getWorldPosition(new Vector3())
  const hardware: Vector3[] = []
  station.scene.traverse(mesh => {
    if (!(mesh instanceof Mesh) || Array.isArray(mesh.material) || !mesh.material.name.startsWith('Machined champagne-bronze cable hardware')) return
    const points = mesh.geometry.getAttribute('position')
    for (let index = 0; index < points.count; index++) {
      hardware.push(new Vector3().fromBufferAttribute(points, index).applyMatrix4(mesh.matrixWorld).sub(origin))
    }
  })
  for (const lane of form.lanes) for (const offset of [-.189, .189]) {
    for (const fraction of [.146, .312, .558, .722, .868]) {
      const guide = cableGuideAt(lane + offset, fraction, new Vector3())
      const squared = Math.min(...hardware.map(vertex => vertex.distanceToSquared(guide)))
      assert.ok(squared < .065 ** 2, 'Each moving guide follows its modeled rope through the sagging section')
    }
  }
  const cabin = await loadAsset(alderCabin)
  assert.equal(cabin.animations[0].name, boardingClip)
  assert.equal(cabin.animations[0].duration, form.boardingSeconds)
  assert.ok(cabin.json.materials.some((material: { name: string; alphaMode?: string }) =>
    material.name.startsWith('Pale smoked aquamarine panorama glazing') && material.alphaMode === 'BLEND'))
  const suspension = cabin.scene.getObjectByName('CableCabinSuspension')!.getWorldPosition(new Vector3())
  const floor = new Box3()
  cabin.scene.traverse(mesh => {
    if (mesh instanceof Mesh && !Array.isArray(mesh.material) && mesh.material.name.startsWith('Textured low slip natural rubber')) {
      floor.expandByObject(mesh, true)
    }
  })
  assert.ok(Math.abs(suspension.y - floor.max.y - (form.hangerHeight - form.cabinFloor)) < .003)
  const cabinWidth = new Box3().setFromObject(cabin.scene, true).getSize(new Vector3()).x
  assert.ok(cabinWidth + .16 < form.lanes[1] - form.lanes[0], 'The cars can pass with their doors shut')
})

test('The placed cableway moves both cabins in opposite lanes, opens at the stations, and pauses cleanly', async () => {
  const { scene: infrastructure } = await loadAsset(alderCableway)
  const { scene: cabin, animations } = await loadAsset(alderCabin)
  const layout = createAlderCanopy('Alder', 'test-cableway').nodes[0].appearance!.sites!
  const assets = new Map([
    [alderCableway, templatesForPlace(infrastructure, [], { preciseBounds: true })],
    [alderCabin, templatesForPlace(cabin, animations, { rigClip: boardingClip, preciseBounds: true })],
  ] as const)
  const scenery = makeSiteInstances(layout, assets)
  const cableways = scenery.cableways!
  const camera = new Vector3(15, 3.5, 0)
  const [station] = cableways.group.children
  const [near, far] = station.children
  const door = near.getObjectByName('CabinDoorEastFront')!
  const vehicleAnchor = near.getObjectByName('CableCabinSuspension')!
  try {
    cableways.tick(0, camera)
    assert.equal(cableways.status.lines, 1)
    assert.equal(cableways.status.cabins, 2)
    const origin = station.getWorldPosition(new Vector3())
    assert.ok(Math.abs(origin.y - .03) < .001 && origin.x > 17 && origin.x < 18)
    const closed = door.position.clone()
    const lower = near.getWorldPosition(new Vector3())
    const upper = far.getWorldPosition(new Vector3())
    assert.ok(upper.x - lower.x > 14.7 && upper.y - lower.y > 2.3)
    cableways.tick(1.6, camera)
    assert.ok(closed.distanceTo(door.position) > .35)
    assert.ok(near.getWorldPosition(new Vector3()).distanceTo(lower) < .001)
    cableways.tick(form.boardingSeconds + form.travelSeconds / 2, camera)
    assert.ok(closed.distanceTo(door.position) < .001)
    assert.ok(Math.abs(near.getWorldPosition(new Vector3()).x - far.getWorldPosition(new Vector3()).x) < .001)
    assert.ok(vehicleAnchor.getWorldPosition(new Vector3()).distanceTo(near.getWorldPosition(new Vector3())) < .001)
    const passed = cableways.status
    cableways.tick(passed.seconds, camera)
    assert.deepEqual(cableways.status, passed)
    cableways.tick(cablewaySeconds / 2, camera)
    assert.ok(Math.abs(near.getWorldPosition(new Vector3()).x - upper.x) < .001)
    cableways.tick(cablewaySeconds, camera)
    assert.ok(near.getWorldPosition(new Vector3()).distanceTo(lower) < .001)
    cableways.tick(cablewaySeconds, new Vector3(49, 63, 63))
    assert.equal(cableways.status.cabins, 2, 'The cabins remain animated at the fitted overview distance')
    assert.deepEqual(sampleCableway(0), sampleCableway(cablewaySeconds))
  } finally {
    scenery.dispose()
  }
})
