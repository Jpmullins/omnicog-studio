import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Matrix4, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { lumaAssetFiles } from "@merocosm/worlds/shared/luma-assets"
import { siteKit } from "@merocosm/worlds/shared/luma-site-kit"
import { createSurveyRange } from '../src/shared/survey-campus.js'
import { assignCoverageField, coverageField, coverageFields, coverageTileCount, coverageTileName, coverageTiles } from "@merocosm/worlds/ui/luma-coverage-grid"
import { campusLayout } from "@merocosm/worlds/ui/organization-landscape"
import { flightConditions } from "@merocosm/worlds/ui/luma-flight-weather"
import { createSectorSurvey, planSurveyRange } from "@merocosm/worlds/ui/luma-sector-survey"
import { makeSiteInstances, templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"
import { sitePropBounds } from "@merocosm/worlds/ui/luma-site-layout"

const range = createSurveyRange('Grid survey', 'grid')
const nodes = range.nodes.slice(1)
const layouts = range.nodes[0].appearance!.sites!
const grounds = campusLayout(nodes, 'garden')!
const fields = coverageFields(layouts)
const bases = [...grounds.flightYards].map(([id, layout]) => ({ id, name: nodes.find(node => node.id === id)!.name, layout }))
const plan = (fixtures = fields) => planSurveyRange(bases, nodes, nodes, new Map(), [], fixtures)!

test('A four-yard grid survey assigns each drone one aligned tile and retains readings after recall', () => {
  assert.equal(fields.length, 4)
  const savedProps = layouts.flatMap(({ items }) => items)
  const occupied = [...grounds.footprints, ...grounds.aprons, ...grounds.walks,
    ...savedProps.filter(prop => prop.asset !== coverageField).map(prop => sitePropBounds(prop, 0))]
  for (const prop of savedProps.filter(prop => prop.asset === coverageField)) {
    const field = sitePropBounds(prop, 0)
    assert.ok(occupied.every(other => Math.abs(other.x - field.x) >= (field.width + other.width) / 2 ||
      Math.abs(other.z - field.z) >= (field.depth + other.depth) / 2), `${prop.id} fits outside buildings, pads, and the other props`)
    occupied.push(field)
  }
  const route = plan()
  assert.ok(route.sectorsClear)
  assert.equal(new Set(route.groups.map(group => group.field)).size, 4)
  for (const [index, group] of route.groups.entries()) {
    const field = fields.find(field => field.id === group.field)!
    assert.equal(group.plan.targets.length, 1)
    assert.equal(new Set(group.plan.targets[0].tiles?.map(tile => tile.slot)).size, coverageTileCount)
    assert.equal(assignCoverageField(bases[index], { ...field, rotation: (field.rotation + 1) % 4 }), undefined)
    assert.equal(assignCoverageField(bases[index], { ...field, floor: 1 }), undefined)
  }
  assert.equal(createSectorSurvey(plan(fields.slice(1)), flightConditions.breeze.wind).canLaunch, false)
  const fleet = createSectorSurvey(route, flightConditions.breeze.wind)
  assert.ok(fleet.canLaunch)
  fleet.launch()
  let formationAirborne = false
  for (let seconds = 0; seconds < 50 && fleet.status.grid!.recorded < 10; seconds += .05) {
    fleet.advance(.05)
    formationAirborne ||= fleet.status.airborne === 96
  }
  const partial = fleet.status.grid!.recorded
  assert.ok(formationAirborne && partial >= 10 && partial < 80)
  assert.ok(fleet.coverage.some(reading => reading.recorded > 0 && reading.recorded < coverageTileCount))
  fleet.recall()
  for (let seconds = 0; seconds < 90 && fleet.status.stage !== 'complete'; seconds += .1) fleet.advance(.1)
  assert.equal(fleet.status.stage, 'complete')
  assert.equal(fleet.status.grid!.recorded, partial)
  assert.ok(fleet.samples.length < 4)
  assert.ok(fleet.docks.every(dock => dock.mode === 'ready'))
  fleet.launch()
  assert.equal(fleet.status.grid!.recorded, 0)
  for (let seconds = 0; seconds < 90 && fleet.status.stage !== 'complete'; seconds += .1) fleet.advance(.1)
  assert.equal(fleet.status.stage, 'complete')
  assert.deepEqual(fleet.status.grid, { recorded: 96, cells: 96 })
  assert.equal(fleet.samples.filter(sample => sample.progress === 1).length, 4)
})

test('The Blender pivots match the simulated tile coordinates and share a small number of draws', async () => {
  const bytes = await readFile('public/luma-assets/' + lumaAssetFiles[coverageField])
  const model = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '')
  assert.equal(model.animations[0].name, 'Calibrate and record the coverage grid')
  const { width, height } = siteKit[coverageField]
  const templates = templatesForPlace(model.scene, model.animations, { preciseBounds: true })
  const moving = templates.filter(template => template.coveragePivots)
  const pivots = moving[0].coveragePivots!
  assert.equal(pivots.length, coverageTileCount)
  const field = fields[0]
  const rotation = new Matrix4().makeRotationY(field.rotation * Math.PI / 2)
  for (const tile of coverageTiles(field)) {
    const axis = model.scene.getObjectByName(coverageTileName(tile.slot))!
    assert.ok(model.animations[0].tracks.some(track => track.name === axis.name + '.quaternion'))
    const placed = pivots[tile.slot].clone().multiply(new Vector3(width, height / moving[0].height, width))
      .applyMatrix4(rotation).add(new Vector3(field.x, .03, field.z))
    assert.ok(Math.hypot(placed.x - tile.x, placed.z - tile.z) < .015)
  }
  const instances = makeSiteInstances(layouts.map(layout => ({ ...layout, items: layout.items.filter(item => item.asset === coverageField) })),
    new Map([[coverageField, templates]]))
  const display = instances.coverage!
  const matrix = new Matrix4()
  display.objects[0].getMatrixAt(0, matrix)
  const original = matrix.clone()
  assert.equal(display.status.cells, 96)
  assert.ok(display.status.draws <= 9)
  assert.equal(display.update([], .1, true), false)
  const reading = { id: field.id, tiles: Array.from({ length: 24 }, (_, i) => i === 0), recorded: 1 }
  assert.ok(display.update([reading], .1, true))
  display.objects[0].getMatrixAt(0, matrix)
  assert.notDeepEqual(matrix.elements, original.elements)
  assert.equal(display.status.turning, 1)
  display.update([reading], .1, false)
  assert.equal(display.status.recorded, 1)
  assert.equal(display.status.turning, 0)
  display.update([], .1, false)
  display.objects[0].getMatrixAt(0, matrix)
  assert.deepEqual(matrix.elements, original.elements)
  instances.dispose()
})
