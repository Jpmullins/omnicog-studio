import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { AnimationMixer, Matrix4, Raycaster, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { createWaterfront } from '../src/shared/survey-campus.js'
import { planWalkwayRoutes, samplePedestrianRoute } from "@merocosm/worlds/shared/luma-pedestrian-route"
import type { SiteLayout } from '../src/shared/society.js'
import { campusLayout } from "@merocosm/worlds/ui/organization-landscape"
import { makeSiteInstances, templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"
import type { PlaceLibrary } from "@merocosm/worlds/ui/organization-place-models"
import { canalWaterCuts, cutLandRects, floatingSamplerBase, onCanalWater, tideSampler, waterline } from "@merocosm/worlds/ui/luma-site-layout"

const world = createWaterfront('Waterfront', 'test-waterfront')
const layouts = world.nodes[0].appearance!.sites!
const cuts = canalWaterCuts(layouts)

test('Joined canal modules cut exactly their own floor and remain clear of automatic pavement', () => {
  assert.deepEqual(cuts, [{ x: 0, z: 0, floor: 0, width: 6.32, depth: 38 }])
  const terrain = { x: 0, z: 0, floor: 0, width: 54, depth: 48 }
  const pieces = cutLandRects([terrain, { ...terrain, floor: 1 }], cuts)
  assert.deepEqual(pieces.filter(piece => piece.floor === 1), [{ ...terrain, floor: 1 }])
  assert.ok(Math.abs(pieces.filter(piece => piece.floor === 0).reduce((area,piece) => area + piece.width*piece.depth,0) - (54*48-6.32*38)) < 1e-8)
  assert.equal(onCanalWater(cuts, 0, 1, -11), true)
  assert.equal(onCanalWater(cuts, 1, 1, -11), false)
  const campus = campusLayout(world.nodes.slice(1),'garden',cuts)!
  for (const rect of [...campus.footprints,...campus.walks,...campus.plazas]) for (const cut of cuts) {
    assert.ok(rect.floor !== cut.floor || Math.abs(rect.x-cut.x) >= (rect.width+cut.width)/2 || Math.abs(rect.z-cut.z) >= (rect.depth+cut.depth)/2)
  }
  const sources: SiteLayout[] = [{ floor: 2, items: Array.from({ length: 1024 }, (_, index) => ({
    id: 'east-reach-'+index, asset: 'luma/canal-reach' as const, x: index*8, z: 9, rotation: 1,
  })) }]
  assert.deepEqual(canalWaterCuts(sources), [{ floor: 2, x: 4092, z: 9, width: 8192, depth: 6.32 }])
})

async function glb(stem: string) {
  const bytes = await readFile('public/luma-assets/' + stem + '.glb')
  return new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset+bytes.byteLength),'')
}

test('The connected crossing follows the Blender deck and both canal meshes meet at one water level', async () => {
  const bridge = 'luma/quay-bridge', reach = 'luma/canal-reach', head = 'luma/canal-headwater'
  const assets = [bridge,reach,head] as const
  const library = new Map(await Promise.all(assets.map(async id => [id, templatesForPlace((await glb(id.slice('luma/'.length))).scene)] as const)))
  const rendered = makeSiteInstances(layouts,library)
  try {
    assert.equal(rendered.waterFinishes, 2)
    rendered.group.updateMatrixWorld(true)
    for (const id of [reach,head]) {
      const mesh = rendered.objects.find(object => object.userData.assetId === id && !Array.isArray(object.material) && object.material.name.startsWith('LUMA canal water'))!
      const transform = new Matrix4()
      mesh.getMatrixAt(0,transform)
      const sample = new Vector3().fromBufferAttribute(mesh.geometry.attributes.position,0).applyMatrix4(transform)
      assert.ok(Math.abs(sample.y-waterline) < 1e-5)
    }
    const route = planWalkwayRoutes(layouts)
    assert.equal(route.endpoints.length, 2)
    const cross = route.route(route.endpoints[0],route.endpoints[1])!
    assert.ok(cross.length > 26.8)
    const centre = samplePedestrianRoute(cross,cross.length/2)
    assert.ok(Math.abs(centre.x) < .001 && Math.abs(centre.y - .856) < .002)
    const decking = rendered.objects.filter(mesh => mesh.userData.assetId === bridge && !Array.isArray(mesh.material) && mesh.material.name === 'Natural bronze timber deck')
    const ray = new Raycaster(new Vector3(0,4,0),new Vector3(0,-1,0))
    const hit = ray.intersectObjects(decking)[0]
    assert.ok(hit && Math.abs(hit.point.y-centre.y) < .007)
  } finally { rendered.dispose() }
})

test('Only the tide samplers on water drift and the Blender action remains playable', async () => {
  const asset = await glb('tide-sampler')
  const clip = asset.animations.find(clip => clip.name === 'Harbor drift')!
  const moving = asset.scene.getObjectByName('BuoyFloat')!
  const mixer = new AnimationMixer(asset.scene)
  mixer.clipAction(clip).play()
  mixer.update(.92)
  assert.ok(moving.position.y > .02 && moving.quaternion.w < 1)
  mixer.stopAllAction()
  const library: PlaceLibrary = new Map([[tideSampler,templatesForPlace(asset.scene,asset.animations)]])
  const items: SiteLayout['items'] = [...layouts[0].items,{ id: 'sampler-on-quay', asset: tideSampler, x: 8, z: 6, rotation: 3 }]
  const scene = makeSiteInstances([{ floor: 0, items }],library)
  try {
    const samplers = scene.tideSamplers!
    const hull = scene.objects[0], before = new Matrix4(), actual = new Matrix4(), dry = new Matrix4()
    assert.equal(samplers.status.floating, 3)
    hull.getMatrixAt(0,before)
    hull.getMatrixAt(3,dry)
    assert.ok(Math.abs(before.elements[13]-floatingSamplerBase) < .07)
    assert.ok(Math.abs(dry.elements[13]-.03) < 1e-7)
    assert.ok(samplers.update(1.12))
    hull.getMatrixAt(0,actual)
    assert.ok(!before.equals(actual))
    hull.getMatrixAt(3,actual)
    assert.ok(dry.equals(actual))
    assert.equal(samplers.update(1.12), false)
  } finally { scene.dispose() }
})
