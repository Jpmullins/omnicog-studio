import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { AnimationMixer, Box3, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { findGalleryAssets } from "@merocosm/worlds/shared/luma-gallery"
import { publishedAssetMotion } from "@merocosm/worlds/shared/luma-assets"
import published from "@merocosm/worlds/shared/luma-published-assets.json" with { type: 'json' }
import { roomFurnishing, siteProp } from '../src/shared/society.js'
import { templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"

test('Published room assets keep their measured scale and animate the authored carousel joint', async () => {
  for (const [id, record] of Object.entries(published.furnishings)) {
    assert.ok(roomFurnishing.safeParse({ id: 'fixture', asset: id, x: 0, z: 0 }).success)
    const [entry] = findGalleryAssets('furnishing', id)
    assert.equal(entry.id, id)
    const bytes = await readFile('public/luma-assets/' + record.file)
    const model = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
    const bounds = new Box3().setFromObject(model.scene, true)
    assert.ok(Math.abs(bounds.min.y) < 1e-4)
    assert.ok(bounds.getSize(new Vector3()).distanceTo(new Vector3(record.width, record.height, record.depth)) < 1e-4)
    const motion = publishedAssetMotion(id)!
    const templates = templatesForPlace(model.scene, model.animations, motion)
    assert.equal(templates[0].ambient?.clip.name, motion.ambientClip)
    const rig = templates[0].ambient
    if (id === 'luma/lens-carousel') {
      assert.ok(rig)
      assert.equal(rig.clip.duration, 6)
      const carrier = rig.model.getObjectByName('Lens_indexing_turntable')!
      const start = carrier.quaternion.clone()
      const mixer = new AnimationMixer(rig.model)
      mixer.clipAction(rig.clip).play()
      mixer.update(.75)
      assert.ok(carrier.quaternion.angleTo(start) > .9)
      mixer.update(5.25)
      assert.ok(carrier.quaternion.angleTo(start) < .001)
    }
  }
})

test('The field terminal is placeable outdoors with batched geometry and an embedded display texture', async () => {
  const id = 'luma/field-service-terminal'
  assert.ok(siteProp.safeParse({ id: 'terminal', asset: id, x: 0, z: 0 }).success)
  const [entry] = findGalleryAssets('prop', id)
  assert.equal(entry.id, id)
  const data = await readFile('public/luma-assets/' + published.outdoor[id].file)
  const model: {
    meshes: { primitives: unknown[] }[]
    materials: { pbrMetallicRoughness?: { baseColorTexture?: unknown }; emissiveTexture?: unknown }[]
    images: { bufferView: number; uri?: string }[]
  } = JSON.parse(data.toString('utf8', 20, 20 + data.readUInt32LE(12)))
  assert.equal(model.meshes.length, 1)
  assert.ok(model.meshes[0].primitives.length <= 12)
  assert.ok(model.materials.some(material => material.pbrMetallicRoughness?.baseColorTexture && material.emissiveTexture))
  assert.ok(model.images.every(image => image.bufferView >= 0 && image.uri === undefined))
  assert.ok((await readFile('public/' + entry.thumbnail)).toString('ascii', 8, 12) === 'WEBP')
})
