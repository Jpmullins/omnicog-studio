import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { AnimationMixer, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { lumaAssetFiles } from "@merocosm/worlds/shared/luma-assets"
import score from "@merocosm/worlds/shared/luma-windward-chimes.json" with { type: 'json' }
import { chimeNotesCrossed, chimeStereo, windwardChimeClip, windwardChimePeriod, windwardChimes } from "@merocosm/worlds/ui/luma-windward-chimes"
import { makeSiteInstances, templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"
import type { PlaceLibrary } from "@merocosm/worlds/ui/organization-place-models"

test('Chime strikes follow authored contact, then the struck pipe recoils', async () => {
  const bytes = await readFile('public/luma-assets/' + lumaAssetFiles[windwardChimes])
  const { scene, animations: [clip] } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
  assert.equal(clip.name, windwardChimeClip)
  assert.equal(clip.duration, windwardChimePeriod)
  const mixer = new AnimationMixer(scene)
  mixer.clipAction(clip).play()
  const striker = scene.getObjectByName('ChimeStriker')!
  const pipes = score.notes.map((_, index) => scene.getObjectByName(`ChimePipe${index + 1}`)!)
  const rest = striker.quaternion.clone()
  const pipeRest = pipes.map(pipe => pipe.quaternion.clone())
  for (const { frame, note } of score.strikes) {
    const seconds = (frame - 1) / score.fps
    mixer.setTime(seconds)
    assert.ok(striker.quaternion.angleTo(rest) > .145)
    assert.ok(pipes[note].quaternion.angleTo(pipeRest[note]) < .01)
    mixer.setTime(seconds + 4 / score.fps)
    assert.ok(pipes[note].quaternion.angleTo(pipeRest[note]) > .035)
  }
  mixer.setTime(0)
  const library: PlaceLibrary = new Map([[windwardChimes, templatesForPlace(scene, [clip], { rigClip: windwardChimeClip })]])
  const site = makeSiteInstances([{ floor: 2, items: [
    { id: 'front', asset: windwardChimes, x: 2, z: -4, rotation: 0 },
    { id: 'rear', asset: windwardChimes, x: 12, z: -4, rotation: 1 },
  ] }], library)
  try {
    const output: { note: number; point: Vector3 }[] = []
    const listen = (note: number, point: Vector3) => output.push({ note, point })
    assert.ok(site.chimes)
    for (let frame = 0; frame < 32; frame++) site.chimes.update(.1, 3.2, true, listen)
    assert.ok(output.some(({ note, point }) => note === 0 && Math.abs(point.x - 2) < .01 && point.y > 15))
    assert.ok(output.some(({ point }) => Math.abs(point.x - 12) < .01))
    const running = site.chimes.status
    assert.equal(site.chimes.update(.1, 0, true, listen), false)
    assert.equal(site.chimes.update(.1, 10.6, false, listen), false)
    assert.deepEqual(site.chimes.status, running)
  } finally { site.dispose() }
})

test('The note schedule wraps, and the published mono samples attenuate and pan with distance', async () => {
  const crossed: number[] = []
  chimeNotesCrossed(9.9, 1.47, note => crossed.push(note))
  assert.deepEqual(crossed, [0])
  chimeNotesCrossed(1.4, .1, note => crossed.push(note))
  assert.deepEqual(crossed, [0])
  assert.deepEqual(chimeStereo(0, 0), { volume: 1, pan: 0 })
  assert.deepEqual(chimeStereo(8, -8).pan, -1)
  assert.deepEqual(chimeStereo(8, 8).pan, 1)
  assert.ok(chimeStereo(3, 0).volume > chimeStereo(8, 0).volume)
  assert.equal(chimeStereo(18, 0).volume, 0)
  const recordings = await Promise.all(score.notes.map(note => readFile('public/luma-audio/' + note.file)))
  for (const bytes of recordings) {
    assert.equal(bytes.toString('ascii', 0, 4), 'RIFF')
    assert.equal(bytes.readUInt16LE(22), 1)
    assert.equal(bytes.readUInt32LE(24), 24_000)
    assert.ok(bytes.length > 100_000)
  }
  assert.equal(new Set(recordings.map(bytes => bytes.subarray(1200, 1232).toString('hex'))).size, score.notes.length)
})
