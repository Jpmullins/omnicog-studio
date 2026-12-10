import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import test from 'node:test'
import { Box3, Color, Matrix4, Mesh, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { fieldOperationsSize, lumaAssetFiles, publishedAssetMotion } from "@merocosm/worlds/shared/luma-assets"
import { siteKit } from "@merocosm/worlds/shared/luma-site-kit"
import { createEstuary, createLivingCampus, createOrchard, createSurveyCampus, createSurveyRange } from '../src/shared/survey-campus.js'
import { planWalkwayRoutes } from "@merocosm/worlds/shared/luma-pedestrian-route"
import type { SiteLayout } from '../src/shared/society.js'
import { campusLayout } from "@merocosm/worlds/ui/organization-landscape"
import { makeSiteInstances, requiredPlaceAssets, templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"
import { flightConditions } from "@merocosm/worlds/ui/luma-flight-weather"
import { createSectorSurvey, planSectorSurvey, planSurveyRange } from "@merocosm/worlds/ui/luma-sector-survey"
import { createCampusTram } from "@merocosm/worlds/ui/luma-tram-route"
import { createCampusSurvey, surveySites } from "@merocosm/worlds/ui/luma-campus-survey"
import { aerialSurveyStation, orchardScanner, samplingAssets, samplingId, samplingStation, samplingTargets, waterlineProfiler } from "@merocosm/worlds/ui/luma-survey-samples"

import { canalWaterCuts, onCanalWater, sitePropBounds } from "@merocosm/worlds/ui/luma-site-layout"
import { surveyFleetCapacities } from "@merocosm/worlds/ui/luma-survey-fleet"
import { flightAtlasAsset } from "@merocosm/worlds/ui/luma-flight-atlas"
import { surveyPadKey } from "@merocosm/worlds/ui/luma-flight-yard"
import type { SurveyDockMode } from "@merocosm/worlds/ui/luma-flight-yard"

const world = createSurveyCampus('LUMA Campus', 'sample-campus')
const places = world.nodes.slice(1)

test('The operations pavilion has matching arcade proportions and its own lighter overview', async () => {
  const exterior = 'luma/field-operations'
  const overview = 'luma/field-operations-overview'
  const [detail, simplified] = await Promise.all(([exterior, overview] as const).map(async id => {
    const bytes = await readFile('public/luma-assets/' + lumaAssetFiles[id])
    const model = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '')
    const box = new Box3().setFromObject(model.scene, true)
    assert.ok(Math.abs(box.min.y) < .001)
    const { width, depth, height } = fieldOperationsSize
    assert.ok(box.getSize(new Vector3()).distanceTo(new Vector3(width, height, depth)) < .004)
    let vertices = 0
    model.scene.traverse(object => { if (object instanceof Mesh) vertices += object.geometry.attributes.position.count })
    return vertices
  }))
  assert.ok(simplified < detail / 3)
  assert.ok((await stat('public/luma-thumbnails/field-operations.webp')).size > 1000)
  const empty = new Map()
  assert.ok(requiredPlaceAssets(places, empty, empty).has(exterior))
  assert.ok(requiredPlaceAssets(places, empty, empty, true).has(overview))
  assert.ok(requiredPlaceAssets([places.find(place => place.id === 'field-operations')!], empty, empty, false, true).has('luma/standing-console'))
})

test('The saved starter can run a two-yard survey and a working tram without a construction step', () => {
  const grounds = campusLayout(places, 'garden')!
  assert.equal(grounds.flightYards.get('flight-yard')?.pads.length, 12)
  assert.equal(grounds.flightYards.get('field-outpost')?.pads.length, 4)
  assert.equal(grounds.tramLines.length, 1)
  const reserved = [...grounds.footprints, ...grounds.aprons, ...grounds.walks, ...grounds.tramLines.map(tram => tram.track)]
  for (const prop of world.nodes[0].appearance!.sites![0].items) {
    const { width, depth } = siteKit[prop.asset]
    const [xSpan, zSpan] = prop.rotation % 2 ? [depth, width] : [width, depth]
    assert.ok(reserved.every(rect => Math.abs(rect.x - prop.x) >= (rect.width + xSpan)/2 ||
      Math.abs(rect.z - prop.z) >= (rect.depth + zSpan)/2), prop.id + ' leaves space for buildings and transport')
  }
  const main = { id: 'flight-yard', name: 'East flight yard', layout: grounds.flightYards.get('flight-yard')! }
  const west = { id: 'field-outpost', name: 'West field outpost', layout: grounds.flightYards.get('field-outpost')! }
  const stations = samplingTargets(world.nodes[0].appearance!.sites!)
  const surveyPlan = planSectorSurvey(main, west, places, places, new Map(), stations)!
  const fleet = createSectorSurvey(surveyPlan, flightConditions.breeze.wind)
  assert.ok(fleet.canLaunch)
  const tram = createCampusTram(grounds.tramLines[0])
  fleet.launch()
  tram.run()
  let bothActive = false, swept = false
  for (let time = 0; time < 100 && fleet.status.stage !== 'complete'; time += .05) {
    fleet.advance(.05)
    tram.advance(.05)
    bothActive ||= fleet.status.airborne === 16 && tram.status.phase === 'travelling'
    swept ||= fleet.samples.some(sample => sample.id === stations[0].id && sample.progress > 0 && sample.progress < 1)
  }
  assert.ok(bothActive)
  assert.ok(swept)
  const collector = surveyPlan.groups.find(group => group.sites.some(site => site.id === stations[0].id))!
  assert.deepEqual(fleet.samples, [{ id: stations[0].id, progress: 1, originPad: surveyPadKey(collector.plan.pads[0]) }])
  assert.equal(fleet.status.stage, 'complete')
  assert.equal(fleet.status.visited.length, surveyPlan.siteCount)
  assert.ok(fleet.status.groups?.every(group => group.visited.length > 0 && group.charge === 100))
  assert.ok(tram.status.arrivals > 0)
})

test('The living campus keeps its promenades clear and serves two sampling stations with 48 aircraft', () => {
  const habitat = createLivingCampus('Living campus', 'test-living-campus')
  const nodes = habitat.nodes.slice(1)
  const sites = habitat.nodes[0].appearance!.sites!
  const grounds = campusLayout(nodes, 'garden')!
  assert.equal(grounds.flightYards.size, 2)
  assert.equal(grounds.tramLines.length, 1)
  assert.equal(sites[0].items.length, 96)
  const reserved = [...grounds.footprints, ...grounds.aprons, ...grounds.walks, ...grounds.tramLines.map(line => line.track)]
  for (const prop of sites[0].items) {
    const { width, depth } = siteKit[prop.asset]
    const [spanX, spanZ] = prop.rotation % 2 ? [depth, width] : [width, depth]
    assert.ok(reserved.every(rect => Math.abs(rect.x - prop.x) >= (rect.width + spanX) / 2 ||
      Math.abs(rect.z - prop.z) >= (rect.depth + spanZ) / 2), prop.id + ' clears buildings and transport')
  }
  const tour = planWalkwayRoutes(sites)
  assert.equal(tour.endpoints.length, 3)
  const route = tour.route(tour.endpoints[0], tour.destinations(tour.endpoints[0])[0])!
  assert.ok(route.length > 23)
  const gate = sites[0].items.find(item => item.asset === 'luma/promenade-gate')!
  assert.ok(route.points.some((point, index) => index > 0 && point.z === gate.z && route.points[index - 1].z === gate.z &&
    point.x < gate.x && route.points[index - 1].x > gate.x))
  assert.equal(sites[0].items.filter(item => item.asset === 'luma/wind-rotor' || item.asset === 'luma/solar-canopy').length, 2)
  assert.equal(sites[0].items.filter(item => item.asset.startsWith('luma/meadow-')).length, 31)
  const [east, west] = [...grounds.flightYards].map(([id, layout]) => ({ id, name: nodes.find(node => node.id === id)!.name, layout }))
  const stations = samplingTargets(sites)
  const plan = planSectorSurvey(east, west, nodes, nodes, new Map(), stations)!
  assert.deepEqual(plan.groups.map(group => group.padCount), [24, 24])
  const fleet = createSectorSurvey(plan, flightConditions.breeze.wind)
  assert.ok(fleet.canLaunch)
  const tram = createCampusTram(grounds.tramLines[0])
  fleet.launch()
  tram.run()
  let crossed = false
  for (let seconds = 0; seconds < 100 && fleet.status.stage !== 'complete'; seconds += .1) {
    fleet.advance(.1)
    tram.advance(.1)
    crossed ||= fleet.status.airborne === 48 && tram.status.phase === 'travelling'
  }
  assert.ok(crossed)
  assert.equal(fleet.status.stage, 'complete')
  assert.equal(fleet.status.visited.length, 10)
  assert.deepEqual(fleet.samples.map(sample => sample.id).sort(), stations.map(station => station.id).sort())
  assert.ok(fleet.samples.every(sample => sample.progress === 1))
  assert.ok(fleet.docks.every(dock => dock.mode === 'ready' && dock.charge === 100))
  assert.ok(tram.status.arrivals > 0)
})

test('The survey range launches and recovers 96 drones with each team and calibration plot in its own sector', () => {
  const range = createSurveyRange('Survey range', 'test-range')
  const nodes = range.nodes.slice(1)
  const layouts = range.nodes[0].appearance!.sites!
  const grounds = campusLayout(nodes, 'garden')!
  const bases = [...grounds.flightYards].map(([id, layout]) => ({ id, name: nodes.find(node => node.id === id)!.name, layout }))
  const stations = samplingTargets(layouts)
  assert.equal(stations.length, 4)
  for (const { x, z } of stations) {
    assert.ok([...grounds.footprints, ...grounds.aprons].every(rect =>
      Math.abs(rect.x - x) > rect.width / 2 + 1.32 || Math.abs(rect.z - z) > rect.depth / 2 + 1.08))
  }
  const layout = planSurveyRange(bases, nodes, nodes, new Map(), stations)!
  assert.ok(layout.sectorsClear)
  assert.deepEqual(layout.groups.map(group => [group.padCount, group.sites.length]), Array.from({ length: 4 }, () => [24, 1]))
  assert.equal(new Set(layout.groups.flatMap(group => group.sites.map(site => site.id))).size, 4)
  const fleet = createSectorSurvey(layout, flightConditions.breeze.wind)
  assert.ok(fleet.canLaunch)
  assert.deepEqual(fleet.formations.map(({ id, poses }) => [id, poses.length]), bases.map(base => [base.id, 24]))
  assert.deepEqual(fleet.formations.flatMap(formation => formation.poses), fleet.poses)
  assert.deepEqual(fleet.formations.map(formation => formation.livery), ['apricot', 'celadon', 'glacier', 'iris'])
  assert.ok(fleet.formations.every(formation => formation.poses.every(pose => pose.livery === formation.livery)))
  const first = fleet.formations[0].poses[0]
  const groundHeight = first.y
  const overlapping = planSurveyRange([bases[0], { ...bases[1], layout: bases[0].layout }, ...bases.slice(2)], nodes, nodes, new Map(), stations)!
  assert.equal(overlapping.sectorsClear, false)
  assert.equal(createSectorSurvey(overlapping, flightConditions.calm.wind).canLaunch, false)
  assert.equal(createSectorSurvey(layout, flightConditions.strong.wind).canLaunch, false)
  fleet.launch()
  let allAirborne = false
  for (let seconds = 0; seconds < 60 && fleet.status.stage !== 'complete'; seconds += .1) {
    fleet.advance(.1)
    allAirborne ||= fleet.status.airborne === 96
    for (const [slot, pose] of fleet.poses.entries()) for (let other = (Math.floor(slot / 24) + 1) * 24; other < fleet.poses.length; other++) {
      const peer = fleet.poses[other]
      assert.ok(Math.hypot(peer.x - pose.x, peer.z - pose.z) > 2.9, 'aircraft from different sectors stay separated')
    }
  }
  assert.ok(allAirborne)
  assert.equal(first.y, groundHeight)
  assert.equal(first, fleet.poses[0], 'the camera receives the same live frames as the renderer')
  assert.equal(fleet.status.stage, 'complete')
  assert.equal(fleet.status.visited.length, 4)
  assert.deepEqual(fleet.samples.map(sample => sample.id).sort(), stations.map(station => station.id).sort())
  assert.ok(fleet.samples.every(sample => sample.progress === 1))
  assert.ok(fleet.docks.every(dock => dock.mode === 'ready' && dock.charge === 100))
  assert.ok(fleet.status.groups?.every((group, index) => group.livery === fleet.formations[index].livery))
})

test('Range gallery walkway aligns with the modeled deck and its atlas projects all four live formations', async () => {
  const range = createSurveyRange('Survey range gallery', 'test-range-gallery')
  const layouts = range.nodes[0].appearance!.sites!
  const nodes = range.nodes.slice(1)
  const path = planWalkwayRoutes(layouts)
  assert.equal(path.endpoints.length, 2)
  const route = path.route(path.endpoints[0], path.endpoints[1])!
  assert.ok(route.length > 22.4 && route.length < 22.9)
  assert.ok(route.points.some(point => point.x > -1 && point.x < 1 && point.z < -.45))

  const [shelter, { scene, animations }] = await Promise.all((['luma/range-gallery-shelter', flightAtlasAsset] as const).map(async id => {
    const bytes = await readFile('public/luma-assets/' + siteKit[id].file)
    return new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
  }))
  for (const [face, z] of [[0, 3.2], [2, -3.2]]) {
    const point = shelter.scene.getObjectByName(`GalleryWalkwayPort_${face}`)!.getWorldPosition(new Vector3())
    assert.ok(point.distanceTo(new Vector3(0, .235, z)) < .01)
  }
  assert.equal(animations[0].name, 'Four-formation flyover')
  assert.equal(animations[0].duration, 8)
  const library = new Map([[flightAtlasAsset, templatesForPlace(scene, animations, publishedAssetMotion(flightAtlasAsset))]] as const)
  const site = makeSiteInstances(layouts, library)
  const atlas = site.atlas!
  const grounds = campusLayout(nodes, 'garden')!
  const yards = [...grounds.flightYards].map(([id, layout]) => ({ id, name: id, layout }))
  const plan = planSurveyRange(yards, nodes, nodes, new Map(), samplingTargets(layouts))!
  const fleet = createSectorSurvey(plan, flightConditions.calm.wind)
  const flight = { ...fleet, report() {} }
  try {
    atlas.update(flight)
    const rest = structuredClone(atlas.status)
    assert.equal(rest.aircraft, 96)
    assert.equal(rest.markers, 4)
    assert.equal(rest.lifted, 0)
    assert.ok(rest.draws < 12)
    assert.equal(new Set(rest.formationPoints.map(({ x, z }) => [Math.sign(x), Math.sign(z)].join('/'))).size, 4)
    const marker = atlas.objects[0]
    const matrix = new Matrix4()
    marker.getMatrixAt(0, matrix)
    const parked = new Vector3().setFromMatrixPosition(matrix)
    fleet.launch()
    for (let step = 0; step < 80; step++) fleet.advance(.1)
    atlas.update(flight, false)
    assert.deepEqual(atlas.status, rest)
    atlas.update(flight)
    assert.equal(atlas.status.lifted, 4)
    assert.ok(atlas.status.maxLift > 8)
    assert.notDeepEqual(atlas.status.formationPoints, rest.formationPoints)
    marker.getMatrixAt(0, matrix)
    assert.ok(new Vector3().setFromMatrixPosition(matrix).y > parked.y + .16)
    for (let step = 0; fleet.status.stage !== 'complete' && step < 500; step++) fleet.advance(.1)
    assert.equal(fleet.status.stage, 'complete')
    atlas.update(flight)
    assert.deepEqual(atlas.status, rest)
    atlas.update(undefined)
    assert.equal(atlas.status.markers, 0)
    assert.equal(marker.count, 0)
  } finally { site.dispose() }
})

test('Turnaround bays clear the aprons and use each local yard’s dock state on the authored locker lenses', async () => {
  const range = createSurveyRange('Turnaround range', 'test-turnaround')
  const layouts = range.nodes[0].appearance!.sites!
  const grounds = campusLayout(range.nodes.slice(1), 'garden')!
  const yards = [...grounds.flightYards.values()].map(yard => yard.pads)
  const ids = ['luma/turnaround-shelter', 'luma/power-pack-locker', 'luma/turnaround-caddy'] as const
  const assets = new Set<string>(ids)
  const items = layouts[0].items.filter(item => assets.has(item.asset))
  assert.equal(items.length, 12)
  for (const item of items) {
    const bounds = sitePropBounds(item, 0)
    assert.ok([...grounds.aprons, ...grounds.footprints].every(rect =>
      Math.abs(rect.x - bounds.x) >= (rect.width + bounds.width) / 2 ||
      Math.abs(rect.z - bounds.z) >= (rect.depth + bounds.depth) / 2), `${item.id} clears buildings and launch pads`)
  }
  const library = new Map(await Promise.all(ids.map(async id => {
    const bytes = await readFile('public/luma-assets/' + lumaAssetFiles[id])
    const model = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
    return [id, templatesForPlace(model.scene, model.animations, publishedAssetMotion(id))] as const
  })))
  const upper = { ...items.find(item => item.asset === 'luma/power-pack-locker')!, id: 'unlinked' }
  const site = makeSiteInstances([{ floor: 0, items }, { floor: 1, items: [upper] }], library, 0)
  try {
    site.turnaround!.connect(yards)
    const modes: SurveyDockMode[] = ['ready', 'away', 'charge', 'standby']
    const docks = yards.flatMap((pads, index) => pads.map(pad => ({ pad, charge: 100, get mode() { return modes[index] } })))
    site.turnaround!.update(docks)
    assert.deepEqual(site.turnaround!.status, { lockers: 5, linked: 4, ready: 24, flight: 24, charge: 24 })
    const lens = site.objects.find(mesh => mesh.userData.turnaroundSignal === 'ready')!
    const color = (slot: number) => { const out = new Color(); lens.getColorAt(slot, out); return out.toArray() }
    const ready = color(0), dark = color(1)
    assert.notDeepEqual(ready, dark)
    assert.deepEqual(color(4), dark)
    site.highlightPart(items.find(item => item.asset === 'luma/power-pack-locker')!.id)
    assert.deepEqual(color(0), ready)
    modes[0] = 'return'
    modes[1] = 'ready'
    site.turnaround!.update(docks)
    assert.deepEqual(color(0), dark)
    assert.deepEqual(color(1), ready)
    assert.equal(site.lighting?.status.fixtures, 4)
    assert.equal(site.ambient?.status.count, 5)
    assert.equal(site.ambient?.status.mixers, 1)
    const lockerMeshes = site.objects.filter(mesh => mesh.userData.assetId === 'luma/power-pack-locker')
    assert.ok(lockerMeshes.length <= 24)
    const pose = new Matrix4()
    const rest = lockerMeshes.map(mesh => {
      mesh.getMatrixAt(0, pose)
      return new Vector3().setFromMatrixPosition(pose)
    })
    assert.ok(site.ambient?.update(2.5, true))
    const position = new Vector3()
    assert.ok(lockerMeshes.some((mesh, index) => {
      mesh.getMatrixAt(0, pose)
      return position.setFromMatrixPosition(pose).distanceTo(rest[index]) > .4
    }))
  } finally { site.dispose() }
})

test('The orchard keeps its rows clear of flight aprons and records both plots with a 48-drone survey', () => {
  const orchard = createOrchard('LUMA Orchard', 'test-orchard')
  const nodes = orchard.nodes.slice(1)
  const layouts = orchard.nodes[0].appearance!.sites!
  const grounds = campusLayout(nodes, 'garden')!
  const reserved = [...grounds.footprints, ...grounds.aprons, ...grounds.walks]
  const scenery = layouts[0].items
  assert.equal(scenery.filter(item => item.asset === 'luma/orchard-apricot' || item.asset === 'luma/orchard-blossom').length, 24)
  for (const item of scenery) {
    const { width, depth } = siteKit[item.asset]
    const [spanX, spanZ] = item.rotation % 2 ? [depth, width] : [width, depth]
    assert.ok(reserved.every(rect => Math.abs(rect.x - item.x) >= (rect.width + spanX) / 2 ||
      Math.abs(rect.z - item.z) >= (rect.depth + spanZ) / 2), item.id + ' clears buildings and aprons')
  }
  const [west, east] = [...grounds.flightYards].map(([id, layout]) => ({ id, name: nodes.find(node => node.id === id)!.name, layout }))
  const stations = samplingTargets(layouts)
  const plan = planSectorSurvey(west, east, nodes, nodes, new Map(), stations)!
  assert.ok(plan.sectorsClear)
  assert.deepEqual(plan.groups.map(group => group.padCount), [24, 24])
  assert.deepEqual(plan.groups.map(group => group.sites.filter(site => site.sampling).map(site => site.id)),
    stations.map(station => [station.id]))
  const treeTop = .03 + Math.max(siteKit['luma/orchard-apricot'].height, siteKit['luma/orchard-blossom'].height)
  assert.ok(plan.groups.every(group => group.plan.altitude > treeTop + 3))
  const fleet = createSectorSurvey(plan, flightConditions.breeze.wind)
  assert.ok(fleet.canLaunch)
  assert.deepEqual(surveyFleetCapacities(fleet.poses), { skylark: 48 })
  assert.ok(fleet.poses.every(pose => !pose.sensorAngle))
  fleet.launch()
  let formation = false, sweptLeft = false, sweptRight = false
  for (let t = 0; t < 65 && fleet.status.stage !== 'complete'; t += .1) {
    fleet.advance(.1)
    formation ||= fleet.status.airborne === 48
    sweptLeft ||= fleet.poses.some(pose => (pose.sensorAngle ?? 0) > .45)
    sweptRight ||= fleet.poses.some(pose => (pose.sensorAngle ?? 0) < -.45)
    if (!fleet.samples.some(sample => sample.progress < 1)) assert.ok(fleet.poses.every(pose => !pose.sensorAngle))
  }
  assert.ok(formation && sweptLeft && sweptRight)
  assert.deepEqual(fleet.samples, stations.map((station, index) => ({
    id: station.id, progress: 1, originPad: surveyPadKey(plan.groups[index].plan.pads[0]),
  })))
  assert.equal(fleet.status.stage, 'complete')
  assert.ok(fleet.docks.every(dock => dock.mode === 'ready' && dock.charge === 100))
})

test('The Estuary flies separate shoreline and dry-bank crews and records both instruments', () => {
  const estuary = createEstuary('LUMA Estuary', 'test-estuary')
  const nodes = estuary.nodes.slice(1), layouts = estuary.nodes[0].appearance!.sites!
  const cuts = canalWaterCuts(layouts)
  const grounds = campusLayout(nodes, 'garden', cuts)!
  const [west, east] = [...grounds.flightYards].map(([id, layout]) => ({ id, name: nodes.find(node => node.id === id)!.name, layout }))
  assert.equal(west.id, 'kingfisher-yard')
  assert.equal(east.id, 'headland-yard')
  const stations = samplingTargets(layouts)
  const profiler = stations.find(station => station.water)!
  assert.ok(profiler.name.includes('Waterline profiler'))
  assert.equal(onCanalWater(cuts, profiler.floor, profiler.x, profiler.z), false)
  assert.ok(onCanalWater(cuts, profiler.floor, profiler.x, 0))
  const occupied = [...grounds.footprints, ...grounds.aprons, ...grounds.walks]
  for (const item of layouts[0].items) {
    const bounds = sitePropBounds(item, 0)
    assert.ok(occupied.every(rect => Math.abs(rect.x - bounds.x) >= (rect.width + bounds.width) / 2 ||
      Math.abs(rect.z - bounds.z) >= (rect.depth + bounds.depth) / 2), item.id + ' clears buildings, aprons, and campus paths')
  }
  const plan = planSectorSurvey(west, east, nodes, nodes, new Map(), stations)!
  assert.ok(plan.sectorsClear)
  assert.deepEqual(plan.groups.map(group => group.sites.filter(site => site.sampling).map(site => site.id)),
    [[profiler.id], [stations.find(station => !station.water)!.id]])
  const fleet = createSectorSurvey(plan, flightConditions.breeze.wind)
  assert.ok(fleet.canLaunch)
  assert.deepEqual(surveyFleetCapacities(fleet.poses), { kingfisher: 24, survey: 24 })
  assert.deepEqual(fleet.status.groups?.map(group => group.airframe), ['kingfisher', 'survey'])
  fleet.launch()
  let peak = 0
  for (let t = 0; t < 90 && fleet.status.stage !== 'complete'; t += .1) {
    fleet.advance(.1)
    peak = Math.max(peak, fleet.status.airborne)
  }
  assert.equal(peak, 48)
  assert.deepEqual(new Set(fleet.samples.map(sample => sample.id)), new Set(stations.map(station => station.id)))
  assert.ok(fleet.samples.every(sample => sample.progress === 1))
  assert.ok(fleet.docks.every(dock => dock.mode === 'ready' && dock.charge === 100))
})

test('Survey instruments animate their own instance batches and keep independent status', async () => {
  const layouts: SiteLayout[] = [{ floor: 0, items: [
    { asset: aerialSurveyStation, id: 'aerial-1', x: 5, z: 8, rotation: 2 },
    { asset: samplingStation, id: 'field-1', x: 0, z: 0, rotation: 1 },
    { asset: aerialSurveyStation, id: 'aerial-2', x: 2, z: 2, rotation: 0 },
    { asset: orchardScanner, id: 'orchard-1', x: -7, z: 3, rotation: 3 },
    { asset: waterlineProfiler, id: 'water-1', x: -7, z: -3, rotation: 1 },
  ] }]
  const sources = await Promise.all(samplingAssets.map(async asset => {
    const bytes = await readFile('public/luma-assets/' + siteKit[asset].file)
    const model = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '')
    if (asset === aerialSurveyStation) assert.ok(model.animations.some(clip => clip.duration > 4))
    if (asset === orchardScanner) assert.ok(model.animations.some(clip => clip.name === 'Canopy sweep' && clip.duration === 4))
    if (asset === waterlineProfiler) assert.ok(model.animations.some(clip => clip.name === 'Waterline optical sweep' && clip.duration === 4))
    return [asset, templatesForPlace(model.scene)] as const
  }))
  const view = makeSiteInstances(layouts, new Map(sources))
  try {
    const aerial = view.objects.find(mesh => mesh.userData.surveyRotor && mesh.userData.assetId === aerialSurveyStation)!
    const field = view.objects.find(mesh => mesh.userData.surveyRotor && mesh.userData.assetId === samplingStation)!
    const orchard = view.objects.find(mesh => mesh.userData.surveyRotor && mesh.userData.assetId === orchardScanner)!
    const orchardLamp = view.objects.find(mesh => mesh.userData.surveyLamp && mesh.userData.assetId === orchardScanner)!
    const first = new Matrix4(), second = new Matrix4(), rest = new Matrix4(), actual = new Matrix4(), orchardRest = new Matrix4()
    orchard.getMatrixAt(0, orchardRest)
    assert.ok(view.showSamples([{ id: samplingId(0, 'orchard-1'), progress: .4 }], true))
    orchard.getMatrixAt(0, actual)
    assert.ok(!actual.equals(orchardRest))
    const color = new Color()
    orchardLamp.getColorAt(0, color)
    assert.equal(color.getHexString(), 'ffc475')
    view.showSamples([{ id: samplingId(0, 'orchard-1'), progress: .4 }], false)
    orchard.getMatrixAt(0, actual)
    assert.ok(actual.equals(orchardRest))
    view.showSamples([{ id: samplingId(0, 'orchard-1'), progress: 1 }], true)
    orchardLamp.getColorAt(0, color)
    assert.equal(color.getHexString(), '70efbe')
    const profiler = view.objects.find(mesh => mesh.userData.surveyRotor && mesh.userData.assetId === waterlineProfiler)!
    const waterLamp = view.objects.find(mesh => mesh.userData.surveyLamp && mesh.userData.assetId === waterlineProfiler)!
    const waterRest = new Matrix4()
    profiler.getMatrixAt(0, waterRest)
    view.showSamples([{ id: samplingId(0, 'water-1'), progress: .35 }], true)
    profiler.getMatrixAt(0, actual)
    assert.ok(!waterRest.equals(actual))
    waterLamp.getColorAt(0, color)
    assert.equal(color.getHexString(), 'ffc475')
    view.showSamples([{ id: samplingId(0, 'water-1'), progress: .35 }], false)
    profiler.getMatrixAt(0, actual)
    assert.ok(waterRest.equals(actual))
    view.showSamples([{ id: samplingId(0, 'water-1'), progress: 1 }], true)
    waterLamp.getColorAt(0, color)
    assert.equal(color.getHexString(), '70efbe')
    aerial.getMatrixAt(0, first); aerial.getMatrixAt(1, second); field.getMatrixAt(0, rest)
    assert.ok(view.showSamples([{ id: samplingId(0, 'aerial-2'), progress: .35 }, { id: samplingId(0, 'field-1'), progress: 1 }], true))
    aerial.getMatrixAt(0, actual); assert.ok(actual.equals(first))
    aerial.getMatrixAt(1, actual); assert.ok(!actual.equals(second))
    field.getMatrixAt(0, actual); assert.ok(actual.equals(rest))
    assert.deepEqual(view.samplingStats, { active: 1, recorded: 1 })
    view.showSamples([], true)
    aerial.getMatrixAt(1, actual); assert.ok(actual.equals(second))
    assert.deepEqual(view.samplingStats, { active: 0, recorded: 0 })
  } finally { view.dispose() }
})

test('Sampling uses the real observation leg and addresses the installed prop on its own floor', async () => {
  const layouts = [0, 2].map<SiteLayout>(floor => ({ floor, items: [
    { id: 'station', asset: samplingStation, x: 1, z: -4, rotation: 1 },
  ] }))
  const targets = samplingTargets(layouts)
  const pads = [{ x: 0, y: 0, z: 0, yaw: 0, floor: 0 }]
  const sites = surveySites([], 0, 'yard', { x: 0, z: 0 }, undefined, targets)
  assert.deepEqual(sites.map(site => site.id), [samplingId(0, 'station')])
  const fleet = createCampusSurvey({ pads, columns: 1, altitude: 10, targets: sites, launchBlocked: false,
    origin: { x: 0, z: 0, floor: 0, width: 1, depth: 1, assetWidth: 1 }, controller: { x: 0, z: 0, floor: 0 } }, 1)
  const bytes = await readFile('public/luma-assets/sampling-station.glb')
  const { scene } = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '')
  const view = makeSiteInstances(layouts, new Map([[samplingStation, templatesForPlace(scene)]]))
  try {
    const rotor = view.objects.find(mesh => mesh.userData.surveyRotor)!
    const lamp = view.objects.find(mesh => mesh.userData.surveyLamp)!
    const rest = new Matrix4(), upper = new Matrix4(), actual = new Matrix4()
    rotor.getMatrixAt(0, rest); rotor.getMatrixAt(1, upper)
    fleet.launch()
    assert.equal(fleet.samples.length, 0)
    for (let seconds = 0; !fleet.samples.length && seconds < 10; seconds += .05) fleet.advance(.05)
    fleet.advance(.42)
    assert.ok(fleet.samples[0].progress > 0 && fleet.samples[0].progress < 1)
    assert.equal(view.showSamples(fleet.samples, true), true)
    rotor.getMatrixAt(0, actual); assert.ok(!actual.equals(rest))
    rotor.getMatrixAt(1, actual); assert.ok(actual.equals(upper))
    assert.deepEqual(view.samplingStats, { active: 1, recorded: 0 })
    view.showSamples(fleet.samples, false)
    rotor.getMatrixAt(0, actual); assert.ok(actual.equals(rest))
    fleet.recall()
    assert.equal(fleet.samples.length, 0)
    view.showSamples(fleet.samples, true)
    assert.deepEqual(view.samplingStats, { active: 0, recorded: 0 })
    fleet.advance(100)
    fleet.launch()
    fleet.advance(100)
    view.showSamples(fleet.samples, true)
    assert.deepEqual(view.samplingStats, { active: 0, recorded: 1 })
    const color = new Color()
    lamp.getColorAt(0, color)
    assert.equal(color.getHexString(), '70efbe')
    lamp.getColorAt(1, color)
    assert.equal(color.getHexString(), 'ffffff')
    fleet.launch()
    assert.equal(fleet.samples.length, 0)
  } finally { view.dispose() }
})
