import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Raycaster, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { lumaAssetFiles } from "@merocosm/worlds/shared/luma-assets"
import { stampSitePreset } from "@merocosm/worlds/shared/luma-site-presets"
import type { SiteProp } from '../src/shared/society.js'
import { isWalkway, makeWalkwaySnap, walkwayPlacement, walkwayPorts } from "@merocosm/worlds/shared/luma-walkways"
import type { WalkwayAsset } from "@merocosm/worlds/shared/luma-walkways"

const straight = 'luma/walkway-straight'
const canopy = 'luma/walkway-canopy'
const corner = 'luma/walkway-corner'
const landing = 'luma/walkway-landing'
const junction = 'luma/walkway-junction'

test('Walkway ends snap precisely, with a matching turn or the chosen orientation', () => {
  const start: SiteProp = { id: 'start', asset: straight, x: 0, z: 0, rotation: 0 }
  const snapped = makeWalkwaySnap([start])(canopy, .3, 4.8)
  assert.deepEqual(snapped, { x: 0, z: 5, rotation: 0, fits: true, width: 3.2, depth: 6, join: { x: 0, z: 2 } })
  const join = makeWalkwaySnap([{ ...start, asset: junction }])
  const bend = join(corner, 4.65, .12)
  assert.ok(Math.abs(bend.x - 4.7) < 1e-9)
  assert.equal(bend.z, 0)
  assert.equal(bend.rotation, 3)
  assert.equal(join(corner, 4.65, .12, 0).join, undefined)
  assert.equal(walkwayPlacement(straight, 9_999, 0).fits, false)
  assert.equal(walkwayPlacement(straight, .35, 5, 1).x, .35)
})

test('Already connected ends are skipped and moving a section releases its joint', () => {
  const items: SiteProp[] = [
    { id: 'base', asset: straight, x: 0, z: 0, rotation: 0 },
    { id: 'attached', asset: canopy, x: 0, z: 5, rotation: 0 },
  ]
  assert.equal(makeWalkwaySnap(items)(straight, 0, 4, 0).join, undefined)
  const moved = makeWalkwaySnap(items, 'attached')(canopy, .23, 4.7, 0)
  assert.equal(moved.x, 0)
  assert.equal(moved.z, 5)
  assert.deepEqual(moved.join, { x: 0, z: 2 })
})

test('The authored GLBs share the same flat deck at each socket', async () => {
  for (const asset of [straight, canopy, corner, landing, junction] as const) {
    const glb = await readFile('public/luma-assets/' + lumaAssetFiles[asset])
    const { scene } = await new GLTFLoader().parseAsync(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength), '')
    scene.updateMatrixWorld(true)
    for (const port of walkwayPorts(asset, 0, 0, 0)) {
      const marker = scene.getObjectsByProperty('type', 'Object3D').find(node => node.name.startsWith('WalkwayPort_' + port.face))!
      const expected = new Vector3(port.x, .235, port.z)
      assert.ok(marker.getWorldPosition(new Vector3()).distanceTo(expected) < .001)
      const direction = new Vector3(Math.sin(port.face * Math.PI / 2), 0, Math.cos(port.face * Math.PI / 2))
      assert.ok(marker.getWorldDirection(new Vector3()).distanceTo(direction) < .001)
      const probe = new Raycaster(expected.clone().addScaledVector(direction, -.065).add(new Vector3(0, .18, 0)), new Vector3(0, -1, 0))
      const walkable = probe.intersectObject(scene, true)[0]
      assert.ok(Math.abs(walkable.point.y - expected.y) < .018, asset + ' shares the deck level')
    }
  }
})

test('The promenade stays fully connected when placed at any orientation', () => {
  for (const turn of [0, 1, 2, 3] as const) {
    const parts = stampSitePreset('canopied-promenade', turn, -14.271, 12.07, 'walks', 20)!
    const ports = parts.filter(item => isWalkway(item.asset)).flatMap(item => walkwayPorts(item.asset as WalkwayAsset,
      item.rotation as 0 | 1 | 2 | 3, item.x, item.z))
    assert.equal(ports.length, 12)
    for (const end of ports) {
      assert.equal(ports.filter(candidate => (candidate.face + 2) % 4 === end.face && Math.hypot(candidate.x - end.x, candidate.z - end.z) < .0001).length, 1)
    }
  }
})
