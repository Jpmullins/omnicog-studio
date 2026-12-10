import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { AnimationMixer, Box3, DynamicDrawUsage, Matrix4, Texture, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { lumaAssetFiles } from "@merocosm/worlds/shared/luma-assets"
import { createSurveyRange } from '../src/shared/survey-campus.js'
import { sitePropBounds } from "@merocosm/worlds/ui/luma-site-layout"
import { surveyPadKey } from "@merocosm/worlds/ui/luma-flight-yard"
import type { SurveyDockMode } from "@merocosm/worlds/ui/luma-flight-yard"
import { inspectionClip, returnScanner } from "@merocosm/worlds/ui/luma-survey-receiving"
import { campusLayout } from "@merocosm/worlds/ui/organization-landscape"
import { makeSiteInstances, templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"

async function loadScanner() {
  const bytes = await readFile('public/luma-assets/' + lumaAssetFiles[returnScanner])
  const json = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)))
  const loader = new GLTFLoader().register(() => ({ name: 'Test texture bindings', loadTexture: async () => new Texture() }))
  const { scene, animations: [clip] } = await loader.parseAsync(Uint8Array.from(bytes).buffer, '')
  return { scene, clip, json }
}

test('The exported scanner keeps its packed readout and the tray, bridge and optical head move in order', async () => {
  const { scene, clip, json } = await loadScanner()
  assert.equal(clip.name, inspectionClip)
  assert.equal(clip.duration, 8.5)
  assert.equal(json.meshes.length, 4, 'One rigid batch for the housing and for each moving part')
  assert.ok(json.images.some((image: { bufferView?: number; name: string }) =>
    Number.isInteger(image.bufferView) && image.name === 'Survey cassette inspection artwork'))
  assert.ok(json.materials.some((material: { emissiveTexture?: unknown }) => material.emissiveTexture))
  const bounds = new Box3().setFromObject(scene, true)
  assert.ok(Math.abs(bounds.min.y) < .002)
  const tray = scene.getObjectByName('ReceivingCassetteTray')!
  const bridge = scene.getObjectByName('ReceivingScanBridge')!
  const head = scene.getObjectByName('ReceivingOpticalHead')!
  assert.equal(head.parent, bridge)
  const mixer = new AnimationMixer(scene)
  mixer.clipAction(clip).play()
  mixer.setTime(0)
  const opened = tray.position.z, bridgeHome = bridge.position.z, headHome = head.position.y
  mixer.setTime(2.2)
  assert.ok(opened - tray.position.z > .7)
  assert.equal(bridge.position.z, bridgeHome)
  mixer.setTime(4.55)
  assert.ok(bridge.position.z - bridgeHome > .8)
  assert.ok(headHome - head.position.y > .13)
  mixer.setTime(clip.duration)
  assert.equal(tray.position.z, opened)
  assert.equal(bridge.position.z, bridgeHome)
  assert.equal(head.position.y, headHome)
})

test('Each Range scanner moves only for its own landed samples and keeps its pose during Reduce Motion', async () => {
  const { scene, clip } = await loadScanner()
  const [root, ...places] = createSurveyRange('Range receiving', 'test-receiving').nodes
  const layouts = root.appearance!.sites!
  const stations = layouts.flatMap(({ floor, items }) => items.filter(item => item.asset === returnScanner)
    .map(item => sitePropBounds(item, floor)))
  const grounds = campusLayout(places, 'garden')!
  assert.equal(stations.length, 4)
  for (const station of stations) assert.ok([...grounds.aprons, ...grounds.footprints].every(rect =>
    Math.abs(station.x - rect.x) >= (station.width + rect.width) / 2 ||
    Math.abs(station.z - rect.z) >= (station.depth + rect.depth) / 2))

  const yards = [...grounds.flightYards.values()].map(yard => yard.pads)
  const modes: SurveyDockMode[] = ['away', 'away', 'away', 'away']
  const docks = yards.flatMap((pads, index) => pads.map(pad => ({ pad, charge: 80, get mode() { return modes[index] } })))
  const samples = yards.map((pads, index) => ({ id: 'plot-' + index, progress: 1, originPad: surveyPadKey(pads[0]) }))
  const site = makeSiteInstances(layouts, new Map([[returnScanner, templatesForPlace(scene, [clip], { rigClip: inspectionClip, preciseBounds: true })]]))
  const receiving = site.receiving!
  const meshes = site.objects.filter(mesh => mesh.instanceMatrix.usage === DynamicDrawUsage)
  const matrices = (slot: number) => meshes.map(mesh => {
    const matrix = new Matrix4()
    mesh.getMatrixAt(slot, matrix)
    return matrix.toArray()
  })
  try {
    receiving.connect(yards)
    assert.equal(receiving.status.linked, 4)
    assert.ok(meshes.length > 0 && meshes.every(mesh => mesh.count === 4))
    const rest = modes.map((_, slot) => matrices(slot))
    assert.equal(receiving.update(2.25, true, docks, samples), false)
    modes[0] = 'charge'
    assert.equal(receiving.update(2.25, true, docks, samples), true)
    assert.equal(receiving.status.active, 1)
    assert.notDeepEqual(matrices(0), rest[0])
    assert.deepEqual(matrices(1), rest[1])
    const scanning = matrices(0)
    assert.equal(receiving.update(1, false, docks, samples), false)
    assert.deepEqual(matrices(0), scanning)

    modes[1] = 'ready'
    receiving.update(3.4, true, docks, samples)
    assert.equal(receiving.status.active, 2)
    assert.notDeepEqual(matrices(1), rest[1])
    assert.deepEqual(matrices(2), rest[2])
    receiving.update(8.5, true, docks, samples)
    assert.equal(receiving.status.completed, 2)
    assert.equal(receiving.status.active, 0)
    receiving.update(3, true, docks, samples)
    assert.equal(receiving.status.completed, 2, 'An already accepted sample does not restart the scanner')

    modes[2] = 'ready'
    assert.equal(receiving.update(2.3, true, docks, [{ ...samples[2], progress: .6 }]), false)
    assert.deepEqual(matrices(2), rest[2])
    receiving.update(3, true, docks, [samples[0]])
    assert.equal(receiving.status.active, 1, 'The same plot may be delivered on a later survey after the samples reset')
  } finally { site.dispose() }
})
