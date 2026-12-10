import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Matrix4 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { lumaAssetFiles } from "@merocosm/worlds/shared/luma-assets"
import { createWindwardStation } from '../src/shared/survey-campus.js'
import { campusSurveyLoopLimit, planCampusSurvey, surveySites } from "@merocosm/worlds/ui/luma-campus-survey"
import { flightConditions } from "@merocosm/worlds/ui/luma-flight-weather"
import { flightYardLayout } from "@merocosm/worlds/ui/luma-flight-yard"
import { createSurveyRelay } from "@merocosm/worlds/ui/luma-survey-relay"
import { samplingTargets } from "@merocosm/worlds/ui/luma-survey-samples"
import { nearestSurveyUplink, surveyUplinkAsset, surveyUplinkClip } from "@merocosm/worlds/ui/luma-survey-uplink"
import { makeSiteInstances, retainPlaceLibrary, templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"
import type { PlaceLibrary } from "@merocosm/worlds/ui/organization-place-models"

test('Windward routes the simulated uplink through its Blender tracking station and recovers after loss of the link', async () => {
  const world = createWindwardStation('Uplink exercise', 'uplink-exercise')
  const layouts = world.nodes[0].appearance!.sites!
  const hangar = world.nodes[1]
  const yard = flightYardLayout(hangar.position!, hangar.appearance?.rotation)
  const targets = surveySites(world.nodes.slice(1), 0, hangar.id, yard.apron, undefined, samplingTargets(layouts))
  const plan = planCampusSurvey(yard, targets.slice(0, campusSurveyLoopLimit), world.nodes.slice(1), new Map())
  const station = nearestSurveyUplink(layouts, plan.controller)!
  assert.equal(station.id, 'windward-uplink')
  assert.equal(nearestSurveyUplink(layouts, { ...plan.controller, floor: 1 }), undefined)
  assert.equal(nearestSurveyUplink(layouts, { ...plan.controller, x: station.x + 25 }), undefined)

  const glb = await readFile('public/luma-assets/' + lumaAssetFiles[surveyUplinkAsset])
  const { scene, animations } = await new GLTFLoader().parseAsync(Uint8Array.from(glb).buffer, '')
  const clip = animations.find(clip => clip.name === surveyUplinkClip)!
  assert.equal(clip.duration, 10)
  assert.equal(scene.getObjectByName('UplinkElevation')?.parent?.name, 'UplinkAzimuth')
  for (const node of ['UplinkAzimuth', 'UplinkElevation', 'UplinkStatus']) {
    assert.ok(clip.tracks.some(track => track.name === node + '.quaternion'))
  }
  const library: PlaceLibrary = new Map([[surveyUplinkAsset,
    templatesForPlace(scene, animations, { rigClip: surveyUplinkClip, preciseBounds: true })]])
  const release = retainPlaceLibrary(library)
  const item = layouts[0].items.find(item => item.id === station.id)!
  const other = { ...item, rotation: 1 }
  const site = makeSiteInstances([...layouts, { floor: 1, items: [other] }], library)
  try {
    const view = site.surveyUplink!
    const parts = site.objects.filter(mesh => mesh.userData.assetId === surveyUplinkAsset)
    function at(slot: number) {
      return parts.map(mesh => {
        const matrix = new Matrix4()
        mesh.getMatrixAt(slot, matrix)
        return matrix.toArray()
      })
    }
    const flight = createSurveyRelay(plan, flightConditions.breeze.wind, station)
    assert.ok(flight.canLaunch)
    view.update(0, flight.uplink, false)
    const idle = at(0), upstairs = at(1)
    flight.launch()
    for (let i = 0; i < 680 && flight.status.relay!.viaRelay === 0; i++) {
      flight.advance(.05)
      view.update(.05, flight.uplink, true)
    }
    assert.ok(flight.status.relay!.viaRelay > 0)
    assert.deepEqual(flight.signals[0].from, station)
    assert.equal(flight.signals[0].to, flight.uplink!.relay)
    const live = flight.uplink!
    view.update(0, live, false)
    const heading = Math.atan2(live.relay.x - station.x, live.relay.z - station.z)
    const elevation = Math.atan2(live.relay.y - station.y, Math.hypot(live.relay.x - station.x, live.relay.z - station.z))
    assert.ok(Math.abs(view.status.azimuth - heading) < 1e-8)
    assert.ok(Math.abs(view.status.elevation - elevation) < 1e-8)
    assert.equal(view.status.phase, 'online')
    assert.notDeepEqual(at(0), idle)
    assert.deepEqual(at(1), upstairs)

    flight.interrupt()
    assert.equal(flight.status.relay?.viaRelay, 0)
    view.update(0, flight.uplink, false)
    assert.equal(view.status.phase, 'interrupted')
    assert.equal(view.status.elevation, .18)
    assert.notDeepEqual(at(0), idle)
    for (let i = 0; i < 1000 && flight.status.stage !== 'complete'; i++) flight.advance(.05)
    view.update(0, flight.uplink, false)
    assert.equal(view.status.phase, 'complete')
    assert.deepEqual(at(0), idle)
    assert.equal(flight.signals.length, 0)
  } finally { site.dispose(); release() }
})
