import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Matrix4, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { lumaAssetFiles } from "@merocosm/worlds/shared/luma-assets"
import { makeNurseryRillSnap, planNurseryRills, rillLiftSeconds, rillSluice, rillSluiceClip } from "@merocosm/worlds/shared/luma-nursery-rill"
import { stampSitePreset } from "@merocosm/worlds/shared/luma-site-presets"
import type { SiteProp } from '../src/shared/society.js'
import { isNurseryWater } from "@merocosm/worlds/ui/luma-environment-finishes"
import { makeSiteInstances, retainPlaceLibrary, templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"
import type { PlaceLibrary } from "@merocosm/worlds/ui/organization-place-models"

const cistern = 'luma/nursery-rill-cistern', straight = 'luma/nursery-rill-straight', reeds = 'luma/nursery-rill-reed-bed'
const prop = (asset: SiteProp['asset'], x: number, z: number, rotation = 0, id: string = asset): SiteProp => ({ asset, x, z, rotation, id })

test('Both nursery layouts route flow at all four rotations and never across floors', () => {
  for (const preset of ['nursery-rill-fork', 'nursery-rill-terrace'] as const) {
    for (const rotation of [0, 1, 2, 3] as const) {
      const items = stampSitePreset(preset, rotation, 73.2, -31.7, 'nursery', 10)!
      const supplied = planNurseryRills([{ floor: 0, items }])
      assert.equal(supplied.sources, 1)
      assert.equal(supplied.connected, items.length)
      assert.equal(supplied.dry, 0)
      const broken = planNurseryRills([{ floor: 0, items: items.slice(1) }, { floor: 1, items: items.slice(0, 1) }])
      assert.equal(broken.connected, 1)
      assert.equal(broken.dry, items.length - 1)
    }
  }
})

test('Nearby parts snap by flow direction and leave occupied joints alone', () => {
  const tank = prop(cistern, 0, 0, 1)
  const snap = makeNurseryRillSnap([tank])
  const next = snap(straight, 2.62, .16)
  assert.equal(next.rotation, 1)
  assert.ok(Math.abs(next.x - 2.8) < 1e-9 && Math.abs(next.z) < 1e-9)
  assert.equal(next.join?.x, 1.4)
  assert.equal(snap(straight, 2.62, .16, 3).join, undefined)
  const fitted = prop(straight, 2.8, 0, 1)
  assert.equal(makeNurseryRillSnap([tank, fitted])(straight, 2.62, .16, 1).join, undefined)
  assert.ok(makeNurseryRillSnap([tank, fitted], fitted.id)(straight, 2.62, .16, 1).join)
  const overflow = makeNurseryRillSnap([prop(cistern, 9998.9, 0, 1)])(straight, 9999.3, 0, 1)
  assert.equal(overflow.join, undefined)
  const duplicate = planNurseryRills([{ floor: 0, items: [tank, fitted, prop(straight, 2.81, 0, 1, 'overlap')] }])
  assert.equal(duplicate.connected, 1)
  const reversed = planNurseryRills([{ floor: 0, items: [tank, prop(straight, 2.8, 0, 3)] }])
  assert.equal(reversed.connected, 1)
})

test('A long irrigation run does not recurse down the site or allocate per connection', () => {
  const items = [prop(cistern, 0, 0), ...Array.from({ length: 1600 }, (_, i) => prop(straight, 0, (i + 1) * 2.8, 0, 'length-' + i))]
  const network = planNurseryRills([{ floor: 0, items }])
  assert.equal(network.connected, items.length)
  assert.equal(network.slots.size, 2)
})

test('Published meshes share the waterline and only connected sluice instances lift', async () => {
  const layout = stampSitePreset('nursery-rill-fork', 0, 0, 0, 'wet', 20)!
  const gate = layout.find(item => item.asset === rillSluice)!
  const dry = { ...gate, id: 'isolated', z: gate.z + 10 }
  const library: PlaceLibrary = new Map()
  const waterline = .354
  const loader = new GLTFLoader()
  for (const asset of new Set(layout.map(item => item.asset))) {
    const bytes = await readFile('public/luma-assets/' + lumaAssetFiles[asset])
    const { scene, animations } = await loader.parseAsync(Uint8Array.from(bytes).buffer, '')
    const templates = templatesForPlace(scene, animations, { rigClip: rillSluiceClip, preciseBounds: true })
    const water = templates.filter(part => [part.material].flat().some(material => isNurseryWater(material.name)))
    assert.ok(water.length, asset)
    for (const part of water) {
      assert.ok(part.geometry.hasAttribute('uv'), asset)
      part.geometry.computeBoundingBox()
      const size = part.geometry.boundingBox!
      const placement = lumaAssetFiles[asset]
      assert.ok(size.max.y > 0, placement)
    }
    library.set(asset, templates)
  }

  const release = retainPlaceLibrary(library)
  const site = makeSiteInstances([{ floor: 0, items: [...layout, dry, prop(reeds, 0, -15)] }], library)
  try {
    const rills = site.nurseryRills!
    assert.equal(rills.status.connected, 7)
    assert.equal(rills.status.dry, 2)
    assert.equal(rills.status.suppliedGates, 1)
    const gateSolids = site.objects.filter(mesh => mesh.userData.assetId === rillSluice && ![mesh.material].flat().some(mat => isNurseryWater(mat.name)))
    const gateWater = site.objects.find(mesh => mesh.userData.assetId === rillSluice && [mesh.material].flat().some(mat => isNurseryWater(mat.name)))!
    function matrixAt(mesh: typeof gateWater, slot: number) {
      const matrix = new Matrix4()
      mesh.getMatrixAt(slot, matrix)
      return matrix
    }
    assert.equal(matrixAt(gateWater, 1).determinant(), 0)
    assert.ok(matrixAt(gateWater, 0).determinant() > 0)
    gateWater.geometry.computeBoundingBox()
    const worldWater = gateWater.geometry.boundingBox!.clone().applyMatrix4(matrixAt(gateWater, 0))
    assert.ok(Math.abs(worldWater.max.y - (waterline + .03)) < .002)
    const rest = gateSolids.map(mesh => matrixAt(mesh, 0))
    const dryRest = gateSolids.map(mesh => matrixAt(mesh, 1))
    assert.equal(rills.update(rillLiftSeconds), true)
    assert.equal(rills.update(.1), false)
    assert.deepEqual(gateSolids.map(mesh => matrixAt(mesh, 1)), dryRest)
    assert.ok(gateSolids.some((mesh, index) => {
      const change = new Vector3().setFromMatrixPosition(matrixAt(mesh, 0)).y -
        new Vector3().setFromMatrixPosition(rest[index]).y
      return Math.abs(change - .251) < .003
    }))
  } finally { site.dispose(); release() }
})
