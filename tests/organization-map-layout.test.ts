import assert from 'node:assert/strict'
import test from 'node:test'
import { PerspectiveCamera, Vector3 } from 'three'
import { fitOrganizationCamera, nodePosition } from "@merocosm/worlds/ui/organization-map-layout"
import type { SocietyNode } from '../src/shared/society.js'

test('Spatial edits work on a copy rather than mutating the authoritative organization snapshot', () => {
  const node: SocietyNode = { id: 'office', name: 'Office', kind: 'office', purpose: '', position: { x: 4.5, z: -8, floor: 2 } }
  const point = nodePosition(node, 0, 1); point.x = 500
  assert.equal(node.position!.x, 4.5)
})

test('Spatial camera fits sparse, dense, elevated and far-offset organizations in wide and narrow panes', () => {
  for (const count of [1, 24, 10000]) for (const aspect of [.4, 1, 2.8]) for (const offset of [0, 8000]) {
    const nodes: SocietyNode[] = Array.from({ length: count }, (_, index) => ({ id: 'member-' + index, name: 'Member', kind: index % 3 ? 'agent' : 'company', purpose: '',
      position: { x: offset + index % 100 * 6, z: offset + Math.floor(index / 100) * 6, floor: index % 4 } }))
    const view = fitOrganizationCamera(nodes, new Map([['member-0', 707]]), aspect)
    const camera = new PerspectiveCamera(45, aspect, .1, 2000000)
    camera.position.fromArray(view.position); camera.lookAt(new Vector3(...view.target)); camera.updateMatrixWorld(); camera.updateProjectionMatrix()
    const bounds = view.bounds
    for (const x of [bounds.minX, bounds.maxX]) for (const y of [bounds.minY, bounds.maxY]) for (const z of [bounds.minZ, bounds.maxZ]) {
      const projected = new Vector3(x, y, z).project(camera)
      assert.ok(Math.abs(projected.x) <= 1 && Math.abs(projected.y) <= 1 && projected.z > -1 && projected.z < 1, `A bound was clipped for ${count} nodes at aspect ${aspect}`)
    }
    if (count === 1 && offset) assert.ok(view.target[0] > offset - 1, 'an off-origin institution should not be framed around empty origin space')
  }
})


test('Allowed opposite-edge placements remain framed without clipping the far plane', () => {
  const nodes: SocietyNode[] = [-10000, 10000].map((value, i) => ({ id: 'edge-' + i, kind: 'company', name: 'Edge', purpose: '', position: { x: value, z: value, floor: i * 100 } }))
  for (const aspect of [.1, .4, 2.8]) {
    const view = fitOrganizationCamera(nodes, new Map([['edge-1', 707]]), aspect)
    const camera = new PerspectiveCamera(45, aspect, .1, 2000000); camera.position.fromArray(view.position); camera.lookAt(new Vector3(...view.target)); camera.updateMatrixWorld()
    for (const node of nodes) { const p = node.position!; const point = new Vector3(p.x, p.floor * 7, p.z).project(camera); assert.ok(Math.abs(point.x) < 1 && Math.abs(point.y) < 1 && point.z < 1) }
  }
})

test('Zoom detail is bounded, view-dependent and prioritizes a selected agent beyond the first records', async () => {
  const { organizationDetailSelection } = await import("@merocosm/worlds/ui/organization-map-layout")
  const points = Array.from({ length: 10000 }, (_, index) => ({ id: 'agent-' + index, agent: true, visible: true, heightPixels: 2, centerDistance: index / 10000 }))
  let result = organizationDetailSelection(points, 'agent-9999')
  assert.deepEqual(result.agents, ['agent-9999']); assert.deepEqual(result.labels, ['agent-9999'])
  for (const point of points) point.heightPixels = 40
  result = organizationDetailSelection(points, 'agent-9999')
  assert.equal(result.agents.length, 12); assert.equal(result.labels.length, 64); assert.equal(result.agents[0], 'agent-9999')
  points[0].heightPixels = 22
  assert.ok(!organizationDetailSelection(points).agents.includes('agent-0'))
  assert.ok(organizationDetailSelection(points, undefined, new Set(['agent-0'])).agents.includes('agent-0'), 'existing detail remains above its lower hysteresis threshold')
  points[0].visible = false
  assert.ok(!organizationDetailSelection(points, undefined, new Set(['agent-0'])).agents.includes('agent-0'))
})

test('Overlapping place labels move into bounded callout lanes while staying inside the viewport', async () => {
  const { placeOrganizationLabel } = await import("@merocosm/worlds/ui/organization-map-layout")
  const anchor = { x: 10, y: 100, w: 160, h: 40 }; const occupied: { x: number; y: number; w: number; h: number }[] = []
  for (let index = 0; index < 5; index++) {
    const next = placeOrganizationLabel(anchor, occupied, 400, 400); assert.ok(next)
    assert.ok(next.x - next.w / 2 >= 6 && next.x + next.w / 2 <= 394)
    assert.ok(next.y - next.h / 2 >= 6 && next.y + next.h / 2 <= 394)
    assert.ok(occupied.every(other => Math.abs(other.y - next.y) >= (other.h + next.h) / 2 + 4)); occupied.push(next)
  }
  assert.equal(placeOrganizationLabel(anchor, [], 100, 400), undefined)
})
