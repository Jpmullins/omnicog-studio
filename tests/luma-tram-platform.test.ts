import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { AnimationMixer, Quaternion, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { societyNode } from '../src/shared/society.js'
import { lumaAssetFiles } from "@merocosm/worlds/shared/luma-assets"
import { campusTramLines, createCampusTram } from "@merocosm/worlds/ui/luma-tram-route"
import { boardingGateAsset, makeTramPlatforms, platformSignalAsset } from "@merocosm/worlds/ui/luma-tram-platform"

const stop = (id: string, x: number, z: number, rotation: number) => societyNode.parse({
  id, name: 'Tandem platform', kind: 'team', position: { x, z, floor: 1 }, appearance: { asset: 'luma/tram-station', rotation },
})

async function readAsset(id: typeof boardingGateAsset | typeof platformSignalAsset) {
  const bytes = await readFile('public/luma-assets/' + lumaAssetFiles[id])
  return new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
}

test('The standalone Blender assets animate the glass leaves and the enamel sign roller', async () => {
  const [gate, sign] = await Promise.all([readAsset(boardingGateAsset), readAsset(platformSignalAsset)])
  const front = gate.scene.getObjectByName('BoardingGateFront')!
  const rear = gate.scene.getObjectByName('BoardingGateRear')!
  const roller = sign.scene.getObjectByName('BoardingSignalDrum')!
  assert.equal(gate.animations[0].name, 'Glazed gate opening and closing')
  assert.equal(sign.animations[0].name, 'Arrival and boarding indications')
  const doors = new AnimationMixer(gate.scene), display = new AnimationMixer(sign.scene)
  doors.clipAction(gate.animations[0]).play()
  display.clipAction(sign.animations[0]).play()
  const closed = front.position.z - rear.position.z
  doors.setTime(2.75)
  assert.ok(front.position.z - rear.position.z - closed > 1.57)
  doors.setTime(6.49)
  assert.ok(Math.abs(front.position.z - rear.position.z - closed) < 1e-6)
  display.setTime(3.48)
  assert.ok(roller.quaternion.angleTo(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI)) < .01)
})

test('Opposite-side platforms open only at the stopped tram and use independent arrival displays', async () => {
  const [gate, sign] = await Promise.all([readAsset(boardingGateAsset), readAsset(platformSignalAsset)])
  const [line] = campusTramLines([stop('meadow', -8, 0, 3), stop('studio', 8, 5, 1)], [])
  const tram = createCampusTram(line)
  const model = makeTramPlatforms(gate.scene, sign.scene, [line])
  const [firstGate, , secondGate, secondSign] = model.group.children
  assert.ok(firstGate.position.distanceTo(new Vector3(-8, 7.347, 1.105)) < .001)
  assert.ok(secondGate.position.distanceTo(new Vector3(8, 7.347, 3.895)) < .001)
  const observe = (animate = false) => {
    model.update(line.id, { pose: tram.pose, phase: tram.status.phase, stopId: tram.stopId }, .10, animate)
    return model.status.map(({ indication, opening, turning }) => [indication, opening, turning])
  }
  assert.deepEqual(observe(), [['board', 1, false], ['wait', 0, false]])
  tram.run()
  tram.advance(.48)
  const closing = observe(true)
  assert.equal(closing[0][0], 'closing')
  assert.equal(closing[0][2], true)
  assert.ok(Number(closing[0][1]) > 0 && Number(closing[0][1]) < .35)
  tram.advance(.29)
  assert.deepEqual(observe(), [['closing', 0, false], ['wait', 0, false]])
  assert.ok(tram.pose.doorOpening > 0)

  tram.advance(2)
  assert.equal(tram.status.phase, 'travelling')
  assert.deepEqual(observe(), [['wait', 0, false], ['arriving', 0, false]])
  const drum = secondSign.getObjectByName('BoardingSignalDrum')!
  assert.ok(drum.quaternion.angleTo(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 2)) < .001)
  tram.advance(2.1)
  assert.equal(tram.status.phase, 'opening')
  assert.ok(tram.pose.doorOpening < .42)
  assert.deepEqual(observe(), [['wait', 0, false], ['arriving', 0, false]])
  tram.advance(.8)
  assert.equal(tram.pose.doorSide, 'Right')
  assert.deepEqual(observe(), [['wait', 0, false], ['board', 1, false]])
  tram.park()
  assert.equal(tram.status.phase, 'parked')
  assert.deepEqual(observe(), [['wait', 0, false], ['board', 1, false]])
})
