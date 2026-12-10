import assert from 'node:assert/strict'
import test from 'node:test'
import { applySocietyOperations, initialSociety, roomFurnishings, societyNode, societyOperation } from '../src/shared/society.js'
import { roomLayoutForPlace } from "@merocosm/worlds/ui/luma-room-layout"
import { organizationSceneKey } from "@merocosm/worlds/ui/organization-scene-key"

const optics = { id: 'scope', asset: 'luma/optics-station', x: 1.2, z: -1.5, rotation: 1, scale: 1.25 } as const

test('Furnishing one floor preserves other floors, the room preset and the facade', () => {
  const world = initialSociety('Furnishing test')
  const office = societyNode.parse({ id: 'office', parentId: world.nodes[0].id, name: 'Optics lab', kind: 'office',
    purpose: 'Inspect calibration lenses', appearance: { asset: 'luma/observatory', roomStyle: 'habitat-optics', rotation: 3 } })
  world.nodes.push(office)
  function furnish(floor: number, includePreset: boolean, items: unknown[]) {
    return societyOperation.parse({ type: 'furnishRoom', target: 'office', room: { floor, includePreset, items } })
  }
  const updated = applySocietyOperations(world, [furnish(2, false, [optics]), furnish(0, true, [optics])])
  assert.deepEqual(updated.nodes[1].appearance?.furnishings?.map(room => room.floor), [0, 2])
  assert.deepEqual(updated.nodes[1], { ...office, appearance: { ...office.appearance, furnishings: [
    { floor: 0, includePreset: true, items: [optics] }, { floor: 2, includePreset: false, items: [optics] },
  ] } })
  const reset = applySocietyOperations(updated, [furnish(2, true, []), furnish(0, true, [])])
  assert.deepEqual(reset.nodes[1], office)
})

test('Furnishing definitions accept catalog IDs, valid transforms and unique per-floor instance IDs', () => {
  const valid = { floor: 1, items: [{ id: 'seat', asset: 'luma/task-chair', x: 0, z: 0 }] }
  assert.deepEqual(roomFurnishings.parse(valid), {
    floor: 1, includePreset: true, items: [{ ...valid.items[0], rotation: 0, scale: 1 }],
  })
  assert.equal(roomFurnishings.safeParse({ ...valid, items: [optics, optics] }).success, false)
  for (const invalid of [{ asset: 'https://example.test/external.glb' }, { x: 4.51 }, { rotation: 4 }, { scale: 0 }]) {
    assert.equal(roomFurnishings.safeParse({ ...valid, items: [{ ...optics, ...invalid }] }).success, false)
  }
})

test('Custom rooms retain structure, scale the placed asset and invalidate only the viewed interior floor', () => {
  const office = societyNode.parse({ id: 'office', name: 'Optics lab', kind: 'office', position: { x: 0, z: 0, floor: 2 },
    appearance: { roomStyle: 'habitat-review', furnishings: [{ floor: 2, includePreset: false, items: [optics] }] } })
  const parts = roomLayoutForPlace(office, 2)
  assert.ok(parts.some(part => part.asset === 'luma/floor-deck'))
  assert.ok(parts.some(part => part.asset === 'luma/panoramic-wall'))
  assert.ok(parts.every(part => part.asset !== 'luma/review-table'))
  const placed = parts.find(part => part.furnishingId === optics.id)!
  assert.equal(placed.rotation, Math.PI / 2)
  assert.equal(placed.width, 2.37 * 1.25)
  assert.deepEqual([placed.x, placed.z], [optics.x, optics.z])

  const otherFloor = { ...office, appearance: { ...office.appearance!, furnishings: [
    ...office.appearance!.furnishings!, { floor: 3, includePreset: false, items: [optics] },
  ] } }
  const key = (node: typeof office, interior: boolean) => organizationSceneKey([node], new Map(), new Map(), [], { interior, landscape: 'garden' })
  assert.equal(key(office, true), key(otherFloor, true))
  const moved = { ...office, appearance: { ...office.appearance!, furnishings: [
    { floor: 2, includePreset: false, items: [{ ...optics, x: 2.3 }] },
  ] } }
  assert.notEqual(key(office, true), key(moved, true))
  assert.equal(key(office, false), key(moved, false))
  assert.ok(roomLayoutForPlace({ ...office, position: { x: 0, z: 0, floor: 0 } }, 2).some(part => part.asset === 'luma/review-table'))
})
