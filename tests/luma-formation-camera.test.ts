import assert from 'node:assert/strict'
import test from 'node:test'
import { PerspectiveCamera, Vector3 } from 'three'
import { formationCameraFrame } from "@merocosm/worlds/ui/luma-formation-camera"

const formation = Array.from({ length: 24 }, (_, slot) => ({
  x: 300 + (slot % 6) * 2.74, y: 40 + Math.floor(slot / 6) * 1.56,
  z: -220 + Math.floor(slot / 6) * 2.74, yaw: Math.PI / 3,
}))

test('A formation camera frames all assigned drones across landscape and portrait viewports', () => {
  for (const aspect of [1.9, .63]) {
    const camera = new PerspectiveCamera(45, aspect, .1, 2000000)
    const frame = formationCameraFrame(formation, 'formation', formation[0].yaw, aspect, camera.fov)!
    camera.position.set(...frame.position)
    camera.lookAt(...frame.target)
    camera.updateMatrixWorld(true)
    for (const aircraft of formation) {
      for (const dx of [-1.15, 1.15]) for (const dz of [-1.15, 1.15]) {
        const p = new Vector3(aircraft.x + dx, aircraft.y, aircraft.z + dz).project(camera)
        assert.ok(Math.abs(p.x) < 1 && Math.abs(p.y) < 1, 'every aircraft remains within the viewport')
      }
    }
  }
})

test('The lead view follows the leading airframe and holds a front-quarter angle', () => {
  const lead = formation[0]
  const frame = formationCameraFrame(formation, 'lead', 0, 2.05, 45)!
  assert.deepEqual(frame.target, [lead.x, lead.y, lead.z])
  const bearing = Math.atan2(frame.position[0] - lead.x, frame.position[2] - lead.z)
  assert.ok(Math.abs(bearing - lead.yaw - .81) < .0001)
  const offset = new Vector3(...frame.position).sub(new Vector3(...frame.target))
  assert.ok(offset.length() < 6 && offset.y > 1)
  const second = formationCameraFrame([{ ...lead, y: lead.y + 12 }], 'lead', 0, 2.05, 45)!
  assert.equal(second.target[1], lead.y + 12)
  assert.ok(Math.abs(second.position[1] - frame.position[1] - 12) < .0001)
  assert.equal(formationCameraFrame([], 'lead', 0, 2.05, 45), undefined)
})
