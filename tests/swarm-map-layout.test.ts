import assert from 'node:assert/strict'
import test from 'node:test'
import { Group, PerspectiveCamera, Vector3 } from 'three'
import { makeAgentCharacters } from "@merocosm/worlds/ui/agent-characters"
import { fitSwarmCamera, layoutSwarmMap, sameRosterLayout } from '../src/ui/swarm-map-layout.js'

function roster(groups: [string, number][]) {
  return groups.flatMap(([group, count]) => Array.from({ length: count }, (_, index) => ({ id: `${group}/${index}`, group })))
}

const catalog = roster([['Astronomy', 250], ['Batch review', 23], ['Botany', 250], ['Cartography', 250],
  ['Coordination', 1], ['Design', 250], ['Operators', 1], ['Release review', 1]])

function checkLayout(agents: ReturnType<typeof roster>, dense: boolean, immersive: boolean) {
  const { extent, lanes, points, dense: actualDense } = layoutSwarmMap(agents, immersive)
  assert.equal(actualDense, dense)
  assert.equal(points.size, agents.length)
  for (const [index, lane] of lanes.entries()) {
    assert.ok(lane.position.length() + lane.radius * 1.05 < extent, `${lane.name} is outside the camera bounds`)
    for (const other of lanes.slice(index + 1)) {
      assert.ok(lane.position.distanceTo(other.position) >= (lane.radius + other.radius) * 1.05 + 3.99,
        `${lane.name} and ${other.name} have insufficient space between them`)
    }
  }
  const byName = new Map(lanes.map(lane => [lane.name, lane]))
  for (const agent of agents) {
    const lane = byName.get(agent.group)!
    const point = points.get(agent.id)!
    assert.ok(Math.hypot(point.x - lane.position.x, point.z - lane.position.z) < lane.radius)
  }
}

test('The catalog recording keeps uneven lane footprints separate in both map styles', () => {
  checkLayout(catalog, false, true)
  checkLayout(catalog, false, false)
})

test('The dense layout fits 112 lanes and 10,000 agents while preserving lane and point placement across reorderings', () => {
  const lanes = (count: number, perLane: number): [string, number][] =>
    Array.from({ length: count }, (_, index) => [`Lane ${index + 1}`, perLane])
  const dense = roster([['Coordination', 1], ...lanes(112, 9)])
  const large = roster(lanes(40, 250))
  checkLayout(dense, true, true)
  checkLayout(large, true, true)
  const initial = layoutSwarmMap(dense, true)
  const reordered = layoutSwarmMap(dense.toReversed(), true)
  assert.deepEqual(reordered.lanes, initial.lanes)
  assert.deepEqual(reordered.points, initial.points)
  assert.ok(sameRosterLayout(dense, dense.map(agent => ({ ...agent, state: 'complete' }))))
  assert.ok(!sameRosterLayout(dense, dense.with(0, { ...dense[0], group: 'Review' })))
})

test('The 3D framing keeps the whole uneven roster visible in wide and narrow panes', () => {
  const { lanes, points } = layoutSwarmMap(catalog, true)
  const target = new Vector3(0, 2, 0)
  const direction = new Vector3(.88, 1.44, 1.5).normalize()
  for (const aspect of [1.7, 1.24, .65]) {
    const camera = new PerspectiveCamera(44, aspect, .1, 1600)
    const distance = fitSwarmCamera(lanes, target, direction, camera.fov * Math.PI / 180, aspect)
    camera.position.copy(target).addScaledVector(direction, distance)
    camera.lookAt(target)
    camera.updateMatrixWorld()
    for (const point of points.values()) {
      const screen = point.clone().project(camera)
      assert.ok(Math.abs(screen.x) < .93 && Math.abs(screen.y) < .93, 'An agent is outside the padded view')
    }
  }
})

test('Message endpoints follow each character’s reaching hand in world space', () => {
  const characters = makeAgentCharacters()
  try {
    const station = new Group()
    station.position.set(4, .16, -8)
    const character = characters.create('coordinator', '#b292ff')
    station.add(character.figure)
    const rest = character.figure.rotation.clone()
    const outgoing = character.handAt(-Math.PI / 2, false)
    const incoming = character.handAt(Math.PI / 2, true)
    assert.ok(outgoing.x < station.position.x - .5)
    assert.ok(incoming.x > station.position.x + .5)
    assert.ok(outgoing.y > station.position.y + 1 && incoming.y > station.position.y + 1)
    assert.ok(character.figure.rotation.equals(rest))
    station.position.z += 3
    assert.ok(outgoing.clone().add(new Vector3(0, 0, 3)).distanceTo(character.handAt(-Math.PI / 2, false)) < 1e-8)
  } finally {
    characters.dispose()
  }
})
