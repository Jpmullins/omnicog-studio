import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Matrix4, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { lumaAssetFiles } from "@merocosm/worlds/shared/luma-assets"
import { makePackingSnap, packingInlet, packingOutfeed, packingStations, packingTray, planPackingLines, samplePackingTray } from "@merocosm/worlds/shared/luma-orchard-packing"
import { stampSitePreset } from "@merocosm/worlds/shared/luma-site-presets"
import { createOrchard } from '../src/shared/survey-campus.js'
import { makeSiteInstances, retainPlaceLibrary, templatesForPlace } from "@merocosm/worlds/ui/organization-place-models"
import type { PlaceLibrary } from "@merocosm/worlds/ui/organization-place-models"

const washer = 'luma/orchard-packing-washer', grader = 'luma/orchard-packing-grader'
const itemsFor = (rotation: 0 | 1 | 2 | 3 = 0) => stampSitePreset('orchard-packing-line', rotation, 0, 0, 'line', 20)!

test('A complete packing line accepts each quarter turn and rejects severed or ambiguous rails', () => {
  for (const turn of [0, 1, 2, 3] as const) {
    const items = itemsFor(turn)
    const [line] = planPackingLines([{ floor: 2, items }])
    assert.deepEqual(line.stops.map(stop => stop.asset), [packingInlet, washer, grader, packingOutfeed])
    assert.ok(line.stops.every(stop => stop.floor === 2 && stop.rotation === turn))
    for (const boundary of line.stops.slice(1).map(stop => stop.start)) {
      const before = samplePackingTray(line, boundary - 1e-5)!
      const after = samplePackingTray(line, boundary)!
      assert.ok(Math.abs(before.travel - 1.4) < .001 && Math.abs(after.travel + 1.4) < .001)
      assert.equal(before.height, after.height)
    }
    assert.equal(samplePackingTray(line, line.duration + .1), undefined)
    assert.deepEqual(planPackingLines([{ floor: 2, items: items.filter(item => item.asset !== washer) }, { floor: 3, items: [items[1]] }]), [])
    assert.deepEqual(planPackingLines([{ floor: 2, items: [...items, { ...items[1], id: 'overlap' }] }]), [])
  }
})

test('Conveyor ends snap in the direction of travel and stay available after editing', () => {
  const items = itemsFor(1)
  const intake = items[0], wash = items[1]
  const snap = makePackingSnap([intake])
  const joint = snap(washer, wash.x + .15, wash.z + .19)
  assert.ok(Math.hypot(joint.x - wash.x, joint.z - wash.z) < 1e-7)
  assert.equal(joint.rotation, 1)
  assert.ok(joint.join)
  assert.equal(snap(washer, wash.x + .15, wash.z + .19, 3).join, undefined)
  assert.equal(snap(packingInlet, wash.x, wash.z).join, undefined)
  assert.equal(makePackingSnap(items)(washer, wash.x, wash.z).join, undefined)
  assert.ok(makePackingSnap(items, wash.id)(washer, wash.x, wash.z).join)
})

test('A placed apricot tray rides the authored lift, joins the line and arrives at the collection bay', async () => {
  const library: PlaceLibrary = new Map()
  const assets = [packingInlet, washer, grader, packingOutfeed, packingTray] as const
  for (const asset of assets) {
    const data = await readFile('public/luma-assets/' + lumaAssetFiles[asset])
    const { scene, animations } = await new GLTFLoader().parseAsync(Uint8Array.from(data).buffer, '')
    const clip = asset === packingTray ? undefined : packingStations[asset].clip
    if (clip) assert.ok(animations.some(animation => animation.name === clip))
    library.set(asset, templatesForPlace(scene, animations, { preciseBounds: true, rigClip: clip }))
  }
  const release = retainPlaceLibrary(library)
  const layouts = createOrchard('LUMA Orchard', 'packing-test').nodes[0].appearance!.sites!
  const site = makeSiteInstances(layouts, library)
  try {
    const production = site.packingLines!
    const stages = new Set()
    assert.equal(production.status.lines, 1)
    const actor = production.trayMeshes[0]
    const matrix = new Matrix4()
    const coords = () => {
      actor.getMatrixAt(0, matrix)
      return new Vector3().setFromMatrixPosition(matrix)
    }
    const home = coords()
    assert.ok(Math.abs(home.y - .31) < .004)
    production.update(.1, false)
    assert.deepEqual(coords(), home)
    for (let i = 0; i < 18; i++) production.update(.11)
    assert.ok(coords().y - home.y > .45)
    let previous: Vector3 | undefined
    for (let i = 0; i < 138; i++) {
      production.update(.11)
      stages.add(production.status.stage)
      if (production.status.visible && production.status.completed === 0) {
        const current = coords()
        if (previous) assert.ok(previous.distanceTo(current) < .25)
        previous = current
      }
    }
    assert.ok(['intake', 'rinse', 'inspect', 'outfeed'].every(stage => stages.has(stage)))
    assert.ok(stages.has(undefined))
    for (let i = 0; i < 30; i++) production.update(.11)
    assert.equal(production.status.completed, 1)
  } finally { site.dispose(); release() }
})
