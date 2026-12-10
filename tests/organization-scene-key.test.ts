import assert from 'node:assert/strict'
import test from 'node:test'
import { organizationSceneKey } from "@merocosm/worlds/ui/organization-scene-key"
import { societyNode } from '../src/shared/society.js'
import type { SocietyNode } from '../src/shared/society.js'
const options = { scopeId: 'world:room', interior: true, landscape: 'city' }
const person = () => societyNode.parse({ id: 'ada', parentId: 'room', name: 'Ada', kind: 'agent', agent: { role: 'author', providerId: 'local', family: 'research', instruction: 'Inspect the pinned evidence.' } })
const room = () => societyNode.parse({ id: 'room', parentId: 'company', name: 'Room', kind: 'team' })
const key = (nodes: SocietyNode[]) => organizationSceneKey(nodes, new Map(), new Map(), [], options)

test('Institutional edits and equivalent position serialization keep a retained scene', () => {
  const before = person(), after = structuredClone(before)
  after.agent = { ...after.agent!, providerId: 'different', family: 'different', instruction: 'Use a revised method.', maxInputTokens: 48000, maxOutputTokens: 777, inputMicrosPerMillion: 100, outputMicrosPerMillion: 200 }
  after.policy = { decision: 'unanimity' };after.budget = { inputTokens: 1000, outputTokens: 1000, inferenceCalls: 8, toolCalls: 2, costMicros: 0 }
  assert.equal(key([before]), key([after]))
  after.position = { x: 0, z: 0, floor: 0 }
  assert.equal(key([before]), key([after]), 'a saved position equal to the automatic grid position is visually identical')
  assert.equal(before.agent!.providerId, 'local')
})

test('Names, roles, positions, characters, floors, order and genuine relationships update the scene', () => {
  const before = person()
  for (const patch of [
    { name: 'Renamed' }, { position: { x: 3, z: 4, floor: 1 } },
    { agent: { ...before.agent!, role: 'reviewer' as const } },
    { appearance: { character: 'lab-c' as const, rotation: 0 } },
    { appearance: { skinTone: 'deep' as const, rotation: 0 } },
  ]) assert.notEqual(key([before]), key([{ ...before, ...patch }]))
  assert.notEqual(key([before, room()]), key([room(), before]))
  const base = organizationSceneKey([room()], new Map(), new Map(), [], options)
  assert.notEqual(base, organizationSceneKey([room()], new Map([['room', 14]]), new Map(), [], options))
  assert.notEqual(base, organizationSceneKey([room()], new Map(), new Map(), [{ from: 'room', to: 'elsewhere', kind: 'communicates' }], options))
  assert.notEqual(base, organizationSceneKey([room()], new Map(), new Map(), [], { ...options, scopeId: 'another-world:room' }))
})

test('Child configuration edits preserve scenes while actual room counts and district miniatures remain live', () => {
  const before = person(), after = structuredClone(before);after.agent!.instruction = 'Different instructions.'
  const childKey = (children: SocietyNode[], heights = new Map<string, number>()) => organizationSceneKey([room()], heights, new Map([['room', children]]), [], options)
  assert.equal(childKey([before]), childKey([after]))
  assert.equal(childKey([]), childKey([before]), 'hidden membership does not change a studio tile with fixed furniture')
  const meeting = (children: SocietyNode[]) => organizationSceneKey([{ ...room(), kind: 'council' }], new Map(), new Map([['room', children]]), [], options)
  assert.notEqual(meeting([]), meeting(Array.from({ length: 4 }, () => person())))
  const district = (children: SocietyNode[], heights = new Map<string, number>()) => organizationSceneKey([{ ...room(), kind: 'community' }], heights, new Map([['room', children]]), [], { ...options, interior: false })
  const places = Array.from({ length: 17 }, (_, index) => ({ ...room(), id: 'place-' + index }))
  assert.notEqual(district(places.slice(0, 16)), district(places), 'overflow count is visible even though miniatures are bounded to sixteen')
  assert.notEqual(district(places), district(places, new Map([['place-0', 21]])))
  const changed = structuredClone(places);changed[0].appearance = { asset: 'commercial/building-c', rotation: 1 }
  assert.notEqual(district(places), district(changed))
})
