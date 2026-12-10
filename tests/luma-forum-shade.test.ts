import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { AnimationMixer, Matrix4, PointLight, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { lumaAssetFiles } from "@merocosm/worlds/shared/luma-assets"
import { stampSitePreset } from "@merocosm/worlds/shared/luma-site-presets"
import { createForum } from '../src/shared/survey-campus.js'
import { forumShadeAssets } from "@merocosm/worlds/ui/luma-forum-shade"
import { makeSiteInstances, retainPlaceLibrary, templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"
import type { PlaceLibrary } from "@merocosm/worlds/ui/organization-place-models"

const roof = 'luma/forum-louver-canopy', screen = 'luma/forum-terrace-screen', seat = 'luma/forum-planter-seat'
const load = async (asset: typeof roof | typeof screen | typeof seat) => {
  const bytes = await readFile('public/luma-assets/' + lumaAssetFiles[asset])
  return new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
}

test('Every canopy blade and screen vane has a distinct hinge in the Blender motion', async () => {
  for (const [asset, hinge, count, angle] of [[roof, 'ForumRoofBlade', 7, 1.272], [screen, 'ForumSideVane', 6, 1.414]] as const) {
    const { scene, animations: [clip] } = await load(asset)
    assert.equal(clip.name, forumShadeAssets[asset])
    assert.equal(clip.duration, 8)
    const mixer = new AnimationMixer(scene)
    mixer.clipAction(clip).play()
    mixer.setTime(0)
    const joints = Array.from({ length: count }, (_, i) => scene.getObjectByName(hinge + (i + 1))!)
    const locations = joints.map(joint => joint.position.clone())
    const rests = joints.map(joint => joint.quaternion.clone())
    assert.equal(new Set(locations.map(location => location.toArray().join(','))).size, count)
    mixer.setTime(3.5)
    assert.ok(joints.every((joint, index) => Math.abs(joint.quaternion.angleTo(rests[index]) - angle) < .004))
    assert.ok(joints.every((joint, index) => joint.position.distanceTo(locations[index]) < .001))
    mixer.setTime(7.999)
    assert.ok(joints.every((joint, index) => joint.quaternion.angleTo(rests[index]) < .002))
  }
})

test('Placed shade assemblies close for rain, open at night and light the crescent seating', async () => {
  const library: PlaceLibrary = new Map()
  for (const asset of [roof, screen, seat] as const) {
    const { scene, animations } = await load(asset)
    if (asset === seat) {
      let lamps = 0
      scene.traverse(node => { if (node instanceof PointLight && node.distance > 1) lamps++ })
      assert.equal(lamps, 2)
    }
    library.set(asset, templatesForPlace(scene, animations, { rigClip: asset === seat ? undefined : forumShadeAssets[asset], preciseBounds: true }))
  }
  const release = retainPlaceLibrary(library)
  const site = makeSiteInstances(createForum('Forum', 'test-forum-shade').nodes[0].appearance!.sites!, library)
  try {
    const shade = site.forumShade!
    assert.deepEqual(shade.status, { aperture: .42, mode: 'shade', canopies: 2, screens: 2 })
    const roofs = site.objects.filter(mesh => mesh.userData.assetId === roof)
    const current = () => roofs.map(mesh => { const mat = new Matrix4(); mesh.getMatrixAt(0, mat); return mat })
    const day = current()
    for (let frame = 0; frame < 6; frame++) shade.update(.1, 0, true, true)
    assert.ok(shade.status.aperture < .15 && shade.status.aperture > 0)
    assert.equal(shade.status.mode, 'rain')
    shade.update(.1, 1, true, false)
    assert.equal(shade.status.aperture, 0)
    const rain = current()
    assert.ok(rain.filter((matrix, index) => !matrix.equals(day[index])).length >= 7)
    assert.equal(shade.update(.1, 1, true, true), false)
    shade.update(0, 1, false, false)
    assert.equal(shade.status.aperture, 1)
    assert.equal(shade.status.mode, 'open-sky')
    assert.ok(current().filter((matrix, index) => !matrix.equals(rain[index])).length >= 7)
    assert.equal(site.lighting?.status.fixtures, 4)
    site.lighting?.update(new Vector3(27.8, 1.6, -4.6), 2)
    assert.equal(site.lighting?.status.active, 4)
    site.lighting?.update(new Vector3(27.8, 1.6, -4.6), 0)
    assert.equal(site.lighting?.status.active, 0)
  } finally { site.dispose(); release() }
})

test('The complete court can be stamped at each orientation with six placeable assets', () => {
  for (const turn of [0, 1, 2, 3] as const) {
    const items = stampSitePreset('forum-shade-court', turn, 12, -4, 'court', 6)!
    assert.equal(items.length, 6)
    assert.equal(new Set(items.map(item => item.id)).size, 6)
    assert.equal(items.filter(item => item.asset === roof).length, 2)
    assert.ok(items.filter(item => item.asset === roof).every(item => item.rotation === turn))
  }
})
