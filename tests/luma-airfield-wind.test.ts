import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { AnimationMixer, Matrix4, Mesh, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { lumaAssetFiles } from "@merocosm/worlds/shared/luma-assets"
import { createSurveyRange, createWindwardStation } from '../src/shared/survey-campus.js'
import { siteKit } from "@merocosm/worlds/shared/luma-site-kit"
import { stampSitePreset } from "@merocosm/worlds/shared/luma-site-presets"
import { airfieldWindAssets, isAirfieldWindAsset } from "@merocosm/worlds/ui/luma-airfield-wind"
import type { AirfieldWindAsset } from "@merocosm/worlds/ui/luma-airfield-wind"
import { flightConditions } from "@merocosm/worlds/ui/luma-flight-weather"
import { flightYardLayout, surveyPadWidth } from "@merocosm/worlds/ui/luma-flight-yard"
import { makeSiteInstances, retainPlaceLibrary, templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"
import type { PlaceLibrary } from "@merocosm/worlds/ui/organization-place-models"

const windsock = 'luma/airfield-windsock'
const streamers = 'luma/airfield-streamers'
const dial = 'luma/airfield-wind-dial'
const load = async (asset: AirfieldWindAsset) => {
  const data = await readFile('public/luma-assets/' + lumaAssetFiles[asset])
  return new GLTFLoader().parseAsync(Uint8Array.from(data).buffer, '')
}

test('The authored wind loops animate the fabric shape keys and the instrument pivots', async () => {
  for (const asset of [windsock, streamers, dial] as const) {
    const { scene, animations: [clip] } = await load(asset)
    const { pivot, cloth } = airfieldWindAssets[asset]
    const anchor = scene.getObjectByName(pivot)!
    assert.equal(clip.name, airfieldWindAssets[asset].clip)
    assert.equal(clip.duration, 5)
    const surfaces: Mesh[] = []
    anchor.traverse(node => { if (node instanceof Mesh && node.morphTargetInfluences?.length) surfaces.push(node) })
    assert.equal(surfaces.length > 0, cloth)
    assert.ok(surfaces.every(mesh => ['Drape', 'Billow', 'Tuck'].every(name => Object.hasOwn(mesh.morphTargetDictionary!, name))))
    const mixer = new AnimationMixer(scene)
    mixer.clipAction(clip).play()
    mixer.setTime(0)
    const still = anchor.quaternion.clone()
    mixer.setTime(1.1)
    assert.ok(anchor.quaternion.angleTo(still) > .16)
    assert.ok(surfaces.every(mesh => mesh.morphTargetInfluences!.some(weight => weight > .2)))
    mixer.setTime(4.9999)
    assert.ok(anchor.quaternion.angleTo(still) < .003)
  }
})

test('The same simulated wind sets the heading of rotated instances, the wind dial and the fabric drape', async () => {
  const library: PlaceLibrary = new Map(await Promise.all(([windsock, streamers, dial] as const).map(async asset => {
    const { scene, animations } = await load(asset)
    return [asset, templatesForPlace(scene, animations, { rigClip: airfieldWindAssets[asset].clip, preciseBounds: true })] as const
  })))
  const release = retainPlaceLibrary(library)
  const items = stampSitePreset('airfield-wind-strip', 0, 0, 0, 'airfield', 10)!
  const site = makeSiteInstances([{ floor: 0, items }], library)
  try {
    const wind = site.airfieldWind!
    assert.deepEqual([wind.status.masts, wind.status.streamers, wind.status.dials], [1, 2, 1])
    const ribbons = site.objects.find(mesh => mesh.userData.assetId === streamers && mesh.morphTexture !== null)!
    const pose = new Matrix4(), direction = new Vector3()
    const shapeWeights = new Mesh(ribbons.geometry)
    ribbons.getMorphAt(0, shapeWeights)
    assert.deepEqual(shapeWeights.morphTargetInfluences, [1, 0, 0])
    const gaugeParts = site.objects.filter(mesh => mesh.userData.assetId === dial)
    const gaugeRest = gaugeParts.map(mesh => { const matrix = new Matrix4(); mesh.getMatrixAt(0, matrix); return matrix })
    assert.ok(wind.update(0, flightConditions.crosswind.wind, false))
    for (let slot = 0; slot < ribbons.count; slot++) {
      ribbons.getMatrixAt(slot, pose)
      direction.setFromMatrixColumn(pose, 2).normalize()
      assert.ok(direction.z < -.999)
      ribbons.getMorphAt(slot, shapeWeights)
      assert.ok(Math.abs(shapeWeights.morphTargetInfluences![0] - (1 - 4.8 / 8.5)) < 1e-6)
    }
    assert.ok(gaugeParts.some((mesh, index) => { mesh.getMatrixAt(0, pose); return !pose.equals(gaugeRest[index]) }))
    assert.ok(wind.update(.1, flightConditions.strong.wind, true))
    assert.ok(wind.status.speed > 4.8 && wind.status.speed < flightConditions.strong.wind.speed)
    assert.notEqual(wind.status.flutter, 0)
    assert.ok(wind.update(.1, flightConditions.strong.wind, false))
    assert.equal(wind.status.fill, 1)
    assert.equal(wind.status.flutter, 0)
    const stoppedAt = wind.status.seconds
    assert.equal(wind.update(.1, flightConditions.strong.wind, false), false)
    assert.equal(wind.status.seconds, stoppedAt)
  } finally { site.dispose(); release() }
})

test('The wind kits in Windward and Survey Range sit outside the charging-pad rows', () => {
  for (const [create, limit] of [[createWindwardStation, 4], [createSurveyRange, 4]] as const) {
    const world = create('LUMA wind test', 'wind-safety-test')
    const pads = world.nodes.flatMap(node => {
      const asset = node.appearance?.asset
      if (!node.position || (asset !== 'luma/flight-hangar' && asset !== 'luma/survey-hub')) return []
      return flightYardLayout(node.position, node.appearance?.rotation, asset === 'luma/flight-hangar' ? 'hangar' : 'hub').pads
    })
    const items = world.nodes[0].appearance!.sites![0].items.filter(item => isAirfieldWindAsset(item.asset))
    assert.equal(items.length, limit)
    for (const item of items) {
      const shape = siteKit[item.asset]
      const clearance = Math.max(shape.width, shape.depth) / 2 + surveyPadWidth / 2
      assert.ok(pads.every(pad => Math.hypot(item.x - pad.x, item.z - pad.z) > clearance), item.id)
    }
  }
})
