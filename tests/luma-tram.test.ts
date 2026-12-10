import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Box3, InstancedMesh, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { lumaAssetFiles } from "@merocosm/worlds/shared/luma-assets"
import { societyNode } from '../src/shared/society.js'
import { lumaGrounds } from "@merocosm/worlds/ui/luma-grounds"
import { campusTramLines, createCampusTram, newCampusTramStops, tramStationSize } from "@merocosm/worlds/ui/luma-tram-route"
import { makeCampusTrams } from "@merocosm/worlds/ui/luma-tram"

const stop = (name: string, x: number, z: number, floor = 0, rotation = 3) => societyNode.parse({ id: name.toLowerCase().replaceAll(' ', '-'), name, kind: 'team',
  position: { x, z, floor }, appearance: { asset: 'luma/tram-station', rotation } })
const close = (a: number, b: number) => Math.abs(a - b) < .015

test('Only clear coplanar tracks connect and adjacent lines keep their platform doors', () => {
  const a = stop('A', -16, 0), b = stop('B', 16, 0), other = stop('Other floor', 16, 0, 1)
  assert.deepEqual(campusTramLines([a, other], []), [])
  assert.deepEqual(campusTramLines([a, b], [{ x: 0, z: 2.5, floor: 0, width: 5, depth: 5 }]), [])
  const [opposed] = lumaGrounds([a, stop('Opposed', 16, 5, 0, 1)]).tramLines
  assert.equal(opposed.length, 32)
  assert.deepEqual(opposed.ends.map(end => [end.z, end.doors]), [[2.5, 'Left'], [2.5, 'Right']])
  const yard = societyNode.parse({ id: 'yard', name: 'Flight yard', kind: 'team', position: { x: 10, z: 4, floor: 0 }, appearance: { asset: 'luma/flight-hangar' } })
  const grounds = lumaGrounds([yard])
  const saved = newCampusTramStops([yard], [...grounds.aprons, ...grounds.weatherStations], 0)!
  const layout = lumaGrounds([yard, stop('A', saved.a.x, saved.a.z, 0, saved.rotation), stop('B', saved.b.x, saved.b.z, 0, saved.rotation)])
  assert.equal(layout.flightYards.size, 1)
  assert.equal(layout.weatherStations.length, 1)
  assert.equal(layout.tramLines.length, 1)
})

test('A shuttle closes its doors before rolling, reverses at the next platform, and parks on request', () => {
  const [line] = campusTramLines([stop('A', 0, 0), stop('B', 16, 5, 0, 1)], [])
  const tram = createCampusTram(line)
  assert.equal(tram.pose.doorOpening, 1)
  tram.run()
  tram.advance(.45)
  assert.deepEqual([tram.pose.x, tram.pose.doorOpening], [0, .5])
  tram.advance(2)
  assert.equal(tram.status.phase, 'travelling')
  assert.ok(tram.pose.x > 0 && tram.pose.x < 16)
  assert.equal(tram.pose.doorOpening, 0)
  tram.advance(3.3)
  assert.deepEqual([tram.status.phase, tram.pose.x, tram.pose.doorSide], ['boarding', 16, 'Right'])
  const endWheelDistance = tram.pose.wheelDistance
  tram.advance(4.5)
  assert.equal(tram.status.phase, 'travelling')
  assert.ok(Math.abs(tram.pose.wheelDistance) < Math.abs(endWheelDistance))
  tram.park()
  tram.advance(20)
  assert.deepEqual(tram.status, { phase: 'parked', stop: 'A', keepingService: false, arrivals: 2 })
  assert.deepEqual([tram.pose.x, tram.pose.doorOpening, tram.pose.doorSide], [0, 1, 'Left'])
})

test('Runtime GLB rail spacing and exported rigid door and wheel pivots match the simulation', async () => {
  const [car, station, track] = await Promise.all((['luma/campus-tram', 'luma/tram-station', 'luma/tram-track'] as const).map(async id => {
    const bytes = await readFile('public/luma-assets/' + lumaAssetFiles[id])
    return (await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '')).scene
  }))
  const bounds = new Box3().setFromObject(station, true)
  const size = bounds.getSize(new Vector3())
  assert.ok(close(size.x, tramStationSize.width) && close(size.z, tramStationSize.length) && close(size.y, tramStationSize.height))
  const [line] = campusTramLines([stop('A', -16, 0), stop('B', 16, 0)], [])
  const model = makeCampusTrams(car, track, [line])
  try {
    assert.equal(model.trackModules, 10)
    assert.ok(model.group.children.some(mesh => mesh instanceof InstancedMesh && mesh.count === 10))
    const tram = createCampusTram(line)
    const vehicle = model.group.children[0]
    const left = vehicle.getObjectByName('DoorLeftFront')!, right = vehicle.getObjectByName('DoorRightFront')!
    const leftClosed = left.position.clone(), rightClosed = right.position.clone()
    model.update(line.id, tram.pose)
    assert.ok(close(left.position.z - leftClosed.z, .693))
    assert.ok(left.position.x < leftClosed.x)
    assert.ok(right.position.equals(rightClosed))
    assert.deepEqual(vehicle.position.toArray(), [-16, .03, 2.5])
    tram.run(); tram.advance(2)
    model.update(line.id, tram.pose)
    assert.ok(left.position.equals(leftClosed) && right.position.equals(rightClosed))
    assert.notEqual(vehicle.getObjectByName('WheelLeftFront')!.rotation.x, 0)
  } finally { model.dispose() }
})
