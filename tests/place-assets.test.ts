import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import test from 'node:test'
import { defaultPlaceAsset, placeAssetIds, resolvePlaceAsset } from "@merocosm/worlds/shared/place-assets"
import { isModularFacade } from "@merocosm/worlds/shared/luma-architecture-kit"
import { lumaAssetFiles } from "@merocosm/worlds/shared/luma-assets"
import { societyNode } from '../src/shared/society.js'

test('Saved facade aliases resolve to bundled LUMA scenes without shipping the old catalog', async () => {
  await assert.rejects(stat(resolve('public/city-assets')), { code: 'ENOENT' })
  for (const asset of ['commercial/building-c', 'commercial/building-skyscraper-e', 'suburban/building-type-u']) {
    const saved = societyNode.parse({ id: 'office', name: 'Office', kind: 'office', appearance: { asset } })
    const resolved = resolvePlaceAsset(saved.appearance!.asset, saved.id, saved.kind)
    assert.ok(placeAssetIds.includes(resolved))
    assert.ok(!isModularFacade(resolved), 'existing aliases retain their original model family')
    assert.ok((await stat(resolve('public/luma-assets', lumaAssetFiles[resolved]))).isFile())
    assert.equal(saved.appearance?.asset, asset, 'a read preserves the saved snapshot')
  }
})

test('Place appearances admit only bundled models and keep stable choices across renaming', () => {
  const original = { id: 'lab', name: 'Lab', kind: 'company', purpose: '' }
  assert.equal(defaultPlaceAsset(original.id, original.kind), defaultPlaceAsset({ ...original, name: 'Renamed' }.id, original.kind))
  assert.ok(placeAssetIds.includes(defaultPlaceAsset('headquarters', 'company', 49)))
  assert.match(defaultPlaceAsset('headquarters', 'company', 49), /^luma\//)
  assert.throws(() => societyNode.parse({ ...original, appearance: { asset: 'https://untrusted.example/model.glb' } }))
  assert.throws(() => societyNode.parse({ ...original, appearance: { asset: '../outside', rotation: 4 } }))
  assert.equal(societyNode.parse({ ...original, appearance: { layout: 'district' } }).appearance?.layout, 'district')
  assert.equal(societyNode.parse({ ...original, appearance: { asset: placeAssetIds[0] } }).appearance?.rotation, 0)
})

test('Outposts and tram stations retain their model in the full map and district overviews', async () => {
  const { requiredPlaceAssets } = await import("@merocosm/worlds/ui/organization-place-models")
  const district = societyNode.parse({ kind: 'community', id: 'district', name: 'District' })
  const places = (['luma/field-outpost', 'luma/tram-station'] as const).map((asset, index) => {
    const node = societyNode.parse({ kind: 'team', id: 'place-' + index, parentId: district.id, name: asset, appearance: { asset } })
    assert.equal(resolvePlaceAsset(node.appearance?.asset, node.id, node.kind), asset)
    return node
  })
  assert.deepEqual(requiredPlaceAssets(places, new Map(), new Map(), true), new Set(['luma/field-outpost', 'luma/tram-station']))
  assert.deepEqual(requiredPlaceAssets([district], new Map(), new Map([[district.id, places]])),
    new Set(['luma/floor-deck', 'luma/field-outpost', 'luma/tram-station']))
})

test('The LUMA habitat uses bundled models and instanced furnishings at room scale', async () => {
  const { BoxGeometry, MeshStandardMaterial, Matrix4 } = await import('three')
  const { makePlaceInstances } = await import("@merocosm/worlds/ui/organization-place-models")
  const geometry = new BoxGeometry()
  const material = new MeshStandardMaterial()
  const library = new Map()
  for (const [id, filename] of Object.entries(lumaAssetFiles)) {
    const data = await readFile(resolve('public/luma-assets', filename))
    assert.equal(data.toString('ascii', 0, 4), 'glTF', id)
    assert.equal(data.readUInt32LE(8), data.length, id)
    const gltf = JSON.parse(data.toString('utf8', 20, 20 + data.readUInt32LE(12)))
    assert.ok(gltf.meshes.length > 0, id)
    assert.ok([...(gltf.buffers ?? []), ...(gltf.images ?? [])].every(item => !item.uri), id)
    assert.ok(!gltf.extensionsUsed?.includes('EXT_mesh_gpu_instancing'), id + ' lets the map own instancing')
    for (const mesh of gltf.meshes) for (const primitive of mesh.primitives) {
      assert.equal(gltf.accessors[primitive.attributes.POSITION].componentType, 5126, id + ' uses float positions')
      assert.equal(gltf.accessors[primitive.attributes.NORMAL].componentType, 5126, id + ' uses float normals')
    }
    library.set(id, [{ geometry, material, width: 1, height: 1, depth: 1 }])
  }
  const studio = societyNode.parse({ id: 'studio', name: 'Game studio', kind: 'team', appearance: { roomStyle: 'habitat', rotation: 1 } })
  const room = makePlaceInstances([studio], new Map(), new Map(), library, false, true)
  try {
    room.transform(studio.id, { x: 5, z: 6, floor: 2 })
    assert.equal(room.instances, 11)
    assert.deepEqual(new Set(room.objects.map(mesh => mesh.userData.assetId)), new Set([
      'luma/floor-deck', 'luma/panoramic-wall', 'luma/workstation', 'luma/task-chair', 'luma/service-cart', 'luma/planter',
      'luma/standing-console', 'luma/service-cabinet',
    ]))
    const desks = room.objects.find(mesh => mesh.userData.assetId === 'luma/workstation')!
    assert.equal(desks.count, 2)
    const matrix = new Matrix4()
    desks.getMatrixAt(0, matrix)
    assert.ok(Math.abs(matrix.elements[12]! - 3.85) < .00001)
    assert.ok(Math.abs(matrix.elements[13]! - 14.22) < .00001)
    assert.ok(Math.abs(matrix.elements[14]! - 8) < .00001)

    const research = societyNode.parse({ id: 'research', name: 'Research hall', kind: 'team',
      appearance: { asset: 'luma/research-hall', roomStyle: 'habitat-lab' } })
    const council = societyNode.parse({ id: 'review', name: 'Review commons', kind: 'council',
      appearance: { asset: 'luma/commons-hall', roomStyle: 'habitat-review' } })
    const detailed = makePlaceInstances([research, council], new Map(), new Map(), library, false, false, 'garden')
    const overview = makePlaceInstances([research, council], new Map(), new Map(), library, true, false, 'garden')
    const interiors = makePlaceInstances([research, council], new Map(), new Map(), library, false, true)
    try {
      assert.ok(detailed.objects.some(mesh => mesh.userData.assetId === 'luma/campus-waypoint' && mesh.count === 2))
      assert.deepEqual(overview.objects.map(mesh => mesh.userData.assetId), ['luma/research-hall-overview', 'luma/commons-hall-overview'])
      assert.deepEqual(interiors.objects.find(mesh => mesh.userData.assetId === 'luma/instrument-bench')?.userData.placeOwners, [research.id])
      assert.deepEqual(interiors.objects.find(mesh => mesh.userData.assetId === 'luma/review-table')?.userData.placeOwners, [council.id])
    } finally {
      detailed.dispose()
      overview.dispose()
      interiors.dispose()
    }
  } finally {
    room.dispose()
    geometry.dispose()
    material.dispose()
  }
})

test('Shared architecture templates release GPU resources only after the last map leaves', async () => {
  const { BoxGeometry, MeshStandardMaterial, Texture } = await import('three')
  const { retainPlaceLibrary } = await import("@merocosm/worlds/ui/organization-place-models")
  const geometry = new BoxGeometry(); const texture = new Texture(); const material = new MeshStandardMaterial({ map: texture }); let released = 0
  geometry.addEventListener('dispose', () => released++); material.addEventListener('dispose', () => released++); texture.addEventListener('dispose', () => released++)
  const library = new Map([['luma/studio-hall' as const, [{ geometry, material, width: 1, height: 1, depth: 1 }]]])
  const first = retainPlaceLibrary(library); const second = retainPlaceLibrary(library); first(); first(); assert.equal(released, 0); second(); assert.equal(released, 3)
  const next = retainPlaceLibrary(library)
  const overlapping = retainPlaceLibrary(new Map(library))
  next(); assert.equal(released, 3)
  overlapping(); assert.equal(released, 6)
})

test('An expanded campus only requests models used in the current view', async () => {
  const { requiredPlaceAssets } = await import("@merocosm/worlds/ui/organization-place-models")
  const greenhouse = societyNode.parse({ id: 'growing-house', name: 'Growing house', kind: 'team', appearance: { asset: 'luma/greenhouse', roomStyle: 'habitat-lab' } })
  const depot = societyNode.parse({ id: 'supply', name: 'Depot', kind: 'team', appearance: { asset: 'luma/supply-depot' } })
  const heights = new Map(), contents = new Map()
  assert.deepEqual(requiredPlaceAssets([greenhouse, depot], heights, contents, true), new Set(['luma/greenhouse-overview', 'luma/supply-depot-overview']))
  assert.deepEqual(requiredPlaceAssets([depot], heights, contents), new Set(['luma/supply-depot', 'luma/campus-waypoint']))
  const greenhouseRoom = requiredPlaceAssets([greenhouse], heights, contents, false, true)
  assert.ok(greenhouseRoom.has('luma/spectral-console'))
  assert.ok(![...greenhouseRoom].some(id => /greenhouse|observatory|supply-depot/.test(id)))
})

test('Room rotation moves its actual furnishings together and districts summarize only existing places', async () => {
  const { BoxGeometry, MeshStandardMaterial, Matrix4, Vector3 } = await import('three')
  const { makePlaceInstances } = await import("@merocosm/worlds/ui/organization-place-models")
  const geometry = new BoxGeometry(); const material = new MeshStandardMaterial(); const library = new Map(Object.keys(lumaAssetFiles).map(id => [id as keyof typeof lumaAssetFiles, [{ geometry, material, width: 1, height: 1, depth: 1 }]]))
  const office = societyNode.parse({ id: 'office', name: 'Office', kind: 'office', appearance: { rotation: 1, roomStyle: 'office' } })
  const room = makePlaceInstances([office], new Map(), new Map(), library, false, true); room.transform(office.id, { x: 5, z: 6, floor: 2 })
  const desk = room.objects.find(mesh => mesh.userData.assetId === 'luma/workstation')!; const matrix = new Matrix4(); desk.getMatrixAt(0, matrix); const point = new Vector3().setFromMatrixPosition(matrix)
  assert.ok(Math.abs(point.x - 3.85) < .00001 && Math.abs(point.z - 8) < .00001); assert.ok(Math.abs(point.y - 14.22) < .00001)
  const district = societyNode.parse({ id: 'district', name: 'District', kind: 'community' }); const child = societyNode.parse({ id: 'actual-place', name: 'Actual company', kind: 'company', parentId: district.id })
  const empty = makePlaceInstances([district], new Map(), new Map(), library); assert.equal(empty.instances, 1, 'an empty district has a path, no invented buildings')
  const occupied = makePlaceInstances([district], new Map(), new Map([[district.id, [child]]]), library); assert.equal(occupied.instances, 2)
  assert.ok(occupied.objects.every(mesh => mesh.userData.placeOwners.every((id: string) => id === district.id)))
  const campus = societyNode.parse({ id: 'campus', name: 'Campus', kind: 'company', appearance: { layout: 'district', asset: 'commercial/building-c', rotation: 1 } })
  const facade = makePlaceInstances([campus], new Map(), new Map([[campus.id, [child]]]), library, false, false, 'bare')
  assert.equal(facade.instances, 1); assert.equal(facade.objects[0].userData.assetId, resolvePlaceAsset(campus.appearance?.asset, campus.id, campus.kind), 'saved facade alias overrides the automatic district preview')
  facade.transform(campus.id, { x: 0, z: 0, floor: 0 }); facade.objects[0].getMatrixAt(0, matrix); assert.ok(Math.abs(matrix.elements[2] + 9) < .00001, 'the facade rotates once, not twice')
  facade.dispose();
  room.dispose(); empty.dispose(); occupied.dispose(); geometry.dispose(); material.dispose()
})
