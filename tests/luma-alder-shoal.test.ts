import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { AnimationMixer, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, Texture, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import creek from "@merocosm/worlds/shared/luma-alder-run.json" with { type: 'json' }
import { lumaAssetFiles } from "@merocosm/worlds/shared/luma-assets"
import { stampSitePreset } from "@merocosm/worlds/shared/luma-site-presets"
import { alderHeron, heronClip } from "@merocosm/worlds/ui/luma-alder-herons"
import { alderMinnow, alderShoalPool, alderShoalPreview, fishPerShoal, minnowClip, shoalPosition } from "@merocosm/worlds/ui/luma-alder-shoal"
import { isShoalWater } from "@merocosm/worlds/ui/luma-environment-finishes"
import { makeSiteInstances, retainPlaceLibrary, templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"
import type { PlaceLibrary } from "@merocosm/worlds/ui/organization-place-models"
import { alderWaterCuts } from "@merocosm/worlds/ui/luma-site-layout"

async function load(asset: typeof alderMinnow | typeof alderShoalPool | typeof alderHeron) {
  const bytes = await readFile('public/luma-assets/' + lumaAssetFiles[asset])
  const loader = new GLTFLoader().register(() => ({ name: 'Test texture bindings', loadTexture: async () => new Texture() }))
  return loader.parseAsync(Uint8Array.from(bytes).buffer, '')
}

test('The authored minnow has a shared two-second body and fin stroke with a packed scale texture', async () => {
  const { scene, animations: [clip] } = await load(alderMinnow)
  assert.equal(clip.name, minnowClip)
  assert.equal(clip.duration, 2)
  const body: Mesh[] = []
  scene.traverse(node => {
    if (node instanceof Mesh && node.morphTargetDictionary?.TailLeft !== undefined) body.push(node)
  })
  assert.equal(body.length, 4)
  assert.ok(body.some(mesh => mesh.material instanceof MeshStandardMaterial && mesh.material.map))
  const mixer = new AnimationMixer(scene)
  mixer.clipAction(clip).play()
  mixer.setTime(10 / 24)
  assert.ok(body.every(mesh => mesh.morphTargetInfluences![mesh.morphTargetDictionary!.TailLeft] > .99))
  mixer.setTime(22 / 24)
  assert.ok(body.every(mesh => mesh.morphTargetInfluences![mesh.morphTargetDictionary!.TailRight] > .99))
  mixer.setTime(2)
  assert.ok(body.every(mesh => mesh.morphTargetInfluences!.every(weight => weight < .001)))
})

test('The rotated, elevated shoal stays underwater, reacts to its heron, and batches shared geometry', async () => {
  const library: PlaceLibrary = new Map(await Promise.all(([alderHeron, alderMinnow, alderShoalPool] as const).map(async (asset) => {
    const { scene, animations } = await load(asset)
    const rigClip = asset === alderMinnow ? minnowClip : asset === alderHeron ? heronClip : undefined
    return [asset, templatesForPlace(scene, animations, { rigClip, preciseBounds: true })] as const
  })))
  const items = stampSitePreset(alderShoalPreview, 1, 9, 12, 'shoal', 7)!
  const layouts = [{ floor: 2, items }]
  assert.deepEqual(alderWaterCuts(layouts), [{ floor: 2, x: 9, z: 12, width: 5, depth: 3.72 }])
  const release = retainPlaceLibrary(library)
  const site = makeSiteInstances(layouts, library)
  try {
    const camera = new Vector3(9, 16, 13)
    const shoal = site.shoals!
    const herons = site.herons!
    herons.tick(5.28, camera)
    assert.equal(herons.activeStrikes.length, 1)
    shoal.tick(5.28, camera, herons.activeStrikes)
    assert.equal(shoal.status.fish, fishPerShoal)
    assert.equal(shoal.status.alarmed, fishPerShoal)
    assert.ok(shoal.status.draws <= 9)
    const lead = new Vector3(...shoal.status.lead!)
    assert.ok(lead.y > 14 + creek.bed && lead.y < 14 + creek.waterLevel)
    assert.ok(lead.z < 12 && Math.abs(lead.x - 9) < 1.8)
    const body = shoal.group.children.find(mesh => mesh instanceof InstancedMesh && mesh.morphTexture) as InstancedMesh
    const transforms = new Matrix4()
    body.getMatrixAt(0, transforms)
    const water = site.objects.find(mesh => [mesh.material].flat().some(material => isShoalWater(material.name)))!
    assert.equal(water.renderOrder, 1)
    assert.ok([water.material].flat().every(material => material.transparent && !material.depthWrite))
    const rest = new Vector3()
    const startled = new Vector3()
    const scatter = Array.from({ length: fishPerShoal }, (_, index) =>
      shoalPosition(index, 5.28, -1, rest).distanceTo(shoalPosition(index, 5.28, .36, startled)))
    assert.ok(Math.min(...scatter) > .05 && Math.max(...scatter) > .30)
    herons.tick(6.38, camera)
    shoal.tick(6.38, camera, herons.activeStrikes)
    assert.equal(shoal.status.alarmed, 0)
    body.getMatrixAt(1, transforms)
    const held = transforms.clone()
    shoal.tick(6.38, camera, herons.activeStrikes)
    body.getMatrixAt(1, transforms)
    assert.deepEqual(transforms.elements, held.elements)
    shoal.tick(6.4, new Vector3(95, 16, 15))
    assert.equal(shoal.status.fish, 0)
    assert.equal(body.count, 0)
  } finally { site.dispose(); release() }
})
