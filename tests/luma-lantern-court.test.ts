import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Color, MeshStandardMaterial, PointLight, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { lumaAssetFiles, publishedAssetMotion } from "@merocosm/worlds/shared/luma-assets"
import { planWalkwayRoutes } from "@merocosm/worlds/shared/luma-pedestrian-route"
import { resolveSiteFinish, siteFinishPalette } from "@merocosm/worlds/shared/luma-site-kit"
import { stampSitePreset } from "@merocosm/worlds/shared/luma-site-presets"
import { createLanternCourt } from '../src/shared/survey-campus.js'
import { makeSiteInstances, templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"
import { practicalLightStrength } from "@merocosm/worlds/ui/luma-site-lighting"
import { sitePropElevation } from "@merocosm/worlds/ui/luma-site-layout"

test('The Lantern Court carries its finishes and lighting from the Blender kit into a walkable world', () => {
  const court = createLanternCourt('Lantern Court', 'lantern-test')
  const { sites, lighting } = court.nodes[0].appearance!
  assert.equal(lighting, 'blue-hour')
  const route = planWalkwayRoutes(sites!)
  assert.ok(route.route(route.endpoints[0], route.endpoints[1])!.length > 23)
  const template = stampSitePreset('lantern-promenade', 3, 60, 10, 'rotated', 40)!
  const kiosks = (items: typeof template) => items.filter(item => item.asset === 'luma/lantern-kiosk').map(item => item.finish)
  assert.deepEqual(kiosks(template), ['celadon', 'apricot', 'iris'])
  assert.deepEqual(kiosks(template), kiosks(sites![0].items))
  assert.equal(resolveSiteFinish('luma/lantern-kiosk', 'older-finish')?.id, 'porcelain')
  assert.equal(sites![0].items.find(item => item.asset === 'luma/moon-gate')?.finish, 'celadon')
})

test('1,200 props share each authored mesh across four finishes and retain their finish through selection', async () => {
  const asset = 'luma/lantern-court-lamp'
  const palette = siteFinishPalette(asset)!
  const bytes = await readFile('public/luma-assets/' + lumaAssetFiles[asset])
  const { scene, animations } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
  const templates = templatesForPlace(scene, animations, publishedAssetMotion(asset))
  const instances = makeSiteInstances([{ floor: 0, items: Array.from({ length: 1200 }, (_, i) => ({
    id: 'lamp-' + i, asset, x: i % 50 * 2.1, z: Math.floor(i / 50) * 2.1, rotation: i % 4,
    finish: palette.options[i % palette.options.length].id,
  })) }], new Map([[asset, templates]]), 0)
  try {
    assert.equal(instances.instances, 1200)
    assert.equal(instances.objects.length, templates.length)
    assert.ok(instances.objects.every(mesh => mesh.count === 1200))
    const colored = instances.objects.find(mesh => mesh.material instanceof MeshStandardMaterial && mesh.material.name === palette.material)!
    const neutral = instances.objects.find(mesh => !mesh.instanceColor)!
    assert.equal(neutral.instanceColor, null)
    const read = (slot: number) => { const color = new Color(); colored.getColorAt(slot, color); return color }
    function check(slot: number, expected: Color) {
      assert.ok(read(slot).toArray().every((channel, index) => Math.abs(channel - expected.toArray()[index]) < 1e-6))
    }
    palette.options.forEach((option, slot) => check(slot, new Color(option.color)))
    const original = read(2)
    instances.highlightPart('lamp-2')
    assert.notDeepEqual(read(2), original)
    check(3, new Color(palette.options[3].color))
    instances.highlightPart(undefined)
    check(2, original)

    const lighting = instances.lighting!
    const sources = lighting.group.children as PointLight[]
    assert.equal(lighting.status.fixtures, 1200)
    assert.equal(lighting.status.active, 0)
    assert.equal(sources.length, 8)
    lighting.update(new Vector3(100, 2, 46), 2)
    const farX = sources[0].position.x
    assert.ok(farX > 90)
    assert.equal(lighting.status.active, 8)
    assert.equal(sources[0].castShadow, false)
    lighting.update(new Vector3(0, 2, 0), 1)
    assert.ok(sources[0].position.x < 3)
    assert.equal(sources[0].intensity, 4)
    lighting.update(new Vector3(0, 2, 0), 0)
    assert.equal(lighting.status.active, 0)
  } finally { instances.dispose() }
})

test('Blender lights preserve their optical center through placement and rise smoothly with the sky clock', async () => {
  const asset = 'luma/lantern-court-lamp'
  const bytes = await readFile('public/luma-assets/' + lumaAssetFiles[asset])
  const { scene, animations } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
  const templates = templatesForPlace(scene, animations, { preciseBounds: true })
  const instances = makeSiteInstances([{ floor: 2, items: [
    { id: 'lamp', asset, x: 10, z: 20, rotation: 1 },
  ] }], new Map([[asset, templates]]))
  try {
    const center = new Vector3()
    scene.getObjectByProperty('isPointLight', true)!.getWorldPosition(center)
    const lighting = instances.lighting!
    lighting.update(new Vector3(10, 16, 20), 2)
    const [light] = lighting.group.children as PointLight[]
    const expected = [10 + center.z, 14 + sitePropElevation(asset) + center.y, 20 - center.x]
    light.position.toArray().forEach((coord, axis) => assert.ok(Math.abs(coord - expected[axis]) < .001))
    assert.ok(Math.abs(light.distance - 6.5) < .001)
    assert.equal(light.intensity, 16)
    assert.deepEqual([0,.5,1,1.5,2,2.5].map(practicalLightStrength), [0,.125,.25,.625,1,.5])
  } finally { instances.dispose() }
})
