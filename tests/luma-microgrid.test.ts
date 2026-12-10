import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Matrix4 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { lumaAssetFiles } from "@merocosm/worlds/shared/luma-assets"
import { stampSitePreset } from "@merocosm/worlds/shared/luma-site-presets"
import { microgridClip, microgridConsole, microgridFlywheel } from "@merocosm/worlds/ui/luma-microgrid"
import { makeSiteInstances, retainPlaceLibrary, templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"
import type { PlaceLibrary } from "@merocosm/worlds/ui/organization-place-models"

test('The Blender microgrid poses follow wind, solar, stored energy, and charging aircraft on each floor', async () => {
  const library: PlaceLibrary = new Map(await Promise.all(([microgridFlywheel, microgridConsole] as const).map(async asset => {
    const data = await readFile('public/luma-assets/' + lumaAssetFiles[asset])
    const { scene, animations } = await new GLTFLoader().parseAsync(Uint8Array.from(data).buffer, '')
    assert.equal(animations.find(clip => clip.name === microgridClip(asset))?.duration, 12)
    return [asset, templatesForPlace(scene, animations, { rigClip: microgridClip(asset), preciseBounds: true })] as const
  })))
  const release = retainPlaceLibrary(library)
  const lower = stampSitePreset('renewables-courtyard', 0, 0, 0, 'lower', 10)!
  const upper = stampSitePreset('renewables-courtyard', 1, 0, 0, 'upper', 10)!
    .filter(item => item.asset !== 'luma/wind-rotor')
  const console = lower.find(item => item.asset === microgridConsole)!
  lower.push({ ...console, id: 'second-power-console', x: console.x + 7 })
  const site = makeSiteInstances([{ floor: 0, items: lower }, { floor: 1, items: upper }], library)
  try {
    const grid = site.microgrid!
    const meters = site.objects.filter(mesh => mesh.userData.assetId === microgridConsole)
    function consolePoses() {
      return meters.map(mesh => Array.from({ length: 3 }, (_, index) => {
        const matrix = new Matrix4()
        mesh.getMatrixAt(index, matrix)
        return matrix.toArray()
      }))
    }
    assert.deepEqual([grid.status.stores, grid.status.consoles], [2, 3])
    const sun = { x: .1, y: .8, z: .59 }
    grid.update(.1, { sun, daylight: 1, wind: 3.2 }, true)
    const day = grid.status.floors
    const dayPoses = consolePoses()
    assert.ok(day.every(state => state.solar > .9 && state.reserve > .45 && state.flow === 'storing'))
    assert.ok(day[0].wind > 0)
    assert.equal(day[1].wind, 0)
    assert.ok(day[0].solar > day[1].solar)

    grid.update(.1, { sun, daylight: 1, wind: 3.2, wetness: 1 }, true)
    assert.ok(grid.status.floors[0].solar < day[0].solar / 2)

    const charging = { mode: 'charge', pad: { floor: 0 } } as const
    const dusk = { sun, daylight: 0, wind: 3.2, docks: [
      charging, charging, { mode: 'ready', pad: { floor: 1 } }, { mode: 'charge', pad: { floor: 3 } },
    ] } as const
    const beforeDusk = grid.status.floors
    grid.update(.1, dusk, true)
    const night = grid.status.floors
    assert.deepEqual(night.map(state => state.chargingPads), [2, 0])
    assert.deepEqual(night.map(state => state.solar), [0, 0])
    assert.ok(Math.abs(night[0].load - night[1].load - .094) < 1e-10)
    assert.ok(night.every((state, index) => state.flow === 'supplying' && state.reserve < beforeDusk[index].reserve))
    const nightPoses = consolePoses()
    for (let slot = 0; slot < 3; slot++) assert.ok(nightPoses.some((mesh, index) => !mesh[slot].every(
      (value, element) => value === dayPoses[index][slot][element])))

    grid.update(.1, { sun, daylight: 1, wind: 8 }, false)
    assert.deepEqual(grid.status.floors, night)
    assert.deepEqual(consolePoses(), nightPoses)
    for (let step = 0; step < 320; step++) grid.update(.1, { ...dusk, wind: 0 }, true)
    assert.ok(grid.status.floors.every(state => state.reserve === 0 && state.flow === 'low reserve'))
  } finally { site.dispose(); release() }
})
