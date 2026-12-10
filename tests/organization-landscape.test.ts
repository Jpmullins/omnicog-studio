import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { landscapeLayout, makeLandscape } from "@merocosm/worlds/ui/organization-landscape"
import { societyNode } from '../src/shared/society.js'
import { lumaAssetFiles } from "@merocosm/worlds/shared/luma-assets"
import { makePlaceInstances, templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"
import { Box3, BoxGeometry, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, Raycaster, Vector3 } from 'three'
import { lumaGrounds } from "@merocosm/worlds/ui/luma-grounds"
import { greenbeltGround, makeGreenbelt } from "@merocosm/worlds/ui/luma-greenbelt"
import { greenbeltOverviewFiles } from "@merocosm/worlds/shared/luma-greenbelt"
import { createEstuary } from '../src/shared/survey-campus.js'
import { canalWaterCuts, siteLayoutBounds, turfSurfaceHeight } from "@merocosm/worlds/ui/luma-site-layout"
import { siteKit } from "@merocosm/worlds/shared/luma-site-kit"
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import type { GreenbeltOverviewAsset } from "@merocosm/worlds/shared/luma-greenbelt"
import type { SiteKitAsset } from "@merocosm/worlds/shared/luma-site-kit"

const building = (id: string, x: number, z: number, floor = 0) => societyNode.parse({ id, name: id, kind: 'company', position: { x, z, floor } })

test('LUMA paths follow rotated entrances and route around an occupied plot on the same floor', () => {
  const lab = societyNode.parse({ ...building('lab', 0, 0), appearance: { asset: 'luma/research-hall', rotation: 1 } })
  const studio = societyNode.parse({ ...building('studio', 24, 0), appearance: { asset: 'luma/studio-hall' } })
  const obstruction = building('services', 14, 0)
  const upstairs = societyNode.parse({ ...building('upstairs', 12, 0, 1), appearance: { asset: 'luma/commons-hall' } })
  const nodes = [lab, studio, obstruction, upstairs]
  const before = structuredClone(nodes)
  const campus = lumaGrounds(nodes)
  assert.deepEqual(nodes, before)
  assert.ok(campus.plazas.some(plaza => plaza.x === 5.5 && plaza.z === 0 && plaza.depth > plaza.width))
  assert.ok(campus.plazas.some(plaza => plaza.x === 24 && plaza.z === 5.5 && plaza.depth < plaza.width))
  assert.deepEqual(campus.routes.map(({ from, to }) => [from, to]), [['lab', 'studio']])
  for (const segment of campus.routes[0].segments) {
    assert.equal(segment.floor, 0)
    assert.ok(Math.abs(segment.x - 14) >= (segment.width + 10.92) / 2 ||
      Math.abs(segment.z) >= (segment.depth + 10.92) / 2)
  }
  assert.ok(campus.garden.some(part => part.asset === 'luma/meadow-strip'))
  const bare = makeLandscape(nodes, 'bare')
  try { assert.equal(bare.campus, undefined) } finally { bare.dispose() }
  const rendered = makeLandscape(nodes, 'garden')
  try { assert.equal(rendered.campus?.routes.length, 1) } finally { rendered.dispose() }
})

test('Outdoor streets stay outside every saved building footprint, including freely moved and elevated places', () => {
  const nodes = [building('a', 0, 0), building('b', 22, 0), building('c', 1, 25), building('d', 18, 24), building('upstairs', 13, 11, 2)]
  const before = structuredClone(nodes); const plan = landscapeLayout(nodes, 'city'); assert.ok(plan.roads.length)
  for (const road of plan.roads) for (const node of nodes) if (node.position!.floor === road.floor) {
    assert.ok(Math.abs(road.x - node.position!.x) >= road.width / 2 + 5.5 || Math.abs(road.z - node.position!.z) >= road.depth / 2 + 5.5, 'A street intersects ' + node.id)
  }
  assert.deepEqual(nodes, before); assert.equal(plan.grounds.length, 2); assert.equal(plan.pads.length, nodes.length)
  assert.deepEqual(landscapeLayout(nodes, 'bare'), { grounds: [], pads: [], roads: [] })
  assert.deepEqual(landscapeLayout([], 'city'), { grounds: [], pads: [], roads: [] })
})
test('Large landscapes use three instanced surface batches and bounded corridors', () => {
  const nodes = Array.from({ length: 10000 }, (_, i) => building('company-' + i, i % 100 * 22, Math.floor(i / 100) * 22))
  const plan = landscapeLayout(nodes, 'city'); assert.ok(plan.roads.length <= 128); assert.equal(plan.pads.length, 10000)
  const landscape = makeLandscape(nodes, 'city'); assert.equal(landscape.group.children.length, 3)
  let released = 0; const mesh = landscape.group.children[0] as import('three').InstancedMesh
  mesh.geometry.addEventListener('dispose', () => released++); (mesh.material as MeshStandardMaterial).addEventListener('dispose', () => released++)
  landscape.dispose(); assert.equal(released, 2)
})
test('Landscaping remains decoration owned by real places and obeys detail and scene settings', () => {
  const geometry = new BoxGeometry(), material = new MeshStandardMaterial(); const library = new Map(Object.keys(lumaAssetFiles).map(id => [id as keyof typeof lumaAssetFiles, [{ geometry, material, width: 1, height: 1, depth: 1 }]]))
  const nodes = [building('headquarters', 0, 0)]; const model = (style: 'city' | 'garden' | 'bare', far = false, inside = false) => makePlaceInstances(nodes, new Map(), new Map(), library, far, inside, style)
  const city = model('city'), garden = model('garden'), bare = model('bare'), far = model('garden', true), inside = model('garden', false, true)
  assert.equal(city.instances, 3); assert.equal(garden.instances, 3); assert.equal(bare.instances, 1); assert.equal(far.instances, 1)
  assert.ok(inside.objects.some(mesh => mesh.userData.assetId === 'luma/panoramic-wall'))
  for (const mesh of garden.objects) assert.ok(mesh.userData.placeOwners.every((id: string) => id === nodes[0].id))
  for (const model of [city, garden, bare, far, inside]) model.dispose(); geometry.dispose(); material.dispose()
  assert.equal(societyNode.parse({ ...nodes[0], appearance: { landscape: 'garden' } }).appearance!.landscape, 'garden')
  assert.throws(() => societyNode.parse({ ...nodes[0], appearance: { landscape: 'remote-url' } }))
})

test('A neighborhood restyle preserves every non-appearance field and unrelated explicit choices', async () => {
  const { initialSociety, societyOperation, applySocietyOperations, prepareSocietyOperations } = await import('../src/shared/society.js')
  const city = initialSociety('City'); const company = societyNode.parse({ ...building('company', 0, 0), parentId: 'community', appearance: { asset: 'commercial/building-a', rotation: 2, roomStyle: 'office' }, policy: { rounds: 3 } })
  const team = societyNode.parse({ id: 'team', name: 'Team', kind: 'team', parentId: company.id, appearance: { asset: 'suburban/building-type-a', rotation: 1 } })
  const other = societyNode.parse({ ...building('other', 22, 0), parentId: 'community', appearance: { asset: 'commercial/building-c' } })
  const original = applySocietyOperations(city, [company, team, other].map(node => ({ type: 'putNode' as const, node })))
  const op = societyOperation.parse({ type: 'stylePlaces', target: 'community', scope: 'subtree', kinds: ['company'], appearance: { landscape: 'garden' }, automaticAsset: true })
  const result = prepareSocietyOperations(original, [op]); assert.equal(result.nodeIds.length, 2)
  for (const node of result.society.nodes) {
    const before = original.nodes.find(n => n.id === node.id)!
    if (node.kind !== 'company') assert.deepEqual(node, before)
    else { const { appearance, ...definition } = node; const { appearance: old, ...prior } = before; assert.deepEqual(definition, prior); assert.equal(appearance!.asset, undefined); assert.equal(appearance!.landscape, 'garden'); assert.equal(appearance!.rotation, old!.rotation); assert.equal(appearance!.roomStyle, old!.roomStyle) }
  }
  assert.equal(prepareSocietyOperations(result.society, [op]).operations.length, 0)
  const local = applySocietyOperations(original, [societyOperation.parse({ type: 'stylePlaces', target: 'company', appearance: { landscape: 'garden' } })])
  assert.deepEqual(local.nodes.find(n => n.id === 'other'), other); assert.equal(local.nodes.find(n => n.id === 'company')!.appearance!.asset, company.appearance!.asset)
  assert.throws(() => applySocietyOperations(original, [societyOperation.parse({ type: 'stylePlaces', target: 'absent', appearance: {} })]), /existing place/)
})

test('Garden settings inherit through the real hierarchy and agent-only scopes retain ground', async () => {
  const { initialSociety, applySocietyOperations, effectiveLandscape } = await import('../src/shared/society.js')
  let society = initialSociety('City'); const root = society.nodes[0]
  const company = societyNode.parse({ ...building('company', 0, 0), parentId: root.id })
  society = applySocietyOperations(society, [{ type: 'putNode', node: { ...root, appearance: { landscape: 'garden', rotation: 0 } } }, { type: 'putNode', node: company }])
  assert.equal(effectiveLandscape(society, company.id), 'garden')
  society = applySocietyOperations(society, [{ type: 'putNode', node: { ...company, appearance: { landscape: 'bare', rotation: 0 } } }])
  assert.equal(effectiveLandscape(society, company.id), 'bare'); assert.equal(effectiveLandscape(society, root.id), 'garden')
  const agent = societyNode.parse({ id: 'ada', name: 'Ada', kind: 'agent', agent: { role: 'author', providerId: 'local', family: 'research', instruction: 'Research' } })
  const layout = landscapeLayout([agent], 'garden'); assert.equal(layout.grounds.length, 1); assert.equal(layout.pads.length, 0)
})

test('The greenbelt shares the playable turf edge and stays beyond the Estuary flight aprons and canal', async () => {
  const graph = createEstuary('Estuary', 'greenbelt-test')
  const sites = graph.nodes[0].appearance!.sites!
  const nodes = graph.nodes.slice(1), bounds = siteLayoutBounds(sites), water = canalWaterCuts(sites)
  const campus = lumaGrounds(nodes, water)
  const dry = landscapeLayout(nodes, 'garden', bounds).grounds[0]
  const core = greenbeltGround(dry, campus.aprons)!
  for (const apron of campus.aprons) {
    assert.ok(Math.abs(core.x - apron.x) + apron.width / 2 + 4.9 <= core.width / 2)
    assert.ok(Math.abs(core.z - apron.z) + apron.depth / 2 + 4.9 <= core.depth / 2)
  }
  assert.equal(greenbeltGround({ ...core, floor: 1 }), undefined)
  assert.equal(greenbeltGround({ ...core, width: 1800 }), undefined)
  const { geometry, trees } = makeGreenbelt(core)
  const positions = geometry.attributes.position
  const normals = geometry.attributes.normal
  const firstRing = Math.round(positions.count / 17)
  for (let i = 0; i < firstRing; i++) {
    const edge = Math.max(Math.abs(positions.getX(i) - core.x) / (core.width / 2), Math.abs(positions.getZ(i) - core.z) / (core.depth / 2))
    assert.ok(Math.abs(1 - edge) < 1e-5)
    assert.ok(Math.abs(positions.getY(i) - turfSurfaceHeight) < 1e-5)
    assert.ok(normals.getY(i) > .99)
  }
  assert.ok(new Set(trees.map(tree => tree.asset)).size === 3)
  assert.ok(trees.length > 36 && trees.length < 115)
  assert.ok(trees.every(({position}) => Math.abs(position.x - core.x) >= core.width / 2 || Math.abs(position.z - core.z) >= core.depth / 2))
  const library = new Map(await Promise.all(Object.entries(greenbeltOverviewFiles).map(async ([asset, file]) => {
    const full = asset.replace(/-overview$/, '') as SiteKitAsset
    async function model(file: string) {
      const data = await readFile('public/luma-assets/' + file)
      return (await new GLTFLoader().parseAsync(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), '')).scene
    }
    const [primary, distant] = await Promise.all([model(siteKit[full].file), model(file)])
    function triangles(group: typeof primary) {
      let count = 0
      group.traverse(object => { if (object instanceof Mesh) count += (object.geometry.index?.count ?? object.geometry.attributes.position.count) / 3 })
      return count
    }
    assert.ok(triangles(distant) < triangles(primary) * .48)
    const size = (scene: typeof primary) => new Box3().setFromObject(scene,true).getSize(new Vector3())
    const nearSize = size(primary), farSize = size(distant)
    assert.ok(Math.abs(farSize.y - nearSize.y) < .5)
    assert.ok(Math.abs(farSize.x / nearSize.x - 1) < .28 && Math.abs(farSize.z / nearSize.z - 1) < .28)
    return [asset as GreenbeltOverviewAsset, templatesForPlace(distant)] as const
  })))
  const landscape = makeLandscape(nodes, 'garden', campus, bounds, water, { greenbelt: true, library })
  try {
    const terrain = landscape.group.children.find(child => child instanceof Mesh && child.geometry.attributes.color && child.geometry.attributes.position.count === positions.count)!
    assert.ok(terrain instanceof Mesh)
    landscape.group.updateMatrixWorld()
    const ray = new Raycaster(new Vector3(water[0].x, 30, water[0].z), new Vector3(0,-1,0))
    assert.equal(ray.intersectObject(landscape.group, true).length, 0, 'The extended land leaves the canal open')
    ray.set(new Vector3(core.x, 40, core.z + core.depth / 2 + 18), new Vector3(0,-1,0))
    assert.ok(ray.intersectObject(terrain).length > 0)
    assert.ok(landscape.greenbeltInstances > 36)
    const pine = landscape.group.children.flatMap(group => group.children).find(node => node.userData.assetId === 'luma/wind-pine-copse-overview')
    assert.ok(pine instanceof InstancedMesh)
    const placement = makeGreenbelt(greenbeltGround(dry, [...campus.aprons, ...campus.weatherStations, ...campus.walks, ...campus.plazas])!)
    try {
      const tree = placement.trees.find(part => part.asset === 'luma/wind-pine-copse-overview')!
      const matrix = new Matrix4()
      pine.getMatrixAt(0, matrix)
      const scale = new Vector3().setFromMatrixScale(matrix)
      const template = library.get(tree.asset)![0]
      assert.ok(Math.abs(scale.x * template.width - tree.width) < 1e-5)
      assert.ok(Math.abs(scale.z * template.depth - tree.depth) < 1e-5)
    } finally { placement.geometry.dispose() }
    assert.ok(landscape.greenbeltTriangles < 6000)
  } finally { geometry.dispose(); landscape.dispose() }
})
