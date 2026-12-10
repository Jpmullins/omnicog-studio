import { useMemo, useState } from 'react'
import type { Ref } from 'react'
import type { SiteLayout, SocietyNode } from '../shared/society.js'
import { isFlightYardAsset } from "@merocosm/worlds/shared/luma-assets"
import { surveyLiveries } from "@merocosm/worlds/shared/luma-survey-liveries"
import { campusSurveyLoopLimit, createCampusSurvey, createSurveyTeams, planCampusSurvey, surveyPlanAirframe, surveySites } from "@merocosm/worlds/ui/luma-campus-survey"
import type { SurveyStatus } from "@merocosm/worlds/ui/luma-campus-survey"
import { createSurveyRelay } from "@merocosm/worlds/ui/luma-survey-relay"
import { nearestSurveyUplink } from "@merocosm/worlds/ui/luma-survey-uplink"
import type { SurveyUplinkSight } from "@merocosm/worlds/ui/luma-survey-uplink"
import { createSectorSurvey, planSectorSurvey, planSurveyRange, rangeYardCount } from "@merocosm/worlds/ui/luma-sector-survey"
import { campusLayout } from "@merocosm/worlds/ui/organization-landscape"
import type { Landscape } from "@merocosm/worlds/ui/organization-landscape"
import type { SurveyFlight, SurveySignal } from "@merocosm/worlds/ui/luma-survey-fleet"
import { nodePosition } from "@merocosm/worlds/ui/organization-map-layout"
import { defaultFlightConditions, describeFlightWind, flightConditions } from "@merocosm/worlds/ui/luma-flight-weather"
import type { FlightConditions } from "@merocosm/worlds/ui/luma-flight-weather"
import { samplingTargets } from "@merocosm/worlds/ui/luma-survey-samples"
import type { SurveySample } from "@merocosm/worlds/ui/luma-survey-samples"
import { siteWaterCuts } from "@merocosm/worlds/ui/luma-site-layout"
import type { SurveyAirframe } from "@merocosm/worlds/ui/luma-airframes"
import { coverageFields } from "@merocosm/worlds/ui/luma-coverage-grid"
import type { CoverageReading } from "@merocosm/worlds/ui/luma-coverage-grid"

type FlightPattern = 'formation' | 'teams' | 'relay' | 'sectors' | 'range' | 'grid'
type Selection = { scope: string; yard: string; partner: string; target: string; aircraft?: number; conditions: FlightConditions; pattern: FlightPattern }
type SurveySimulation = Pick<SurveyFlight, 'poses' | 'formations' | 'docks' | 'advance'> & {
  status: SurveyStatus; canLaunch: boolean; windHold: boolean; canRecall?: boolean; coverageGap?: boolean
  samples: readonly SurveySample[]
  coverage?: readonly CoverageReading[]
  signals?: readonly SurveySignal[]
  uplink?: SurveyUplinkSight
  launch(): void; recall(): void; interrupt?(): void
}
const initialStatus: SurveyStatus = { stage: 'ready', charge: 100, airborne: 0, visited: [] }
const noLayouts: readonly SiteLayout[] = []
const surveyAircraftNames: Partial<Record<SurveyAirframe, string>> = { kingfisher: 'LUMA Kingfisher', skylark: 'LUMA Skylark' }
const statusText: Record<SurveyStatus['stage'], string> = {
  ready: 'Ready on the pads', launch: 'Launching', survey: 'Surveying', return: 'Returning to the flight yard',
  charge: 'Recharging on the pads', complete: 'Recharged and ready',
}

function aircraftLabel(airframe?: SurveyAirframe) {
  const name = airframe && surveyAircraftNames[airframe]
  return name ? ' · ' + name : ''
}

export function useCampusSurvey(nodes: SocietyNode[], heights: ReadonlyMap<string, number>, landscape: Landscape, scope: string, outdoor: boolean,
  otherFloors: SocietyNode[] = [], layouts = noLayouts) {
  const [selection, setSelection] = useState<Selection>()
  const [report, setReport] = useState<{ scene: object; status: SurveyStatus }>()
  const hasYard = outdoor && nodes.some(node => node.kind !== 'agent' && isFlightYardAsset(node.appearance?.asset))
  const layoutKey = hasYard && JSON.stringify(nodes.map(node => [node.id, node.name, node.kind, node.position, node.appearance?.layout,
    node.appearance?.asset, node.appearance?.rotation, node.appearance?.facadeModules, heights.get(node.id)]))
  const water = useMemo(() => siteWaterCuts(layouts), [layouts])
  const waterKey = JSON.stringify(water)
  const grounds = useMemo(() => hasYard ? campusLayout(nodes, landscape, water) : undefined, [layoutKey, landscape, waterKey])
  const yards = useMemo(() => nodes.filter(node => grounds?.flightYards.has(node.id)), [grounds])
  const settings = selection?.scope === scope ? selection : undefined
  const yard = yards.find(node => node.id === settings?.yard) ?? yards[0]
  const strip = yard && grounds?.flightYards.get(yard.id)
  const partners = yards.filter(node => node.id !== yard?.id && grounds?.flightYards.get(node.id)?.apron.floor === strip?.apron.floor)
  const partner = partners.find(node => node.id === settings?.partner) ?? partners[0]
  const partnerStrip = partner && grounds?.flightYards.get(partner.id)
  const stations = useMemo(() => hasYard ? samplingTargets(layouts) : [], [hasYard, layouts])
  const fields = useMemo(() => coverageFields(layouts), [layouts])
  const sites = useMemo(() => yard && strip ? surveySites(nodes, strip.apron.floor, yard.id, strip.apron, undefined, stations) : [],
    [layoutKey, yard?.id, strip, stations])
  const airspaceKey = hasYard && JSON.stringify(otherFloors.map(node => [node.id, node.kind, node.position, node.appearance?.asset, node.appearance?.rotation, node.appearance?.facadeModules, heights.get(node.id)]))
  const capacity = strip?.pads.length ?? 12
  const supportsSpecialPatterns = capacity === 12
  const aircraftOptions = [1, 4, 8, 12, 16, 24].filter(count => count <= capacity)
  const supportsRange = partners.length >= rangeYardCount - 1
  const fullHubs = partners.filter(node => grounds?.flightYards.get(node.id)?.pads.length === 24).length
  const supportsGrid = capacity === 24 && fullHubs >= rangeYardCount - 1 && fields.some(field => field.floor === strip?.apron.floor)
  const defaultPattern = capacity !== 24 ? 'formation' : fullHubs >= rangeYardCount - 1 ? 'range'
    : partnerStrip?.pads.length === 24 ? 'sectors' : 'formation'
  const requested = settings?.pattern ?? defaultPattern
  const available = { formation: true, teams: supportsSpecialPatterns, relay: supportsSpecialPatterns, sectors: !!partner, range: supportsRange, grid: supportsGrid }
  const pattern = available[requested] ? requested : 'formation'
  const multipleYards = pattern === 'sectors' || pattern === 'range' || pattern === 'grid'
  const selectedSite = pattern === 'formation' ? sites.find(site => site.id === settings?.target) : undefined
  const aircraft = Math.min(settings?.aircraft ?? capacity, capacity)
  const conditions = settings?.conditions ?? defaultFlightConditions
  const wind = flightConditions[conditions].wind
  const obstacles = useMemo(() => hasYard ? [...nodes.map((node, index) => node.position ? node
    : { ...node, position: nodePosition(node, index, nodes.length) }), ...otherFloors] : [], [layoutKey, airspaceKey])
  const plan = useMemo(() => strip && !multipleYards
    ? planCampusSurvey(strip, selectedSite ? [selectedSite] : sites.slice(0, campusSurveyLoopLimit), obstacles, heights) : undefined,
  [strip, selectedSite, sites, obstacles, multipleYards])
  const sectors = useMemo(() => {
    if (!yard || !strip || !grounds || !multipleYards) return
    const lead = { id: yard.id, name: yard.name, layout: strip }
    if (pattern === 'sectors' && partner && partnerStrip) {
      return planSectorSurvey(lead, { id: partner.id, name: partner.name, layout: partnerStrip }, nodes, obstacles, heights, stations)
    }
    const nearby = partners.map(({ id, name }) => ({ id, name, layout: grounds.flightYards.get(id)! }))
      .filter(base => pattern !== 'grid' || base.layout.pads.length === 24)
    const distance = ({ layout }: typeof lead) => Math.hypot(layout.apron.x - strip.apron.x, layout.apron.z - strip.apron.z)
    nearby.sort((a, b) => distance(a) - distance(b) || a.id.localeCompare(b.id))
    return planSurveyRange([lead, ...nearby.slice(0, rangeYardCount - 1)], nodes, obstacles, heights, stations, pattern === 'grid' ? fields : undefined)
  }, [pattern, yard?.id, strip, partner?.id, partnerStrip, grounds, obstacles, stations, fields])
  // A world refresh can move people or change agreements without changing any flight coordinates.
  const planKey = JSON.stringify(plan)
  const sectorsKey = JSON.stringify(sectors)
  const station = pattern === 'relay' && plan ? nearestSurveyUplink(layouts, plan.controller) : undefined
  const stationKey = JSON.stringify(station)
  const simulation = useMemo<SurveySimulation | undefined>(() => {
    if (sectors) return createSectorSurvey(sectors, wind)
    if (!plan) return
    if (pattern === 'relay') return createSurveyRelay(plan, wind, station)
    return pattern === 'teams' ? createSurveyTeams(plan, wind) : createCampusSurvey(plan, aircraft, wind, surveyPlanAirframe(plan))
  }, [planKey, sectorsKey, aircraft, scope, wind, pattern, stationKey])
  const activeOutpostIds = useMemo(() => new Set(yards.filter(node => node.appearance?.asset === 'luma/field-outpost').map(node => node.id)), [yards])
  const flight = useMemo<SurveyFlight | undefined>(() => {
    if (!simulation) return
    return {
      poses: simulation.poses,
      formations: simulation.formations,
      docks: simulation.docks,
      samples: stations.length || pattern === 'grid' ? () => simulation.samples : undefined,
      coverage: simulation.coverage?.length ? () => simulation.coverage! : undefined,
      signals: simulation.interrupt ? () => simulation.signals ?? [] : undefined,
      uplink: simulation.interrupt ? () => simulation.uplink : undefined,
      activeYards: activeOutpostIds.size ? () => {
        const status = simulation.status
        const flying = (stage: SurveyStatus['stage']) => stage === 'launch' || stage === 'survey' || stage === 'return'
        if (sectors) return status.groups?.flatMap(group => group.yardId && activeOutpostIds.has(group.yardId) && flying(group.stage) ? [group.yardId] : []) ?? []
        return yard && activeOutpostIds.has(yard.id) && flying(status.stage) ? [yard.id] : []
      } : undefined,
      advance: simulation.advance, report: () => {
        const status = simulation.status
        setReport(previous => previous?.scene === simulation && sameStatus(previous.status, status) ? previous : { scene: simulation, status })
      },
    }
  }, [simulation, activeOutpostIds, sectors, yard?.id, stations.length, pattern])
  const status = (report?.scene === simulation ? report?.status : simulation?.status) ?? initialStatus
  const recallAvailable = simulation?.canRecall ?? (status.groups ?? [status])
    .some(group => !group.returnReason && (group.stage === 'survey' || group.stage === 'launch'))
  function configure(update: Partial<Omit<Selection, 'scope'>>) {
    setSelection({ scope, yard: yard?.id ?? '', partner: partner?.id ?? '', target: settings?.target ?? '',
      aircraft: settings?.aircraft, conditions, pattern, ...update })
  }
  function run(recall = false) {
    if (!simulation) return
    if (recall) simulation.recall()
    else simulation.launch()
    setReport({ scene: simulation, status: simulation.status })
  }
  function interruptRelay() {
    if (!simulation?.interrupt) return
    simulation.interrupt()
    setReport({ scene: simulation, status: simulation.status })
  }
  const totalAircraft = sectors ? sectors.groups.reduce((sum, group) => sum + group.padCount, 0) : pattern === 'formation' ? aircraft : 12
  return { grounds, flight, yard, yards, sites, airframe: plan && pattern === 'formation' ? surveyPlanAirframe(plan) : undefined, partner, partners, sectors, supportsSpecialPatterns, supportsRange, supportsGrid, aircraftOptions,
    loopSize: sectors?.siteCount ?? Math.min(sites.length, campusSurveyLoopLimit), selectedSite,
    aircraft: totalAircraft, configure, status, run, recallAvailable, pattern, interruptRelay,
    coverageGap: simulation?.coverageGap,
    canLaunch: !!simulation?.canLaunch, blockedYard: hasYard && !yard,
    launchBlocked: !!(plan?.launchBlocked || sectors?.groups.some(group => group.plan.launchBlocked)), windHold: !!simulation?.windHold, conditions, wind }
}

function sameStatus(a: SurveyStatus, b: SurveyStatus): boolean {
  return a.stage === b.stage && a.charge === b.charge && a.airborne === b.airborne && a.target === b.target &&
    a.visited.length === b.visited.length && a.returnReason === b.returnReason &&
    a.grid?.recorded === b.grid?.recorded && a.grid?.cells === b.grid?.cells &&
    a.groups?.length === b.groups?.length && a.relay?.phase === b.relay?.phase && a.relay?.viaRelay === b.relay?.viaRelay &&
    a.relay?.direct === b.relay?.direct && a.relay?.disconnected === b.relay?.disconnected && a.relay?.interrupted === b.relay?.interrupted &&
    (a.groups?.every((group, index) => group.holding === b.groups![index].holding && sameStatus(group, b.groups![index])) ?? true)
}

export function CampusSurvey({ survey, disabled, focus, focusField, watch, watchButton }: { survey: ReturnType<typeof useCampusSurvey>;
  disabled: boolean; focus: (id: string) => void; focusField?: (id: string) => void; watch?: () => void; watchButton?: Ref<HTMLButtonElement> }) {
  const { yard, yards, sites, loopSize, selectedSite, aircraft, status, canLaunch, blockedYard, launchBlocked, configure, run } = survey
  if (!yard && !blockedYard) return null
  const running = status.stage !== 'ready' && status.stage !== 'complete'
  const total = selectedSite ? 1 : loopSize
  const teams = survey.pattern !== 'formation'
  const sectorIssue = survey.sectors && (!survey.sectors.sectorsClear ? 'Move the yards farther apart to give each team a clear flight sector.'
    : survey.sectors.groups.some(group => !group.sites.length) ? survey.pattern === 'grid'
      ? 'Each sector needs a coverage field aligned with its apron.' : 'Each yard needs a survey site inside its flight sector.' : undefined)
  return <section className="campus-survey" aria-labelledby="campus-survey-heading">
    <header><h2 id="campus-survey-heading">Drone survey</h2><small>Simulation</small></header>
    {!yard ? <p>Clear room around the hangar for its charging apron, or enable the campus landscape.</p> : <>
      {yards.length > 1 ? <label>{survey.pattern === 'range' || survey.pattern === 'grid' ? 'Lead yard' : 'Flight yard'}<select disabled={disabled || running} value={yard.id} onChange={event => configure({ yard: event.target.value, target: '', partner: '' })}>
        {yards.map(node => <option key={node.id} value={node.id}>{node.name}</option>)}
      </select></label> : <p className="campus-survey-yard">{yard.name}</p>}
      <FlightPatternPicker survey={survey} disabled={disabled || running} />
      {survey.pattern === 'sectors' && survey.partner && <label>Second yard<select disabled={disabled || running} value={survey.partner.id} onChange={event => configure({ partner: event.target.value })}>
        {survey.partners.map(node => <option key={node.id} value={node.id}>{node.name}</option>)}
      </select></label>}
      <div className="campus-survey-settings">
        <label>Aircraft<select disabled={disabled || running || teams} value={aircraft} onChange={event => configure({ aircraft: Number(event.target.value) })}>
          {(teams ? [aircraft] : survey.aircraftOptions).map(count => <option value={count} key={count}>{count} {count === 1 ? 'drone' : 'drones'}</option>)}
        </select></label>
        <label>Survey route<select disabled={disabled || running || !sites.length || teams} value={selectedSite?.id ?? ''} onChange={event => configure({ target: event.target.value })}>
          <option value="">Campus loop</option>
          {sites.map(site => <option key={site.id} value={site.id}>{site.name}</option>)}
        </select></label>
      </div>
      <div className="campus-survey-weather">
        <FlightWeatherPicker survey={survey} disabled={disabled || running} />
        <small>{describeFlightWind(survey.wind)}{aircraftLabel(survey.airframe)}</small>
      </div>
      {!total && !sectorIssue && <p>Add an outdoor place or sampling station on this floor to survey.</p>}
      {total === 1 && teams && !survey.sectors && <p>Two teams need two survey sites on this floor.</p>}
      {sectorIssue && <p>{sectorIssue}</p>}
      {launchBlocked && <p>A structure on another floor blocks the launch path above the pads.</p>}
      {survey.windHold && <p role="status">Wind hold. Choose calmer conditions to launch.</p>}
      {total >= (teams ? 2 : 1) && !sectorIssue && !canLaunch && !launchBlocked && !survey.windHold &&
        <p>{survey.coverageGap ? 'The campus loop extends beyond the relay’s coverage.' : teams ? 'The campus loop exceeds the teams’ charge reserve.' : 'This route exceeds the fleet’s charge reserve. Choose a closer site.'}</p>}
      <div className="campus-survey-telemetry">
        <output role="status">{status.returnReason === 'reserve' && status.stage === 'return' ? 'Returning on reserve charge' : statusText[status.stage]}{status.target && ' · ' + status.target}</output>
        <dl><div><dt>Airborne</dt><dd>{status.airborne} / {aircraft}</dd></div><div><dt>Sites surveyed</dt><dd>{status.visited.length} / {total}</dd></div>
          {status.grid && <div><dt>Tiles recorded</dt><dd>{status.grid.recorded} / {status.grid.cells}</dd></div>}
          {!teams && <div><dt>Fleet charge</dt><dd>{status.charge}%</dd></div>}</dl>
        {!teams && <progress aria-label="Fleet charge" max={100} value={status.charge} />}
        <SurveyTeamStatus status={status} focus={survey.sectors ? focus : undefined} focusField={focusField} />
        <SurveyRelayControls survey={survey} />
      </div>
      <details className="survey-dock-key">
        <summary>Pad lights</summary>
        <p>Mint guides mark ready and departing aircraft. Blue marks a pad whose aircraft is away. Warm white guides mark a returning aircraft. Amber bars show the charge after landing. Standby pads stay dark.</p>
      </details>
      {status.visited.length > 0 && <p className="campus-survey-visited">Surveyed {status.visited.join(', ')}</p>}
      <footer>
        <button type="button" disabled={disabled || running || !canLaunch} onClick={() => run()}>Run survey</button>
        <button type="button" className="quiet" disabled={!survey.recallAvailable} onClick={() => run(true)}>Recall fleet</button>
        <button type="button" className="quiet" onClick={() => focus(yard.id)}>Focus yard</button>
        {watch && <button type="button" className="quiet" ref={watchButton} disabled={disabled} onClick={watch}>Watch formation</button>}
      </footer>
    </>}
  </section>
}

export function FlightPatternPicker({ survey, disabled }: { survey: ReturnType<typeof useCampusSurvey>; disabled: boolean }) {
  return <label>Flight pattern<select disabled={disabled} value={survey.pattern} onChange={event => survey.configure({ pattern: event.target.value as FlightPattern })}>
    <option value="formation">One formation</option><option value="teams" disabled={!survey.supportsSpecialPatterns}>Survey and scout teams</option>
    <option value="relay" disabled={!survey.supportsSpecialPatterns}>Airborne relay survey</option><option value="sectors" disabled={!survey.partners.length}>Two-yard survey</option>
    <option value="range" disabled={!survey.supportsRange}>Four-yard survey</option>
    {survey.supportsGrid && <option value="grid">Grid coverage survey</option>}
  </select></label>
}

export function SurveyTeamStatus({ status, focus, focusField }: { status: SurveyStatus; focus?: (id: string) => void; focusField?: (id: string) => void }) {
  if (!status.groups) return null
  const relayHolding = status.relay?.phase === 'online' || status.relay?.phase === 'interrupted'
  return <ul className="survey-team-status" aria-label="Survey teams">
    {status.groups.map(group => {
      const team = group.yardName ?? (group.airframe === 'relay' ? 'LUMA Link relay' : group.airframe === 'scout' ? 'Scout team' : 'Survey team')
      const state = group.holding ? 'Holding above the yard' : group.stage === 'return' && group.returnReason === 'reserve' ? 'Returning on reserve charge'
        : group.stage === 'launch' && group.returnReason === 'recall' ? 'Clearing the launch corridor'
        : group.airframe === 'relay' && group.stage === 'survey' ? (relayHolding ? 'Holding the relay station' : 'Flying to the relay station') : statusText[group.stage]
      const yardId = group.yardId
      const livery = group.livery && surveyLiveries[group.livery]
      return <li key={yardId ?? group.airframe} data-airframe={group.airframe} data-stage={group.stage} data-yard={yardId} data-livery={group.livery}>
        <strong className="survey-team-name">{livery && <span className="survey-team-swatch" style={{ background: livery.color }} title={livery.name + ' livery'} aria-hidden="true" />}{team}</strong>
        <span>{state}{group.target && ' · ' + group.target}</span>
        <small>{group.airborne}/{group.aircraft} airborne · {group.charge}% charge{aircraftLabel(group.airframe)}
          {group.grid && ` · ${group.grid.recorded}/${group.grid.cells} tiles`}</small>
        {focus && yardId && <button type="button" className="quiet" aria-label={'Focus ' + team} onClick={() => focus(yardId)}>Focus</button>}
        {focusField && group.field && <button type="button" className="quiet" aria-label={'Focus coverage field for ' + team}
          onClick={() => focusField(group.field!)}>Focus field</button>}
      </li>
    })}
  </ul>
}

const relayText = {
  ready: 'Relay ready', positioning: 'Establishing relay coverage', online: 'Relay online', interrupted: 'Relay link interrupted. Fleet returning',
  returning: 'Relay returning to the yard', complete: 'Relay recharged',
}

export function SurveyRelayControls({ survey }: { survey: ReturnType<typeof useCampusSurvey> }) {
  const relay = survey.status.relay
  if (!relay) return null
  return <div className="survey-relay-status" data-phase={relay.phase} data-via-relay={relay.viaRelay}>
    <strong role="status">{relay.phase === 'complete' && relay.interrupted ? 'Fleet recovered after link loss' : relayText[relay.phase]}</strong>
    <small>{relay.direct} direct · {relay.viaRelay} via relay · {relay.disconnected} without link</small>
    <button className="quiet" type="button" disabled={relay.phase !== 'online' || !relay.viaRelay || !survey.recallAvailable} onClick={survey.interruptRelay}>Simulate link loss</button>
  </div>
}

export function FlightWeatherPicker({ survey, disabled }: { survey: ReturnType<typeof useCampusSurvey>; disabled: boolean }) {
  return <label>Wind conditions<select disabled={disabled} value={survey.conditions} onChange={event => survey.configure({ conditions: event.target.value as FlightConditions })}>
    {Object.entries(flightConditions).map(([key, option]) => <option value={key} key={key}>{option.label}</option>)}
  </select></label>
}
