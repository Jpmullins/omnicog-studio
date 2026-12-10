import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Box3, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { createCampusSurvey, createSurveyTeams, planCampusSurvey, surveySites } from "@merocosm/worlds/ui/luma-campus-survey"
import type { SurveyStatus } from "@merocosm/worlds/ui/luma-campus-survey"
import { societyNode } from '../src/shared/society.js'
import { flightApronHeight, flightApronSurface, flightYardLayout, newFlightYardPosition, newSurveyHubPosition, surveyHubApronHeight, surveyPadHeight } from "@merocosm/worlds/ui/luma-flight-yard"
import { lumaGrounds } from "@merocosm/worlds/ui/luma-grounds"
import { fitOrganizationCamera } from "@merocosm/worlds/ui/organization-map-layout"
import { flightConditions, groundSpeed } from "@merocosm/worlds/ui/luma-flight-weather"
import { createSurveyRelay } from "@merocosm/worlds/ui/luma-survey-relay"
import { createSectorSurvey, planSectorSurvey } from "@merocosm/worlds/ui/luma-sector-survey"
import { surveyHubSize } from "@merocosm/worlds/shared/luma-assets"

const loader = new GLTFLoader()
async function bounds(name: string) {
  const bytes = await readFile('public/luma-assets/' + name + '.glb')
  const { scene } = await loader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '')
  return new Box3().setFromObject(scene, true)
}

function near(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < .0005, `${actual} differs from ${expected}`)
}

test('All flight yard rotations align their Blender pads and keep paving clear of the apron', async () => {
  const [concrete, padModel, aircraft] = await Promise.all([
    bounds('flight-apron'), bounds('survey-charge-pad'), bounds('survey-drone'),
  ])
  near(concrete.max.y, flightApronHeight)
  near(padModel.max.y, surveyPadHeight)
  const origin = { x: 4, z: -9, floor: 2 }
  for (const rotation of [0, 1, 2, 3] as const) {
    const hangar = societyNode.parse({ id: 'flight-yard', name: 'Flight yard', kind: 'team', position: origin,
      appearance: { asset: 'luma/flight-hangar', rotation } })
    const yard = flightYardLayout(origin, rotation)
    const adjacent = societyNode.parse({ id: 'neighbor', name: 'Field lab', kind: 'team',
      position: { ...origin, x: origin.x - 26, z: origin.z - 28 }, appearance: { asset: 'luma/research-hall' } })
    const grounds = lumaGrounds([hangar, adjacent])
    const station = grounds.weatherStations.find(item => item.owner === hangar.id)
    assert.deepEqual(station && { x: station.x, z: station.z, floor: station.floor }, yard.weatherSites[0])
    assert.equal(station?.rotation, yard.rotation)
    const { bounds: view } = fitOrganizationCamera([hangar, adjacent], new Map(), 1.3, undefined, grounds.aprons)
    assert.ok(view.minX <= yard.apron.x - yard.apron.width / 2 && view.maxX >= yard.apron.x + yard.apron.width / 2)
    assert.ok(view.minZ <= yard.apron.z - yard.apron.depth / 2 && view.maxZ >= yard.apron.z + yard.apron.depth / 2)
    const pads = grounds.garden.filter(item => item.asset === 'luma/survey-charge-pad')
    assert.equal(pads.length, 12)
    assert.ok(grounds.garden.some(item => item.asset === 'luma/flight-controller'))
    pads.forEach((part, i) => {
      assert.deepEqual(part.position, yard.pads[i])
      assert.equal(part.elevation, flightApronSurface)
      near(yard.pads[i].y + aircraft.min.y, origin.floor * 7 + .03 + part.elevation + part.height)
    })
    for (const walkway of [...grounds.walks, ...grounds.plazas]) {
      const overlapsX = Math.abs(yard.apron.x - walkway.x) < (yard.apron.width + walkway.width) / 2
      const overlapsZ = Math.abs(yard.apron.z - walkway.z) < (yard.apron.depth + walkway.depth) / 2
      assert.ok(!overlapsX || !overlapsZ)
      assert.ok(!station || Math.abs(station.x - walkway.x) >= (station.width + walkway.width) / 2 ||
        Math.abs(station.z - walkway.z) >= (station.depth + walkway.depth) / 2)
    }
    const blocker = societyNode.parse({ ...adjacent, position: { x: yard.apron.x, z: yard.apron.z, floor: yard.apron.floor } })
    assert.ok(!lumaGrounds([hangar, blocker]).garden.some(item => item.asset === 'luma/flight-apron'))
  }
})

const origin = { x: 28, z: 12, floor: 0 }
const yard = flightYardLayout(origin, 1)
const place = (id: string, name: string, x: number, z: number, floor = 0) =>
  societyNode.parse({ id, name, kind: 'team', position: { x, z, floor } })
const nodes = [place('lab', 'Field Lab', 46, 18), place('garden', 'Growing House', 25, -9), place('upper', 'Upper floor', 7, -9, 1)]
const sites = surveySites(nodes, 0, 'yard', yard.apron)
const plan = planCampusSurvey(yard, sites, nodes, new Map([['lab', 11]]))

test('The survey hub meshes and all 24 docks match the saved footprint on every rotation', async () => {
  const dimensions = new Vector3(surveyHubSize.width, surveyHubSize.height, surveyHubSize.depth)
  for (const asset of ['survey-hub', 'survey-hub-overview']) {
    assert.ok((await bounds(asset)).getSize(new Vector3()).distanceTo(dimensions) < .001)
  }
  const initial = { x: 0, z: 0, floor: 2 }
  const deck = (await bounds('survey-hub-apron')).getSize(new Vector3())
  near(deck.y, surveyHubApronHeight)
  for (const rotation of [0, 1, 2, 3] as const) {
    const hub = societyNode.parse({ ...place('hub', 'Survey hub', 0, 0, 2), appearance: { asset: 'luma/survey-hub', rotation } })
    const grounds = lumaGrounds([hub])
    const layout = grounds.flightYards.get(hub.id)!
    near(layout.apron.width, rotation % 2 ? deck.z : deck.x)
    near(layout.apron.depth, rotation % 2 ? deck.x : deck.z)
    assert.equal(layout.pads.length, 24)
    assert.equal(grounds.garden.filter(part => part.asset === 'luma/survey-charge-pad').length, 24)
    layout.pads.forEach(pad => {
      assert.ok(Math.abs(pad.x - layout.apron.x) + 1.19 < layout.apron.width / 2)
      assert.ok(Math.abs(pad.z - layout.apron.z) + 1.19 < layout.apron.depth / 2)
      near(pad.y, flightYardLayout(initial, rotation, 'hub').pads[0].y)
    })
  }
})

test('Two independently placed hubs launch, survey and recharge all 48 aircraft', () => {
  const researchSites = [place('east', 'East lab', 18, 0), place('west', 'West garden', -18, 0)]
  const world = [...researchSites]
  const hubs = ['hub-east', 'hub-west'].map(id => {
    const grounds = lumaGrounds(world)
    const existing = world.filter(node => node.appearance?.asset === 'luma/survey-hub').map(node => node.position!)
    const choice = newSurveyHubPosition([...grounds.footprints, ...grounds.aprons, ...grounds.weatherStations], 0, existing)!
    const node = societyNode.parse({ id, kind: 'team', name: id, position: choice.position,
      appearance: { asset: 'luma/survey-hub', rotation: choice.rotation } })
    world.push(node)
    return { id, name: id, layout: flightYardLayout(choice.position, choice.rotation, 'hub') }
  })
  assert.equal(lumaGrounds(world).flightYards.size, 2)
  const plan = planSectorSurvey(hubs[0], hubs[1], world, world, new Map())!
  const fleet = createSectorSurvey(plan, flightConditions.breeze.wind)
  assert.equal(fleet.canLaunch, true)
  const parked = fleet.poses.map(({ x, y, z }) => ({ x, y, z }))
  fleet.launch()
  let peak = 0
  for (let elapsed = 0; elapsed < 120 && fleet.status.stage !== 'complete'; elapsed += .1) {
    fleet.advance(.1)
    peak = Math.max(peak, fleet.status.airborne)
    for (const a of fleet.poses.slice(0, 24)) for (const b of fleet.poses.slice(24)) {
      assert.ok(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) >= 2.95)
    }
  }
  assert.equal(peak, 48)
  assert.equal(fleet.status.stage, 'complete')
  assert.deepEqual([...fleet.status.visited].sort(), ['East lab', 'West garden'])
  assert.ok(fleet.docks.every(dock => dock.mode === 'ready' && dock.charge === 100))
  assert.deepEqual(fleet.poses.map(({ x, y, z }) => ({ x, y, z })), parked)
})

function checkDocked(poses: ReturnType<typeof createCampusSurvey>['poses']) {
  poses.forEach((pose, i) => {
    near(pose.x, yard.pads[i].x)
    near(pose.y, yard.pads[i].y)
    near(pose.z, yard.pads[i].z)
    near(pose.yaw, yard.pads[i].yaw)
  })
}

test('A saved campus route clears its roof envelope, preserves separation and surveys only its own floor', () => {
  assert.deepEqual(sites.map(site => site.name), ['Field Lab', 'Growing House'])
  assert.ok(plan.altitude >= 14)
  const flight = createCampusSurvey(plan, 12)
  const history = new Set([flight.status.stage])
  checkDocked(flight.poses)
  assert.ok(flight.canLaunch)
  flight.launch()
  for (let time = 0; time < 60; time += .05) {
    flight.advance(.05)
    history.add(flight.status.stage)
    for (let i = 0; i < flight.poses.length; i++) {
      const pose = flight.poses[i]
      assert.ok(pose.y >= yard.pads[i].y)
      if (Math.hypot(pose.x - yard.pads[i].x, pose.z - yard.pads[i].z) > .01) assert.ok(pose.y >= plan.altitude)
      for (const neighbor of flight.poses.slice(i + 1)) assert.ok(Math.hypot(pose.x - neighbor.x, pose.z - neighbor.z) >= 2.73)
    }
  }
  assert.deepEqual([...history], ['ready', 'launch', 'survey', 'return', 'charge', 'complete'])
  assert.deepEqual(flight.status.visited, sites.map(site => site.name))
  assert.equal(flight.status.charge, 100)
  checkDocked(flight.poses)
  const parked = structuredClone(flight.poses)
  flight.advance(20)
  assert.deepEqual(flight.poses, parked)
  flight.launch()
  assert.equal(flight.status.stage, 'launch')
  assert.deepEqual(flight.status.visited, [])
})

test('Recall returns the active aircraft from their current position and preserves unused pads', () => {
  for (const time of [1, 5]) {
    const flight = createCampusSurvey(plan, 4)
    flight.launch()
    flight.advance(time)
    assert.ok(flight.status.airborne <= 4)
    const beforeRecall = structuredClone(flight.poses)
    flight.recall()
    assert.deepEqual(flight.poses, beforeRecall)
    flight.advance(.04)
    flight.poses.forEach((pose, i) => assert.ok(Math.hypot(pose.x - beforeRecall[i].x, pose.y - beforeRecall[i].y, pose.z - beforeRecall[i].z) < .5))
    assert.deepEqual(flight.poses.slice(4), beforeRecall.slice(4))
    flight.advance(30)
    assert.deepEqual(flight.status, { stage: 'complete', charge: 100, airborne: 0, visited: [], target: undefined, returnReason: 'recall' })
    checkDocked(flight.poses)
  }
})

test('Energy admission preserves enough charge to get home if the next survey site is too far away', () => {
  const farSite = place('distant', 'Distant Station', 400, 13)
  const distant = surveySites([farSite], 0, 'yard', yard.apron)
  const flight = createCampusSurvey(planCampusSurvey(yard, [...sites, ...distant], [...nodes, farSite], new Map()), 8)
  flight.launch()
  for (let i = 0; i < 500 && flight.status.stage !== 'charge'; i++) flight.advance(.1)
  assert.equal(flight.status.stage, 'charge')
  assert.equal(flight.status.returnReason, 'reserve')
  assert.ok(flight.status.charge >= 16)
  assert.deepEqual(flight.status.visited, sites.map(site => site.name))
  assert.equal(createCampusSurvey(planCampusSurvey(yard, distant, [farSite], new Map()), 12).canLaunch, false)
})

test('A new flight yard leaves room for its apron and a covered apron prevents launch', () => {
  const flightPosition = newFlightYardPosition([place('lab', 'Lab at the world edge', 9998, 0)], 0)!
  assert.deepEqual(flightPosition, { x: 9973, z: 0, floor: 0 })
  const hangar = societyNode.parse({ ...place('hangar', 'Hangar', flightPosition.x, flightPosition.z), appearance: { asset: 'luma/flight-hangar' } })
  assert.ok(lumaGrounds([hangar, place('lab', 'Lab at the world edge', 9998, 0)]).flightYards.has('hangar'))
  const ceiling = place('ceiling', 'Overhead structure', yard.apron.x, yard.apron.z, 1)
  const covered = planCampusSurvey(yard, sites, [...nodes, ceiling], new Map())
  assert.ok(covered.launchBlocked)
  assert.equal(createCampusSurvey(covered, 12).canLaunch, false)
})

test('A blocked primary instrument site uses the rear stand without moving the charging pads', () => {
  const hangar = societyNode.parse({ ...place('hangar', 'Hangar', 0, 0), appearance: { asset: 'luma/flight-hangar' } })
  const plan = flightYardLayout(hangar.position!)
  const grounds = lumaGrounds([hangar, place('blocker', 'Maintenance office', 16.5, 8.6)])
  assert.ok(grounds.flightYards.has('hangar'))
  const station = grounds.weatherStations[0]
  assert.deepEqual({ x: station.x, z: station.z, floor: station.floor }, plan.weatherSites[1])
  assert.equal(grounds.garden.filter(part => part.asset === 'luma/survey-charge-pad').length, 12)
})

test('Wind changes travel time and charge, and strong wind holds the fleet on its pads', () => {
  const wind = flightConditions.breeze.wind
  assert.ok(groundSpeed(1, 0, wind) > groundSpeed(0, 1, wind))
  assert.ok(groundSpeed(0, 1, wind) > groundSpeed(-1, 0, wind))
  const eastbound = { ...plan, targets: [{ id: 'east', name: 'East lab', x: 25, z: 0 }] }
  const tailwind = createCampusSurvey(eastbound, 12, wind)
  const calm = createCampusSurvey(eastbound, 12, flightConditions.calm.wind)
  const held = createCampusSurvey(eastbound, 12, flightConditions.strong.wind)
  assert.equal(held.windHold, true)
  assert.equal(held.canLaunch, false)
  held.launch()
  held.advance(5)
  assert.equal(held.status.stage, 'ready')
  checkDocked(held.poses)

  assert.ok(tailwind.canLaunch)
  calm.launch()
  tailwind.launch()
  calm.advance(5)
  tailwind.advance(5)
  assert.ok(tailwind.poses[0].x > calm.poses[0].x)
  assert.ok(tailwind.status.charge < calm.status.charge)
  for (let i = 0; i < 600 && tailwind.status.stage !== 'charge'; i++) tailwind.advance(.05)
  assert.equal(tailwind.status.stage, 'charge')
  assert.deepEqual(tailwind.status.visited, ['East lab'])
  assert.ok(tailwind.status.charge >= 16, 'Return admission accounts for the headwind all the way back')
  checkDocked(tailwind.poses)
})

test('Survey and scout teams split sites, remain separated and land through the same apron', () => {
  const routes = { ...plan, targets: [
    { id: 'far', name: 'Hill lab', x: 66, z: 10 },
    { id: 'near', name: 'Courtyard', x: -29, z: 5 },
  ] }
  const fleet = createSurveyTeams(routes, flightConditions.breeze.wind)
  assert.equal(fleet.canLaunch, true)
  assert.equal(fleet.poses.filter(pose => pose.airframe === 'scout').length, 4)
  fleet.launch()
  fleet.advance(2)
  assert.equal(fleet.status.groups?.[0].airborne, 0, 'The lower bank waits for the upper bank to clear the apron')
  assert.equal(fleet.status.groups?.[1].airborne, 4)
  let simultaneous = false, held = false, distinctCharge = false
  for (let i = 0; i < 2400 && fleet.status.stage !== 'complete'; i++) {
    fleet.advance(.05)
    const [survey, scout] = fleet.status.groups!
    simultaneous ||= survey.stage === 'survey' && scout.stage === 'survey'
    distinctCharge ||= survey.stage === 'survey' && scout.stage === 'survey' && survey.charge !== scout.charge
    held ||= scout.holding
    for (const [index, a] of fleet.poses.entries()) for (const b of fleet.poses.slice(index + 1)) {
      assert.ok(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) >= 2.7, 'The two banks preserve their spacing through climb, crossing and landing')
    }
    if (survey.stage === 'charge') assert.ok(survey.charge >= 16)
    if (scout.stage === 'charge') assert.ok(scout.charge >= 16)
  }
  assert.ok(simultaneous, 'The two banks survey different sites at the same time')
  assert.ok(distinctCharge, 'Airframe consumption is tracked for each bank')
  assert.ok(held, 'The Scout bank waits until the lower return corridor is clear')
  assert.equal(fleet.status.stage, 'complete')
  assert.deepEqual(fleet.status.groups?.map(group => group.visited), [['Hill lab'], ['Courtyard']])
  assert.deepEqual(fleet.status.groups?.map(group => group.charge), [100, 100])
  checkDocked(fleet.poses)
})

test('A coordinated recall clears the apron queue even before the second bank launches', () => {
  const fleet = createSurveyTeams(plan, flightConditions.calm.wind)
  fleet.launch()
  fleet.advance(.7)
  fleet.recall()
  fleet.advance(60)
  assert.equal(fleet.status.stage, 'complete')
  assert.equal(fleet.status.groups?.[0].stage, 'ready')
  assert.equal(fleet.status.groups?.[1].returnReason, 'recall')
  assert.deepEqual(fleet.status.visited, [])
  checkDocked(fleet.poses)
  fleet.launch()
  fleet.advance(4)
  assert.ok(fleet.status.airborne > 4, 'A new sortie reopens the second bank')
  fleet.recall()
  fleet.advance(60)
  assert.equal(fleet.status.stage, 'complete')
  checkDocked(fleet.poses)
})

const relayRoute = { ...plan, targets: [
  { id: 'west', name: 'West greenhouse', x: -51, z: -8 },
  { id: 'south', name: 'South commons', x: 14, z: -28 },
] }

test('An airborne relay takes station before launch, carries both hops, and lands after the survey teams', () => {
  const flight = createSurveyRelay(relayRoute, flightConditions.breeze.wind)
  assert.equal(flight.canLaunch, true)
  assert.equal(flight.poses.filter(pose => pose.airframe === 'relay').length, 1)
  flight.launch()
  flight.advance(2)
  assert.equal(flight.status.relay?.phase, 'positioning')
  assert.deepEqual(flight.status.groups?.map(group => group.airborne), [0, 0, 1])
  let carriedTraffic = false
  for (let t = 2; t < 120 && flight.status.stage !== 'complete'; t += .05) {
    flight.advance(.05)
    const status: SurveyStatus = flight.status
    const { groups, relay } = status
    const [survey, scout, link] = groups!
    assert.equal(relay!.disconnected, 0)
    if (survey.airborne || scout.airborne) assert.equal(relay!.phase, 'online')
    if (relay!.viaRelay) {
      carriedTraffic = true
      assert.equal(flight.signals.filter(signal => signal.relayed).length, relay!.viaRelay + 1)
      assert.equal(flight.signals.length, relay!.viaRelay + relay!.direct + 1)
    }
    for (const [index, a] of flight.poses.entries()) for (const b of flight.poses.slice(index + 1)) {
      assert.ok(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) > 2.7)
    }
    if (link.stage === 'charge') {
      assert.equal(survey.airborne + scout.airborne, 0)
      assert.ok(link.charge >= 16)
    }
  }
  assert.ok(carriedTraffic)
  assert.equal(flight.status.stage, 'complete')
  assert.deepEqual(flight.status.visited, ['West greenhouse', 'South commons'])
  assert.deepEqual(flight.status.groups?.map(group => group.charge), [100, 100, 100])
  assert.equal(flight.signals.length, 0)
  checkDocked(flight.poses)
})

test('Relay loss recalls the teams, then permits a clean second sortie', () => {
  const flight = createSurveyRelay(relayRoute, flightConditions.calm.wind)
  flight.launch()
  for (let t = 0; t < 60 && !flight.status.relay?.viaRelay; t += .05) flight.advance(.05)
  assert.ok(flight.status.relay!.viaRelay > 0)
  const visits = flight.status.visited
  flight.interrupt()
  assert.equal(flight.status.relay?.phase, 'interrupted')
  assert.equal(flight.status.stage, 'return')
  assert.equal(flight.canRecall, false)
  assert.equal(flight.status.relay!.viaRelay, 0)
  assert.ok(flight.status.relay!.disconnected > 0)
  assert.equal(flight.signals.some(signal => signal.relayed), false)
  flight.advance(100)
  assert.equal(flight.status.stage, 'complete')
  assert.deepEqual(flight.status.visited, visits)
  assert.ok(flight.status.relay!.interrupted)
  checkDocked(flight.poses)
  flight.launch()
  assert.equal(flight.status.relay!.interrupted, false)
  flight.recall()
  flight.advance(100)
  assert.equal(flight.status.stage, 'complete')
  assert.deepEqual(flight.status.visited, [])
  checkDocked(flight.poses)
})

test('Relay mission admission rejects a loop beyond coverage without moving the aircraft', () => {
  const flight = createSurveyRelay({ ...relayRoute, targets: [...relayRoute.targets,
    { id: 'remote', name: 'Remote lab', x: 180, z: 0 }] }, flightConditions.calm.wind)
  assert.equal(flight.coverageGap, true)
  assert.equal(flight.canLaunch, false)
  flight.launch()
  flight.advance(8)
  assert.equal(flight.status.stage, 'ready')
  checkDocked(flight.poses)
})
