import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import test from 'node:test'
import { AnimationMixer, Box3, Matrix4, Mesh, MeshStandardMaterial, PerspectiveCamera, Texture, Vector3 } from 'three'
import type { Material, WebGLRenderer } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { siteKit, siteKitIds } from "@merocosm/worlds/shared/luma-site-kit"
import { lumaAssetFiles } from "@merocosm/worlds/shared/luma-assets"
import { sitePresetIds, stampSitePreset } from "@merocosm/worlds/shared/luma-site-presets"
import { siteLayout as parseSiteLayout } from '../src/shared/society.js'
import type { SiteLayout } from '../src/shared/society.js'
import { makeSiteInstances, templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"
import { landscapeLayout } from "@merocosm/worlds/ui/organization-landscape"
import { siteLayoutBounds, sitePropBounds, turfSurfaceHeight } from "@merocosm/worlds/ui/luma-site-layout"
import { plantLandscape, plantMeadow } from "@merocosm/worlds/ui/luma-meadow-planting"
import { vegetationOverview } from "@merocosm/worlds/shared/luma-woodland"
import { woodlandDetailLimit } from "@merocosm/worlds/ui/luma-woodland-instances"
import surfaceCatalog from "@merocosm/worlds/shared/luma-surface-materials.json" with { type: 'json' }

async function siteModel(file: string) {
  const bytes = await readFile('public/luma-assets/' + file)
  // Geometry tests run without a browser image decoder. The packaged check uses the actual texture.
  const loader = new GLTFLoader().register(() => ({ name: 'HeadlessTexture', loadTexture: async () => new Texture() }))
  return (await loader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '')).scene
}

test('A meadow brush produces editable placements and preserves the clear zones on its own floor', () => {
  const origin = { x: 12, z: -7, floor: 2 }
  const occupied = [
    { ...origin, width: 12, depth: 8 },
    { x: 18, z: -17, floor: 2, width: 28, depth: 2 },
    { ...origin, floor: 1, width: 45, depth: 45 },
  ]
  const already = [{ id: 'original-path', asset: 'luma/walkway-canopy' as const, x: 8, z: 4, rotation: 0 }]
  const placed = plantMeadow(origin, 40, 'ground', 10_000, occupied, already)!
  assert.ok(placed.length > 70)
  assert.deepEqual(placed, plantMeadow(origin, 40, 'ground', 10_000, occupied, already))
  assert.equal(new Set(placed.map(item => item.asset)).size, 6)
  assert.equal(plantMeadow(origin, 40, 'smaller', 3, occupied, already)?.length, 3)
  assert.equal(plantMeadow({ ...origin, x: 9999 }, 40, 'edge', 10_000, [], []), undefined)
  assert.equal(plantMeadow(origin, 12, 'covered', 10_000, [{ ...origin, width: 18, depth: 18 }], [])?.length, 0)
  const protectedBoxes = [...occupied.filter(box => box.floor === origin.floor), sitePropBounds(already[0], origin.floor)]
  for (const { x, z, width, depth } of placed.map(item => sitePropBounds(item, origin.floor))) {
    assert.ok(Math.abs(x - origin.x) + width / 2 <= 20)
    assert.ok(Math.abs(z - origin.z) + depth / 2 <= 20)
    assert.ok(protectedBoxes.every(box => Math.abs(x - box.x) >= (width + box.width) / 2 ||
      Math.abs(z - box.z) >= (depth + box.depth) / 2))
  }
  assert.ok(parseSiteLayout.safeParse({ floor: origin.floor, items: [...already, ...placed] }).success)
})

test('Woodland painting creates reproducible independent plants around trails and preserves existing foliage', () => {
  const origin = { x: 4, z: -7, floor: 2 }
  const brush = { kind: 'woodland', width: 64 } as const
  const blocked = [
    { x: -5, z: -10, floor: 2, width: 12, depth: 7 },
    { x: 10, z: -6, floor: 2, width: 2, depth: 32 },
    { x: 7, z: -7, floor: 2, width: 20, depth: 10 },
    { ...origin, floor: 1, width: 78, depth: 78 },
  ]
  const old = [{ asset: 'luma/woodland-lupine' as const, id: 'planted', rotation: 0, x: 9, z: -20 }]
  const planted = plantLandscape(origin, brush, 'woodland', 300, blocked, old)!
  assert.deepEqual(planted, plantLandscape(origin, brush, 'woodland', 300, blocked, old))
  assert.ok(planted.length > 85)
  for (const asset of ['luma/silver-alder', 'luma/alder-coppice', 'luma/woodland-lady-fern']) {
    assert.ok(planted.some(item => item.asset === asset))
  }
  assert.deepEqual([...new Set(planted.map(item => item.id))].length, planted.length)
  assert.equal(plantLandscape(origin, brush, 'limited', 7, blocked, old)?.length, 7)
  assert.equal(plantLandscape({ ...origin, z: 9986 }, brush, 'edge', 30, blocked, old), undefined)
  assert.deepEqual(plantLandscape(origin, brush, 'cap', 0, blocked, old), [])
  const seen = [...blocked.filter(item => item.floor === 2), sitePropBounds(old[0], 2)]
  for (const placed of planted) {
    const box = sitePropBounds(placed, 2)
    assert.ok(Math.abs(box.x - origin.x) + box.width / 2 <= brush.width / 2)
    assert.ok(Math.abs(box.z - origin.z) + box.depth / 2 <= brush.width / 2)
    assert.ok(seen.every(other => Math.abs(other.x - box.x) >= (other.width + box.width) / 2 ||
      Math.abs(other.z - box.z) >= (other.depth + box.depth) / 2))
    seen.push(box)
  }
})

test('Twelve hundred painted woodland props reuse distance batches while visible and selected plants regain detail', async () => {
  const brush = { kind: 'woodland', width: 64 } as const
  const items = Array.from({ length: 15 }, (_, index) => plantLandscape(
    { x: index % 5 * 76, z: Math.floor(index / 5) * 76, floor: 0 }, brush, 'wood-' + index, 200, [], [])!).flat().slice(0, 1200)
  assert.equal(items.length, 1200)
  const sizes = new Map<string, number>()
  const assets = [...new Set(items.map(item => item.asset))]
  const entries = await Promise.all(assets.flatMap(asset => {
    const overview = vegetationOverview(asset)!
    return [[asset, siteKit[asset].file], [overview, lumaAssetFiles[overview]]] as const
  }).map(async ([key, path]) => {
    const model = await siteModel(path)
    let triangles = 0
    model.traverse(object => {
      if (object instanceof Mesh) triangles += (object.geometry.index?.count ?? object.geometry.attributes.position.count) / 3
    })
    sizes.set(key, triangles)
    return [key, templatesForPlace(model)] as const
  }))
  const library = new Map(entries)
  assert.equal(library.get('luma/woodland-lupine')?.[0].forage?.length, 3)
  for (const asset of assets) assert.ok(sizes.get(vegetationOverview(asset)!)! < sizes.get(asset)! * .75, asset)
  const meadow = makeSiteInstances([{ floor: 0, items }], library, 0)
  const camera = new PerspectiveCamera(45, 1.4, .1, 2000)
  try {
    assert.equal(meadow.instances, 1200)
    const woods = meadow.woodland!
    camera.position.set(146, 375, 240)
    camera.lookAt(146, 0, 78)
    woods.update(camera, 820)
    assert.equal(woods.overview, 1200)
    assert.equal(woods.detailed, 0)
    const expectedFull = items.reduce((sum, item) => sum + sizes.get(item.asset)!, 0)
    const drawn = meadow.objects.reduce((sum, mesh) => sum + mesh.count * (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3, 0)
    assert.ok(drawn < expectedFull * .39, `Distance submits ${drawn} of ${expectedFull} triangles`)
    assert.ok(meadow.objects.filter(mesh => mesh.count > 0).length < 65)

    const chosen = items[0]
    const overview = meadow.objects.find(mesh => mesh.userData.assetId === vegetationOverview(chosen.asset))!
    const before = new Matrix4(), after = new Matrix4()
    overview.getMatrixAt(overview.userData.editableIds.indexOf(chosen.id), before)
    meadow.highlightPart(chosen.id)
    assert.ok(woods.update(camera, 820))
    assert.equal(woods.detailed, 1)
    const detailed = meadow.objects.find(mesh => mesh.userData.assetId === chosen.asset && mesh.count > 0)!
    const slot = detailed.userData.editableIds.indexOf(chosen.id)
    assert.equal(slot, 0)
    assert.ok(!overview.userData.editableIds.slice(0, overview.count).includes(chosen.id))
    detailed.getMatrixAt(slot, after)
    const position = new Vector3().setFromMatrixPosition(after)
    assert.ok(position.distanceTo(new Vector3().setFromMatrixPosition(before)) < 1e-5)
    assert.ok(position.distanceTo(new Vector3(chosen.x, turfSurfaceHeight, chosen.z)) < 1e-5)
    assert.ok(!woods.update(camera, 820), 'The same camera and selection do not repack instances')
    meadow.highlightPart(undefined)
    camera.position.set(chosen.x + 5, 9, chosen.z + 17)
    camera.lookAt(chosen.x, 0, chosen.z)
    woods.update(camera, 820)
    assert.ok(woods.detailed > 1 && woods.detailed <= woodlandDetailLimit)
    assert.equal(woods.detailed + woods.overview, 1200)
  } finally { meadow.dispose() }
})

test('Published riparian plants preserve detail framing in their aerial geometry', async () => {
  for (const id of ['luma/silver-alder', 'luma/alder-coppice', 'luma/woodland-lady-fern'] as const) {
    const overview = vegetationOverview(id)!
    const [detailed, distant] = await Promise.all([siteModel(lumaAssetFiles[id]), siteModel(lumaAssetFiles[overview])])
    const { width, height, depth } = siteKit[id]
    assert.deepEqual(distant.userData.lumaPlacementSize, [width, height, depth])
    const close = templatesForPlace(detailed, [], { preciseBounds: true })[0]
    const far = templatesForPlace(distant, [], { preciseBounds: true })[0]
    for (const key of ['width', 'height', 'depth'] as const) {
      assert.ok(Math.abs(close[key] - far[key]) < 1e-6, `${id} preserves ${key}`)
    }
    function triangles(model: typeof detailed) {
      let count = 0
      model.traverse(object => {
        if (object instanceof Mesh) count += (object.geometry.index?.count ?? object.geometry.attributes.position.count) / 3
      })
      return count
    }
    assert.ok(triangles(distant) < triangles(detailed) * .4, `${id} has an authored low-detail canopy`)
  }
})

test('A thousand planted pieces still share the six authored meadow models', async () => {
  const items = Array.from({ length: 12 }, (_, index) => plantMeadow({ x: index * 45, z: 0, floor: 0 }, 40, 'meadow-' + index,
    10_000, [], [])!).flat().slice(0, 1000)
  assert.equal(items.length, 1000)
  const assets = [...new Set(items.map(part => part.asset))]
  assert.equal(assets.length, 6)
  const library = new Map(await Promise.all(assets.map(async asset => [asset, templatesForPlace(await siteModel(siteKit[asset].file))] as const)))
  const meadow = makeSiteInstances([{ floor: 0, items }], library)
  try {
    assert.equal(meadow.instances, 1000)
    assert.equal(meadow.objects.length, [...library.values()].reduce((count, templates) => count + templates.length, 0))
    assert.ok(meadow.objects.length < 50)
    assert.ok(meadow.windFinishes > 10)
    const bank = library.get('luma/meadow-bank')!
    assert.ok(bank.some(template => template.geometry.hasAttribute('color')))
    assert.equal(library.get('luma/meadow-daisies')?.[0].forage?.length, 3)
    const heap = meadow.objects.find(mesh => mesh.userData.assetId === 'luma/meadow-bank')!
    const transform = new Matrix4()
    heap.getMatrixAt(0, transform)
    assert.ok(Math.abs(new Vector3().setFromMatrixPosition(transform).y - turfSurfaceHeight) < .00001)
  } finally { meadow.dispose() }
})

test('Blender renewable joints animate independently and stay seated through world motion', async () => {
  const models = await Promise.all(['wind-rotor', 'solar-canopy'].map(async file => {
    const bytes = await readFile('public/luma-assets/' + file + '.glb')
    return new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '')
  }))
  const wind = 'luma/wind-rotor', solar = 'luma/solar-canopy'
  assert.deepEqual(models.map(model => model.animations[0]?.name), ['Wind rotation', 'Solar tracking'])
  for (const [index, model] of models.entries()) {
    const joint = model.scene.getObjectByName(index === 0 ? 'WindRotor' : 'SolarHinge')!
    const resting = joint.quaternion.clone()
    const mixer = new AnimationMixer(model.scene)
    mixer.clipAction(model.animations[0]).play()
    mixer.update(1.5)
    assert.ok(joint.quaternion.angleTo(resting) > .2)
    mixer.stopAllAction()
  }
  const scene = makeSiteInstances([{ floor: 1, items: [
    { id: 'wind-a', asset: wind, x: -4, z: 1, rotation: 0 }, { id: 'wind-b', asset: wind, x: 4, z: 1, rotation: 1 },
    { id: 'solar-a', asset: solar, x: -4, z: -4, rotation: 0 }, { id: 'solar-b', asset: solar, x: 4, z: -4, rotation: 2 },
  ] }], new Map([[wind, templatesForPlace(models[0].scene)], [solar, templatesForPlace(models[1].scene)]]))
  try {
    const live = scene.renewables!
    const tracked = scene.objects.find(mesh => mesh.userData.renewableJoint?.axis === 'solar')!
    const rotor = scene.objects.find(mesh => mesh.userData.renewableJoint?.axis === 'wind')!
    const foundation = scene.objects.find(mesh => mesh.userData.assetId === solar && !mesh.userData.renewableJoint)!
    const transform = (mesh: typeof tracked, slot: number) => {
      const value = new Matrix4()
      mesh.getMatrixAt(slot, value)
      return value
    }
    const fixed = transform(foundation, 0)
    const ready = [tracked, rotor].map(mesh => [0, 1].map(slot => transform(mesh, slot)))
    assert.equal(live.update(.1, 3.2, { x: 0, y: 1, z: 1 }, true), true)
    assert.equal(live.status.solarTilt, .63)
    assert.equal(live.status.windCount, 2)
    assert.equal(live.status.solarCount, 2)
    for (const [index, mesh] of [tracked, rotor].entries()) {
      for (const slot of [0, 1]) {
        const pivot = mesh.userData.renewableJoint.pivot
        const pose = transform(mesh, slot)
        assert.ok(!ready[index][slot].equals(pose))
        assert.ok(pivot.clone().applyMatrix4(ready[index][slot]).distanceTo(pivot.clone().applyMatrix4(pose)) < .00001)
      }
    }
    assert.ok(transform(foundation, 0).equals(fixed))
    const stopped = transform(rotor, 0)
    assert.equal(live.update(.1, 0, { x: 0, y: 1, z: 1 }, true), false)
    assert.ok(transform(rotor, 0).equals(stopped))
    assert.equal(live.update(.1, 3.2, { x: 0, y: 1, z: -1 }, false), false)
    assert.equal(live.status.solarTilt, .63)
    assert.equal(live.update(.1, 3.2, { x: 0, y: 1, z: -1 }, true), true)
    assert.equal(live.status.solarTilt, -.63)
  } finally { scene.dispose() }
})

test('Each outdoor asset matches the shared Blender catalog and has a bundled preview', async () => {
  assert.equal(new Set(Object.values(siteKit).map(item => item.file)).size, siteKitIds.length)
  await Promise.all(siteKitIds.map(async id => {
    const entry = siteKit[id]
    const bounds = new Box3().setFromObject(await siteModel(entry.file), true)
    assert.ok(Math.abs(bounds.min.y) < .002, id + ' sits on its base')
    assert.ok(bounds.getSize(new Vector3()).distanceTo(new Vector3(entry.width, entry.height, entry.depth)) < .005, id + ' matches its recorded size')
    const image = await stat('public/luma-thumbnails/' + entry.file.replace(/\.glb$/, '.webp'))
    assert.ok(image.size > 300, id + ' has a local thumbnail')
  }))
})

test('The outdoor kit and survey hub share color, normal and roughness maps through exported UVs', async () => {
  const materialNames = Object.values(surfaceCatalog).flatMap(surface => surface.materials)
  const seen = new Set<string>()
  const models = [...siteKitIds.map(id => siteKit[id].file), 'survey-hub.glb', 'survey-hub-overview.glb', 'survey-hub-apron.glb']
  await Promise.all(models.map(async file => {
    const model = await siteModel(file)
    model.traverse(object => {
      if (!(object instanceof Mesh)) return
      for (const material of [object.material].flat()) {
        if (!materialNames.includes(material.name)) continue
        assert.ok(material instanceof MeshStandardMaterial)
        const uv = object.geometry.getAttribute('uv')
        assert.ok(uv && uv.count === object.geometry.getAttribute('position').count)
        assert.ok(uv.array.every(Number.isFinite))
        assert.equal(material.map, null)
        assert.equal(material.normalMap, null)
        seen.add(material.name)
      }
    })
  }))
  assert.deepEqual([...seen].sort(), [...materialNames].sort())
  for (const id of Object.keys(surfaceCatalog)) {
    for (const kind of ['color', 'normal', 'roughness']) {
      const png = await readFile(`public/luma-materials/${id}-${kind}.png`)
      assert.equal(png.subarray(12, 16).toString(), 'IHDR')
      assert.equal(png.readUInt32BE(16), 512)
      assert.equal(png.readUInt32BE(20), 512)
      assert.equal(png[25], 2)
    }
  }
})

test('Every outdoor layout expands into independently editable scenery with a shared catalog render', async () => {
  for (const preset of sitePresetIds) {
    const items = stampSitePreset(preset, 0, 0, 0, 'first', 200)
    assert.ok(items && items.length > 1, preset + ' has multiple catalog props')
    assert.ok(parseSiteLayout.safeParse({ floor: 0, items }).success)
    const image = await stat('public/luma-thumbnails/layout-' + preset + '.webp')
    assert.ok(image.size > 300, preset + ' has a bundled layout render')
    const next = stampSitePreset(preset, 1, 23, -8, 'next', items.length)
    assert.deepEqual(next, items.map(item => ({
      ...item, x: 23 + item.z, z: -8 - item.x, rotation: (item.rotation + 1) % 4, id: item.id.replace('first', 'next'),
    })))
    assert.ok(parseSiteLayout.safeParse({ floor: 0, items: [...items, ...next!] }).success)
    assert.equal(stampSitePreset(preset, 0, 0, 0, 'edge', items.length - 1), undefined)
  }
  assert.equal(stampSitePreset('field-service-court', 0, 9995, 0, 'boundary', 8), undefined)
  assert.ok(stampSitePreset('field-service-court', 1, 9995, 0, 'turn-fits', 8))
  assert.equal(stampSitePreset('field-service-court', 1, NaN, 0, 'invalid-point', 8), undefined)
})

test('Many copies share Blender mesh batches and retain independent coordinates and orientation', async () => {
  const asset = 'luma/field-power-bank'
  const templates = templatesForPlace(await siteModel(siteKit[asset].file))
  const layout: SiteLayout = { floor: 2, items: Array.from({ length: 1200 }, (_, slot) => ({ id: 'unit-' + slot,
    asset, x: 50 + slot % 100 * 4, z: -30 + Math.floor(slot/100) * 2, rotation: slot % 4 })) }
  const spatial = siteLayoutBounds([layout])
  const ground = landscapeLayout([], 'garden', spatial)
  assert.equal(ground.grounds.length, 1)
  assert.equal(ground.grounds[0].floor, 2)
  assert.ok(ground.grounds[0].width > spatial[0].width)
  assert.deepEqual(ground.pads, [])
  const scenery = makeSiteInstances([layout], new Map([[asset, templates]]), 2)
  try {
    assert.equal(scenery.instances, 1200)
    assert.equal(scenery.objects.length, templates.length)
    assert.ok(scenery.objects.length < 20)
    const mesh = scenery.objects[0], transform = new Matrix4()
    mesh.getMatrixAt(1, transform)
    assert.ok(new Vector3().setFromMatrixPosition(transform).distanceTo(new Vector3(54, 14.03, -30)) < .002)
    assert.ok(Math.abs(transform.elements[0]) < .002 && transform.elements[2] < 0)
    assert.equal(mesh.userData.editableIds[1], 'unit-1')
    scenery.highlightPart('unit-1')
    assert.ok(mesh.instanceColor)
  } finally { scenery.dispose() }
})

test('Two rainwater gardens share one flowing water batch and animate their planted banks', async () => {
  const first = stampSitePreset('rainwater-garden', 0, 0, 0, 'garden-a', 24)!
  const next = stampSitePreset('rainwater-garden', 1, 18, 14, 'garden-b', 24)!
  const assets = [...new Set(first.map(item => item.asset))]
  const library = new Map(await Promise.all(assets.map(async id =>
    [id, templatesForPlace(await siteModel(siteKit[id].file))] as const)))
  const motion = { value: 0 }
  const scene = makeSiteInstances([{ floor: 2, items: [...first, ...next] }], library, 2, motion)
  const bridge = first.find(item => item.asset === 'luma/garden-footbridge')
  let released = false
  try {
    assert.equal(scene.instances, 16)
    assert.equal(scene.waterFinishes, 1)
    assert.equal(scene.windFinishes, 2)
    const water = scene.objects.find(mesh => (mesh.material as Material).name === 'LUMA flowing water')!
    const waterMaterial = water.material as Material
    assert.equal(water.count, 2)
    assert.equal(waterMaterial.customProgramCacheKey(), 'luma-rill-flow')
    assert.deepEqual(water.userData.editableIds, ['garden-a-1', 'garden-b-1'])
    assert.ok(bridge && scene.objects.some(mesh => mesh.userData.editableIds.includes(bridge.id)))
    const shader = { uniforms: {} as Record<string, { value: number }>, vertexShader: '#include <begin_vertex>', fragmentShader: '#include <color_fragment>' }
    waterMaterial.onBeforeCompile(shader as Parameters<Material['onBeforeCompile']>[0], {} as WebGLRenderer)
    assert.match(shader.vertexShader, /transformed.y/)
    assert.match(shader.fragmentShader, /diffuseColor.rgb = mix/)
    motion.value = 1.3
    assert.equal(shader.uniforms.lumaFlow.value, 1.3)
    waterMaterial.addEventListener('dispose', () => { released = true })
  } finally { scene.dispose() }
  assert.ok(released)
})
