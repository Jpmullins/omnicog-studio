import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Box3, Color, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, Vector3 } from 'three'
import type { Group } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { makeSurveyFleet, makeSurveySignals, selectSurveyDetail, surveyDetailLimit } from "@merocosm/worlds/ui/luma-survey-fleet"
import type { SurveyDronePose } from "@merocosm/worlds/ui/luma-survey-fleet"
import { surveyAirframes } from "@merocosm/worlds/ui/luma-airframes"
import { sectorLiveries, surveyLiveries, surveyLiveryIds } from "@merocosm/worlds/shared/luma-survey-liveries"

const loader = new GLTFLoader()
async function model(name: string) {
  const bytes = await readFile('public/luma-assets/' + name + '.glb')
  return (await loader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '')).scene
}

function triangles(group: Group) {
  let count = 0
  group.traverse(node => {
    if (node instanceof Mesh) count += (node.geometry.index?.count ?? node.geometry.attributes.position.count) / 3
  })
  return count
}

test('The survey fleet instances close aircraft and fans while distant aircraft use a cheaper mesh', async () => {
  const [body, overview, impeller] = await Promise.all([
    model('survey-drone'), model('survey-drone-overview'), model('survey-impeller'),
  ])
  assert.ok(triangles(overview) < triangles(body) * .5)
  assert.ok(triangles(overview) < 2500, 'the distant airframe retains its silhouette within the swarm geometry budget')
  const size = (model: Group) => new Box3().setFromObject(model, true).getSize(new Vector3())
  assert.ok(size(body).distanceTo(size(overview)) < .12, 'LOD changes preserve the silhouette')
  const fleet = makeSurveyFleet(body, overview, impeller, 48)
  try {
    const camera = new Vector3()
    const poses = Array.from({ length: 48 }, (_, i) => ({ x: i % 2 ? 3 : 70, y: 4, z: i * .3, yaw: .62 }))
    fleet.update(poses, camera, .7)
    assert.equal(fleet.count, 48)
    assert.equal(fleet.detailed, 24)
    assert.ok(fleet.draws < fleet.count)
    const rotor = fleet.group.children.find(node => node instanceof InstancedMesh && node.count === 96) as InstancedMesh
    assert.ok(rotor, 'Four moving impellers share one instance batch per finish')
    const initial = new Matrix4(), spun = new Matrix4()
    rotor.getMatrixAt(0, initial)
    fleet.update(poses, camera, 1.4)
    rotor.getMatrixAt(0, spun)
    assert.ok(!spun.equals(initial), 'Simulation time drives the rotor motion')
    assert.ok(new Vector3().setFromMatrixPosition(spun).distanceTo(new Vector3().setFromMatrixPosition(initial)) < 1e-5)
    const fleetDraws = fleet.draws
    fleet.update(poses.slice(0, 8), camera, 1.4)
    assert.equal(fleet.count, 8)
    assert.equal(fleet.draws, fleetDraws, 'Rendering batches depend on geometry, not fleet size')
    fleet.update([], camera, 1.4)
    assert.equal(fleet.count, 0)
  } finally {
    fleet.dispose()
  }
})

test('Survey crew finishes survive detail changes across 1,200 aircraft without new draw batches', async () => {
  const [body, overview, impeller] = await Promise.all([model('survey-drone'), model('survey-drone-overview'), model('survey-impeller')])
  const materials: MeshStandardMaterial[] = []
  body.traverse(node => {
    if (node instanceof Mesh && node.material instanceof MeshStandardMaterial) materials.push(node.material)
  })
  const original = materials.find(material => material.name === 'LUMA formation enamel')!
  assert.ok(original, 'the Blender model publishes an explicit livery surface')
  const originalColor = original.color.clone()
  const count = 1200
  const fleet = makeSurveyFleet(body, overview, impeller, count)
  const group = fleet.group.children.filter(mesh => mesh instanceof InstancedMesh && !Array.isArray(mesh.material) &&
    mesh.material.name === 'LUMA formation enamel') as InstancedMesh[]
  const [detail, distant] = group
  assert.equal(group.length, 2)
  assert.equal(detail.instanceMatrix.count, surveyDetailLimit)
  assert.equal(distant.instanceMatrix.count, count)
  const poses: SurveyDronePose[] = Array.from({ length: count }, (_, index) => ({
    x: 55 - index * .04, z: 0, y: 3, yaw: .27, livery: surveyLiveryIds[index % surveyLiveryIds.length],
  }))
  const camera = new Vector3(0, 3, 0)
  const matrix = new Matrix4(), position = new Vector3(), pixels = new Color()
  function checkColors(mesh: InstancedMesh) {
    for (let slot = 0; slot < mesh.count; slot++) {
      mesh.getMatrixAt(slot, matrix)
      position.setFromMatrixPosition(matrix)
      const index = Math.round((55 - position.x) / .04)
      const { livery } = poses[index]
      const wanted = livery ? new Color(surveyLiveries[livery].color) : originalColor
      mesh.getColorAt(slot, pixels)
      assert.ok(pixels.toArray().every((channel, i) => Math.abs(channel - wanted.toArray()[i]) < 1e-6))
    }
  }
  try {
    fleet.update(poses, camera, 0)
    assert.equal(fleet.count, count)
    assert.equal(fleet.detailed, surveyDetailLimit)
    assert.deepEqual(fleet.liveries, { apricot: 300, celadon: 300, glacier: 300, iris: 300 })
    const draws = fleet.draws
    assert.ok(draws < 24)
    checkColors(detail)
    checkColors(distant)
    detail.getMatrixAt(0, matrix)
    assert.ok(position.setFromMatrixPosition(matrix).x < 10, 'the close budget favors the nearest aircraft regardless of slot order')
    poses[0].livery = undefined
    fleet.update(poses, camera.set(56, 3, 0), 1)
    assert.equal(fleet.draws, draws)
    assert.equal(fleet.liveries.apricot, 299)
    checkColors(detail)
    checkColors(distant)
    const version = detail.instanceColor!.version
    fleet.update(poses, camera, 1.5)
    assert.equal(detail.instanceColor!.version, version, 'an unchanged formation only updates its pose buffer')
    assert.deepEqual(original.color.toArray(), originalColor.toArray(), 'gallery and source finishes retain their authored color')
  } finally { fleet.dispose() }
})

test('Mixed airframes share the nearest detail budget and range crews keep stable livery assignments', () => {
  const poses: SurveyDronePose[] = Array.from({ length: 96 }, (_, index) => ({ x: index / 2, y: 0, z: 0, yaw: 0,
    airframe: index % 2 ? 'survey' : 'skylark' }))
  const selected = selectSurveyDetail(poses, new Vector3(0, 0, 0))
  assert.equal(selected.size, 48)
  assert.equal([...selected].filter(pose => pose.airframe === 'skylark').length, 24)
  assert.deepEqual([...selected], poses.slice(0, 48))
  const yards = ['a-custom-yard', 'northeast-yard', 'southwest-yard', 'constructor']
  const livery = sectorLiveries(yards)
  assert.equal(livery.get('northeast-yard'), 'apricot')
  assert.ok(surveyLiveryIds.includes(livery.get('constructor')!))
  assert.equal(new Set(livery.values()).size, 4)
  assert.deepEqual(livery, sectorLiveries([...yards].reverse()))
})

test('The Scout has its own two annotated ducts, charge-pad height and instanced distance model', async () => {
  const [body, overview, impeller, primary] = await Promise.all([
    model('survey-scout'), model('survey-scout-overview'), model('survey-impeller'), model('survey-drone'),
  ])
  const bounds = new Box3().setFromObject(body, true)
  const baseline = new Box3().setFromObject(primary, true)
  const overviewSize = new Box3().setFromObject(overview, true).getSize(new Vector3())
  assert.ok(bounds.getSize(new Vector3()).x < baseline.getSize(new Vector3()).x)
  assert.ok(Math.abs(bounds.min.y - baseline.min.y) < .002, 'The Scout skids fit the same charging pads')
  assert.ok(overviewSize.distanceTo(bounds.getSize(new Vector3())) < .12)
  assert.ok(triangles(overview) < triangles(body) * .55)
  assert.equal(body.userData.lumaRotorPivots.length, 2)
  const fleet = makeSurveyFleet(body, overview, impeller, 32, surveyAirframes.scout.fanScale)
  try {
    fleet.update(Array.from({ length: 32 }, (_, index) => ({ x: index % 2 ? 3 : 76, y: 10, z: index, yaw: 0, airframe: 'scout' as const })), new Vector3(), .8)
    assert.equal(fleet.count, 32)
    assert.equal(fleet.detailed, 16)
    const fans = fleet.group.children.find(node => node instanceof InstancedMesh && node.count === 32) as InstancedMesh
    assert.ok(fans, 'The renderer instances two rotors per nearby Scout')
    const matrix = new Matrix4()
    fans.getMatrixAt(0, matrix)
    assert.ok(Math.abs(new Vector3().setFromMatrixScale(matrix).x - surveyAirframes.scout.fanScale) < 1e-5)
  } finally {
    fleet.dispose()
  }
})

test('The LUMA Link fits its charger and has an independent four-rotor mesh and a cheaper distance model', async () => {
  const [relay, low, impeller, primary] = await Promise.all([
    model('survey-relay'), model('survey-relay-overview'), model('survey-impeller'), model('survey-drone'),
  ])
  const bounds = new Box3().setFromObject(relay, true)
  const size = bounds.getSize(new Vector3())
  assert.ok(size.x < 2.38 && size.z < 2.38)
  assert.ok(Math.abs(bounds.min.y - new Box3().setFromObject(primary, true).min.y) < .002)
  assert.ok(size.distanceTo(new Box3().setFromObject(low, true).getSize(new Vector3())) < .12)
  assert.ok(triangles(low) < triangles(relay) * .55)
  assert.equal(relay.userData.lumaRotorPivots.length, 4)
  const fleet = makeSurveyFleet(relay, low, impeller, 2, surveyAirframes.relay.fanScale)
  const signals = makeSurveySignals(2)
  const at = { x: 1, y: 2, z: 3, yaw: 0 }
  const target = { x: 16, y: 24, z: 27, yaw: 0 }
  try {
    fleet.update([at, { ...at, x: 90 }], new Vector3(), 1)
    assert.equal(fleet.detailed, 1)
    assert.ok(fleet.group.children.some(node => node instanceof InstancedMesh && node.count === 4))
    signals.update([{ from: at, to: target, relayed: true }])
    assert.equal(signals.count, 1)
    const position = signals.mesh.geometry.getAttribute('position')
    assert.equal(position.getX(1), target.x)
    assert.equal(position.getZ(0), at.z)
    signals.update([])
    assert.equal(signals.mesh.visible, false)
    assert.equal(signals.count, 0)
  } finally { signals.dispose(); fleet.dispose() }
})

test('The Kingfisher has guarded fan pivots and a reduced mesh at full swarm capacity', async () => {
  const [body, overview, impeller] = await Promise.all([model('survey-kingfisher'), model('survey-kingfisher-overview'), model('survey-impeller')])
  const normal = new Box3().setFromObject(body, true)
  const size = normal.getSize(new Vector3())
  assert.ok(size.x < 2.38 && size.z < 2.38)
  assert.ok(Math.abs(normal.min.y + .192) < .002, 'The sponson skids rest on the shared pads')
  assert.ok(size.distanceTo(new Box3().setFromObject(overview, true).getSize(new Vector3())) < .1)
  assert.ok(triangles(overview) < triangles(body) / 2)
  assert.equal(body.userData.lumaRotorPivots.length, 4)
  const fleet = makeSurveyFleet(body, overview, impeller, 96, surveyAirframes.kingfisher.fanScale)
  try {
    fleet.update(Array.from({ length: 96 }, (_, index) => ({ x: index%2 ? 6 : 95, y: 8, z: index/6, yaw: .21 })), new Vector3(), .7)
    assert.equal(fleet.count, 96)
    assert.equal(fleet.detailed, 48)
    assert.ok(fleet.group.children.some(mesh => mesh instanceof InstancedMesh && mesh.count === 48 * 4))
    assert.ok(fleet.draws < 25)
  } finally { fleet.dispose() }
})

test('Skylarks keep their canopy optics in shared pose-driven batches across a 96-aircraft preview', async () => {
  const [body, overview, impeller, optics] = await Promise.all([
    model('survey-skylark'), model('survey-skylark-overview'), model('survey-impeller'), model('survey-skylark-optics'),
  ])
  const bounds = new Box3().setFromObject(body, true), size = bounds.getSize(new Vector3())
  assert.ok(size.x < 2.38 && size.z < 2.38)
  assert.ok(Math.abs(bounds.min.y + .192) < .01)
  assert.ok(triangles(overview) < (triangles(body) + triangles(optics)) / 4)
  assert.ok(triangles(overview) < 2500, 'the aerial Skylark retains its colored duct collars and optical silhouette')
  assert.equal(body.userData.lumaRotorPivots.length, 2)
  const fleet = makeSurveyFleet(body, overview, impeller, 96, surveyAirframes.skylark.fanScale, optics)
  try {
    const poses = Array.from({ length: 96 }, (_, index) => ({ x: index % 2 ? 3 : 76, y: 9, z: index * .13, yaw: .4, sensorAngle: 0 }))
    const camera = new Vector3()
    fleet.update(poses, camera, 0)
    assert.equal(fleet.count, 96)
    assert.equal(fleet.detailed, 48)
    assert.ok(fleet.draws < 28)
    const draws = fleet.draws
    const sensor = fleet.group.children.findLast(node => node instanceof InstancedMesh &&
      [node.material].flat().some(material => material.name === 'Twilight photometric glass')) as InstancedMesh
    assert.equal(sensor.count, 48)
    const rest = new Matrix4(), left = new Matrix4(), right = new Matrix4()
    sensor.getMatrixAt(0, rest)
    poses[1].sensorAngle = .55
    poses[3].sensorAngle = -.55
    fleet.update(poses, camera, .25)
    assert.equal(fleet.sweepingOptics, 2)
    sensor.getMatrixAt(0, left); sensor.getMatrixAt(1, right)
    assert.ok(!left.equals(rest))
    assert.ok(new Vector3().setFromMatrixPosition(left).distanceTo(new Vector3().setFromMatrixPosition(rest)) < 1e-5)
    assert.ok(Math.abs(left.elements[1] + right.elements[1]) < 1e-5)
    assert.equal(fleet.draws, draws)
    fleet.update(poses, new Vector3(-80, 0, 0), .5)
    assert.equal(fleet.count, 96)
    assert.equal(sensor.count, 0)
    assert.equal(fleet.sweepingOptics, 0)
  } finally { fleet.dispose() }
})
