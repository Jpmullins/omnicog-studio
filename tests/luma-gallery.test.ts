import assert from 'node:assert/strict'
import { stat } from 'node:fs/promises'
import test from 'node:test'
import { findGalleryAssets, galleryEntries, galleryGroupLabels } from "@merocosm/worlds/shared/luma-gallery"
import { placeAssetIds } from "@merocosm/worlds/shared/place-assets"
import { roomFurnishingIds } from "@merocosm/worlds/shared/room-furnishing-catalog"
import { siteKitIds } from "@merocosm/worlds/shared/luma-site-kit"
import { sitePresetIds } from "@merocosm/worlds/shared/luma-site-presets"

test('The gallery includes the authored placement catalogs and has packaged files for every entry', async () => {
  assert.equal(new Set(galleryEntries.map(entry => entry.id)).size, galleryEntries.length)
  assert.deepEqual(findGalleryAssets('building', '').map(asset => asset.id), [...placeAssetIds])
  assert.deepEqual(findGalleryAssets('furnishing', '').map(asset => asset.id), roomFurnishingIds)
  assert.deepEqual(findGalleryAssets('prop', '').map(asset => asset.id), siteKitIds)
  assert.deepEqual(findGalleryAssets('layout', '').map(asset => asset.id), sitePresetIds)
  await Promise.all(galleryEntries.map(async entry => {
    assert.ok((await stat('public/' + entry.thumbnail)).size > 400, entry.id + ' has a rendered thumbnail')
    if ('path' in entry) assert.ok((await stat('public/' + entry.path)).size > 1000, entry.id + ' has a bundled model')
  }))
})

test('Gallery search matches multiple words across names, IDs, and categories', () => {
  assert.deepEqual(findGalleryAssets('all', '  LUMA   scout ').map(asset => asset.id), ['luma/scout-wind-tunnel', 'survey-scout'])
  assert.deepEqual(findGalleryAssets('vehicle', 'scout').map(asset => asset.id), ['survey-scout'])
  assert.deepEqual(findGalleryAssets('layout', 'garden rainwater').map(asset => asset.id), ['rainwater-garden'])
  assert.equal(findGalleryAssets('building', 'scout').length, 0)
  const groups = Object.keys(galleryGroupLabels).length - 1
  assert.equal(new Set(galleryEntries.map(entry => entry.group)).size, groups)
})
