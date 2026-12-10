import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Box3, Mesh, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { lumaAssetFiles } from "@merocosm/worlds/shared/luma-assets"
import { siteKit } from "@merocosm/worlds/shared/luma-site-kit"
import { createTransitGarden } from '../src/shared/survey-campus.js'
import { finchBirdbath, gardenFinch, gardenFinchClip, gardenFinchLimit, makeGardenFinches } from "@merocosm/worlds/ui/luma-garden-finches"
import { sitePropElevation } from "@merocosm/worlds/ui/luma-site-layout"

test('Transit Garden places two reusable birdbaths clear of the pedestrian deck', () => {
  const world = createTransitGarden('Transit Garden', 'test-finch-bath')
  const baths = world.nodes[0].appearance!.sites![0].items.filter(({ asset }) => asset === finchBirdbath)
  assert.equal(baths.length, 2)
  const { width, depth } = siteKit[finchBirdbath]
  for (const { x, rotation } of baths) assert.ok(Math.abs(x) - (rotation % 2 ? depth : width) / 2 > 1.9)
})

test('The normalized bird rejoins the rotated basin on any floor, bathes, flies, and lands with a bounded set of rigs', async () => {
  const loader = new GLTFLoader()
  const load = async (asset: typeof finchBirdbath | typeof gardenFinch) => {
    const bytes = await readFile('public/luma-assets/' + lumaAssetFiles[asset])
    return loader.parseAsync(Uint8Array.from(bytes).buffer, '')
  }
  const [{ scene, animations: [clip] }, { scene: basin }] = await Promise.all([load(gardenFinch), load(finchBirdbath)])
  assert.equal(clip.name, gardenFinchClip)
  assert.equal(clip.duration, 12)
  const pool = new Box3()
  basin.traverse(obj => {
    if (obj instanceof Mesh && !Array.isArray(obj.material) && obj.material.name === 'Thin clear glaze over shallow water') {
      pool.expandByObject(obj, true)
    }
  })
  assert.ok(!pool.isEmpty())
  assert.ok(Math.abs(pool.max.y - .783) < .004)
  const floor = 2, x = 9, z = -3
  const visits = makeGardenFinches({ model: scene, clip }, [{ floor, items: Array.from({ length: 20 }, (_, i) => ({
    id: 'bath-' + i, asset: finchBirdbath, x: x + i * 4, z, rotation: 3,
  })) }])!
  const elevation = floor * 7 + sitePropElevation(finchBirdbath)
  try {
    const camera = new Vector3(x, elevation + 2, z)
    visits.tick(0, camera)
    assert.equal(visits.status.sites, 20)
    assert.equal(visits.status.rigLimit, gardenFinchLimit)
    const perch = new Vector3(x + .704, elevation + .865, z)
    const track = () => new Vector3(...visits.status.lead! as [number, number, number])
    assert.ok(track().distanceTo(perch) < .003)
    const wings = visits.group.getObjectByName('FinchLeftWing')!
    const folded = wings.quaternion.clone()
    visits.tick(4.67, camera)
    assert.ok(Math.abs(track().y - (elevation + pool.max.y - .025)) < .018)
    assert.ok(Math.abs(track().x - x) < .32)
    const splash = visits.group.getObjectByName('FinchDroplets')!
    assert.ok(splash.scale.x > .4)
    visits.tick(7.93, camera)
    assert.ok(track().y > elevation + 1.52)
    assert.ok(wings.quaternion.angleTo(folded) > .9)
    assert.ok(splash.scale.x < .002)
    visits.tick(11.9, camera)
    assert.ok(track().distanceTo(perch) < .003)
    visits.tick(11.9, new Vector3(300, elevation + 2, -200))
    assert.equal(visits.status.visible, 0)
  } finally { visits.dispose() }
})
