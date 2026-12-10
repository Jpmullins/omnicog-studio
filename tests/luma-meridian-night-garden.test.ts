import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { AnimationMixer, DynamicDrawUsage, Matrix4, PointLight, Texture, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { lumaAssetFiles } from "@merocosm/worlds/shared/luma-assets"
import { createMeridianDeck } from '../src/shared/survey-campus.js'
import { moonflowerClip, moonflowerPlanter, mothClip, nightGardenBeds, sampleMothFlight, silkMoth } from "@merocosm/worlds/ui/luma-night-garden"
import { makeSiteInstances, templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"
import { siteWalkwayBounds } from "@merocosm/worlds/ui/luma-site-layout"

async function load(asset: typeof moonflowerPlanter | typeof silkMoth) {
  const bytes = await readFile('public/luma-assets/' + lumaAssetFiles[asset])
  const loader = new GLTFLoader().register(() => ({ name: 'Test texture bindings', loadTexture: async () => new Texture() }))
  const model = await loader.parseAsync(Uint8Array.from(bytes).buffer, '')
  return { ...model, json: JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12))) }
}

test('The silk moth exports packed wing pigments, articulated hindwings and a continuous wingbeat', async () => {
  const { scene, animations: [clip], json } = await load(silkMoth)
  assert.equal(clip.name, mothClip)
  assert.equal(clip.duration, 1.5)
  assert.ok(json.images.some((image: { name: string; bufferView?: number }) =>
    image.name === 'Moth eyespots and scalloped margins' && Number.isInteger(image.bufferView)))
  assert.ok(json.materials.some((material: { normalTexture?: object }) => material.normalTexture))
  assert.ok(scene.getObjectByName('MothThoraxCenter'))
  const fore = scene.getObjectByName('MothWingLeft')!
  const hind = scene.getObjectByName('MothHindLeft')!
  assert.equal(hind.parent, fore)
  const mixer = new AnimationMixer(scene)
  mixer.clipAction(clip).play()
  mixer.setTime(0)
  const foreRest = fore.quaternion.clone(), hindRest = hind.quaternion.clone()
  mixer.setTime(.066)
  assert.ok(fore.quaternion.angleTo(foreRest) > .4 && hind.quaternion.angleTo(hindRest) > .1)
  mixer.setTime(clip.duration - .000001)
  assert.ok(fore.quaternion.angleTo(foreRest) < .002 && hind.quaternion.angleTo(hindRest) < .002)
})

test('The night gardens open in dusk, close in daylight, and keep the flight clear of the walkway', async () => {
  const [planter, moth] = await Promise.all([load(moonflowerPlanter), load(silkMoth)])
  assert.equal(planter.animations[0].name, moonflowerClip)
  let lamp = false
  planter.scene.traverse(object => { if (object instanceof PointLight && object.distance > 1) lamp = true })
  assert.ok(lamp)
  for (let i = 1; i <= 5; i++) assert.ok(planter.animations[0].tracks.some(track => track.name === 'MoonflowerCorolla' + i + '.scale'))
  const layout = createMeridianDeck('Meridian', 'test-night-garden').nodes[0].appearance!.sites!
  const beds = nightGardenBeds(layout)
  assert.equal(beds.length, 2)
  for (const { position, rotation } of beds) for (let t = 0; t <= 20; t += .08) {
    for (let index = 0; index < 3; index++) {
      const p = new Vector3()
      const pose = sampleMothFlight(t, 0, index, p)
      assert.ok(Number.isFinite(pose.yaw) && p.y > .8 && p.y < 1.65)
      p.applyAxisAngle(new Vector3(0, 1, 0), rotation).add(position)
      assert.ok(siteWalkwayBounds(layout).every(rect =>
        Math.abs(rect.x - p.x) > rect.width / 2 + .23 || Math.abs(rect.z - p.z) > rect.depth / 2 + .23))
    }
  }
  const assets = new Map([
    [moonflowerPlanter, templatesForPlace(planter.scene, planter.animations, { rigClip: moonflowerClip, preciseBounds: true })],
    [silkMoth, templatesForPlace(moth.scene, moth.animations, { rigClip: mothClip, preciseBounds: true })],
  ] as const)
  const site = makeSiteInstances(layout, assets)
  try {
    const garden = site.nightGardens!
    const petal = site.objects.find(mesh => mesh.instanceMatrix.usage === DynamicDrawUsage)!
    const rest = new Matrix4(), opened = new Matrix4()
    petal.getMatrixAt(0, rest)
    garden.update(5.1, true, true, true)
    assert.equal(garden.status.openness, 1)
    assert.equal(garden.status.airborne, 6)
    petal.getMatrixAt(0, opened)
    assert.ok(!rest.equals(opened))
    const before = garden.status.lead!
    garden.update(.7, true, true, true)
    assert.ok(new Vector3().fromArray(before).distanceTo(new Vector3().fromArray(garden.status.lead!)) > .3)
    garden.update(.5, true, false, true)
    assert.equal(garden.status.airborne, 0)
    assert.equal(garden.status.openness, 1)
    garden.update(5.1, false, true, true)
    assert.equal(garden.status.openness, 0)
    const closed = new Matrix4()
    petal.getMatrixAt(0, closed)
    assert.ok(closed.elements.every((value, index) => Math.abs(value - rest.elements[index]) < .000001))
    garden.update(1, true, true, false)
    assert.equal(garden.status.openness, 1)
    assert.equal(garden.status.airborne, 0)
  } finally {
    site.dispose()
  }
})
