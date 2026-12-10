import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Box3, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { societyNode } from '../src/shared/society.js'
import { fieldApronHeight, fieldOutpostSize, flightYardLayout, newFieldOutpostPosition } from "@merocosm/worlds/ui/luma-flight-yard"
import { lumaGrounds } from "@merocosm/worlds/ui/luma-grounds"
import { makeFieldBeacons } from "@merocosm/worlds/ui/luma-field-beacon"
import { flightConditions } from "@merocosm/worlds/ui/luma-flight-weather"
import { createSectorSurvey, planSectorSurvey } from "@merocosm/worlds/ui/luma-sector-survey"

const mainPosition = { x: 27, z: 0, floor: 0 }
const outpostPosition = { x: -28, z: 0, floor: 0 }
const main = { id: 'main', name: 'Flight yard', layout: flightYardLayout(mainPosition) }
const field = { id: 'field', name: 'Field outpost', layout: flightYardLayout(outpostPosition, 0, 'outpost') }
const mainNode = societyNode.parse({ kind: 'team', id: main.id, name: main.name, position: mainPosition, appearance: { asset: 'luma/flight-hangar' } })
const fieldNode = societyNode.parse({ kind: 'team', id: field.id, name: field.name, position: outpostPosition, appearance: { asset: 'luma/field-outpost' } })
const site = (id: string, name: string, x: number, z: number, floor = 0) => societyNode.parse({ kind: 'team', id, name, position: { x, z, floor } })
const sites = [site('east', 'East lab', 17, -8), site('west', 'West lab', -17, -9), site('median', 'Divider', 2, 7), site('upper', 'Other floor', -18, -9, 1)]
const nodes = [mainNode, fieldNode, ...sites]

test('The compact outpost places its four pads and roof beacon on each quarter turn', async () => {
  const loader = new GLTFLoader()
  const [hut, apron, beacon] = await Promise.all(['field-outpost', 'field-apron', 'field-beacon'].map(async file => {
    const bytes = await readFile('public/luma-assets/' + file + '.glb')
    return (await loader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '')).scene
  }))
  const size = new Box3().setFromObject(hut, true).getSize(new Vector3())
  assert.ok(size.distanceTo(new Vector3(fieldOutpostSize.width, fieldOutpostSize.height, fieldOutpostSize.depth)) < .005)
  const deck = new Box3().setFromObject(apron, true).getSize(new Vector3())
  assert.ok(deck.distanceTo(new Vector3(6.5, fieldApronHeight, 6.36)) < .005)
  const mounts = [0,1,2,3].map(rotation => {
    const position = { x: 0, z: 0, floor: 2 }
    const outpost = societyNode.parse({ ...fieldNode, id: `field-${rotation}`, position, appearance: { asset: 'luma/field-outpost', rotation } })
    const ground = lumaGrounds([outpost])
    assert.equal(ground.flightYards.get(outpost.id)?.pads.length, 4)
    assert.equal(ground.garden.filter(part => part.asset === 'luma/survey-charge-pad').length, 4)
    assert.equal(ground.weatherStations.length, 1)
    return ground.fieldBeacons[0]
  })
  const models = makeFieldBeacons(beacon, mounts)
  try {
    assert.ok(models.group.children.every(item => Math.abs(item.position.y - 17.098) < .001))
    models.update(.5, [mounts[1].owner], true)
    assert.equal(models.activeCount, 1)
    assert.deepEqual(models.angles, [0, Math.PI/2, 0, 0])
    models.update(.5, [mounts[3].owner], false)
    assert.deepEqual(models.angles, [0, Math.PI/2, 0, 0])
  } finally { models.dispose() }
})

test('Adding a field outpost near a survey site preserves the primary apron', () => {
  const existing = [mainNode, ...sites]
  const grounds = lumaGrounds(existing)
  const layout = newFieldOutpostPosition(existing, [...grounds.footprints, ...grounds.aprons, ...grounds.weatherStations], main.layout.apron)!
  const saved = societyNode.parse({ ...fieldNode, position: layout.position, appearance: { ...fieldNode.appearance, rotation: layout.rotation } })
  const combined = lumaGrounds([...existing, saved])
  assert.equal(combined.flightYards.get(main.id)?.pads.length, 12)
  assert.equal(combined.flightYards.get(field.id)?.pads.length, 4)
  assert.equal(combined.fieldBeacons.length, 1)
})

test('Two bases survey separate sectors concurrently, retain clearance, and land on their own pads', () => {
  const layout = planSectorSurvey(main, field, nodes, nodes, new Map())!
  assert.equal(layout.siteCount, 2)
  assert.deepEqual(layout.groups.map(group => group.sites.map(site => site.id)), [['east'], ['west']])
  const fleet = createSectorSurvey(layout, flightConditions.breeze.wind)
  const docked = structuredClone(fleet.poses)
  assert.equal(fleet.canLaunch, true)
  fleet.launch()
  let simultaneous = false
  let chargingWhilePartnerFlies = false
  for (let age = 0; age < 120 && fleet.status.stage !== 'complete'; age += .05) {
    fleet.advance(.05)
    simultaneous ||= fleet.status.airborne === 16
    chargingWhilePartnerFlies ||= fleet.docks.some(dock => dock.mode === 'charge') && fleet.docks.some(dock => dock.mode === 'return' || dock.mode === 'away')
    for (const a of fleet.poses.slice(0,12)) for (const b of fleet.poses.slice(12)) {
      assert.ok(Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z) >= 2.95)
    }
  }
  assert.ok(simultaneous)
  assert.ok(chargingWhilePartnerFlies)
  assert.equal(fleet.docks.length, 16)
  assert.ok(fleet.docks.every(dock => dock.mode === 'ready' && dock.charge === 100))
  assert.equal(fleet.status.stage, 'complete')
  assert.deepEqual(fleet.status.groups?.map(group => [group.yardName, group.visited, group.charge]), [[main.name, ['East lab'], 100], [field.name, ['West lab'], 100]])
  assert.deepEqual(fleet.poses.map(({ x,y,z }) => [x,y,z]), docked.map(({ x,y,z }) => [x,y,z]))
  fleet.launch()
  fleet.advance(1.5)
  fleet.recall()
  fleet.advance(120)
  assert.equal(fleet.status.stage, 'complete')
  assert.deepEqual(fleet.status.visited, [])
})

test('A blocked launch or a missing second sector keeps both fleets on the ground', () => {
  const pad = field.layout.pads[0]
  const tower = site('tower', 'Overhang', pad.x, pad.z, 1)
  const blocked = planSectorSurvey(main, field, nodes, [...nodes, tower], new Map())!
  assert.equal(blocked.groups[1].plan.launchBlocked, true)
  const missing = planSectorSurvey(main, field, [mainNode, fieldNode, sites[0]], [mainNode, fieldNode, sites[0]], new Map())!
  for (const plan of [blocked, missing]) {
    const fleet = createSectorSurvey(plan, flightConditions.calm.wind)
    assert.equal(fleet.canLaunch, false)
    fleet.launch()
    fleet.advance(12)
    assert.equal(fleet.status.stage, 'ready')
    assert.equal(fleet.status.airborne, 0)
  }
})

test('A divider can shift toward the outpost to include the second site without crossing a pad envelope', () => {
  const right = { id: 'main', name: 'Flight yard', layout: flightYardLayout({ x: 38, z: -4, floor: 0 }) }
  const left = { id: 'field', name: 'Field outpost', layout: flightYardLayout({ x: -23, z: -4, floor: 0 }, 0, 'outpost') }
  const district = [site('foundry', 'Foundry Studio', -13, -4), site('harbor', 'Harbor Lab', 13, -4)]
  const planned = planSectorSurvey(right, left, district, district, new Map())!
  assert.equal(planned.sectorsClear, true)
  assert.deepEqual(planned.groups.map(group => group.sites.map(site => site.id)), [['harbor'], ['foundry']])
  const fleet = createSectorSurvey(planned, flightConditions.breeze.wind)
  assert.equal(fleet.canLaunch, true)
  fleet.launch()
  fleet.advance(60)
  assert.equal(fleet.status.stage, 'complete')
  assert.deepEqual(fleet.status.visited, ['Harbor Lab', 'Foundry Studio'])
})
