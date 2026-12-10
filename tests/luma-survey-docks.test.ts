import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Box3, BoxGeometry, Color, Matrix4, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import lighting from "@merocosm/worlds/shared/luma-dock-lights.json" with { type: 'json' }
import { createCampusSurvey, planCampusSurvey } from "@merocosm/worlds/ui/luma-campus-survey"
import { flightApronSurface, flightYardLayout, surveyPadHeight } from "@merocosm/worlds/ui/luma-flight-yard"
import { makeSurveyDockLights } from "@merocosm/worlds/ui/luma-survey-docks"

test('The exported lens seats on the original pad and shares one geometry batch across both sizes of yard', async () => {
  const bytes = await readFile('public/luma-assets/survey-dock-lens.glb')
  const { scene } = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '')
  const bounds = new Box3().setFromObject(scene, true)
  assert.ok(Math.abs(bounds.max.y + lighting.height - surveyPadHeight) < .0005)
  assert.ok(bounds.getSize(new Vector3()).distanceTo(new Vector3(.071, .019, .178)) < .001)
  const yard = flightYardLayout({ x: 20, z: -32, floor: 2 }, 1)
  const field = flightYardLayout({ x: -22, z: -1, floor: 0 }, 0, 'outpost')
  const pads = [yard, field].flatMap(({ pads, rotation }) => pads.map(pad => ({ ...pad, rotation })))
  const renderer = makeSurveyDockLights(new BoxGeometry(.071, .019, .178), pads)
  try {
    assert.equal(renderer.mesh.count, 16 * (lighting.guides.length + lighting.gauge.count))
    const firstPad = yard.pads[0], firstGuide = lighting.guides[0]
    const mount = new Matrix4()
    renderer.mesh.getMatrixAt(0, mount)
    const expected = new Vector3(firstPad.x + firstGuide.z,
      firstPad.floor * 7 + .03 + flightApronSurface + lighting.height, firstPad.z - firstGuide.x)
    assert.ok(new Vector3().setFromMatrixPosition(mount).distanceTo(expected) < .00002)
    assert.equal(renderer.modes.standby, 16)
    assert.ok(renderer.mesh.instanceColor)
  } finally { renderer.dispose() }
})

test('Live pad colors follow a partial formation from launch through charge and respect reduced motion', () => {
  const yard = flightYardLayout({ x: 0, z: 0, floor: 0 }, 0, 'outpost')
  const plan = planCampusSurvey(yard, [{ id: 'lab', name: 'Field lab', x: 5, z: 9 }], [], new Map())
  const survey = createCampusSurvey(plan, 1)
  const pads = yard.pads.map(pad => ({ ...pad, rotation: yard.rotation }))
  const renderer = makeSurveyDockLights(new BoxGeometry(.071, .019, .178), [
    ...pads, { ...pads[0], floor: 1 },
  ])
  const colorAt = (index: number) => {
    const color = new Color()
    renderer.mesh.getColorAt(index, color)
    return color.getHex()
  }
  try {
    renderer.update(survey.docks)
    assert.equal(renderer.modes.ready, 1)
    assert.equal(renderer.modes.standby, 4)
    const ready = colorAt(lighting.guides.length)
    survey.launch()
    renderer.update(survey.docks, 0, true)
    assert.equal(renderer.modes.launch, 1)
    const launch = colorAt(0)
    renderer.update(survey.docks, .25, true)
    assert.notEqual(colorAt(0), launch)
    renderer.update(survey.docks, .5, false)
    const steady = colorAt(0)
    renderer.update(survey.docks, 1, false)
    assert.equal(colorAt(0), steady)
    for (let seconds = 0; seconds < 30 && survey.status.stage !== 'charge'; seconds += .04) survey.advance(.04)
    assert.equal(survey.status.stage, 'charge')
    renderer.update(survey.docks)
    assert.equal(renderer.modes.charge, 1)
    const firstBar = lighting.guides.length
    assert.notEqual(colorAt(firstBar), ready)
    const lastBar = firstBar + lighting.gauge.count - 1
    const startingFill = colorAt(lastBar)
    survey.advance((100 - survey.docks[0].charge) / 11 - .02)
    renderer.update(survey.docks)
    assert.notEqual(colorAt(lastBar), startingFill)
    survey.advance(.1)
    renderer.update(survey.docks)
    assert.equal(colorAt(firstBar), ready)
    assert.equal(renderer.modes.ready, 1)
    assert.equal(renderer.modes.standby, 4)
  } finally { renderer.dispose() }
})
