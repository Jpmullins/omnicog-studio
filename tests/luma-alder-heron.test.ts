import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { AnimationMixer, Matrix4, Mesh, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { lumaAssetFiles } from "@merocosm/worlds/shared/luma-assets"
import { stampSitePreset } from "@merocosm/worlds/shared/luma-site-presets"
import { createAlderCanopy, createAlderRun } from '../src/shared/survey-campus.js'
import { alderHeron, heronClip, heronPreview, heronShelf } from "@merocosm/worlds/ui/luma-alder-herons"
import { makeSiteInstances, retainPlaceLibrary, templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"
import type { PlaceLibrary } from "@merocosm/worlds/ui/organization-place-models"

async function load(asset: typeof alderHeron | typeof heronShelf) {
  const bytes = await readFile('public/luma-assets/' + lumaAssetFiles[asset])
  return new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
}

test('The Blender heron takes a planted step, bends its neck, strikes and resets its pose', async () => {
  const { scene, animations: [clip] } = await load(alderHeron)
  assert.equal(clip.name, heronClip)
  assert.equal(clip.duration, 10)
  const mixer = new AnimationMixer(scene)
  mixer.clipAction(clip).play()
  const left = scene.getObjectByName('HeronLeftFoot')!
  const right = scene.getObjectByName('HeronRightFoot')!
  const point = scene.getObjectByName('HeronBeakTip')!
  const morphs: Mesh[] = []
  scene.traverse(node => {
    if (node instanceof Mesh && node.morphTargetDictionary?.Strike !== undefined) morphs.push(node)
  })
  assert.ok(morphs.length > 0)

  mixer.setTime(0)
  const resting = left.getWorldPosition(new Vector3())
  const planted = right.getWorldPosition(new Vector3())
  const alert = point.getWorldPosition(new Vector3())
  mixer.setTime(.82)
  assert.ok(left.getWorldPosition(new Vector3()).y > resting.y + .060)
  assert.ok(right.getWorldPosition(new Vector3()).distanceTo(planted) < .002)
  mixer.setTime(4.92)
  const strike = point.getWorldPosition(new Vector3())
  assert.ok(strike.y < .02 && strike.z > alert.z + .6)
  assert.ok(morphs.some(mesh => mesh.morphTargetInfluences![mesh.morphTargetDictionary!.Strike] > .8))
  mixer.setTime(9.999)
  assert.ok(point.getWorldPosition(new Vector3()).distanceTo(alert) < .01)
  assert.ok(right.getWorldPosition(new Vector3()).distanceTo(planted) < .004)
})

test('Each rotated shallows layout can host a heron, and both Alder starters include one', () => {
  for (const turn of [0, 1, 2, 3] as const) {
    const items = stampSitePreset(heronPreview, turn, 14.6, -4.31, 'shallows', 3)!
    assert.equal(items.length, 3)
    assert.equal(items.find(item => item.asset === heronShelf)?.rotation, turn)
  }
  for (const build of [createAlderRun, createAlderCanopy]) {
    const sites = build('Alder', 'alder-heron-placement').nodes[0].appearance!.sites!
    assert.equal(sites.flatMap(({ items }) => items).filter(({ asset }) => asset === heronShelf).length, 1)
  }
})

test('The placed bird stirs the water at its beak, releases the ripple, and reuses nearby animation slots', async () => {
  const library: PlaceLibrary = new Map()
  for (const asset of [alderHeron, heronShelf] as const) {
    const { scene, animations } = await load(asset)
    library.set(asset, templatesForPlace(scene, animations, {
      preciseBounds: true, rigClip: asset === alderHeron ? heronClip : undefined,
    }))
  }
  const release = retainPlaceLibrary(library)
  const layouts = createAlderRun('Alder', 'heron-test').nodes[0].appearance!.sites!
  const site = makeSiteInstances(layouts, library)
  const dryShelf = makeSiteInstances(layouts.map(({ floor, items }) => ({ floor, items: items.filter(({ asset }) => asset === heronShelf) })), library)
  try {
    const herons = site.herons!
    assert.equal(dryShelf.herons, undefined)
    const matrix = new Matrix4()
    dryShelf.objects[0].getMatrixAt(0, matrix)
    assert.ok(Math.abs(matrix.elements[13] - .03) < .001)
    assert.equal(herons.status.sites, 1)
    assert.ok(herons.previewBounds.min.y < -.7)
    herons.tick(4.92, new Vector3(0, 1, 2))
    assert.equal(herons.status.visible, 1)
    assert.equal(herons.status.rings, 1)
    const ring = herons.group.children.find(child => child.name === 'Ripples from the heron strike')!
    assert.ok(ring && ring.visible)
    assert.ok(Math.abs(ring.position.y - (-.245 + .011)) < 1e-6)
    const shelf = layouts[0].items.find(item => item.asset === heronShelf)!
    assert.ok(Math.abs(ring.position.x - shelf.x) < .22 && ring.position.z - shelf.z > .90)
    herons.tick(6.24, new Vector3(0, 1, 2))
    assert.equal(herons.status.rings, 0)
    herons.tick(14.95, new Vector3(70, 1, 2))
    assert.equal(herons.status.visible, 0)
    assert.equal(herons.status.rigLimit, 1)
    assert.equal(herons.status.rings, 0)
  } finally { site.dispose(); dryShelf.dispose(); release() }
})
