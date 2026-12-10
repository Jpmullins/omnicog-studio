import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Euler, Matrix4, Vector3 } from 'three'
import type { InstancedMesh } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { lumaAssetFiles } from "@merocosm/worlds/shared/luma-assets"
import { stampSitePreset } from "@merocosm/worlds/shared/luma-site-presets"
import { makeSiteInstances, templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"
import { meadowButterfly, meadowCapacity, meadowRoutes, sampleMeadowFlight } from "@merocosm/worlds/ui/luma-meadow"
import type { PlaceLibrary } from "@merocosm/worlds/ui/organization-place-models"

test('The meadow uses authored flower positions and one shared batch per butterfly primitive', async () => {
  const items = stampSitePreset('pollinator-garden', 1, 0, 0, 'meadow', 20)!
  const library: PlaceLibrary = new Map(await Promise.all([...new Set([meadowButterfly, ...items.map(item => item.asset)] as const)].map(async id => {
    const bytes = await readFile('public/luma-assets/' + lumaAssetFiles[id])
    const { scene, animations } = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '')
    if (id === meadowButterfly) {
      assert.equal(animations.length, 1)
      assert.deepEqual(animations[0].tracks.map(track => track.name).sort(), ['ButterflyLeftWing.quaternion', 'ButterflyRightWing.quaternion'])
    }
    return [id, templatesForPlace(scene)] as const
  })))
  const plant = (asset: typeof items[number]['asset']) => library.get(asset)?.[0]
  const routes = meadowRoutes([{ floor: 0, items }], plant)
  assert.equal(routes.length, 6)
  assert.ok(routes.every(route => route.stops.length === 3 && new Set(route.stops.map(stop => stop.toArray().join(','))).size === 3))
  const largeGarden = Array.from({ length: 6 }, (_, floor) => ({ floor, items }))
  const many = meadowRoutes(largeGarden, plant)
  assert.equal(many.length, meadowCapacity)
  for (const [index, route] of many.entries()) {
    const min = index < 6 ? 0 : 7
    assert.ok(route.stops.every(stop => stop.y > min && stop.y < min + 2), 'butterflies stay with flowers on their own floor')
  }

  const route = routes[0]
  const hovering = new Vector3(), resting = new Vector3(), rotation = new Euler()
  const legStart = (3 - route.offset) * route.seconds
  sampleMeadowFlight(route, legStart + .38 * route.seconds, hovering, rotation)
  sampleMeadowFlight(route, legStart + .90 * route.seconds, resting, rotation)
  assert.ok(hovering.distanceTo(resting) > .3)
  assert.ok(resting.distanceTo(route.stops[1]) < .0001, 'the flight arrives at the authored perch before pausing')

  const view = makeSiteInstances([{ floor: 0, items }], library)
  try {
    const insects = view.pollinators!
    assert.equal(insects.count, 6)
    assert.equal(insects.group.children.length, library.get(meadowButterfly)?.length)
    const batches = insects.group.children as InstancedMesh[]
    const matrices = batches.map(mesh => mesh.instanceMatrix.array.slice())
    insects.tick(0)
    for (const [i, mesh] of batches.entries()) assert.deepEqual(mesh.instanceMatrix.array, matrices[i])
    insects.tick(.46)
    const moved = new Matrix4()
    batches[0].getMatrixAt(0, moved)
    assert.ok(!moved.equals(new Matrix4().fromArray(matrices[0])))
    for (const side of [-1, 1]) assert.ok(library.get(meadowButterfly)?.some(piece => piece.wing?.side === side))
  } finally { view.dispose() }
})
