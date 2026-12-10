import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { AnimationMixer, Color, Matrix4, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { lumaAssetFiles } from "@merocosm/worlds/shared/luma-assets"
import { surveyLiveries, surveyLiveryIds } from "@merocosm/worlds/shared/luma-survey-liveries"
import { createSurveyRange } from '../src/shared/survey-campus.js'
import { formationMarkerTint, formationTableAsset } from "@merocosm/worlds/ui/luma-formation-table"
import { parkedSurveyHeight } from "@merocosm/worlds/ui/luma-flight-yard"
import { makeSiteInstances, retainPlaceLibrary, templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"
import type { PlaceLibrary } from "@merocosm/worlds/ui/organization-place-models"

async function loadTable() {
  const data = await readFile('public/luma-assets/' + lumaAssetFiles[formationTableAsset])
  return new GLTFLoader().parseAsync(Uint8Array.from(data).buffer, '')
}

test('The Blender rehearsal lifts 24 separate aircraft, stretches their guides and puts them back together', async () => {
  const { scene, animations: [clip] } = await loadTable()
  assert.equal(clip.name, 'Four crews rehearse takeoff and return')
  assert.equal(clip.duration, 9)
  const aircraft = Array.from({ length: 24 }, (_, index) =>
    scene.getObjectByName('FormationAircraft' + String(index + 1).padStart(2, '0'))!)
  const guide = scene.getObjectByName('FormationGuide01')!
  const mixer = new AnimationMixer(scene)
  mixer.clipAction(clip).play()
  mixer.setTime(0)
  const start = aircraft.map(node => node.getWorldPosition(new Vector3()))
  const rest = guide.getWorldPosition(new Vector3())
  mixer.setTime(3.85)
  const lift = aircraft.map((node, index) => node.getWorldPosition(new Vector3()).y - start[index].y)
  assert.ok(lift.every(height => height > .28))
  assert.ok(Math.max(...lift) - Math.min(...lift) > .1)
  assert.ok(Math.abs(guide.getWorldPosition(new Vector3()).y - rest.y) < 1e-5)
  assert.ok(guide.scale.y > .25)
  mixer.setTime(8.999)
  assert.ok(aircraft.every((node, index) => node.getWorldPosition(new Vector3()).distanceTo(start[index]) < 1e-5))
})

test('The placed table shows the 96 real aircraft with individual motion, guides and crew colors', async () => {
  const world = createSurveyRange('Table test', 'range-test')
  const installed = world.nodes[0].appearance!.sites![0].items.find(item => item.asset === formationTableAsset)!
  const { scene, animations } = await loadTable()
  const templates = templatesForPlace(scene, animations, { preciseBounds: true })
  const glyph = templates.findIndex(template => [template.material].flat().some(material => material.name === formationMarkerTint))
  assert.ok(glyph >= 0 && templates[glyph].formationDisplay)
  const library: PlaceLibrary = new Map([[formationTableAsset, templates]])
  const release = retainPlaceLibrary(library)
  const site = makeSiteInstances([{ floor: 0, items: [
    installed, ...[45, 60, 90].map(x => ({ ...installed, id: 'copy-' + x, x })),
  ] }, { floor: 1, items: [{ ...installed, id: 'upper' }] }], library)

  const formations = surveyLiveryIds.map((livery, index) => ({ id: livery, name: livery, livery,
    poses: Array.from({ length: 24 }, (_, slot) => ({ x: index * 14 + slot % 6 * 2.74, y: parkedSurveyHeight,
      z: (index % 2) * 24 + Math.floor(slot / 6) * 2.74, yaw: 0 })) }))
  const poses = formations.flatMap(crew => crew.poses)
  const flight = { formations, poses, docks: poses.map(({ x, z }) => ({ pad: { x, z, floor: 0 }, mode: 'ready' as const, charge: 100 })) }
  const camera = new Vector3(5, 4, 5)
  const worldGlyph = new Vector3(), matrix = new Matrix4()
  const display = site.formationTable!
  const part = display.objects.find(mesh => [mesh.material].flat().some(material => material.name === formationMarkerTint))!
  const rig = templates[glyph].formationDisplay!
  const glyphPoint = (slot: number) => { part.getMatrixAt(slot, matrix); return worldGlyph.copy(rig.pivot).applyMatrix4(matrix).clone() }

  try {
    display.update(flight, camera)
    assert.equal(display.status.tables, 5)
    assert.equal(display.status.activeTables, 3)
    assert.equal(display.status.glyphs, 96 * 3)
    assert.equal(display.status.guides, 0)
    assert.equal(display.status.airborne, 0)
    assert.ok(display.status.draws < 5)
    const origin = glyphPoint(0)
    assert.ok(Math.abs(origin.x - installed.x) < 2)
    assert.ok(origin.distanceTo(glyphPoint(1)) > .05)
    for (const [index, id] of surveyLiveryIds.entries()) {
      const tint = new Color()
      part.getColorAt(index * 24, tint)
      assert.equal(tint.getHex(), new Color(surveyLiveries[id].color).getHex())
    }

    poses[0].y += 8
    poses[1].y += 15
    poses[0].x += 3
    poses[0].yaw = Math.PI / 2
    display.update(flight, camera, false)
    assert.deepEqual(glyphPoint(0), origin)
    display.update(flight, camera)
    assert.equal(display.status.airborne, 2)
    assert.equal(display.status.guides, 6)
    assert.ok(display.status.maxHeight > 14.9)
    const raised = glyphPoint(0)
    assert.ok(raised.x < origin.x - .07 && raised.y > origin.y + .19)
    assert.ok(glyphPoint(1).y > raised.y + .10)
    const guideTip = new Vector3().fromBufferAttribute(display.stems.geometry.getAttribute('position'), 1)
    assert.ok(guideTip.distanceTo(raised) < 1e-5)

    const oneCrew = { ...flight, poses, formations: [{ ...formations[0], poses: poses.slice(0, 4) }] }
    display.update(oneCrew, camera, false)
    assert.equal(display.status.glyphs, 4 * 3)
    display.update(undefined, camera)
    assert.equal(display.status.glyphs, 0)
    assert.equal(display.status.guides, 0)
    assert.equal(display.stems.visible, false)
  } finally { site.dispose(); release() }
})
