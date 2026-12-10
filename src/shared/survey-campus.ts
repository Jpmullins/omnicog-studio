import { initialSociety, roomFurnishing, siteProp, societySchema } from './society.js'
import type { SiteProp, SocietyNode } from './society.js'
import { stampSitePreset } from "@merocosm/worlds/shared/luma-site-presets"
import type { SitePresetId, SiteTurn } from "@merocosm/worlds/shared/luma-site-presets"
import type { PlaceAssetId } from "@merocosm/worlds/shared/place-assets"
import type { LumaRoomStyle } from "@merocosm/worlds/shared/luma-assets"
import type { CampusWeather } from "@merocosm/worlds/shared/luma-weather"
import type { CampusLighting } from "@merocosm/worlds/shared/luma-lighting"
import { sitePropLimit } from "@merocosm/worlds/shared/luma-site-kit"
import livingCampus from "@merocosm/worlds/shared/luma-living-campus.json" with { type: 'json' }
import surveyRange from "@merocosm/worlds/shared/luma-survey-range.json" with { type: 'json' }
import coastalLabRoom from "@merocosm/worlds/shared/luma-coastal-lab-room.json" with { type: 'json' }
import windwardAirRoom from "@merocosm/worlds/shared/luma-windward-air-room.json" with { type: 'json' }
import skyGarden from "@merocosm/worlds/shared/luma-sky-garden.json" with { type: 'json' }

type Stop = {
  id: string; name: string; asset: PlaceAssetId; x: number; z: number; rotation?: SiteTurn; roomStyle?: LumaRoomStyle; purpose: string
  furnishings?: NonNullable<SocietyNode['appearance']>['furnishings']
  facadeFinish?: NonNullable<SocietyNode['appearance']>['facadeFinish']
}
type Court = { preset: SitePresetId; rotation: SiteTurn; x: number; z: number; id?: string }
const stops: readonly Stop[] = [
  { id: 'flight-yard', name: 'East flight yard', asset: 'luma/flight-hangar', x: 31, z: 0, purpose: 'Main hangar and twelve survey charging docks.' },
  { id: 'field-outpost', name: 'West field outpost', asset: 'luma/field-outpost', x: -31, z: 0, purpose: 'Survey outpost with four scout docks and an apron beacon.' },
  { id: 'east-lab', name: 'East instruments lab', asset: 'luma/research-hall', x: 17, z: -11, purpose: 'Maintains optical and environmental survey instruments.' },
  { id: 'west-garden', name: 'West growing house', asset: 'luma/greenhouse', x: -17, z: -11, roomStyle: 'habitat-seed-lab',
    purpose: 'A temperate greenhouse and field survey site.' },
  { id: 'field-operations', name: 'Field operations', asset: 'luma/field-operations', x: 0, z: -10, purpose: 'Covered check-in, route planning and data review.' },
  { id: 'observatory', name: 'Meadow observatory', asset: 'luma/observatory', x: -19, z: 15, purpose: 'Optics station at the western edge of the campus.' },
  { id: 'supply', name: 'Campus supply', asset: 'luma/supply-depot', x: 16, z: 15, purpose: 'Central dispatch and shared field supplies.' },
  { id: 'meadow-stop', name: 'Meadow tram stop', asset: 'luma/tram-station', x: -20, z: 32, rotation: 3, purpose: 'West platform on the campus tram line.' },
  { id: 'yard-stop', name: 'Yard tram stop', asset: 'luma/tram-station', x: 18, z: 32, rotation: 3, purpose: 'East platform on the campus tram line.' },
]
const courts: readonly Court[] = [
  { preset: 'field-service-court', rotation: 0, x: 30, z: -12 },
  { preset: 'water-and-shade', rotation: 0, x: -20, z: -22 },
  { preset: 'trail-waystation', rotation: 1, x: 1, z: 8 },
  { preset: 'rainwater-garden', rotation: 0, x: 0, z: 18.7 },
  { preset: 'biodiversity-plot', rotation: 0, x: -32, z: 15 },
  { preset: 'pollinator-garden', rotation: 0, x: -8, z: 25 },
]
const operationsRoom: NonNullable<SocietyNode['appearance']>['furnishings'] = [{
  floor: 0, includePreset: false, items: [
    { id: 'survey-console', asset: 'luma/standing-console', x: -.5, z: -1.9, rotation: 0, scale: 1 },
    { id: 'calibration-bench', asset: 'luma/instrument-bench', x: 2.6, z: .65, rotation: 3, scale: .9 },
    { id: 'field-lens-archive', asset: 'luma/optical-archive', x: -2.85, z: .45, rotation: 1, scale: 1 },
  ],
}]
const saltglassLab: Stop['furnishings'] = [{
  floor: 0, includePreset: false, items: coastalLabRoom.map(item => roomFurnishing.parse(item)),
}]
const windwardLab: Stop['furnishings'] = [{
  floor: 0, includePreset: false, items: windwardAirRoom.map(item => roomFurnishing.parse(item)),
}]

export function createSurveyCampus(name: string, id: string) {
  return createCampus(name, id, stops, courts, [], 'Survey habitat with two flight yards and a campus tram.')
}

export function createLivingCampus(name: string, id: string) {
  // The whole starter still passes the saved-world schema after layout instancing.
  return createCampus(name, id, livingCampus.places as Stop[], livingCampus.layouts as Court[],
    livingCampus.props.map(item => siteProp.parse(item)), 'Living research campus with a garden promenade, renewable systems, tram and two 24-aircraft survey hubs.')
}

export function createTransitGarden(name: string, id: string) {
  const places: Stop[] = [
    { id: 'transit-conservatory', name: 'Palm court conservatory', asset: 'luma/canopy-conservatory', x: 12.8, z: 5, rotation: 3,
      roomStyle: 'habitat-conservatory', purpose: 'A public reading lounge overlooking the moving promenade.' },
    { id: 'transit-sunroom', name: 'West garden sunroom', asset: 'luma/sunroom-pavilion', x: -12.2, z: 1.2, rotation: 1,
      roomStyle: 'habitat-conservatory', purpose: 'A shaded meeting room among the public gardens.' },
    { id: 'transit-west', name: 'Garden tram stop', asset: 'luma/tram-station', x: -14.4, z: -18.5, rotation: 3,
      purpose: 'Boarding for the garden side of the tram line.' },
    { id: 'transit-east', name: 'Conservatory tram stop', asset: 'luma/tram-station', x: 14.4, z: -18.5, rotation: 3,
      purpose: 'Boarding for the conservatory side of the tram line.' },
  ]
  return createCampus(name, id, places, [
    { preset: 'moving-promenade', rotation: 0, x: 0, z: 0 },
    { preset: 'birch-glade', rotation: 1, x: -8.3, z: 12.4 },
    { preset: 'pollinator-garden', rotation: 0, x: 7.6, z: -8.4 },
  ], [
    siteProp.parse({ id: 'garden-birdbath-south', asset: 'luma/finch-birdbath', x: 3.15, z: 5.95, rotation: 3 }),
    siteProp.parse({ id: 'garden-birdbath-north', asset: 'luma/finch-birdbath', x: -3.45, z: -6.2, rotation: 1 }),
  ], 'Two moving walkways connect a tram plaza and a shaded public garden with finch baths.')
}

export function createMarketQuarter(name: string, id: string) {
  const places: Stop[] = [
    { id: 'market-hall', name: 'Ribbon market hall', asset: 'luma/market-hall', x: 0, z: -12.8, facadeFinish: 'kiln',
      purpose: 'A public market for produce and ceramic goods, with a sheltered arcade entrance.' },
    { id: 'market-exchange', name: 'Craft exchange', asset: 'luma/market-workshop', x: -14, z: -1.5, rotation: 1, facadeFinish: 'canal',
      purpose: 'Repairs and exchanges goods from the market workshops.' },
    { id: 'market-gallery', name: 'Market reading gallery', asset: 'luma/market-reading-gallery', x: 14, z: -0.5, rotation: 3, facadeFinish: 'iris',
      purpose: 'Provides a quiet place to read above the market court.' },
  ]
  return createCampus(name, id, places, [{ preset: 'ribbon-market-court', rotation: 0, x: 0, z: 0 }], [],
    'A market hall, craft exchange, and reading gallery enclose a public court with a turning petal sculpture.', { lighting: 'golden-hour' })
}

export function createSkyGarden(name: string, id: string) {
  const { portZ, terracePortZ } = skyGarden
  const gardenZ = -portZ - terracePortZ
  const world = createCampus(name, id, [
    { id: 'garden-reading-room', name: 'Sky Garden reading room', asset: 'luma/canopy-conservatory', x: -13.4, z: -.46, rotation: 1,
      roomStyle: 'habitat-conservatory', purpose: 'A neighborhood reading room beside the public lift and planted terrace.' },
  ], [], [
    siteProp.parse({ id: 'sky-garden-entry', asset: 'luma/walkway-landing', x: 0, z: portZ + 6, rotation: 2 }),
    siteProp.parse({ id: 'sky-garden-walk', asset: 'luma/walkway-straight', x: 0, z: portZ + 2, rotation: 0 }),
    siteProp.parse({ id: 'sky-garden-lift', asset: 'luma/sky-garden-lift', x: 0, z: 0, rotation: 0 }),
    siteProp.parse({ id: 'sky-garden-terrace', asset: 'luma/sky-garden-terrace', x: 0, z: gardenZ, rotation: 0 }),
  ], 'Ride through a glazed lift shaft from the public path to a planted terrace seven metres above the garden.')
  world.nodes[0].appearance!.sites!.push({ floor: 1, items: [
    siteProp.parse({ id: 'sky-terrace-bench', asset: 'luma/lantern-settee', x: -1.59, z: gardenZ - 2.25, rotation: 1, finish: 'celadon' }),
  ] })
  return societySchema.parse(world)
}

export function createTideFerry(name: string, id: string) {
  return createCampus(name,id,[
    { id: 'tide-porch', name: 'South tide porch', asset: 'luma/sunroom-pavilion', x: -16.8, z: 13.8, rotation: 1,
      roomStyle: 'habitat-conservatory', purpose: 'A public reading porch and garden ferry meeting point.' },
    { id: 'north-tide-conservatory', name: 'North tide conservatory', asset: 'luma/canopy-conservatory', x: 18.5, z: -13.2, rotation: 3,
      roomStyle: 'habitat-conservatory', purpose: 'A glasshouse overlooking the planted ferry basin.' },
  ], [
    { preset: 'tide-ferry-gardens', x: 0, z: 0, rotation: 0 },
    { preset: 'birch-glade', x: 7.3, z: 14.1, rotation: 1 },
    { preset: 'pollinator-garden', x: -8.75, z: -13.5, rotation: 2 },
  ], [], 'Walk aboard the solar ferry and cross between two planted waterfront gardens.')
}

export function createPebbleCourt(name: string, id: string) {
  const places: Stop[] = [
    { id: 'pebble-workshop', name: 'Pebble service workshop', asset: 'luma/switchback-workshop', x: -12.8, z: -2.6, rotation: 1,
      purpose: 'Maintains the courtyard sweeper and sorts the collected garden debris.' },
    { id: 'pebble-garden', name: 'Court garden terraces', asset: 'luma/garden-terraces', x: 12.9, z: -2.8, rotation: 3,
      purpose: 'Propagates new planting stock for the beds alongside the public crossing.' },
  ]
  return createCampus(name, id, places, [
    { preset: 'pebble-service-court', rotation: 0, x: 0, z: 0 },
    { preset: 'birch-glade', rotation: 1, x: -7.3, z: 10.8 },
  ], [], 'A shared pedestrian court with an animated municipal sweeper and charging station.')
}

export function createSurveyRange(name: string, id: string) {
  return createCampus(name, id, surveyRange.places as Stop[], surveyRange.layouts as Court[], surveyRange.props.map(item => siteProp.parse(item)),
    'Environmental survey range with four 24-aircraft yards and an optical calibration plot for each sector.')
}

export function createArcadeDistrict(name: string, id: string) {
  const arcade: Stop[] = [
    { id: 'arcade-sunroom', name: 'Cedar sunroom', asset: 'luma/sunroom-pavilion', x: -14, z: 8, rotation: 1,
      purpose: 'A glazed public reading room and sheltered meeting place.' },
    { id: 'arcade-workshop', name: 'Switchback workshop', asset: 'luma/switchback-workshop', x: 14, z: 4, rotation: 3, roomStyle: 'habitat-maintenance',
      purpose: 'Balances survey rotors and cleans field hardware in a quiet maintenance bay.' },
    { id: 'arcade-terraces', name: 'Meadow garden terraces', asset: 'luma/garden-terraces', x: 0, z: 18, rotation: 2, roomStyle: 'habitat-seed-lab',
      purpose: 'Growing rooms and shallow planted roofs for native species.' },
    { id: 'arcade-studios', name: 'Skybridge studios', asset: 'luma/skybridge-studios', x: 0, z: -14,
      purpose: 'Two production studios connected by a covered upper gallery.' },
  ]
  const gardens: Court[] = [
    { preset: 'renewables-courtyard', rotation: 0, x: 12, z: -11 },
    { preset: 'rainwater-garden', rotation: 1, x: -12, z: -9 },
    { preset: 'birch-glade', rotation: 2, x: 13, z: 19 },
  ]
  return createCampus(name, id, arcade, gardens, [], 'A compact district of modular buildings linked by garden paths.')
}

export function createWaterfront(name: string, id: string) {
  const waterfront: Stop[] = [
    { id: 'quay-west-lab', name: 'Water quality lab', asset: 'luma/field-operations', x: -16, z: -8, rotation: 1,
      purpose: 'Collects river samples and maintains the floating tide stations.' },
    { id: 'quay-commons', name: 'Tideland sunroom', asset: 'luma/sunroom-pavilion', x: -15, z: 8, rotation: 1,
      purpose: 'A public lounge overlooking the canal.' },
    { id: 'quay-research', name: 'Quay instruments lab', asset: 'luma/research-hall', x: 16, z: -8, rotation: 3,
      purpose: 'Calibrates the optical water-quality sensors.' },
    { id: 'quay-greenhouse', name: 'Reed propagation terraces', asset: 'luma/garden-terraces', x: 16, z: 10, rotation: 3, roomStyle: 'habitat-seed-lab',
      purpose: 'Raises native wetland plants and supplies the canal banks.' },
  ]
  const gardens: Court[] = [
    { preset: 'quay-crossing', rotation: 0, x: 0, z: 0 },
    { preset: 'birch-glade', rotation: 1, x: -9.7, z: 12.9 },
    { preset: 'pollinator-garden', rotation: 2, x: 10, z: -14.1 },
  ]
  return createCampus(name, id, waterfront, gardens, [], 'Planted waterfront with a continuous canal, arched footbridge, and floating survey samplers.')
}

export function createOrchard(name: string, id: string) {
  const places: Stop[] = [
    { id: 'blossom-yard', name: 'Blossom survey hub', asset: 'luma/survey-hub', x: -34, z: 6, rotation: 3,
      purpose: 'Launches the west team to survey the blossoms and leaf cover.' },
    { id: 'harvest-yard', name: 'Harvest survey hub', asset: 'luma/survey-hub', x: 34, z: 6, rotation: 1,
      purpose: 'Launches the east team to observe the fruiting trees and irrigation beds.' },
    { id: 'orchard-operations', name: 'Orchard field operations', asset: 'luma/field-operations', x: 0, z: -17,
      purpose: 'Reviews canopy observations and maintains the row scanners.' },
    { id: 'orchard-nursery', name: 'Orchard propagation terraces', asset: 'luma/garden-terraces', x: 0, z: 15, rotation: 2, roomStyle: 'habitat-seed-lab',
      purpose: 'Raises new trees and keeps a shared library of orchard instruments.' },
  ]
  const plots: Court[] = [
    { preset: 'orchard-survey-plot', x: -15.5, z: -12.25, rotation: 0, id: 'blossom-plot' },
    { preset: 'orchard-survey-plot', x: 14, z: -1.1, rotation: 2, id: 'harvest-plot' },
    { preset: 'water-and-shade', x: 15, z: 12, rotation: 0 },
    { preset: 'orchard-packing-line', x: -12.1, z: 6.8, rotation: 1, id: 'orchard-packing-yard' },
  ]
  return createCampus(name, id, places, plots, [], 'Civilian orchard survey with two 24-aircraft crews, articulated canopy scanners, and irrigated apricot rows.')
}

export function createEstuary(name: string, id: string) {
  const places: Stop[] = [
    { id: 'kingfisher-yard', name: 'Kingfisher survey hub', asset: 'luma/survey-hub', x: -32, z: 8, rotation: 3,
      purpose: 'Operates the shoreline aircraft and reads the Waterline polarimeter.' },
    { id: 'headland-yard', name: 'Headland survey hub', asset: 'luma/survey-hub', x: 32, z: 9, rotation: 1,
      purpose: 'Sends the standard survey fleet over the dry-bank calibration plots.' },
    { id: 'estuary-lab', name: 'Bluewater field lab', asset: 'luma/field-operations', x: -23, z: -9.9, rotation: 1,
      purpose: 'Calibrates shoreline optics and reviews water and air observations together.' },
    { id: 'estuary-nursery', name: 'Salt meadow conservatory', asset: 'luma/canopy-conservatory', x: 18, z: 10.8, rotation: 3,
      purpose: 'Grows coastal grasses for softer banks and maintains a planted crew shelter.' },
  ]
  const layouts: Court[] = [
    { preset: 'quay-crossing', rotation: 1, x: 0, z: 0 },
    { preset: 'estuary-observation-bank', rotation: 0, x: -10.3, z: -5.70 },
    { preset: 'aerial-calibration-plot', rotation: 2, x: 15.4, z: -11.6 },
    { preset: 'pollinator-garden', rotation: 3, x: -17, z: 10.9 },
    { preset: 'birch-glade', rotation: 2, x: 4.2, z: 15.2 },
  ]
  return createCampus(name, id, places, layouts, [], 'Coastal research district with two civilian drone crews, animated tide samplers and a waterline optics station.')
}

export function createTrailhead(name: string, id: string) {
  const places: Stop[] = [
    { id: 'trail-weather-lab', name: 'Woodland weather lab', asset: 'luma/meridian-observatory', x: 15, z: -14, rotation: 3,
      purpose: 'Tracks local weather and maintains field instruments.' },
    { id: 'trail-growing-house', name: 'Trail growing house', asset: 'luma/canopy-conservatory', x: -15, z: -11, rotation: 1,
      purpose: 'Cultivates native plants for the woodland and offers a public greenhouse.' },
  ]
  return createCampus(name, id, places, [{ preset: 'trailhead-walk', rotation: 0, x: 0, z: 0 }], [],
    'A public woodland walk with an animated landmark, a covered rest point, and two field buildings.')
}

export function createRainGarden(name: string, id: string) {
  const places: Stop[] = [
    { id: 'rain-house', name: 'Rain Garden conservatory', asset: 'luma/canopy-conservatory', x: -16, z: -11, rotation: 1,
      purpose: 'Cultivates wetland plants and keeps a public greenhouse for the rain garden.' },
    { id: 'rain-lab', name: 'Catchment field lab', asset: 'luma/field-operations', x: 15, z: -12, rotation: 3,
      purpose: 'Studies local rainfall and looks after the garden’s water recovery system.' },
  ]
  return createCampus(name, id, places, [
    { preset: 'rainharp-courtyard', rotation: 0, x: 0, z: 0 },
    { preset: 'nursery-rill-terrace', rotation: 0, x: -12.15, z: 4.6 },
  ], [], 'A public rain garden with a covered path, a sculptural collector, and a working nursery watercourse.', { weather: 'rain' })
}

export function createLanternCourt(name: string, id: string) {
  const places: Stop[] = [
    { id: 'lantern-exchange', name: 'Lantern parcel exchange', asset: 'luma/lantern-exchange', x: -15, z: -10, rotation: 1,
      purpose: 'Dispatches neighborhood parcels and offers an evening meeting room.' },
    { id: 'lantern-conservatory', name: 'Lantern conservatory', asset: 'luma/canopy-conservatory', x: 15, z: -11, rotation: 3,
      purpose: 'Maintains the promenade planters and a public lounge.' },
  ]
  return createCampus(name, id, places, [{ preset: 'lantern-promenade', rotation: 0, x: 0, z: 0 }], [],
    'An evening promenade with tea kiosks, opal lamps, and ash seating.', { lighting: 'blue-hour' })
}

export function createSaltglassReach(name: string, id: string) {
  const places: Stop[] = [
    { id: 'saltglass-yard', name: 'Saltglass survey hub', asset: 'luma/survey-hub', x: 28.3, z: 7.35, rotation: 1,
      purpose: 'Launches civilian survey flights over the harbor and the surrounding coastal grassland.' },
    { id: 'saltglass-field-lab', name: 'Saltglass field lab', asset: 'luma/field-operations', x: 16.7, z: -15.2, rotation: 3,
      roomStyle: 'habitat-coastal-lab', furnishings: saltglassLab,
      purpose: 'Reads the skiff’s water samples, catalogs its ampoules, and reviews coastal survey charts.' },
  ]
  return createCampus(name, id, places, [{ preset: 'saltglass-harbor-walk', rotation: 0, x: 0, z: 0 }], [],
    'A tide-washed harbor with a working lighthouse, walkable causeway and a civilian flight yard.', { lighting: 'blue-hour' })
}

export function createMeridianDeck(name: string, id: string) {
  const places: Stop[] = [
    { id: 'meridian-astronomy', name: 'Meridian observatory', asset: 'luma/meridian-observatory', x: -14.6, z: -15, rotation: 1,
      purpose: 'Studies the night sky and maintains the terrace’s public telescope.' },
    { id: 'meridian-light-lab', name: 'Meridian instrument lab', asset: 'luma/field-operations', x: 15, z: -14.2, rotation: 3,
      purpose: 'Calibrates the refractor and archives observations from the night deck.' },
  ]
  return createCampus(name, id, places, [{ preset: 'meridian-night-terrace', rotation: 0, x: 0, z: 0 }], [],
    'An evening observation terrace with a moving refractor, illuminated chart desk, and public walk.', { lighting: 'blue-hour' })
}

export function createWindwardStation(name: string, id: string) {
  const places: Stop[] = [
    { id: 'windward-yard', name: 'Windward survey hangar', asset: 'luma/flight-hangar', x: 27.5, z: 8.7, rotation: 1,
      purpose: 'Launches a twelve-drone civilian survey over the meadow instruments.' },
    { id: 'windward-lab', name: 'Windward field lab', asset: 'luma/field-operations', x: -15.5, z: -14, rotation: 0,
      roomStyle: 'habitat-air-lab', furnishings: windwardLab,
      purpose: 'Scans the aerostat’s air filters, reads wind profiles, and tests a captive Scout in the airflow bench.' },
    { id: 'windward-sunroom', name: 'Windward sunroom', asset: 'luma/sunroom-pavilion', x: 14.8, z: -15.25, rotation: 3,
      purpose: 'A public reading room looking over the weather walk.' },
  ]
  return createCampus(name, id, places, [
    { preset: 'windward-weather-walk', rotation: 0, x: 0, z: 0 },
    { preset: 'aerial-calibration-plot', rotation: 2, x: 14.6, z: -3.1, id: 'windward-calibration-plot' },
    { preset: 'airfield-wind-strip', rotation: 0, x: 36.3, z: 13.9, id: 'windward-wind-strip' },
  ], [siteProp.parse({ id: 'windward-uplink', asset: 'luma/survey-uplink', x: 43.4, z: 2.9, rotation: 0 })],
  'A public meadow walk beside a tethered weather aerostat and a twelve-aircraft civilian survey hangar.')
}

const alderPlaces: readonly Stop[] = [
  { id: 'spring-research', name: 'Alder spring field station', asset: 'luma/field-operations', x: -17, z: 12, rotation: 1,
    purpose: 'Observes spring water chemistry and habitat along the creek.' },
  { id: 'alder-sunroom', name: 'Alder woodland sunroom', asset: 'luma/sunroom-pavilion', x: 17, z: -13, rotation: 3,
    purpose: 'Provides a sheltered public reading room near the woodland.' },
]

export function createAlderRun(name: string, id: string) {
  return createCampus(name, id, alderPlaces, [{ preset: 'alder-stream-crossing', rotation: 0, x: 0, z: 0 }], [],
    'A spring-fed woodland stream with mossy banks, a small cascade, and a walkable ash bridge.')
}

export function createAlderCanopy(name: string, id: string) {
  const crossing = stampSitePreset('alder-stream-crossing', 0, 0, 0, 'alder-stream-crossing', sitePropLimit)
  const ascent = stampSitePreset('alder-canopy-ascent', 3, 14.7, 0, 'alder-canopy-ascent', sitePropLimit)
  if (!crossing || !ascent) throw new Error('Alder Canopy has an invalid outdoor layout.')
  const bank = crossing.filter(item => item.asset !== 'luma/walkway-landing' || item.x < 0)
  const outpost: Stop = { id: 'alder-flight-outpost', name: 'Alder canopy survey outpost', asset: 'luma/field-outpost', x: 27, z: 12,
    purpose: 'Launches four civilian survey drones to record changes in the woodland canopy.' }
  return createCampus(name, id, [...alderPlaces, outpost], [{ preset: 'alder-backwater-habitat', rotation: 0, x: 2.38, z: -4.12 }], [...bank, ...ascent],
    'A woodland creek walk through a planted damselfly habitat, climbing to a covered lookout beside a civilian canopy survey outpost.')
}

export function createForum(name: string, id: string) {
  const places: Stop[] = [
    { id: 'forum-assembly', name: 'Forum assembly hall', asset: 'luma/assembly-hall', x: -14, z: -2, rotation: 1,
      purpose: 'A shaded public hall for reviews and assemblies.' },
    { id: 'forum-observatory', name: 'Meridian observatory', asset: 'luma/meridian-observatory', x: 15, z: -8, rotation: 3,
      purpose: 'Houses the dome optics and an instruments lab.' },
    { id: 'forum-conservatory', name: 'Canopy conservatory', asset: 'luma/canopy-conservatory', x: -6, z: 12, rotation: 2,
      purpose: 'A glazed public lounge in a planted courtyard.' },
    { id: 'forum-exchange', name: 'Lantern exchange', asset: 'luma/lantern-exchange', x: 12, z: 12, rotation: 2,
      purpose: 'Shared parcel dispatch and correspondence between the forum and field stations.' },
  ]
  const gardens: Court[] = [
    { preset: 'canopied-promenade', x: -26, z: -12.5, rotation: 0 },
    { preset: 'pollinator-garden', x: 1, z: 0, rotation: 0 },
    { preset: 'rainwater-garden', x: -2.2, z: -12.0, rotation: 0 },
    { preset: 'renewables-courtyard', x: 17, z: 20.3, rotation: 0 },
    { preset: 'forum-shade-court', x: 27.8, z: -4.6, rotation: 0 },
  ]
  return createCampus(name, id, places, gardens, [], 'A public forum with four modular buildings, planted roofs, a covered promenade, and a shade court that responds to weather and daylight.')
}

function createCampus(name: string, id: string, places: readonly Stop[], layouts: readonly Court[], props: readonly SiteProp[], purpose: string,
  atmosphere?: { weather?: CampusWeather; lighting?: CampusLighting }) {
  const world = initialSociety(name, id)
  const root = world.nodes[0]
  const items = layouts.flatMap(({ preset, rotation, x, z, id = preset }) => {
    const placed = stampSitePreset(preset, rotation, x, z, id, sitePropLimit)
    if (!placed) throw new Error('The survey campus has an invalid outdoor layout.')
    return placed
  })
  const nodes: SocietyNode[] = places.map(({ id, name, asset, x, z, rotation = 0, roomStyle, purpose, furnishings, facadeFinish }) => {
    const room = furnishings ?? (asset === 'luma/field-operations' ? operationsRoom : undefined)
    return {
      id, parentId: root.id, name, kind: 'team', purpose, position: { x, z, floor: 0 },
      appearance: { asset, rotation, ...(roomStyle && { roomStyle }), ...(room && { furnishings: room }), ...(facadeFinish && { facadeFinish }) },
    }
  })
  return societySchema.parse({ ...world, nodes: [
    { ...root, purpose, appearance: { landscape: 'garden', layout: 'district', ...atmosphere, sites: [{ floor: 0, items: [...items, ...props] }] } },
    ...nodes,
  ] })
}
