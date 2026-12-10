import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { societyNode } from '../src/shared/society.js'
import { lumaGrounds } from "@merocosm/worlds/ui/luma-grounds"
import { freightCargoMount, planLumaRover, roverScale } from "@merocosm/worlds/ui/luma-rover-route"
import { assembleLumaRover } from "@merocosm/worlds/ui/luma-rover"
import { createCampusFreight, freightShelf } from "@merocosm/worlds/ui/luma-campus-freight"
import { createLivingCampus } from '../src/shared/survey-campus.js'

const loader = new GLTFLoader()
async function asset(name: string) {
  const bytes = await readFile('public/luma-assets/' + name + '.glb')
  return (await loader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '')).scene
}

test('Depot deliveries stay on generated paths and stop while a technician crosses', () => {
  const depot = societyNode.parse({ id: 'depot', name: 'Supply depot', kind: 'team', appearance: { asset: 'luma/supply-depot' },
    position: { x: 0, z: 0, floor: 0 } })
  const next = (id: string, x: number, z: number, floor = 0) => societyNode.parse({
    id, name: 'Workshop', kind: 'team', appearance: { asset: 'luma/research-hall' }, position: { x, z, floor },
  })
  const campus = lumaGrounds([depot, next('near', 16, 11), next('far', 31, 11), next('other-floor', 14, 10, 1)])
  const route = { fromPlaceId: 'depot', toPlaceId: 'far', kind: 'delivery' } as const
  const run = planLumaRover(campus, route)
  assert.ok(run?.crossing)
  assert.ok(campus.garden.some(part => part.asset === 'luma/rover-transfer-bay'))
  assert.ok(campus.garden.some(part => part.asset === 'luma/campus-crossing'))
  const start = run.sample(0), arrival = run.sample(run.duration)
  assert.equal(start.x, campus.roverStops.get('depot')!.position.x)
  assert.equal(arrival.phase, 'arrived')
  assert.ok(Math.abs(arrival.x - 31) < .001 && Math.abs(arrival.z - 16.5) < .001)
  const states = Array.from({ length: 241 }, (_, i) => run.sample(run.duration * i / 240))
  const waiting = states.filter(pose => pose.phase === 'yielding')
  assert.ok(waiting.length > 10)
  assert.ok(waiting.every(pose => pose.distance === waiting[0].distance))
  assert.ok(waiting[0].crossingProgress === 0 && waiting.at(-1)?.crossingProgress === 1)
  for (const pose of states) assert.ok([...campus.walks, ...campus.plazas].some(rect =>
    Math.abs(rect.x - pose.x) < rect.width / 2 + .01 && Math.abs(rect.z - pose.z) < rect.depth / 2 + .01))
  assert.equal(planLumaRover(campus, { ...route, kind: 'brief' }), undefined)
  assert.equal(planLumaRover(campus, { ...route, toPlaceId: 'other-floor' }), undefined)
  assert.equal(planLumaRover(campus, { ...route, fromPlaceId: 'near' }), undefined)
})

test('The exported four wheel pivots roll with travel and turn only on the front axle', async () => {
  const [body, wheel] = await Promise.all([asset('service-rover'), asset('service-rover-wheel')])
  const rover = assembleLumaRover(body, wheel)
  try {
    assert.equal(rover.group.children.length, 5)
    rover.update(1.7, .32)
    const pivots = rover.group.children.slice(1)
    assert.equal(pivots.filter(pivot => pivot.position.z > 0).length, 2)
    for (const pivot of pivots) {
      assert.equal(pivot.rotation.y, pivot.position.z > 0 ? .32 : 0)
      assert.ok(pivot.children[0].rotation.x > Math.PI * 2)
    }
    rover.update(0)
    assert.ok(pivots.every(pivot => pivot.children[0].rotation.x === 0 && pivot.rotation.y === 0))
  } finally {
    rover.dispose()
  }
})

test('The open-bed freight tote is handed off, held at the crossing, and left at the receiving depot', async () => {
  const [body, lift] = await Promise.all([asset('freight-rover'), asset('freight-lift')])
  const mount = body.getObjectByName('FreightCargoMount')!
  assert.ok(Math.abs(mount.position.y * roverScale - freightCargoMount.y) < .00001)
  assert.ok(Math.abs(mount.position.z * roverScale - freightCargoMount.z) < .00001)
  assert.equal(body.userData.lumaWheelPivots.length, 4)
  assert.ok(lift.getObjectByName('FreightBridge') && lift.getObjectByName('FreightHoist'))
  const campus = lumaGrounds(createLivingCampus('Freight campus', 'freight-campus').nodes.slice(1))
  const origin = campus.roverStops.get('supply-west')!, receiver = campus.roverStops.get('supply-east')!
  const delivery = createCampusFreight(campus, origin.placeId, receiver.placeId)!
  const initial = delivery.frame()
  assert.equal(initial.stage, 'ready')
  assert.equal(initial.cargo.y, freightShelf.y + .03)
  delivery.start()
  const frames = Array.from({ length: Math.ceil(delivery.duration * 40) + 2 }, () => delivery.advance(.025))
  const phases = new Set(frames.map(frame => frame.stage))
  assert.deepEqual([...phases], ['loading', 'driving', 'yielding', 'unloading', 'returning', 'complete'])
  assert.ok(frames.some(frame => frame.lifting?.id === origin.placeId) && frames.some(frame => frame.lifting?.id === receiver.placeId))
  for (const { rover, cargo } of frames.filter(frame => frame.cargoOnRover)) {
    assert.ok(Math.abs(cargo.y - rover.y - freightCargoMount.y) < .00001)
    assert.ok(Math.abs(cargo.x - rover.x - Math.sin(rover.yaw) * freightCargoMount.z) < .00001)
    assert.ok(Math.abs(cargo.z - rover.z - Math.cos(rover.yaw) * freightCargoMount.z) < .00001)
  }
  const waiting = frames.filter(frame => frame.stage === 'yielding' && frame.cargoOnRover)
  assert.ok(waiting.length > 120 && waiting.every(frame => frame.rover.distance === waiting[0].rover.distance))
  assert.equal(waiting[0].crossing?.progress, 0)
  assert.equal(waiting.at(-1)!.crossing?.progress, 1)
  const parked = delivery.frame()
  assert.ok(parked.destinationStocked && !parked.cargoOnRover)
  assert.ok(Math.abs(parked.cargo.x - receiver.position.x - freightShelf.x) < .00001)
  assert.equal(parked.cargo.z, receiver.position.z)
  assert.ok(frames.filter(frame => frame.destinationStocked).every(frame => frame.cargo.x === parked.cargo.x && frame.cargo.y === parked.cargo.y))
  assert.ok(Math.hypot(parked.rover.x - origin.position.x, parked.rover.z - origin.position.z) < .15)
  delivery.stop()
  assert.deepEqual(delivery.frame(), initial)
})
