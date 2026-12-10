import assert from 'node:assert/strict'
import test from 'node:test'
import { DirectionalLight, Fog, HemisphereLight, Scene } from 'three'
import { advanceCampusLighting, campusShadowFrame, makeCampusLighting } from "@merocosm/worlds/ui/luma-campus-lighting"

test('Lighting blends around the clock and reduced motion holds automatic movement', () => {
  const first = advanceCampusLighting(0, 'golden-hour', .1, false)
  assert.ok(first > 0 && first < 1)
  let phase = first
  for (let frame = 0; frame < 120; frame++) phase = advanceCampusLighting(phase, 'golden-hour', .02, false)
  assert.equal(phase, 1)
  const cycling = advanceCampusLighting(2.994, 'cycle', .1, false)
  assert.ok(cycling > 0 && cycling < .01)
  assert.equal(advanceCampusLighting(cycling, 'cycle', .1, true), cycling)
  assert.equal(advanceCampusLighting(cycling, 'blue-hour', .1, true), 2)
})

test('Campus shadows cover its grounds, update only when dirtied, and respect the rendering bounds', () => {
  const bounds = { minX: -43, maxX: 43, minY: 0, maxY: 10, minZ: -28, maxZ: 42 }
  const frame = campusShadowFrame(bounds, 9, 29)!
  assert.ok(frame.radius > Math.hypot(86, 70) / 2 && frame.radius < 160)
  assert.equal(campusShadowFrame(bounds, 10_000, 29), undefined)
  assert.equal(campusShadowFrame({ ...bounds, maxX: 5000 }, 2, 29), undefined)
  assert.equal(campusShadowFrame(bounds, 9, 601), undefined)
  const scene = new Scene()
  const lights = makeCampusLighting(scene, 1024)
  try {
    lights.frame(frame)
    const sun = scene.children.find(node => node instanceof DirectionalLight)!
    const sky = scene.children.find(node => node instanceof HemisphereLight)!
    lights.update(0, .02)
    const dayDirection = sun.position.clone()
    const dayAmbient = sky.intensity
    assert.ok(lights.shadows)
    assert.equal(lights.shadowUpdates, 1)
    lights.update(0, .20)
    assert.equal(lights.shadowUpdates, 1)
    lights.update(2, .02)
    assert.ok(!sun.position.equals(dayDirection))
    assert.ok(sky.intensity < dayAmbient)
    assert.equal(lights.shadowUpdates, 2)
    lights.frame(undefined)
    assert.equal(lights.shadows, false)
  } finally { lights.dispose() }
})

test('Garden haze follows the lighting palette and reduced motion holds cloud travel', () => {
  const scene = new Scene()
  const look = makeCampusLighting(scene, 1024)
  try {
    look.setHorizon({ near: 140, far: 310 })
    look.update(0, .1)
    assert.ok(scene.fog instanceof Fog)
    assert.equal(scene.fog.near, 140)
    assert.equal(scene.fog.far, 310)
    assert.equal(look.cloudSeconds, .1)
    const day = scene.fog!.color.clone()
    look.update(2, .1, true)
    assert.equal(look.cloudSeconds, .1)
    assert.ok(!scene.fog!.color.equals(day))
    look.update(2, .1)
    assert.equal(look.cloudSeconds, .2)
    look.setHorizon(undefined)
    assert.equal(scene.fog, null)
    assert.equal(look.cloudSeconds, undefined)
  } finally { look.dispose() }
})
