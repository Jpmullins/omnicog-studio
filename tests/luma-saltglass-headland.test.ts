import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import published from "@merocosm/worlds/shared/luma-published-assets.json" with { type: 'json' }
import { createSaltglassReach } from '../src/shared/survey-campus.js'
import { sitePropBounds, siteWalkwayBounds, siteWaterCuts } from "@merocosm/worlds/ui/luma-site-layout"
import { campusLayout } from "@merocosm/worlds/ui/organization-landscape"
import { createCampusSurvey, planCampusSurvey, surveySites } from "@merocosm/worlds/ui/luma-campus-survey"
import { samplingTargets } from "@merocosm/worlds/ui/luma-survey-samples"

const landforms = ['luma/saltglass-chalk-headland', 'luma/saltglass-marram-dune'] as const

async function binaryModel(file: string) {
  const bytes = await readFile('public/luma-assets/' + file)
  const jsonSize = bytes.readUInt32LE(12)
  const gltf = JSON.parse(bytes.toString('utf-8', 20, 20 + jsonSize))
  assert.equal(bytes.toString('ascii', 0, 4), 'glTF')
  return { gltf, bytes, dataStart: 28 + jsonSize }
}

test('Both coastal landforms ship embedded surfaces, rooted wind weights, and matching lighter meshes', async () => {
  for (const asset of landforms) {
    const detail = published.outdoor[asset]
    const lighter = Object.entries(published.overviews).find(([id]) => id === detail.overview)?.[1]
    assert.ok(lighter)
    assert.ok(lighter.triangles < detail.triangles * .2)
    for (const file of [detail.file, lighter.file]) {
      const { gltf, bytes, dataStart } = await binaryModel(file)
      const materials = gltf.materials as { name: string; normalTexture?: object; pbrMetallicRoughness?: { baseColorTexture?: object } }[]
      assert.ok(materials.some(mat => mat.normalTexture && mat.pbrMetallicRoughness?.baseColorTexture))
      assert.ok(gltf.images.length >= 5 && gltf.images.every((image: { bufferView?: number; uri?: string }) =>
        Number.isInteger(image.bufferView) && image.uri === undefined))
      const grasses = (gltf.meshes as { primitives: { material: number; attributes: Record<string, number> }[] }[])
        .flatMap(mesh => mesh.primitives).filter(primitive => materials[primitive.material].name.startsWith('LUMA shore grass'))
      assert.equal(grasses.length, 4)
      for (const { attributes } of grasses) {
        const accessor = gltf.accessors[attributes._LUMA_WIND]
        const view = gltf.bufferViews[accessor.bufferView]
        assert.equal(accessor.componentType, 5126)
        assert.equal(accessor.type, 'SCALAR')
        const base = dataStart + (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0)
        const weights = Array.from({ length: accessor.count }, (_, i) => bytes.readFloatLE(base + i * (view.byteStride ?? 4)))
        assert.ok(weights.includes(0) && weights.includes(1), 'marram roots stay fixed and its tips can bend')
        assert.ok(weights.every(value => value >= 0 && value <= 1))
      }
      if (file === lighter.file) assert.deepEqual(gltf.scenes[gltf.scene ?? 0].extras.lumaPlacementSize,
        [detail.width, detail.height, detail.depth])
    }
  }
})

test('The new headland and dunes leave the harbor, causeway, and survey corridor clear', () => {
  const world = createSaltglassReach('Saltglass', 'saltglass-headland-test')
  const sites = world.nodes[0].appearance!.sites!
  const dry = sites[0].items.filter(prop => prop.asset === landforms[0] || prop.asset === landforms[1])
  assert.equal(dry.length, 3)
  const water = siteWaterCuts(sites)
  const walks = siteWalkwayBounds(sites)
  for (const prop of dry) {
    const bounds = sitePropBounds(prop, 0)
    assert.ok([...water, ...walks].every(other =>
      Math.abs(bounds.x - other.x) > (bounds.width + other.width) / 2 ||
      Math.abs(bounds.z - other.z) > (bounds.depth + other.depth) / 2), prop.id)
  }
  const nodes = world.nodes.slice(1)
  const yard = campusLayout(nodes, 'garden', water)!.flightYards.get('saltglass-yard')!
  const targets = surveySites(nodes, 0, 'saltglass-yard', yard.apron, undefined, samplingTargets(sites))
  const survey = createCampusSurvey(planCampusSurvey(yard, targets, nodes, new Map()), 24)
  assert.ok(survey.canLaunch)
  survey.launch()
  const envelopes = dry.map(prop => ({ ...sitePropBounds(prop, 0), top: published.outdoor[prop.asset as typeof landforms[number]].height }))
  let airborne = false
  for (let t = 0; t < 90 && survey.stage !== 'complete'; t += .125) {
    survey.advance(.125)
    airborne ||= survey.status.airborne === 24
    for (const aircraft of survey.poses) for (const feature of envelopes) {
      assert.ok(Math.abs(aircraft.x - feature.x) > feature.width / 2 + .53 ||
        Math.abs(aircraft.z - feature.z) > feature.depth / 2 + .53 || aircraft.y > feature.top + .6)
    }
  }
  assert.ok(airborne)
  assert.equal(survey.stage, 'complete')
})
