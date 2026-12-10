import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { AnimationMixer, Box3, DynamicDrawUsage, Matrix4, Mesh, Texture, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { lumaAssetFiles, publishedAssetMotion } from "@merocosm/worlds/shared/luma-assets"
import { createWindwardStation } from '../src/shared/survey-campus.js'
import { planWalkwayRoutes } from "@merocosm/worlds/shared/luma-pedestrian-route"
import { weatherStationClearance } from "@merocosm/worlds/ui/luma-flight-yard"
import { flightConditions } from "@merocosm/worlds/ui/luma-flight-weather"
import { makeWeatherStations } from "@merocosm/worlds/ui/luma-weather-station"
import { makeSiteInstances, templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"
import { campusLayout } from "@merocosm/worlds/ui/organization-landscape"
import { createCampusSurvey, planCampusSurvey } from "@merocosm/worlds/ui/luma-campus-survey"
import { samplingTargets } from "@merocosm/worlds/ui/luma-survey-samples"

test('The exported instrument floor mount, moving halves and material batches work in the runtime', async () => {
  const bytes = await readFile('public/luma-assets/' + lumaAssetFiles['luma/weather-station'])
  const { scene, animations } = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '')
  const animatedTracks = animations.flatMap(clip => clip.tracks.map(track => track.name))
  assert.ok(animatedTracks.includes('WeatherVane.quaternion'))
  assert.ok(animatedTracks.includes('AnemometerRotor.quaternion'))
  const bounds = new Box3().setFromObject(scene, true)
  assert.ok(Math.abs(bounds.min.y) < .001)
  const size = bounds.getSize(new Vector3())
  assert.ok(Math.max(size.x, size.z) < weatherStationClearance, 'The Blender station fits its reserved plot')
  assert.ok(size.y > 2.8 && size.y < 3.1)
  for (const name of ['WeatherVane', 'AnemometerRotor']) {
    const pivot = scene.getObjectByName(name)!
    for (const rotation of [Math.PI / 4, Math.PI / 2, Math.PI, Math.PI * 1.5]) {
      pivot.rotation.y = rotation
      const { min, max } = bounds.setFromObject(scene, true)
      assert.ok(Math.max(Math.abs(min.x), Math.abs(max.x), Math.abs(min.z), Math.abs(max.z)) < weatherStationClearance / 2)
    }
    pivot.rotation.y = 0
  }
  let entities = 0
  scene.traverse(node => { if (node instanceof Mesh) entities++ })
  assert.ok(entities <= 18, 'Material batches preserve the two real pivots without separate draws for every manufactured part')
  for (const name of ['AnemometerRotor', 'WeatherVane']) assert.ok(scene.getObjectByName(name)?.children.length)

  const stations = makeWeatherStations(scene, [{ owner: 'yard', x: 14, z: 23, floor: 2, rotation: Math.PI / 2, width: 2, depth: 2 }])
  const mounted = stations.group.children[0]
  const vane = mounted.getObjectByName('WeatherVane')!
  const rotor = mounted.getObjectByName('AnemometerRotor')!
  try {
    assert.deepEqual(mounted.position.toArray(), [14, 14.03, 23])
    const breeze = flightConditions.breeze.wind
    stations.update(.2, breeze, true)
    assert.ok(rotor.rotation.y > 0)
    stations.update(.1, flightConditions.crosswind.wind, true)
    const previous = rotor.rotation.y
    stations.update(.5, breeze, false)
    assert.equal(rotor.rotation.y, previous, 'Reduced motion leaves the cups still')
    assert.ok(vane.getWorldDirection(new Vector3()).distanceTo(new Vector3(-1, 0, 0)) < .001)
    stations.update(1, flightConditions.calm.wind, true)
    assert.equal(rotor.rotation.y, previous, 'Calm air leaves the cups still')
  } finally {
    stations.dispose()
  }
})

test('Windward’s packed fabric, reel, optics and eight tether sections stay attached through the exported motion', async () => {
  const aero = 'luma/windward-aerostat'
  const seat = 'luma/windward-observation-seat'
  const bytes = await readFile('public/luma-assets/' + lumaAssetFiles[aero])
  const data = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)))
  const cloth = data.materials.filter((material: { name: string; normalTexture?: object }) =>
    /woven|envelope gore|envelope$/.test(material.name) && material.normalTexture)
  assert.ok(cloth.length >= 3)
  assert.ok(data.images.every((image: { bufferView?: number }) => Number.isInteger(image.bufferView)))
  const loader = new GLTFLoader().register(() => ({ name: 'Test texture bindings', loadTexture: async () => new Texture() }))
  const { scene, animations: [clip] } = await loader.parseAsync(Uint8Array.from(bytes).buffer, '')
  assert.equal(clip.name, 'Tether and instrument drift')
  assert.equal(clip.duration, 10)
  const guide = scene.getObjectByName('WindwardGuide')!
  const eye = scene.getObjectByName('WindwardTowEye')!
  const hull = scene.getObjectByName('WindwardEnvelope')!
  const reel = scene.getObjectByName('WindwardCapstan')!
  const optics = scene.getObjectByName('WindwardOptics')!
  const sections = Array.from({ length: 8 }, (_, index) => scene.getObjectByName('WindwardTether0' + (index + 1))!)
  const parked = hull.getWorldPosition(new Vector3())
  const reelRest = reel.quaternion.clone(), opticsRest = optics.quaternion.clone()
  const mixer = new AnimationMixer(scene)
  mixer.clipAction(clip).play()
  let greatestSway = 0, reelTurn = 0, lensTurn = 0
  for (const time of [0, .79, 1.56, 2.44, 3.11, 4.56, 5.77, 7.25, 8.62, 9.82, 10]) {
    mixer.setTime(time)
    scene.updateMatrixWorld(true)
    let current = guide.getWorldPosition(new Vector3())
    for (const section of sections) {
      assert.ok(section.getWorldPosition(new Vector3()).distanceTo(current) < .004)
      current = section.localToWorld(new Vector3(0,1,0))
    }
    assert.ok(current.distanceTo(eye.getWorldPosition(new Vector3())) < .004)
    greatestSway = Math.max(greatestSway, hull.getWorldPosition(new Vector3()).distanceTo(parked))
    reelTurn = Math.max(reelTurn, reel.quaternion.angleTo(reelRest))
    lensTurn = Math.max(lensTurn, optics.quaternion.angleTo(opticsRest))
  }
  assert.ok(greatestSway > .7 && reelTurn > .1 && lensTurn > .3)
  assert.ok(hull.getWorldPosition(new Vector3()).distanceTo(parked) < .001)
  mixer.stopAllAction()

  const seatBytes = await readFile('public/luma-assets/' + lumaAssetFiles[seat])
  const bench = await loader.parseAsync(Uint8Array.from(seatBytes).buffer, '')
  assert.equal(bench.animations[0].tracks.filter(track => /^WindwardSeatVane/.test(track.name)).length, 7)
  const [root] = createWindwardStation('Windward', 'test-windward-rigs').nodes
  const layout = root.appearance!.sites!
  const library = new Map([
    [aero, templatesForPlace(scene, [clip], publishedAssetMotion(aero))],
    [seat, templatesForPlace(bench.scene, bench.animations, publishedAssetMotion(seat))],
  ] as const)
  const props = makeSiteInstances(layout, library)
  try {
    const ambient = props.ambient!
    assert.equal(ambient.status.count, 2)
    assert.equal(ambient.status.mixers, 2)
    const mesh = props.objects.find(object => object.userData.assetId === aero && object.instanceMatrix.usage === DynamicDrawUsage)!
    const initial = new Matrix4()
    mesh.getMatrixAt(0, initial)
    assert.ok(ambient.update(2.44, true))
    const moved = new Matrix4()
    mesh.getMatrixAt(0, moved)
    assert.ok(!moved.equals(initial))
    assert.equal(ambient.update(.5, false), false)
    assert.equal(ambient.status.seconds, 2.44)
  } finally { props.dispose() }
})

test('Windward’s meadow walk and twelve-drone calibration survey are usable together', () => {
  const [root, ...places] = createWindwardStation('Windward', 'test-windward').nodes
  const sites = root.appearance!.sites!
  assert.equal(sites[0].items.length, 34)
  const route = planWalkwayRoutes(sites)
  assert.equal(route.endpoints.length, 2)
  assert.ok(route.route(route.endpoints[0], route.endpoints[1])!.length > 24)
  const field = campusLayout(places, 'garden')!
  const yard = field.flightYards.get('windward-yard')!
  const plan = planCampusSurvey(yard, samplingTargets(sites), places, new Map())
  const survey = createCampusSurvey(plan, 12, flightConditions.crosswind.wind)
  assert.ok(survey.canLaunch)
  survey.launch()
  let reachedFormation = false
  for (let step = 0; step < 500 && survey.status.stage !== 'complete'; step++) {
    survey.advance(.1)
    reachedFormation ||= survey.status.airborne === 12
    assert.ok(survey.poses.every(pose => pose.x > 8), 'The calibration formation stays east of the tether')
  }
  assert.ok(reachedFormation)
  assert.equal(survey.status.stage, 'complete')
  assert.equal(survey.samples.length, 1)
  assert.ok(survey.docks.every(dock => dock.mode === 'ready'))
})
