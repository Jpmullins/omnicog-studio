import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Matrix4, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { lumaAssetFiles } from "@merocosm/worlds/shared/luma-assets"
import { siteKit } from "@merocosm/worlds/shared/luma-site-kit"
import { createSurveyRange } from '../src/shared/survey-campus.js'
import type { SurveyDock, SurveyDockMode } from "@merocosm/worlds/ui/luma-flight-yard"
import { dispatchBoard, dispatchDrumCount, dispatchDrumName } from "@merocosm/worlds/ui/luma-survey-dispatch"
import { makeSiteInstances, templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"
import { campusLayout } from "@merocosm/worlds/ui/organization-landscape"

test('The published dispatch board preserves its 24 Blender pivots and the range places one overlook outside each apron', async () => {
  const source = await readFile('public/luma-assets/' + lumaAssetFiles[dispatchBoard])
  const gltf = await new GLTFLoader().parseAsync(Uint8Array.from(source).buffer, '')
  assert.deepEqual(gltf.animations.map(clip => [clip.name, clip.duration]), [['Dispatch rehearsal', 8]])
  for (let i = 0; i < dispatchDrumCount; i++) {
    const name = dispatchDrumName(i)
    assert.ok(gltf.scene.getObjectByName(name)?.children.length)
    assert.ok(gltf.animations[0].tracks.some(track => track.name === name + '.quaternion'))
  }

  const range = createSurveyRange('Dispatch range', 'test-dispatch-range')
  const grounds = campusLayout(range.nodes.slice(1), 'garden')!
  const yards = [...grounds.flightYards.values()]
  const boards = range.nodes[0].appearance!.sites!
  const fixtures = boards[0].items.filter(item => item.asset === dispatchBoard || item.asset === 'luma/survey-overlook-rail')
  assert.equal(fixtures.length, 8)
  for (const fixture of fixtures) {
    const { width, depth } = siteKit[fixture.asset]
    assert.ok([...grounds.aprons, ...grounds.footprints].every(rect =>
      Math.abs(fixture.x - rect.x) > (width + rect.width) / 2 ||
      Math.abs(fixture.z - rect.z) > (depth + rect.depth) / 2), fixture.id)
  }
  const templates = templatesForPlace(gltf.scene, gltf.animations, { preciseBounds: true })
  const library = new Map([[dispatchBoard, templates]] as const)
  const scene = makeSiteInstances(boards, library)
  const panel = scene.dispatch!
  panel.connect(yards.map(yard => yard.pads))
  const west: SurveyDock[] = yards[1].pads.map(pad => ({ pad, mode: 'ready', charge: 100 }))
  const east = yards[0].pads.map(pad => ({ pad, mode: 'ready' as SurveyDockMode, charge: 100 }))
  const docks = [...east, ...west].reverse()
  panel.update(docks)
  assert.deepEqual([panel.status.linked, panel.status.ready, panel.status.standby], [4, 48, 48])
  assert.ok(panel.status.draws <= 8, 'all 96 drums share one draw per material')

  const [mesh] = panel.objects
  const first = new Matrix4(), moving = new Matrix4(), settled = new Matrix4(), other = new Matrix4()
  mesh.getMatrixAt(0, first)
  mesh.getMatrixAt(24, other)
  east[0].mode = 'launch'
  panel.update(docks, .16, true)
  assert.equal(panel.status.turning, 1)
  mesh.getMatrixAt(0, moving)
  assert.ok(!moving.equals(first))
  const pivot = templates.find(item => item.dispatchPivots)!.dispatchPivots![0]
  assert.ok(pivot.clone().applyMatrix4(first).distanceTo(pivot.clone().applyMatrix4(moving)) < 1e-5)
  panel.update(docks, .16, true)
  mesh.getMatrixAt(0, settled)
  assert.equal(panel.status.turning, 0)
  assert.equal(panel.status.launch, 1)
  assert.ok(!settled.equals(moving))
  const unchanged = new Matrix4()
  mesh.getMatrixAt(24, unchanged)
  assert.ok(other.equals(unchanged), 'the other yard receives no motion')
  const from = new Vector3(0, 1, 0).transformDirection(first)
  assert.ok(Math.abs(from.dot(new Vector3(0, 1, 0).transformDirection(settled))) < 1e-5)

  east[0].mode = 'return'
  panel.update(docks, 0, false)
  assert.equal(panel.status.return, 1)
  assert.equal(panel.status.turning, 0)
  mesh.getMatrixAt(0, settled)
  assert.ok(from.dot(new Vector3(0, 1, 0).transformDirection(settled)) < -.999)
  east[0].mode = 'charge'
  panel.update(docks, 0, false)
  assert.equal(panel.status.charge, 1)
  assert.equal(panel.status.turning, 0)

  panel.connect([yards[0].pads.map(pad => ({ ...pad, floor: 1 }))])
  panel.update(docks, 0, false)
  assert.deepEqual([panel.status.linked, panel.status.standby, panel.status.charge], [0, 96, 0])
  scene.dispose()
})
