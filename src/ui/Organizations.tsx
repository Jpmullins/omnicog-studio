import { AdaptiveCharter } from './AdaptiveCharter.js'
import { institutionControls } from '../shared/institution-controls.js'
import { constructionView } from '../shared/construction-view.js'
import { characterAssetIds, characterLabels, resolveCharacter } from "@merocosm/worlds/shared/character-assets"
import { placeAssetIds, resolvePlaceAsset } from "@merocosm/worlds/shared/place-assets"
import { isLumaRoom, lumaRoomForPlace, lumaRoomLabels } from "@merocosm/worlds/shared/luma-assets"
import { StrategicModelEditor } from './StrategicModelEditor.js'
import { KnowledgeModelEditor } from './KnowledgeModelEditor.js'
import { AgentModelSetup } from './AgentModelSetup.js'
import { institutionModelIssue, preferredInstitutionModel } from "../shared/institution-models.js"
import { SafetyGameEditor } from './SafetyGameEditor.js'
import { analyzeSafety } from "../shared/safety-game.js"
import { InstitutionWorkflow } from './InstitutionWorkflow.js'
import { Assistant } from './Assistant.js'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { DesktopBridge, Provider } from '../shared/protocol.js'
import { ancestry, descendants, effectiveBudget, effectiveLandscape, effectivePolicy, societyNode, organizationLocation, defaultInstitutionPolicy, initialSociety, roomStyles } from '../shared/society.js'
import type { Society, SocietyNode, SocietyResult, SocietyCommand, SocietyOperation } from '../shared/society.js'
import { furnishingsOnFloor } from '../shared/society.js'
import { writeWorldScene } from '../shared/world-scene-file.js'
import { download } from './Editor.js'
import type { SiteLayout, SiteProp } from '../shared/society.js'
import { sitePropLimit } from "@merocosm/worlds/shared/luma-site-kit"
import { sitePresets, stampSitePreset } from "@merocosm/worlds/shared/luma-site-presets"
import type { SiteTurn } from "@merocosm/worlds/shared/luma-site-presets"
import { siteWaterCuts, siteLayoutBounds } from "@merocosm/worlds/ui/luma-site-layout"
import type { RoomFurnishing, RoomFurnishings } from '../shared/society.js'
import { roomFurnishingLimit } from "@merocosm/worlds/shared/room-furnishing-catalog"
import type { RoomFurnishingAsset } from "@merocosm/worlds/shared/room-furnishing-catalog"
import { RoomFurnishingEditor } from "@merocosm/worlds/ui/RoomFurnishingEditor"
import { CampusSurvey, useCampusSurvey } from './CampusSurvey.js'
import { CampusTram, useCampusTram } from "@merocosm/worlds/ui/CampusTram"
import { CampusFreight, useCampusFreight } from './CampusFreight.js'
import { LumaEyeWalk, LumaWalkwayTour, useWalkwayTour } from './LumaWalkwayTour.js'
import { LumaFormationWatch, useFormationWatch } from './LumaFormationWatch.js'
import { campusLayout, landscapeLayout } from "@merocosm/worlds/ui/organization-landscape"
import { newCampusTramStops } from "@merocosm/worlds/ui/luma-tram-route"
import { newFieldOutpostPosition, newFlightYardPosition, newSurveyHubPosition } from "@merocosm/worlds/ui/luma-flight-yard"
import { lumaGrounds } from "@merocosm/worlds/ui/luma-grounds"
import { plantLandscape } from "@merocosm/worlds/ui/luma-meadow-planting"
import { usageKeys } from "../kernel/spec.js"
import { analyzeGame, analyzeKnowledge } from "../shared/institution-analysis.js"
import { OrganizationMap, nodePosition } from "@merocosm/worlds/ui/OrganizationMap"
import { CommissionActivity } from './WorldWork.js'
import { WorldEvolutionPanel } from './WorldEvolution.js'
import { generatedObject,generatedObjectLimit } from "@merocosm/worlds/shared/generated-design"
import { roomObjectIssue } from "@merocosm/worlds/shared/generated-room"
import { quarterTurnAxes } from "@merocosm/worlds/shared/generated-route"
import type { GeneratedMotionInputs,GeneratedObject } from "@merocosm/worlds/shared/generated-design"
import type { ArtifactDisplayAction,ArtifactInputChanges,WorldArtifact } from "@merocosm/worlds/shared/world-artifact"
import { WorldArtifactSurface } from "@merocosm/worlds/ui/WorldArtifactSurface"
import { WorldArtifactEditor } from "@merocosm/worlds/ui/WorldArtifactEditor"
import { makeWorldReadingsStore } from "@merocosm/worlds/ui/world-readings-store"
import { WorldMotionEditor } from "@merocosm/worlds/ui/WorldMotionEditor"
import type { MotionConnection } from "@merocosm/worlds/ui/WorldMotionEditor"
import { linkedWorldMotion,motionInputChannels,motionObjectKey } from "@merocosm/worlds/shared/world-motion"
import type { MotionObject,WorldMotionLink } from "@merocosm/worlds/shared/world-motion"
import { WorldWalkControls } from "@merocosm/worlds/ui/WorldWalkControls"
import type { WalkTarget,WorldWalk } from "@merocosm/worlds/ui/world-walk"
import { Modal } from "@merocosm/worlds/ui/Modal"
import { SiteKitEditor } from "@merocosm/worlds/ui/SiteKitEditor"
import type { SitePlacement } from "@merocosm/worlds/ui/SiteKitEditor"
import { isPackingStation, makePackingSnap } from "@merocosm/worlds/shared/luma-orchard-packing"
import { isNurseryRill, makeNurseryRillSnap } from "@merocosm/worlds/shared/luma-nursery-rill"
import { isWalkway, makeWalkwaySnap, walkwayPlacement } from "@merocosm/worlds/shared/luma-walkways"
import { LumaAssetGallery } from "@merocosm/worlds/ui/LumaAssetGallery"
import { LumaFacadeEditor } from './LumaFacadeEditor.js'
import { isModularFacade } from "@merocosm/worlds/shared/luma-architecture-kit"
import type { ModularFacadeId } from "@merocosm/worlds/shared/luma-architecture-kit"
import type { GalleryEntry } from "@merocosm/worlds/shared/luma-gallery"
import type { WorldRunLink } from '../shared/world.js'
import { NewWorld } from './NewWorld.js'
import { WorldEntity } from './WorldEntity.js'
import type { WorldFocus } from './WorldEntity.js'
import type { Run } from '../shared/protocol.js'
import type { WorldCommission, WorldHandoff, WorldWorkResult } from '../shared/world-work.js'
import type { HandoffCursor } from './world-handoffs.js'

export type OrganizationRequest = {
  focusId?: string;
  instruction: string
  societyId?: string
  key: string
  sessionId?: string
  followConstruction?: boolean
  startedWork?: HandoffCursor
}

const initial: SocietyResult = { societies: [] }
const budgetLabels = { inputTokens: 'Input tokens', outputTokens: 'Output tokens', costMicros: 'Cost · microdollars', inferenceCalls: 'Model calls', toolCalls: 'Tool calls' }
const makeId = () => crypto.randomUUID()
function selectFacadeAsset(appearance: SocietyNode['appearance'], asset: NonNullable<SocietyNode['appearance']>['asset']) {
  const next = { rotation: 0, ...appearance, asset }
  if (asset !== appearance?.asset) delete next.facadeModules
  if (!isModularFacade(asset)) delete next.facadeFinish
  return next
}

type FurnishingDraft = { key: string; original?: RoomFurnishings; room: RoomFurnishings; selection?: string; placing: boolean }
type SiteDraft = { key: string; original?: SiteLayout; layout: SiteLayout; selection?: string; placement?: SitePlacement; placementError?: string; snapWalkways?: boolean }
function activeModularProp(draft?: SiteDraft) {
  const brush = draft?.placement
  if (!brush) return
  const moving = 'id' in brush ? draft.layout.items.find(item => item.id === brush.id) : undefined
  const asset = 'asset' in brush ? brush.asset : moving?.asset
  if (!asset || !isWalkway(asset) && !isNurseryRill(asset) && !isPackingStation(asset)) return
  const rotation = 'asset' in brush ? brush.rotation : moving?.rotation as SiteTurn | undefined
  return { asset, rotation, moving: moving?.id }
}
function modularPropGuide({ items, floor }: SiteLayout, { asset, rotation, moving }: NonNullable<ReturnType<typeof activeModularProp>>,
  snapWalkways: boolean, layouts: readonly SiteLayout[]) {
  if (isPackingStation(asset)) {
    const place = makePackingSnap(items, moving)
    return (x: number, z: number) => place(asset, x, z, rotation)
  }
  if (isNurseryRill(asset)) {
    const place = makeNurseryRillSnap(items, moving)
    return (x: number, z: number) => place(asset, x, z, rotation)
  }
  if (isWalkway(asset)) {
    const place = snapWalkways ? makeWalkwaySnap(items, moving, floor, layouts) : walkwayPlacement
    return (x: number, z: number) => place(asset, x, z, rotation)
  }
}
const emptySites: readonly SiteLayout[] = []
const emptyMotionLinks:readonly WorldMotionLink[] = []
function connectionsFrom(links:readonly WorldMotionLink[],floor:number,objectId:string):MotionConnection[] {
  return links.filter(link=>link.source.floor===floor && link.source.objectId===objectId)
    .map(({ inputId,target })=>({ inputId,target }))
}
const furnishingStarts = [[0, 2.8], [2.6, 2.8], [-2.6, 2.8], [0, .2], [2.6, .2], [-2.6, .2], [0, -2.4], [2.6, -2.4], [-2.6, -2.4]]
function withFurnishing(draft: FurnishingDraft, asset: RoomFurnishingAsset, id: string): FurnishingDraft {
  if (draft.room.items.length >= roomFurnishingLimit) return draft
  const [x, z] = furnishingStarts.find(([x, z]) => draft.room.items.every(item => Math.hypot(item.x - x, item.z - z) > 1)) ?? furnishingStarts[0]
  const items = [...draft.room.items, { id, asset, x, z, rotation: 0, scale: 1 }]
  return { ...draft, room: { ...draft.room, items }, selection: id, placing: false }
}
function problem(cause: unknown): string {
  const text = (cause instanceof Error ? cause.message : String(cause)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
  try {
    const issues = JSON.parse(text)
    if (Array.isArray(issues) && issues.every(issue => typeof issue.message === 'string')) return issues.slice(0, 3).map(issue => (issue.path?.length ? issue.path.join(' › ') + ': ' : '') + issue.message).join(' ')
  } catch { /* Ordinary errors are already readable. */ }
  return text
}
function newOrganization(name: string): Society { return initialSociety(name) }

export function Organizations({ reviewAudit, desktop, providers, active, request, consumed, runs, runLinks, openRun, openAssistant, embedded, activityOnly, onUsePlace, attachment, onActivity, onFile, onWorlds, onWorldSelection, onWiki }: {
  runs: Run[]
  runLinks: WorldRunLink[]
  openRun: (id: string) => void
  openAssistant: () => void
  embedded?: boolean; activityOnly?: boolean; onUsePlace?: (focus: WorldFocus) => void
  attachment?: WorldFocus; onActivity?: () => void
  onFile?: (file: NonNullable<WorldWorkResult['file']>) => void
  onWorlds?: (worlds: SocietyResult['societies']) => void
  onWiki?: (id: string, nodeId?: string) => void
  onWorldSelection?: (worldId: string | undefined) => void
  reviewAudit?: (name: string, text: string) => void; desktop?: DesktopBridge; providers: Provider[]; active: boolean; request?: OrganizationRequest; consumed: () => void
}) {
  const [data, setData] = useState<SocietyResult>(initial)
  useEffect(() => { onWorlds?.(data.societies) }, [data.societies, onWorlds])
  const latestData = useRef(data); latestData.current = data
  const [id, setId] = useState(''); const [scope, setScope] = useState(''); const [selected, setSelected] = useState('')
  const [preferredSession, setPreferredSession] = useState<string>()
  const [commission, setCommission] = useState<WorldCommission>()
  const [newWorldOpen, setNewWorldOpen] = useState(false)
  const [galleryOpen, setGalleryOpen] = useState(false)
  const [assetPreviewOpen,setAssetPreviewOpen] = useState(false)
  const [sceneToolsEnabled, setSceneToolsEnabled] = useState(false)
  const showSceneTools = !embedded || sceneToolsEnabled
  const [facadeEditor, setFacadeEditor] = useState<{ world: string; node: string; asset: ModularFacadeId }>()
  const requestFocus = useRef<{ worldId: string; nodeId: string }>(undefined)
  const [startedCommission, setStartedCommission] = useState<HandoffCursor & { worldId: string }>()
  const [handoffs, setHandoffs] = useState<{ worldId: string; routes: WorldHandoff[] }>()
  const [queuedInstruction, setQueuedInstruction] = useState<{key: string; text: string}>()
  const [followBuild, setFollowBuild] = useState(true)
  const followed = useRef('')
  const followGeneration = useRef(0)
  const activeBuild = useRef<string | undefined>(undefined)
  const expectedConstruction = useRef<string | undefined>(undefined)
  const [constructionFrame, setConstructionFrame] = useState<{ key: string; scopeId: string; revision: number }>()
  const [locationLoaded, setLocationLoaded] = useState('')
  const [mapEpoch, setMapEpoch] = useState(0)
  const mapFrame = useRef<HTMLDivElement>(null)
  const [placeFocus, setPlaceFocus] = useState<{ scope: string; id: string }>()
  const [artifactView,setArtifactView] = useState<{scope:string;floor:number;id:string}>()
  const [walkSession,setWalkSession] = useState<{scope:string;walk:WorldWalk}>()
  const [walkTarget,setWalkTarget] = useState<WalkTarget>()
  const walkButton = useRef<HTMLButtonElement>(null)
  const [editingArtifact,setEditingArtifact] = useState<{scope:string;floor:number;item:GeneratedObject}>()
  const [editingMotion,setEditingMotion] = useState<{scope:string;source:MotionObject;initial:MotionConnection[]}>()
  const [coverageFocus, setCoverageFocus] = useState<{ scope: string; id: string }>()
  const [floorFilter, setFloor] = useState('all'); const [search, setSearch] = useState(''); const [editing, setEditing] = useState(false)
  const [instruction, setInstruction] = useState('')
  const [furnishingDraft, setFurnishingDraft] = useState<FurnishingDraft>()
  const [outdoorDraft, setOutdoorDraft] = useState<SiteDraft>()
  const [previewingCampus, setPreviewingCampus] = useState(false)
  const previewFreight = useRef(false)
  const [builderOpen, setBuilderOpen] = useState(false)
  const [advanced, setAdvanced] = useState(false)
  const [agentConnectionOpen, setAgentConnectionOpen] = useState(false)
  const [relationshipSearch, setRelationshipSearch] = useState('')
  const [providerId, setProviderId] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState('')
  async function reviewWorkflow(programId: string, name: string) {
    if (!reviewAudit || busy) return;setBusy(true);setError('')
    try { const result = await desktop!.society({ type: 'exportProgramAudit', id, programId });if (!result.auditBundle) throw new Error('The workflow audit was not returned.');reviewAudit(name, result.auditBundle) }
    catch (cause) { setError(problem(cause)) } finally { setBusy(false) }
  }
  const [auditNotice, setAuditNotice] = useState<{ id: string; hash: string }>()
  async function exportWorkflowAudit(programId: string) {
    if (busy) return;setBusy(true);setError('');setAuditNotice(undefined)
    try {
      const result = await send({ type: 'exportProgramAudit', id, programId })
      if (!result.auditBundle || !result.auditHash) throw new Error('The workflow audit was not returned.')
      const url = URL.createObjectURL(new Blob([result.auditBundle], { type: 'application/json' }));const anchor = document.createElement('a');anchor.href = url;anchor.download = 'workflow-' + programId + '.merocosm-audit.json';anchor.click();setTimeout(() => URL.revokeObjectURL(url), 1000)
      setAuditNotice({ id, hash: result.auditHash })
    } catch (cause) { setError(problem(cause)) } finally { setBusy(false) }
  }
  const [objective, setObjective] = useState(''); const [artifact, setArtifact] = useState(''); const [concurrency, setConcurrency] = useState(4)
  const [checks, setChecks] = useState('[]')
  const [preview, setPreview] = useState<string>(); const [runId, setRunId] = useState(''); const [revisionDraft, setRevisionDraft] = useState<SocietyNode>()
  const [linkFrom, setLinkFrom] = useState(''); const [linkTo, setLinkTo] = useState(''); const [linkKind, setLinkKind] = useState<'communicates' | 'governs' | 'collaborates'>('communicates')
  const [authorityReach, setAuthorityReach] = useState<'place' | 'subtree'>('place')
  const [analysis, setAnalysis] = useState(''); const [analysisOutput, setAnalysisOutput] = useState('')
  const [guidancePhase, setGuidancePhase] = useState('')
  const [guidance, setGuidance] = useState('')
  const [rationale, setRationale] = useState(''); const [operator, setOperator] = useState('human')
  const opening = useRef<{ key: string; task: Promise<SocietyResult | undefined> } | undefined>(undefined)
  const initialized = useRef(false); const newRequested = useRef(false)
  const pending = useRef(false); const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => {
    if (id && data.society?.id === id) try { localStorage.setItem('merocosm-current-world', id) } catch { /* View preference is optional. */ }
  }, [id, data.society?.id])
  const society = useMemo(() => data.society?.id === id ? data.society : undefined, [id, data.society?.id, data.society?.revision])
  useEffect(() => { onWorldSelection?.(id || undefined) }, [id, onWorldSelection])
  const node = society?.nodes.find(node => node.id === selected)
  const root = society?.nodes.find(node => !node.parentId)
  const scopeNode = society?.nodes.find(node => node.id === scope) ?? root
  const interior = !!scopeNode && (scopeNode.appearance?.layout ?? (scopeNode.kind === 'community' ? 'district' : 'building')) !== 'district'
  const floor = showSceneTools || interior ? floorFilter : 'all'
  const contextNode = node ?? scopeNode
  const controls = useMemo(() => society && contextNode ? institutionControls(society, contextNode.id, providers) : undefined, [society, contextNode, providers])
  const contextPolicy = useMemo(() => society && contextNode ? effectivePolicy(society, contextNode.id) : defaultInstitutionPolicy, [society, contextNode])
  const contextMembers = useMemo(() => society && contextNode ? descendants(society, contextNode.id).filter(item => item.kind === 'agent').length : 0, [society, contextNode])
  const policy = useMemo(() => society && scopeNode ? effectivePolicy(society, scopeNode.id) : defaultInstitutionPolicy, [society, scopeNode])
  const children = useMemo(() => society?.nodes.filter(node => node.parentId === scopeNode?.id) ?? [], [society, scopeNode?.id])
  const visible = useMemo(() => children.filter(node => floor === 'all' || (node.position?.floor ?? 0) === Number(floor)), [children, floor])
  const selectedFacade = !interior && node && node.parentId === scopeNode?.id && node.kind !== 'agent' && node.kind !== 'community' && isModularFacade(node.appearance?.asset) ?
    node.appearance.asset : undefined
  const facadeOpen = active && !!facadeEditor && facadeEditor.world === id && facadeEditor.node === node?.id && facadeEditor.asset === selectedFacade
  useEffect(() => { if (!facadeOpen) setFacadeEditor(undefined) }, [facadeOpen])
  const canFurnish = interior && children.every(node => node.kind === 'agent')
  const roomFloor = floor === 'all' ? 0 : Number(floor)
  const roomKey = canFurnish && scopeNode ? [id, scopeNode.id, roomFloor].join(':') : ''
  const roomDraft = furnishingDraft?.key === roomKey ? furnishingDraft : undefined
  useEffect(() => { setFurnishingDraft(draft => draft?.key === roomKey ? draft : undefined) }, [roomKey])
  const savedFurnishings = scopeNode && furnishingsOnFloor(scopeNode, roomFloor)
  const space = interior ? 'room' : undefined
  const siteKey = scopeNode && (!interior || canFurnish) ? [id, scopeNode.id, space??'outdoor', roomFloor].join(':') : ''
  const siteDraft = outdoorDraft?.key === siteKey ? outdoorDraft : undefined
  useEffect(() => { setEditingArtifact(current=>active && current?.scope===siteKey ? current : undefined) }, [active,siteKey])
  useEffect(() => { setEditingMotion(current=>active && current?.scope===siteKey ? current : undefined) }, [active,siteKey])
  const savedSites = (interior ? scopeNode?.appearance?.roomSites : scopeNode?.appearance?.sites) ?? emptySites
  const motionLinks = (interior ? scopeNode?.appearance?.roomMotionLinks : scopeNode?.appearance?.motionLinks) ?? emptyMotionLinks
  const linkedMotion = useMemo(()=>linkedWorldMotion(savedSites,motionLinks),[savedSites,motionLinks])
  const modularProp = activeModularProp(siteDraft)
  const snapWalkways = siteDraft?.snapWalkways !== false
  const placementGuide = useMemo(() => {
    if (!modularProp || !siteDraft) return
    return modularPropGuide(siteDraft.layout, modularProp, snapWalkways, savedSites)
  }, [siteDraft?.layout, snapWalkways, modularProp?.asset, modularProp?.rotation, modularProp?.moving, savedSites])
  useEffect(() => { setOutdoorDraft(draft => draft?.key === siteKey ? draft : undefined) }, [siteKey])
  const savedWater = useMemo(() => siteWaterCuts(savedSites), [savedSites])
  const savedSite = savedSites.find(layout=>layout.floor===roomFloor)
  const artifacts = savedSites.flatMap(site=>(site.generated??[]).filter(item=>item.artifact)
    .map(item=>({ floor:site.floor,item })))
  const visibleArtifacts = !interior && floor === 'all' ? artifacts : artifacts.filter(entry => entry.floor === roomFloor)
  const openedArtifact = artifactView?.scope===siteKey ? visibleArtifacts.find(({floor,item})=>floor===artifactView.floor && item.id===artifactView.id) : undefined
  const editedMotionArtifact = editingMotion?.scope===siteKey ?
    artifacts.find(({ floor,item })=>floor===editingMotion.source.floor && item.id===editingMotion.source.objectId)?.item.artifact : undefined
  const outgoingMotion = openedArtifact ? connectionsFrom(motionLinks,openedArtifact.floor,openedArtifact.item.id) : []
  const canLinkMotion = !!openedArtifact && (outgoingMotion.length>0 || !!openedArtifact.item.artifact?.blocks.some(block=>motionInputChannels(block).length) &&
    savedSites.some(site=>site.generated?.some(item=>(item.route || item.design.joints?.length || item.design.lights?.length) &&
      motionObjectKey(site.floor,item.id)!==motionObjectKey(openedArtifact.floor,openedArtifact.item.id))))
  const generatedOnOtherFloors = savedSites.reduce((count,site)=>count+(site.floor===roomFloor?0:site.generated?.length??0),0)
  const propsOnOtherFloors = savedSites.reduce((count, layout) => count + (layout.floor === roomFloor ? 0 : layout.items.length), 0)
  const roomTurn = scopeNode?.appearance?.rotation??0
  const siteLayouts = useMemo(() => {
    if (interior && !canFurnish) return emptySites
    const layouts = siteDraft?.layout ? [...savedSites.filter(layout => layout.floor !== siteDraft.layout.floor), siteDraft.layout] : savedSites
    const visible = !interior && floor === 'all' ? layouts : layouts.filter(layout => layout.floor === roomFloor)
    if (!interior || !roomTurn) return visible
    const [cos,sin] = quarterTurnAxes[roomTurn]
    return visible.map(site=>({ ...site,generated:site.generated?.map(item=>({ ...item,
      x:item.x*cos+item.z*sin,z:item.z*cos-item.x*sin,rotation:(item.rotation+roomTurn)%4,
    })) }))
  }, [interior, canFurnish, savedSites, siteDraft?.layout, floor, roomFloor, roomTurn])
  const mapScope = [id, scopeNode?.id, space??'outdoor', floor].join(':')
  const worldReadings = useMemo(makeWorldReadingsStore,[mapScope])
  const artifactReadings = (floor:number,objectId:string)=>({ store:worldReadings,owner:{floor,objectId} })
  const walk = active && !activityOnly && (!interior || canFurnish) && !galleryOpen && !facadeOpen && !assetPreviewOpen &&
    walkSession?.scope===mapScope ? walkSession.walk : undefined
  useEffect(() => {
    if (!walk && walkSession) {
      setWalkSession(undefined)
      setWalkTarget(undefined)
      setArtifactView(undefined)
    }
  },[walk,walkSession])
  if (walk) {
    walk.suspended = !!openedArtifact
    if (walk.suspended) { walk.keys.clear();walk.buttons.clear() }
  }
  const walkwayTour = useWalkwayTour(siteLayouts, mapScope, active && !interior && !editing && !siteDraft)
  useEffect(() => { setPreviewingCampus(false); setEditing(false) }, [mapScope])
  const roomFloors = new Set(children.map(node => node.position?.floor ?? 0))
  for (const layout of savedSites) roomFloors.add(layout.floor)
  if (canFurnish) {
    roomFloors.add(0)
    for (const room of scopeNode?.appearance?.furnishings ?? []) roomFloors.add(room.floor)
  }
  const draftRoom = roomDraft?.room
  const hasRoomObjects = !!siteLayouts.some(layout=>layout.generated?.length) || !!siteDraft
  const scopeRoom = useMemo(() => {
    if (!scopeNode || !canFurnish || !(draftRoom || savedFurnishings || hasRoomObjects || lumaRoomForPlace(scopeNode.appearance) ||
      scopeNode.appearance?.layout==='room')) return
    const appearance = draftRoom ? {
      rotation: 0, ...scopeNode.appearance,
      furnishings: [...(scopeNode.appearance?.furnishings ?? []).filter(room => room.floor !== roomFloor), draftRoom],
    } : scopeNode.appearance
    return { ...scopeNode, appearance, position: { x: 0, z: 0, floor: roomFloor } }
  }, [scopeNode, canFurnish, roomFloor, savedFurnishings, draftRoom, hasRoomObjects])
  const mapNodes = useMemo(() => scopeRoom && visible.length <= 2 ? visible.map((node, index) => node.position ? node : {
    ...node, position: { x: index === 0 ? -3.14 : 2.98, z: 1.18, floor: scopeRoom.position.floor },
  }) : visible, [visible, scopeRoom])
  const executions = data.executions ?? []; const execution = executions.find(run => run.id === runId) ?? executions[0]
  const statuses = useMemo(() => {
    const agents = [...(execution?.agents ?? []), ...executions.filter(run => run.id !== execution?.id && run.status === 'running').flatMap(run => run.agents)]
    const map = new Map<string, string>()
    const priority = (state: string) => state === 'running' ? 4 : state === 'failure' ? 3 : state === 'queued' ? 2 : 1
    for (const agent of agents) if (priority(agent.state) >= priority(map.get(agent.id) ?? '')) map.set(agent.id, agent.state)
    const byId = new Map(society?.nodes.map(node => [node.id, node]) ?? [])
    for (const agent of agents) {
      let parent = byId.get(agent.id)?.parentId
      while (parent) {
        if (agent.state === 'running' || agent.state === 'failure' && map.get(parent) !== 'running') map.set(parent, agent.state)
        parent = byId.get(parent)?.parentId
      }
    }
    for (const program of data.programs ?? []) for (const group of program.groups ?? []) if (group.status === 'running' || !map.has(group.target)) map.set(group.target, group.status)
    for (const program of data.programs ?? []) for (const step of program.steps) { const target = program.definition.steps.find(item => item.id === step.id)?.target; if (target && (step.status === 'running' || !map.has(target))) map.set(target, step.status) }
    if (commission && commission.worldId === society?.id) {
      const scout = 'commission-scout-' + commission.id
      const developer = 'commission-developer-' + commission.id
      if (commission.briefCommit) map.set(scout, 'complete')
      if (commission.status === 'research') {
        map.set(commission.from.rootId, 'running')
        map.set(scout, 'running')
      } else if (commission.status === 'building') {
        map.set(commission.to.rootId, 'running')
        map.set(developer, 'running')
      } else if (commission.status === 'reviewing') {
        map.set(commission.to.rootId, 'running')
        if (map.get(developer) !== 'running') map.set(developer, 'complete')
      } else if (commission.status === 'delivered') {
        map.set(commission.to.rootId, 'complete')
        map.set(developer, 'complete')
      }
    }
    return map
  }, [society, JSON.stringify(data.programs), JSON.stringify(executions.map(run => [run.id, run.status, run.agents.map(agent => [agent.id, agent.state])])), execution?.id, commission?.id, commission?.status, commission?.briefCommit?.id])
  const contents = useMemo(() => { const map = new Map<string, SocietyNode[]>(); for (const node of society?.nodes ?? []) if (node.parentId) { const list = map.get(node.parentId) ?? []; list.push(node); map.set(node.parentId, list) }; return map }, [society])
  const heights = useMemo(() => { const map = new Map<string, number>(); for (const node of society?.nodes ?? []) if (node.parentId) map.set(node.parentId, Math.max(map.get(node.parentId) ?? 7, (node.position?.floor ?? 0) * 7 + 7)); return map }, [society])
  const landscape = society && scopeNode ? effectiveLandscape(society, scopeNode.id) : 'city'
  const otherFloors = floor === 'all' || interior ? [] : children.flatMap((node, index) => {
    const position = nodePosition(node, index, children.length)
    return position.floor === roomFloor ? [] : [{ ...node, position }]
  })
  const survey = useCampusSurvey(mapNodes, heights, landscape, mapScope, !!scopeNode && !interior, otherFloors, savedSites)
  const formationWatch = useFormationWatch(survey.flight, mapScope,
    active && !interior && !editing && !siteDraft && !galleryOpen && !facadeOpen && !data.building)
  const immersiveView = !!(walk || walkwayTour.preview?.eyeLevel || formationWatch.view)
  useEffect(() => { if (embedded && immersiveView) mapFrame.current?.scrollIntoView({ block: 'nearest' }) }, [embedded, immersiveView])
  const homeFlightYard = survey.yard && survey.grounds?.flightYards.get(survey.yard.id)
  const surveyActive = survey.status.stage !== 'ready' && survey.status.stage !== 'complete'
  const tram = useCampusTram(mapNodes, landscape, mapScope, !!scopeNode && !interior, survey.grounds, savedWater)
  const freightGrounds = useMemo(() => !interior && landscape !== 'bare' && mapNodes.filter(node => node.appearance?.asset === 'luma/supply-depot').length >= 2
    ? tram.grounds ?? campusLayout(mapNodes, landscape, savedWater) : undefined, [interior, landscape, mapNodes, tram.grounds, savedWater])
  const freight = useCampusFreight(mapNodes, freightGrounds, mapScope)
  const showCampusPreview = !!survey.sectors && !!tram.service && !!walkwayTour.route
  const readyCampusPreview = showCampusPreview && survey.canLaunch && !surveyActive && tram.service?.status.phase === 'parked' &&
    (!walkwayTour.preview || walkwayTour.state?.phase === 'arrived')
  const relationshipOptions = useMemo(() => society?.nodes.filter(node => node.id === linkFrom || node.id === linkTo || (relationshipSearch ? (node.name + ' ' + node.id).toLowerCase().includes(relationshipSearch.toLowerCase()) : node.parentId === scopeNode?.id || node.id === scopeNode?.id)).slice(0, 200) ?? [], [society, scopeNode?.id, relationshipSearch, linkFrom, linkTo])
  const scopeIds = useMemo(() => new Set(society && scopeNode ? [scopeNode.id, ...descendants(society, scopeNode.id).map(node => node.id)] : []), [society, scopeNode?.id])
  const scopedLinks = useMemo(() => society?.links.filter(link => scopeIds.has(link.from) || scopeIds.has(link.to)) ?? [], [society, scopeIds])
  function pathName(node: SocietyNode) { return society ? ancestry(society, node.id).map(node => node.name).slice(-3).join(' / ') : node.name }
  const mapLinks = useMemo(() => {
    if (!society || !scopeNode) return []
    const nodes = new Map(society.nodes.map(node => [node.id, node])); const projected = new Map<string, string | undefined>()
    const project = (id: string) => {
      if (projected.has(id)) return projected.get(id)
      let node = nodes.get(id)
      while (node?.parentId && node.parentId !== scopeNode.id) node = nodes.get(node.parentId)
      const visible = node?.parentId === scopeNode.id ? node.id : undefined
      projected.set(id, visible); return visible
    }
    return society.links.flatMap(link => { const from = project(link.from), to = project(link.to); return from && to && from !== to ? [{ ...link, from, to }] : [] })
  }, [society, scopeNode])
  const chosenProvider = providers.find(provider => provider.id === providerId) ?? providers[0]
  useEffect(() => { if (node) { setRevisionDraft(structuredClone(node)); setAnalysis(JSON.stringify(node.analysis ?? {}, null, 2)); setAnalysisOutput('') } else setRevisionDraft(undefined) }, [selected, society?.revision])
  async function send(command: SocietyCommand) {
    if (!desktop) throw new Error('Open the desktop app to build and execute organizations.')
    const next = await desktop.society(command)
    if (alive.current) { setData(next); if (next.society) setId(next.society.id) }
    return next
  }
  async function act(command: SocietyCommand) {
    if (pending.current) return
    pending.current = true; setBusy(true); setError('')
    try { return await send(command) } catch (cause) { if (alive.current) setError(problem(cause)) }
    finally { pending.current = false; if (alive.current) setBusy(false) }
  }
  useEffect(() => {
    if (!active || !desktop) return
    let stopped = false; let timer: ReturnType<typeof setTimeout>
    async function poll() {
      if (!pending.current) try {
        const next = await desktop!.society(id ? { type: 'read', id, sinceRevision: latestData.current.society?.id === id ? latestData.current.society.revision : undefined, runId: runId || undefined, agentId: selected || undefined } : { type: 'list' })
        if (!stopped && !pending.current) { setData(previous => {
          if (next.unchanged) return previous.society?.id === next.unchanged.id && previous.society.revision === next.unchanged.revision ? { ...next, society: previous.society } : previous
          return previous.society?.id === next.society?.id && (previous.society?.revision ?? 0) > (next.society?.revision ?? 0) ? previous : next
        }); if (!id && !initialized.current && !newRequested.current && next.societies[0]) { initialized.current = true
          let previous = ''
          try { previous = localStorage.getItem('merocosm-current-world') ?? '' } catch { /* Use the first saved world. */ }
          setId(next.societies.find(world => world.id === previous)?.id ?? next.societies[0].id) } }
      } catch (cause) { if (!stopped) setError(problem(cause)) }
      if (!stopped) timer = setTimeout(() => void poll(), 1000)
    }
    void poll(); return () => { stopped = true; clearTimeout(timer) }
  }, [id, runId, selected, desktop, active])
  useEffect(() => {
    if (!request || !active || !desktop) return
    let stopped = false
    const start = async () => {
      let nextId = request.societyId
      if (!nextId) {
        if (opening.current?.key !== request.key) opening.current = { key: request.key, task: act({ type: 'create', ifMissing: true, society: { ...newOrganization('My community'), id: request.key } }) }
        const next = await opening.current.task
        nextId = next?.society?.id
      }
      if (stopped || !nextId) return
      if (request.followConstruction || request.instruction.trim()) { expectedConstruction.current = nextId; setFollowBuild(true) }
      requestFocus.current = request.focusId ? { worldId: nextId, nodeId: request.focusId } : undefined
      if (request.focusId && !request.followConstruction) setFollowBuild(false)
      initialized.current = true; newRequested.current = true; setId(nextId); setScope(''); setSelected(request.focusId ?? ''); setFloor('all'); setPreview(undefined)
      setStartedCommission(request.startedWork && { ...request.startedWork, worldId: nextId })
      setPreferredSession(request.sessionId); setQueuedInstruction(request.instruction.trim() ? { key: request.key, text: request.instruction } : undefined); consumed()
    }
    void start()
    return () => { stopped = true }
  }, [request?.key, active, desktop])
  useEffect(() => {
    if (!society || locationLoaded !== society.id) return
    if ((data.building || expectedConstruction.current === society.id) && data.build) activeBuild.current = data.build.id
    const change = data.build?.changes.at(-1), key = data.build && change ? data.build.id + ':' + change.revision + ':' + followGeneration.current : ''
    if (!followBuild || !society || !change || !key || followed.current === key || !data.building && activeBuild.current !== data.build?.id) return
    followed.current = key; expectedConstruction.current = undefined
    const view = constructionView(society, change.nodeIds)
    if (view) { setScope(view.scopeId); setSelected(view.selectedId); setFloor('all'); setConstructionFrame({ key, scopeId: view.scopeId, revision: change.revision }) }
  }, [society?.revision, followBuild, data.build?.id, data.building, locationLoaded])
  useEffect(() => {
    if (!society) return
    followed.current = ''; activeBuild.current = undefined; setConstructionFrame(undefined)
    if (request || requestFocus.current?.worldId === society.id || queuedInstruction || expectedConstruction.current === society.id) { setLocationLoaded(society.id); return }
    setScope(''); setSelected(''); setFloor('all'); setFollowBuild(true)
    try {
      const text = localStorage.getItem('merocosm-organization-view:' + society.id)
      const saved = text && organizationLocation.safeParse(JSON.parse(text))
      if (saved && saved.success) {
        const scope = society.nodes.find(node => node.id === saved.data.scopeId && node.kind !== 'agent')
        const selected = society.nodes.find(node => node.id === saved.data.selectedId)
        setScope(scope?.id ?? ''); setSelected(selected?.id ?? ''); setFloor(String(saved.data.floor)); setFollowBuild(saved.data.followBuild)
      }
    } catch { /* A missing browser preference must not block the saved organization. */ }
    setLocationLoaded(society.id)
  }, [society?.id])
  useEffect(() => {
    const focus = requestFocus.current
    if (!society || focus?.worldId !== society.id) return
    const target = society.nodes.find(node => node.id === focus.nodeId)
    if (!target) return
    requestFocus.current = undefined
    const parent = target.parentId ?? target.id
    setScope(parent); setSelected(target.id)
    setPlaceFocus({ scope: [society.id, parent, 'all'].join(':'), id: target.id })
    revealMap()
  }, [society, selected, request?.key])
  useEffect(() => {
    if (!society || locationLoaded !== society.id) return
    try { localStorage.setItem('merocosm-organization-view:' + society.id, JSON.stringify({ scopeId: scope || undefined, selectedId: selected || undefined, floor: floor === 'all' ? 'all' : Number(floor), followBuild })) } catch { /* The graph and chats remain saved in SQLite. */ }
  }, [society?.id, locationLoaded, scope, selected, floor, followBuild])
  function setFollowing(value: boolean) { if (value) { followed.current = ''; followGeneration.current++ }; setFollowBuild(value) }
  function toggleSceneTools() {
    if (sceneToolsEnabled) {
      setEditing(false)
      if (previewingCampus) toggleCampusPreview()
      else walkwayTour.stop()
      formationWatch.close()
      if (!interior) setFloor('all')
    }
    setSceneToolsEnabled(!sceneToolsEnabled)
  }
  function revealMap() {
    if (embedded) mapFrame.current?.scrollIntoView({ block: 'nearest' })
  }
  function explore() { requestFocus.current = undefined; if (data.building) setFollowBuild(false) }
  function stopWalking() {
    setWalkSession(undefined)
    setWalkTarget(undefined)
    setArtifactView(undefined)
    requestAnimationFrame(()=>walkButton.current?.focus({ preventScroll:true }))
  }
  function beginWalking() {
    explore()
    if (previewingCampus) toggleCampusPreview()
    else walkwayTour.stop()
    formationWatch.close()
    setArtifactView(undefined)
    setWalkTarget(undefined)
    const floors = [...roomFloors].sort((a,b)=>a-b)
    const walkFloor = floor==='all' && !roomFloors.has(0) ? floors[0]??0 : roomFloor
    setWalkSession({ scope:mapScope,walk:{
      floor:walkFloor,keys:new Set(),buttons:new Set(),suspended:false,report:setWalkTarget,
      unavailable:()=>{ stopWalking();setError('There is no walkable space in this view.') },
    } })
  }
  function inspectArtifact(location:{floor:number;id:string}) {
    if (walk) {
      walk.suspended = true
      walk.keys.clear()
      walk.buttons.clear()
    }
    setArtifactView({ ...location,scope:siteKey })
  }
  function activateDisplay(location:{floor:number;id:string},action:ArtifactDisplayAction) {
    if (!walk || walk.suspended || !scopeNode || busy || data.building) return
    void edit([{ type:'activateWorldDisplay',target:scopeNode.id,space,floor:location.floor,objectId:location.id,action }])
  }
  function toggleCampusPreview() {
    if (previewingCampus) {
      survey.run(true)
      tram.service?.park()
      tram.report()
      walkwayTour.stop()
      if (previewFreight.current) freight.stop()
      previewFreight.current = false
      setPreviewingCampus(false)
      return
    }
    if (!readyCampusPreview || busy || data.building || editing || siteDraft) return
    survey.run()
    tram.service?.run()
    tram.report()
    walkwayTour.play(false)
    previewFreight.current = freight.canStart
    if (previewFreight.current) freight.start()
    setPreviewingCampus(true)
  }
  function enter(id: string) { explore(); setRunId(''); const next = society?.nodes.find(node => node.id === id); setSelected(id); if (next?.kind !== 'agent') { setScope(id); setFloor('all'); setPreview(undefined) } }
  async function edit(operations: SocietyOperation[]) {
    if (!society) return
    const next = await act({ type: 'edit', id: society.id, revision: society.revision, operations })
    if (next) setPreview(undefined)
    return next
  }
  async function addFlightYard() {
    if (!scopeNode || interior || busy || data.building) return
    const position = newFlightYardPosition(mapNodes, roomFloor)
    if (!position) { setError('There is no room at the edge of this floor. Move a place to make space for a flight yard.'); return }
    const id = makeId()
    if (await edit([{ type: 'putNode', node: {
      id, parentId: scopeNode.id, kind: 'team', name: 'Flight yard', purpose: 'Campus survey simulations',
      position, appearance: { asset: 'luma/flight-hangar', rotation: 0 },
    } }])) setSelected(id)
  }
  async function addFieldOutpost() {
    if (!scopeNode || !homeFlightYard || !survey.grounds || interior || busy || data.building || editing || surveyActive) return
    const { footprints, aprons, weatherStations, tramLines } = survey.grounds
    const choice = newFieldOutpostPosition(mapNodes, [...footprints, ...savedWater, ...aprons, ...weatherStations, ...tramLines.map(line => line.track)], homeFlightYard.apron)
    if (!choice) { setError('Clear space near an outdoor survey site to place a field outpost.'); return }
    const id = makeId()
    const existingNames = new Set(children.map(node => node.name))
    let index = 2, name = 'Field outpost'
    while (existingNames.has(name)) name = `Field outpost ${index++}`
    if (await edit([{ type: 'putNode', node: { id, parentId: scopeNode.id, kind: 'team', name, purpose: 'Local drone charging and survey sorties',
      position: choice.position, appearance: { asset: 'luma/field-outpost', rotation: choice.rotation },
    } }])) setSelected(id)
  }
  async function addSurveyHub() {
    if (!scopeNode || interior || landscape === 'bare' || busy || data.building || editing || surveyActive) return
    const { footprints, aprons, weatherStations, tramLines } = lumaGrounds(mapNodes, savedWater)
    const hubs = mapNodes.flatMap((node, index) => node.appearance?.asset === 'luma/survey-hub' ? [footprints[index]] : [])
    const blocked = [...footprints, ...aprons, ...weatherStations, ...tramLines.map(line => line.track), ...siteLayoutBounds(savedSites)]
    const choice = newSurveyHubPosition(blocked, roomFloor, hubs)
    if (!choice) { setError('Clear a 24-dock site at the edge of this floor to add a survey hub.'); return }
    const id = makeId()
    const names = new Set(children.map(node => node.name))
    let index = 2, name = 'Survey hub'
    while (names.has(name)) name = `Survey hub ${index++}`
    if (await edit([{ type: 'putNode', node: { id, parentId: scopeNode.id, kind: 'team', name, purpose: 'Environmental surveys with 24 charging docks',
      position: choice.position, appearance: { asset: 'luma/survey-hub', rotation: choice.rotation },
    } }])) {
      setSelected(id)
      survey.configure({ yard: id, target: '', partner: '', aircraft: undefined, pattern: 'formation' })
    }
  }
  async function addTramLine() {
    if (!scopeNode || interior || landscape === 'bare' || busy || data.building || editing) return
    const ground = tram.grounds ?? campusLayout(mapNodes, landscape, savedWater)
    const blocked = [...savedWater, ...(ground ? [...ground.aprons, ...ground.weatherStations, ...ground.tramLines.map(line => line.track)] : [])]
    const stops = newCampusTramStops(mapNodes, blocked, roomFloor)
    if (!stops) { setError('Move a place inward to make space for two tram stops at the edge of this floor.'); return }
    const first = makeId(), second = makeId()
    const names = new Set(children.filter(node => node.appearance?.asset === 'luma/tram-station').map(node => node.name))
    let number = 1
    const nextName = () => {
      while (names.has(`Tram stop ${number}`)) number++
      return `Tram stop ${number++}`
    }
    if (await edit(([[first, stops.a], [second, stops.b]] as const).map(([id, position]): SocietyOperation => ({
      type: 'putNode', node: { id, parentId: scopeNode.id, kind: 'team', name: nextName(),
        purpose: 'Campus tram platform', position, appearance: { asset: 'luma/tram-station', rotation: stops.rotation } },
    })))) {
      setSelected(first)
      tram.setChosen(first + ':' + second)
    }
  }
  function openFurnishings(asset?: RoomFurnishingAsset) {
    if (!roomKey || siteDraft) return
    setEditing(false)
    setError('')
    if (roomDraft && asset) { addFurnishing(asset); return }
    const room = savedFurnishings ?? { floor: roomFloor, includePreset: true, items: [] }
    const draft = { key: roomKey, original: savedFurnishings, room, selection: room.items[0]?.id, placing: false }
    setFurnishingDraft(asset ? withFurnishing(draft, asset, makeId()) : draft)
  }
  function changeFurnishingDraft(change: (draft: FurnishingDraft) => FurnishingDraft) {
    setFurnishingDraft(draft => draft?.key === roomKey ? change(draft) : draft)
  }
  function addFurnishing(asset: RoomFurnishingAsset) {
    const id = makeId()
    changeFurnishingDraft(draft => withFurnishing(draft, asset, id))
  }
  function selectFurnishing(selection: string) {
    changeFurnishingDraft(draft => ({ ...draft, selection: selection || undefined, placing: false }))
  }
  function updateFurnishing(changes: Partial<Pick<RoomFurnishing, 'x' | 'z' | 'rotation' | 'scale'>>, placed = false) {
    changeFurnishingDraft(draft => ({
      ...draft, placing: placed ? false : draft.placing,
      room: { ...draft.room, items: draft.room.items.map(item => item.id === draft.selection ? { ...item, ...changes } : item) },
    }))
  }
  async function saveFurnishings() {
    if (!roomDraft || !scopeNode || busy || data.building) return
    if (JSON.stringify(savedFurnishings) !== JSON.stringify(roomDraft.original)) {
      setError('This floor layout changed while you were editing. Close the editor and reopen the saved layout before editing again.')
      return
    }
    if (await edit([{ type: 'furnishRoom', target: scopeNode.id, room: roomDraft.room }])) {
      setFurnishingDraft(draft => draft?.key === roomDraft.key ? undefined : draft)
    }
  }
  function openSiteKit(placement?: SitePlacement) {
    if (!siteKey || !active || roomDraft) return
    explore()
    setEditing(false)
    setError('')
    if (siteDraft && placement) {
      changeSite(draft => ({ ...draft, placement, placementError: undefined }))
      return
    }
    const layout = savedSite ?? { floor: roomFloor, items: [] }
    setOutdoorDraft({ key: siteKey, original: savedSite, layout, selection: layout.items[0]?.id ?? layout.generated?.[0]?.id, placement })
  }
  function galleryAction(entry: GalleryEntry) {
    if (!scopeNode || !active || busy || data.building) return
    if (entry.group === 'building' && node?.parentId === scopeNode.id && node.kind !== 'agent') return 'Use for ' + node.name
    if (entry.group === 'crew' && node?.agent) return 'Use for ' + node.name
    if (entry.group === 'furnishing' && canFurnish && !siteDraft && (roomDraft?.room.items.length ?? savedFurnishings?.items.length ?? 0) < roomFurnishingLimit) {
      return 'Add to room'
    }
    const count = entry.group === 'layout' ? sitePresets[entry.id].items.length : 1
    if ((entry.group === 'prop' || entry.group === 'layout') && !interior && siteKey &&
      propsOnOtherFloors + (siteDraft?.layout.items.length ?? savedSite?.items.length ?? 0) + count <= sitePropLimit) return 'Place outdoors'
  }
  async function applyGalleryAsset(entry: GalleryEntry) {
    if (!galleryAction(entry)) return false
    if (entry.group === 'building' || entry.group === 'crew') {
      if (!node) return false
      const appearance = entry.group === 'building' ? selectFacadeAsset(node.appearance, entry.id) :
        { rotation: 0, ...node.appearance, character: entry.id }
      if (!await edit([{ type: 'putNode', node: { ...node, appearance } }])) return false
    }
    if (entry.group === 'furnishing') openFurnishings(entry.id)
    if (entry.group === 'prop') openSiteKit({ asset: entry.id })
    if (entry.group === 'layout') openSiteKit({ preset: entry.id, rotation: 0 })
    setGalleryOpen(false)
    return true
  }
  function changeSite(change: (draft: SiteDraft) => SiteDraft) {
    setOutdoorDraft(draft => draft?.key === siteKey ? change(draft) : draft)
  }
  function selectSiteProp(selection: string) {
    changeSite(draft => ({ ...draft, selection: selection || undefined, placement: undefined, placementError: undefined }))
  }
  function placeSiteProp(x: number, z: number) {
    if (!siteDraft?.placement || busy || data.building) return
    const id = makeId()
    changeSite(draft => {
      if (!draft.placement) return draft
      const modular = activeModularProp(draft)
      const place = modular && modularPropGuide(draft.layout, modular, draft.snapWalkways !== false, savedSites)?.(x, z)
      if (place && !place.fits) return { ...draft, placementError: 'This piece extends beyond the map boundary. Choose a point farther inside.' }
      const position = { x: place?.x ?? x, z: place?.z ?? z }
      if ('id' in draft.placement) {
        const moving = draft.placement.id
        const existing = draft.layout.generated?.find(item=>item.id===moving)
        if (existing) {
          const moved = generatedObject.safeParse({ ...existing,...position })
          const message = moved.success ? interior && roomObjectIssue(moved.data) : moved.error.issues[0]?.message
          if (message) return { ...draft,placementError:message }
        }
        return { ...draft, placement:undefined,placementError:undefined,layout:{ ...draft.layout,
          items:draft.layout.items.map(item=>item.id===moving?{ ...item,...position }:item),
          ...(existing && { generated:draft.layout.generated!.map(item=>item.id===moving?{ ...item,...position }:item) }),
        } }
      }
      if ('design' in draft.placement) {
        if (generatedOnOtherFloors+(draft.layout.generated?.length??0)>=generatedObjectLimit) return draft
        const planned = generatedObject.safeParse({ ...draft.placement,id,x,z })
        if (!planned.success) return { ...draft,placementError:planned.error.issues[0]?.message }
        const message = interior && roomObjectIssue(planned.data)
        if (message) return { ...draft,placementError:message }
        return { ...draft,selection:id,placement:undefined,placementError:undefined,
          layout:{ ...draft.layout,generated:[...draft.layout.generated??[],planned.data] } }
      }
      const available = sitePropLimit - propsOnOtherFloors - draft.layout.items.length
      if ('planting' in draft.placement) {
        const { floor } = draft.layout
        const grounds = tram.grounds ?? lumaGrounds(mapNodes, savedWater)
        const roads = landscapeLayout(mapNodes, landscape).roads
        const protectedPlots = grounds.garden.map(part => ({ ...part.position, width: part.width, depth: part.width }))
        const blocked = [...grounds.footprints, ...grounds.aprons, ...grounds.walks, ...grounds.plazas, ...grounds.weatherStations,
          ...grounds.tramLines.map(line => line.track), ...roads, ...protectedPlots]
        const planted = plantLandscape({ x, z, floor }, draft.placement.planting, id, available, blocked, draft.layout.items)
        if (!planted) return { ...draft, placementError: 'Move the brush inside the map boundary.' }
        if (!planted.length) return { ...draft, placementError: 'Choose open ground with room for plants.' }
        return { ...draft, selection: undefined, placementError: undefined, layout: { ...draft.layout, items: [...draft.layout.items, ...planted] },
          placement: available > planted.length ? draft.placement : undefined }
      }
      if ('preset' in draft.placement) {
        const { preset, rotation } = draft.placement
        const count = sitePresets[preset].items.length
        if (count > available) return { ...draft, placementError: 'This floor has too few available prop slots for the layout.' }
        const placed = stampSitePreset(preset, rotation, x, z, id, available)
        if (!placed) return { ...draft, placementError: 'This layout extends beyond the map boundary. Choose a point farther inside.' }
        return { ...draft, selection: undefined, placementError: undefined,
          layout: { ...draft.layout, items: [...draft.layout.items, ...placed] },
          placement: available - count >= count ? draft.placement : undefined }
      }
      if (available <= 0) return draft
      const item = { id, asset: draft.placement.asset, ...position, rotation: place?.rotation ?? draft.placement.rotation ?? 0 }
      return { ...draft, selection: id, placementError: undefined, layout: { ...draft.layout, items: [...draft.layout.items, item] },
        placement: available > 1 ? draft.placement : undefined }
    })
  }
  function updateSiteProp(changes: Partial<Pick<SiteProp, 'x' | 'z' | 'rotation' | 'finish'>>) {
    changeSite(draft=>{
      const selected = draft.layout.generated?.find(item=>item.id===draft.selection)
      if (selected) {
        const { x=selected.x,z=selected.z,rotation=selected.rotation } = changes
        const result = generatedObject.safeParse({ ...selected,x,z,rotation })
        if (!result.success) return { ...draft,placementError:result.error.issues[0]?.message }
        const message = interior && roomObjectIssue(result.data)
        if (message) return { ...draft,placementError:message }
        return { ...draft,placementError:undefined,layout:{ ...draft.layout,
          generated:draft.layout.generated!.map(item=>item.id===selected.id?result.data:item) } }
      }
      return { ...draft,layout:{ ...draft.layout,items:draft.layout.items.map(item=>item.id===draft.selection?{ ...item,...changes }:item) } }
    })
  }
  async function saveArtifactInputs(changes:ArtifactInputChanges) {
    if (!openedArtifact?.item.artifact || !scopeNode || busy || data.building) return false
    return !!await edit([{ type:'setWorldArtifactInputs',target:scopeNode.id,
      space,floor:openedArtifact.floor,objectId:openedArtifact.item.id,changes }])
  }
  async function saveArtifactDefinition(artifact:WorldArtifact,motionInputs?:GeneratedMotionInputs) {
    if (!editingArtifact || editingArtifact.scope!==siteKey || !scopeNode || busy || data.building) return false
    const { floor,item } = editingArtifact
    const current = savedSites.find(site=>site.floor===floor)?.generated?.find(object=>object.id===item.id)
    if (!current || JSON.stringify([current.artifact,current.motionInputs]) !== JSON.stringify([item.artifact,item.motionInputs])) {
      throw new Error('The saved artifact changed during editing. Reopen it to work from the latest version.')
    }
    generatedObject.parse({ ...current,artifact,motionInputs })
    return !!await edit([{ type:'setWorldArtifactDefinition',target:scopeNode.id,space,floor,objectId:item.id,
      artifact,motionInputs:motionInputs??null }])
  }
  async function saveMotionLinks(links:MotionConnection[]) {
    if (!editingMotion || editingMotion.scope!==siteKey || !scopeNode || busy || data.building) return false
    const { source,initial } = editingMotion
    if (JSON.stringify(initial)!==JSON.stringify(connectionsFrom(motionLinks,source.floor,source.objectId))) {
      throw new Error('The saved motion links changed during editing. Reopen them to continue.')
    }
    return !!await edit([{ type:'setWorldMotionLinks',target:scopeNode.id,space,...source,links }])
  }
  async function saveSiteKit() {
    if (!siteDraft || !scopeNode || busy || data.building) return
    if (JSON.stringify(savedSite) !== JSON.stringify(siteDraft.original)) {
      setError('This layout changed while you were editing. Reopen the saved layout to continue.')
      return
    }
    if (await edit([{ type: 'arrangeSite', target: scopeNode.id,space,site:siteDraft.layout }])) {
      setOutdoorDraft(draft => draft?.key === siteDraft.key ? undefined : draft)
    }
  }
  async function build() {
    if (!chosenProvider || !instruction.trim()) return
    let current = society
    if (!current) current = (await act({ type: 'create', society: newOrganization('My world') }))?.society
    if (!current) return
    await act({ type: 'build', id: current.id, revision: current.revision, focusId: scopeNode?.id, providerId: chosenProvider.id, instruction })
  }
  const infrastructureBusy = busy || !!data.building || editing || !!siteDraft
  const presetBrush = siteDraft?.placement && 'preset' in siteDraft.placement ? siteDraft.placement : undefined
  const brushWidth = siteDraft?.placement && 'planting' in siteDraft.placement ? siteDraft.placement.planting.width : undefined
  const generatedBrush = siteDraft?.placement && 'design' in siteDraft.placement ? siteDraft.placement : undefined
  const movingGenerated = siteDraft?.placement && 'id' in siteDraft.placement ? siteDraft.placement.id : undefined
  const followTerrain = generatedBrush?.terrainAnchor || siteDraft?.layout.generated?.find(item=>item.id===movingGenerated)?.terrainAnchor
  const across = generatedBrush?.rotation === 1 || generatedBrush?.rotation === 3
  const footprint = generatedBrush ? { x:0,z:0,width:generatedBrush.design.size[across?2:0],depth:generatedBrush.design.size[across?0:2] } : brushWidth ? { x: 0, z: 0, width: brushWidth, depth: brushWidth } : presetBrush && siteLayoutBounds([{ floor: 0,
    items: stampSitePreset(presetBrush.preset, presetBrush.rotation, 0, 0, 'preview', sitePropLimit) ?? [],
  }])[0]
  return <div className={'organizations-page' + (embedded ? ' embedded-world' : '') + (activityOnly ? ' show-world-activity' : '')}>
    <header className="organization-heading">
      {embedded ? <h1 className="sr-only">{society?.name ?? 'Worlds'}</h1> :
        <div><h1>{society?.name ?? 'Worlds'}</h1><p>Build systems with the assistant and follow their work here.</p></div>}
      <label className="organization-world-picker"><span className={embedded ? 'sr-only' : undefined}>World</span><select aria-label="World" value={id} onChange={event => {
        const worldId = event.target.value
        if (!worldId) return
        requestFocus.current = undefined
        initialized.current = true
        setId(worldId)
        setScope('')
        setSelected('')
        setStartedCommission(undefined)
        setPreview(undefined)
      }}><option value="" disabled>Choose a world</option>{data.societies.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      {onActivity && !activityOnly && society && <button type="button" className="quiet" aria-label="View world activity" onClick={onActivity}>Activity</button>}
      {onWiki && society && <button type="button" className="quiet" onClick={() => onWiki(society.id)}>Wiki</button>}
      <details className="organization-world-options" onKeyDown={event => {
        if (event.key !== 'Escape' || !event.currentTarget.open) return
        event.preventDefault()
        event.stopPropagation()
        event.currentTarget.open = false
        event.currentTarget.querySelector('summary')?.focus({ preventScroll: true })
      }} onClick={event => {
        if (!(event.target instanceof Element) || !event.target.closest('button')) return
        event.currentTarget.open = false
        event.currentTarget.querySelector('summary')?.focus({ preventScroll: true })
      }}>
        <summary className="quiet" aria-label="World options"><span aria-hidden="true">⋯</span></summary>
        <div className="panel scene-edit-options">
          {onUsePlace && society && root && <button type="button" className="quiet" onClick={() =>
            onUsePlace({ id: society.id, name: society.name, focusId: root.id, focusName: root.name })}>Use world in conversation</button>}
          {embedded && !activityOnly && <button type="button" className="quiet" onClick={toggleSceneTools}>
            {sceneToolsEnabled ? 'Close scene tools' : 'Scene authoring and demos'}
          </button>}
          {!activityOnly && <button type="button" className="quiet" onClick={() => setGalleryOpen(true)}>Asset library</button>}
          {!activityOnly && society && <button type="button" className="quiet" onClick={()=>{
            try {
              download(society.name+'.world-scene.json',writeWorldScene(society),'application/json')
            } catch (cause) { setError(problem(cause)) }
          }}>Download scene</button>}
          {desktop?.world && <button type="button" className="quiet" aria-expanded={newWorldOpen}
            onClick={() => setNewWorldOpen(value => !value)}>New world</button>}
          <button type="button" className="quiet" aria-expanded={advanced} aria-controls="organization-advanced-controls"
            onClick={() => setAdvanced(value => !value)}>{advanced ? 'Hide advanced controls' : 'Advanced controls'}</button>
        </div>
      </details>
    </header>
    {galleryOpen && active && <LumaAssetGallery close={() => setGalleryOpen(false)} action={galleryAction} apply={applyGalleryAsset} />}
    {facadeOpen && node && selectedFacade && <LumaFacadeEditor key={node.id + ':' + selectedFacade} name={node.name} asset={selectedFacade}
      saved={node.appearance?.facadeModules} savedFinish={node.appearance?.facadeFinish} disabled={busy || !!data.building} close={() => setFacadeEditor(undefined)}
      save={async (facadeModules, facadeFinish) => {
        if (!await edit([{ type: 'stylePlaces', target: node.id, scope: 'self', automaticAsset: false, appearance: { facadeModules, facadeFinish } }])) return false
        setFacadeEditor(undefined)
        return true
      }} />}
    {newWorldOpen && desktop?.world && <div className="panel"><NewWorld desktop={desktop} providers={providers} onCancel={() => setNewWorldOpen(false)} onCreated={worldId => {
      initialized.current = true; newRequested.current = true; setId(worldId); setScope(''); setSelected(''); setFloor('all'); setRunId(''); setPreferredSession(undefined); setPreview(undefined); setNewWorldOpen(false)
    }} /></div>}
    {!society && !data.societies.length && <section className="panel organization-builder">
      <p>Ask the assistant to build a world for the system you want to run.</p>
      <button type="button" onClick={openAssistant}>Build with the assistant</button>
    </section>}
    <details hidden={!advanced} className="panel organization-builder" open={builderOpen} onToggle={event => { if (society) setBuilderOpen(event.currentTarget.open) }}><summary>Build from an instruction</summary>
      <label>Ask your assistant to build or change it<textarea value={instruction} onChange={event => setInstruction(event.target.value)} placeholder="Build a research company with three labs and an independent review council. Give each lab a token budget and blind review." rows={2} /></label>
      <div className="organization-actions"><label>Assistant model<select value={chosenProvider?.id ?? ''} onChange={event => setProviderId(event.target.value)}>{providers.map(provider => <option key={provider.id} value={provider.id}>{provider.name} · {provider.model}</option>)}</select></label>
        <button disabled={busy || data.building || !chosenProvider || !instruction.trim()} onClick={() => void build()}>Build while I watch</button>
        {data.building && <><span role="status">Building… Changes are saved as each batch arrives.</span><button className="quiet" onClick={() => void act({ type: 'stopBuild', id })}>Stop building</button></>}
      </div><p className="muted">{society ? `Editing ${scopeNode?.name ?? society.name} in ${society.name}.` : 'Building a new community.'} Building creates an editable organization. Agents start work only when you launch a decision below.</p>
      {data.buildError && <p role="alert">Build stopped: {problem(data.buildError)} Changes already made are saved.</p>}
    </details>
    {error && <p className="error" role="alert">{error}</p>}
    {(!embedded || activityOnly || advanced) && society && runLinks.some(link => link.worldId === society.id) &&
      <section className="panel world-run-list" aria-label="World runs">
        {runLinks.filter(link => link.worldId === society.id).map(link => {
          const run = runs.find(candidate => candidate.id === link.runId)
          return run && <div key={link.runId}>
            <strong>{run.definition.name}</strong><span>{run.status}</span>
            <button className="quiet" onClick={() => openRun(run.id)}>Open run</button>
          </div>
        })}
      </section>}
    {society && scopeNode && <>
      <div className={'organization-studio' + (walk ? ' eye-level-walk free-world-walk' : walkwayTour.preview?.eyeLevel ? ' eye-level-walk' : formationWatch.view ? ' formation-watch' : '')}><section className="organization-spatial-workspace" hidden={activityOnly}>
      <div className="organization-toolbar">
        <input type="search" aria-label="Find a place or agent" value={search} onChange={event => setSearch(event.target.value)} placeholder="Find a place or agent" />
        {scopeNode.parentId && <nav aria-label="Organization path">{ancestry(society, scopeNode.id).map((item, index) =>
          <span key={item.id}>{index > 0 && ' / '}{item.id === scopeNode.id ? <span aria-current="location">{item.name}</span> :
            <button className="quiet" aria-label={'Go to ' + item.name} onClick={() => enter(item.id)}>{item.name}</button>}</span>)}</nav>}
        {(showSceneTools || interior) && roomFloors.size > 1 && <label>Floor<select value={floor} onChange={event => setFloor(event.target.value)}><option value="all">All floors</option>{[...roomFloors].sort((a, b) => a - b).map(value => <option key={value} value={value}>Floor {value + 1}</option>)}</select></label>}
        {(interior ? !!scopeRoom : mapNodes.length>0 || siteLayouts.some(site=>site.items.length || site.generated?.length)) &&
          <button type="button" className="quiet" ref={walkButton} disabled={editing || !!roomDraft || !!siteDraft || !!data.building}
            onClick={beginWalking}>Walk in world</button>}
        {showSceneTools && <details className="organization-scene-tools" key={mapScope} onToggle={event => {
          if (!event.currentTarget.open) setEditing(false)
        }} onKeyDown={event => {
          if (event.key !== 'Escape' || !event.currentTarget.open) return
          event.preventDefault()
          event.stopPropagation()
          event.currentTarget.open = false
          event.currentTarget.querySelector('summary')?.focus({ preventScroll: true })
        }} onClick={event => {
          if (!(event.target instanceof Element) || !event.target.closest('button')) return
          event.currentTarget.open = false
          event.currentTarget.querySelector('summary')?.focus({ preventScroll: true })
        }}>
          <summary className="quiet">Edit scene</summary>
          <div className="panel scene-edit-options">
            {!!mapNodes.length && <label><input type="checkbox" checked={editing} disabled={data.building || !!roomDraft || !!siteDraft}
              onChange={event => setEditing(event.target.checked)} /> Move places</label>}
            {canFurnish && <button type="button" className="quiet" disabled={busy || data.building || !!roomDraft || !!siteDraft} onClick={() => openFurnishings()}>Furnish room</button>}
            {!!siteKey && <button type="button" className="quiet" disabled={busy || data.building || !!siteDraft || !!roomDraft}
              onClick={() => openSiteKit()}>{interior ? 'Room objects' : 'Outdoor kit'}</button>}
            {selectedFacade && node && <button type="button" className="quiet" disabled={busy || data.building || editing || !!siteDraft}
              onClick={() => setFacadeEditor({ world: id, node: node.id, asset: selectedFacade })}>Customize facade</button>}
            {!interior && landscape !== 'bare' && <div className="scene-infrastructure" role="group" aria-label="Simulation infrastructure">
              <small>Simulation infrastructure</small>
              {!survey.yard && !survey.blockedYard && <button type="button" className="quiet" disabled={infrastructureBusy}
                title="Place a 12-pad drone hangar" onClick={() => void addFlightYard()}>Add flight yard</button>}
              <button type="button" className="quiet" disabled={infrastructureBusy || surveyActive}
                title="Place a 24-pad survey base" onClick={() => void addSurveyHub()}>Add survey hub</button>
              {homeFlightYard && <button type="button" className="quiet" disabled={infrastructureBusy || surveyActive}
                title="Place a four-pad base near a survey site" onClick={() => void addFieldOutpost()}>Add field outpost</button>}
              <button type="button" className="quiet" disabled={infrastructureBusy}
                title="Place two linked tram stops" onClick={() => void addTramLine()}>Add tram line</button>
            </div>}
          </div>
        </details>}
      </div>
      {search && <div className="organization-search-results" aria-label="Organization search results">{society.nodes.filter(node => (node.name + ' ' + node.purpose).toLowerCase().includes(search.toLowerCase())).slice(0, 12).map(place => <button className="quiet" key={place.id} onClick={() => { explore(); setScope(place.parentId ?? place.id); setSelected(place.id); setSearch(''); setFloor('all') }}><strong>{place.name}</strong><small>{pathName(place)}</small></button>)}</div>}
      <div className="organization-map-frame" ref={mapFrame}><OrganizationMap landscape={landscape} key={mapEpoch} scopeId={mapScope} heights={heights} contents={contents} interior={interior} links={mapLinks} nodes={mapNodes} scopeRoom={scopeRoom} selected={selected} editing={editing && !busy && !data.building} statuses={statuses} handoffs={handoffs?.worldId === society.id ? handoffs.routes : undefined} constructionFrame={followBuild && constructionFrame?.scopeId === scopeNode.id && society.revision >= constructionFrame.revision ? constructionFrame.key : undefined} grounds={tram.grounds ?? survey.grounds ?? freightGrounds} surveyFlight={survey.flight} tram={tram.controller} freight={freight.view} wind={survey.wind} previewObscuresMap={galleryOpen || facadeOpen || assetPreviewOpen}
        siteLayouts={siteLayouts} linkedMotion={linkedMotion} readings={worldReadings} sceneTools={showSceneTools} pedestrian={walkwayTour.preview}
        formationView={formationWatch.view} worldWalk={walk}
        focusRequest={placeFocus?.scope === mapScope && placeFocus.id === selected ? placeFocus : undefined}
        coverageFocus={coverageFocus?.scope === mapScope ? coverageFocus : undefined}
        onInspectArtifact={inspectArtifact}
        onActivateDisplay={activateDisplay}
        startingWeather={scopeNode.appearance?.weather ?? root?.appearance?.weather} startingLighting={scopeNode.appearance?.lighting ?? root?.appearance?.lighting}
        siteEditor={siteDraft ? { floor: siteDraft.layout.floor, selection: siteDraft.selection, placing: !!siteDraft.placement, footprint,
          placementGuide,followTerrain,
          select: selectSiteProp, place: placeSiteProp } : undefined}
        roomEditor={roomDraft ? { selection: roomDraft.selection, placing: roomDraft.placing,
          select: id => { if (!busy && !data.building) selectFurnishing(id) },
          place: (x, z) => { if (!busy && !data.building) updateFurnishing({ x, z }, true) },
        } : undefined}
        onExplore={explore} onSelect={id => { explore(); setRunId(''); setSelected(id) }} onEnter={enter} onMove={(id, position) => { const moved = society.nodes.find(node => node.id === id)!; void edit([{ type: 'putNode', node: { ...moved, position } }]).then(next => { if (!next) setMapEpoch(value => value + 1) }) }} />
      {walkwayTour.preview?.eyeLevel && <LumaEyeWalk tour={walkwayTour} />}
      {formationWatch.view && <LumaFormationWatch watch={formationWatch} flight={survey.flight} status={survey.status}
        run={survey.run} canLaunch={!busy && survey.canLaunch} canRecall={!busy && survey.recallAvailable} />}
      {walk && <WorldWalkControls walk={walk} target={walkTarget} stop={stopWalking} actionPending={busy||!!data.building}/>}
      {walk && openedArtifact?.item.artifact && <Modal title={openedArtifact.item.artifact.title} close={()=>setArtifactView(undefined)}>
        <WorldArtifactSurface key={openedArtifact.floor+'/'+openedArtifact.item.id} artifact={openedArtifact.item.artifact} object={openedArtifact.item}
          readings={artifactReadings(openedArtifact.floor,openedArtifact.item.id)}
          disabled={busy||!!data.building} save={saveArtifactInputs}/>
      </Modal>}</div>
      <div className="organization-world-footer">
        {!siteDraft && visibleArtifacts.length > 0 && <details className="organization-places world-artifacts-list"
          onKeyDown={event => {
            if (event.key !== 'Escape') return
            event.currentTarget.open = false
            event.currentTarget.querySelector('summary')?.focus()
          }}>
          <summary>Artifacts ({visibleArtifacts.length})</summary>
          <nav aria-label="World artifacts">{visibleArtifacts.map(({ floor, item }) =>
            <button type="button" className="quiet" key={floor + ':' + item.id} onClick={event => {
              const menu = event.currentTarget.closest('details')
              if (menu) menu.open = false
              setArtifactView({ scope: siteKey, floor, id: item.id })
            }}>{item.artifact!.title}
              {visibleArtifacts.some(other=>other.item!==item && other.item.artifact!.title===item.artifact!.title) &&
                <small>Floor {floor+1} · {item.x}, {item.z}</small>}
            </button>)}</nav>
        </details>}
        {data.building && <button type="button" className="quiet" aria-pressed={followBuild} onClick={() => setFollowing(!followBuild)}>{followBuild ? 'Following construction' : 'Follow construction'}</button>}<details className="organization-places" hidden={advanced} onKeyDown={event => { if (event.key === 'Escape') { event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus() } }}><summary>Places and people here ({children.length})</summary><nav aria-label="Places and people here">{children.slice(0, 200).map(place => <div key={place.id}><button className="quiet" onClick={event => { const menu = event.currentTarget.closest('details'); if (menu) menu.open = false; explore(); setRunId(''); setSelected(place.id) }}>{place.name}<small>{place.kind}{statuses.get(place.id) ? ' · ' + statuses.get(place.id) : ''}</small></button>{place.kind !== 'agent' && <button className="quiet" aria-label={'Enter ' + place.name} onClick={event => { const menu = event.currentTarget.closest('details'); if (menu) menu.open = false; enter(place.id) }}>Enter →</button>}</div>)}</nav>{children.length > 200 && <p>Search to find more places or people.</p>}</details></div>
      </section><aside className="organization-assistant-workspace" aria-label="Live architecture assistant">
        {siteDraft && <SiteKitEditor key={siteKey} name={scopeNode.name} layout={siteDraft.layout} selection={siteDraft.selection}
          interior={interior}
          readingStore={worldReadings} readingSites={savedSites}
          placement={siteDraft.placement} placementError={siteDraft.placementError} disabled={busy || !!data.building}
          canGenerate={generatedOnOtherFloors+(siteDraft.layout.generated?.length??0)<generatedObjectLimit}
          onDesign={placement=>changeSite(draft=>({ ...draft,placement,placementError:undefined }))}
          onUpdateObject={object=>changeSite(draft=>({ ...draft,layout:{ ...draft.layout,
            generated:draft.layout.generated?.map(item=>item.id===object.id ? object : item) },
          }))}
          onAssetPreview={setAssetPreviewOpen}
          snapWalkways={snapWalkways} onSnapWalkways={snap => changeSite(draft => ({ ...draft, snapWalkways: snap, placementError: undefined }))}
          available={sitePropLimit - propsOnOtherFloors - siteDraft.layout.items.length}
          onChoose={asset => changeSite(draft => ({ ...draft, placement: { asset }, placementError: undefined }))}
          onChoosePreset={preset => changeSite(draft => ({ ...draft, placement: { preset, rotation: 0 }, placementError: undefined }))}
          onPlant={planting => changeSite(draft => ({ ...draft, placement: { planting }, placementError: undefined }))}
          onRotatePreset={rotation => changeSite(draft => draft.placement && 'preset' in draft.placement ?
            { ...draft, placement: { ...draft.placement, rotation }, placementError: undefined } : draft)}
          onRotateAsset={rotation => changeSite(draft => draft.placement && 'asset' in draft.placement ?
            { ...draft, placement: { ...draft.placement, rotation }, placementError: undefined } : draft)}
          onSelect={selectSiteProp} onDrop={placeSiteProp}
          onMove={() => changeSite(draft => ({ ...draft, placement: draft.selection ? { id: draft.selection } : undefined, placementError: undefined }))}
          onStop={() => changeSite(draft => ({ ...draft, placement: undefined, placementError: undefined }))} onUpdate={updateSiteProp}
          onRemove={() => changeSite(draft => ({ ...draft, layout: { ...draft.layout,items:draft.layout.items.filter(item=>item.id!==draft.selection),
            ...(draft.layout.generated && { generated:draft.layout.generated.filter(item=>item.id!==draft.selection) }) }, selection: undefined, placement: undefined, placementError: undefined }))}
          onSave={() => void saveSiteKit()} onCancel={() => { setOutdoorDraft(undefined); setError('') }} />}
        {!walk && !siteDraft && openedArtifact?.item.artifact && <WorldArtifactSurface
          key={siteKey+'/'+openedArtifact.floor+'/'+openedArtifact.item.id} artifact={openedArtifact.item.artifact} object={openedArtifact.item}
          readings={artifactReadings(openedArtifact.floor,openedArtifact.item.id)}
          linkCount={outgoingMotion.length} editMotion={canLinkMotion ? ()=>setEditingMotion({
            scope:siteKey,source:{ floor:openedArtifact.floor,objectId:openedArtifact.item.id },initial:outgoingMotion,
          }) : undefined}
          disabled={busy||!!data.building} save={saveArtifactInputs} edit={()=>setEditingArtifact({ ...openedArtifact,scope:siteKey })} close={() => {
            setArtifactView(undefined)
            mapFrame.current?.parentElement?.querySelector<HTMLElement>('.world-artifacts-list summary')?.focus()
          }} />}
        {active && editingArtifact && editingArtifact.scope===siteKey && <WorldArtifactEditor
          initial={editingArtifact.item.artifact} initialMotion={editingArtifact.item.motionInputs}
          readings={artifactReadings(editingArtifact.floor,editingArtifact.item.id)} readingSites={savedSites}
          objectSize={editingArtifact.item.design.size}
          linkedInputs={connectionsFrom(motionLinks,editingArtifact.floor,editingArtifact.item.id).map(link=>link.inputId)}
          slides={editingArtifact.item.design.joints?.some(joint=>joint.motion==='slide')}
          lights={!!editingArtifact.item.design.lights?.length}
          animates={!!(editingArtifact.item.route || editingArtifact.item.design.joints?.length)} save={saveArtifactDefinition} close={()=>setEditingArtifact(undefined)}/>}
        {active && editingMotion && editedMotionArtifact && <WorldMotionEditor artifact={editedMotionArtifact} source={editingMotion.source}
          sites={savedSites} links={motionLinks} initial={editingMotion.initial} save={saveMotionLinks} close={()=>setEditingMotion(undefined)}/>}
        <div hidden={!showSceneTools} className="organization-scene-demos">
        {(showCampusPreview || previewingCampus) && <section className="campus-tram" aria-label="Campus preview">
          <h2>Campus preview</h2>
          <p>{freight.view ? 'Run the survey, tram, freight delivery, and promenade walk together.' : 'Run the survey, tram, and promenade walk together.'}</p>
          <footer><button type="button" onClick={toggleCampusPreview}
            disabled={!previewingCampus && (!readyCampusPreview || busy || !!data.building || editing || !!siteDraft)}>{previewingCampus ? 'End campus preview' : 'Start campus preview'}</button></footer>
        </section>}
        <CampusTram tram={tram} disabled={editing || busy || !!data.building} focus={id => {
          explore(); setRunId(''); setSelected(id); setPlaceFocus({ scope: mapScope, id })
        }} />
        <CampusFreight freight={freight} disabled={editing || busy || !!data.building} focus={id => { explore(); setRunId(''); setSelected(id) }} />
        <CampusSurvey survey={survey} disabled={editing || busy || !!data.building} focus={id => {
          explore(); walkwayTour.stop(); formationWatch.close(); setRunId(''); setSelected(id); setPlaceFocus({ scope: mapScope, id }); revealMap()
        }}
          focusField={id => { explore(); walkwayTour.stop(); formationWatch.close(); setCoverageFocus({ scope: mapScope, id }); revealMap() }}
          watch={formationWatch.enabled ? () => { explore(); walkwayTour.stop(); formationWatch.open() } : undefined} watchButton={formationWatch.button} />
        <LumaWalkwayTour tour={walkwayTour} disabled={busy || !!data.building} />
        </div>
        {!!contextNode && (node || scopeNode.parentId) && !activityOnly && <WorldEntity key={society.id + ':' + contextNode.id} world={society} node={contextNode} providers={providers} onUse={onUsePlace}
          attached={attachment?.id === society.id && attachment.focusId === contextNode.id} onSelect={enter}
          onWiki={onWiki ? () => onWiki(society.id, contextNode.id) : undefined}
          onSave={async (changes, revision) => !!await act({ type: 'configureEntity', id: society.id, target: contextNode.id, revision, changes })}
          onAdvanced={() => { setSelected(contextNode.id); setAdvanced(true); requestAnimationFrame(() => document.getElementById('world-detailed-inspector')?.scrollIntoView({ block: 'start' })) }} />}
        {desktop?.worldEvolution && <WorldEvolutionPanel key={society.id} send={desktop.worldEvolution} worldId={society.id} watch={desktop.watchState} onPlace={enter} active={active} providers={providers} />}
        {roomDraft && <RoomFurnishingEditor key={roomKey} name={scopeNode.name} room={roomDraft.room} selection={roomDraft.selection} placing={roomDraft.placing} disabled={busy || !!data.building}
          onAdd={addFurnishing} onSelect={selectFurnishing} onUpdate={updateFurnishing} onPlace={() => changeFurnishingDraft(draft => ({ ...draft, placing: !draft.placing }))}
          onPreset={includePreset => changeFurnishingDraft(draft => ({ ...draft, room: { ...draft.room, includePreset } }))}
          onRemove={() => changeFurnishingDraft(draft => {
            const items = draft.room.items.filter(item => item.id !== draft.selection)
            return { ...draft, room: { ...draft.room, items }, selection: items.at(-1)?.id, placing: false }
          })}
          onSave={() => { void saveFurnishings() }} onCancel={() => { setFurnishingDraft(undefined); setError('') }} />}
        {desktop?.worldWork && <CommissionActivity key={'commission:' + society.id} send={desktop.worldWork} worldId={society.id}
          preferred={startedCommission?.worldId === society.id ? startedCommission.commissionId : commission?.worldId === society.id ? commission.id : undefined} watch={desktop.watchState}
          started={startedCommission?.worldId === society.id ? startedCommission : undefined} onFile={onFile}
          onHandoffs={routes => { if (active) setHandoffs({ worldId: society.id, routes }) }}
          onCommission={work => {
            setCommission(work)
            if (startedCommission?.commissionId === work.id) setStartedCommission(undefined)
          }} onPlace={enter} onDecision={id => {
            setRunId(id)
            setAdvanced(true)
            requestAnimationFrame(() => document.getElementById('organization-decision-details')?.scrollIntoView({ block: 'start' }))
          }} />}
        <section className="organization-focus-context" aria-label="Assistant working context"><div><small>Selected {node?.kind ?? scopeNode.kind}</small><strong>{node?.name ?? scopeNode.name}</strong></div><p>{contextNode?.agent ? ({ author: 'Author', reviewer: 'Reviewer', falsifier: 'Falsifier' })[contextNode.agent.role] + ' · ' + (providers.find(provider => provider.id === contextNode.agent!.providerId)?.name ?? 'Model needs connection') + ' · up to ' + contextNode.agent.maxOutputTokens.toLocaleString() + ' output tokens per call' : contextMembers + ' agents inside · ' + contextPolicy.decision + ' decisions · ' + contextPolicy.deliberation + ' deliberation'}<br />Describe what you want to change in the conversation.</p></section>
        {controls && <details className="organization-build-progress" aria-label="Rules for this place"><summary>Rules for {controls.targetName}</summary>
          {controls.compiled ? <><p>{controls.authors} authors · {controls.reviewers} reviewers · {controls.falsifiers} falsifiers{controls.externalParticipants ? ` · ${controls.externalParticipants} people from governing bodies outside this place` : ''}</p>
            <p>A decision needs {controls.decision.approvals} approvals from {controls.decision.families} declared trust families.{controls.decision.supportingEvidence ? ' Supporting evidence is required.' : ''}{controls.decision.humanReview !== 'none' ? ` Human review: ${controls.decision.humanReview}.` : ''}</p>
            {controls.governingBodies.map(body => <p key={body.id}>{body.name}: {body.approvals} of {body.reviewers} reviewers, from {body.families} families.{body.supportingEvidence ? ' Evidence required.' : ''}</p>)}
            {controls.governingBodyCount > 8 && <p>{controls.governingBodyCount - 8} more governing bodies apply.</p>}
            <ol>{controls.phases.map(phase => <li key={phase.id}>{phase.kind === 'draft' ? 'Independent drafting' : phase.kind === 'review' ? 'Review' : 'Falsification'} · {phase.participants} people · {({ 'self-only': 'no shared drafts', 'anonymized-claims': 'anonymous claims', 'evidence-only': 'evidence references', 'evidence-packets': 'checked evidence packets' })[phase.visibility]}{phase.directedDrafts ? ' · directed sharing only' : ''}{phase.deliberation !== 'independent' ? ` · ${phase.deliberation} deliberation` : ' · no deliberation'}</li>)}</ol>
            <p>Allocation: {controls.budget.inferenceCalls.toLocaleString()} model calls · {controls.budget.inputTokens.toLocaleString()} input tokens · {controls.budget.outputTokens.toLocaleString()} output tokens · ${(controls.budget.costMicros / 1000000).toFixed(2)} cost limit at configured prices · {controls.budget.toolCalls.toLocaleString()} tool calls.</p>
            {controls.warnings.map(warning => <p className="callout warning" key={warning}>{warning}</p>)}
          </> : <p className="callout warning">This place cannot yet run a decision: {controls.problem}</p>}
          <small>{controls.limits}</small><p>Describe the rules you want in the conversation to change them.</p>
        </details>}
        {!embedded && <Assistant key={'assistant:' + society.id} compact desktop={desktop} providers={providers} workers={[]} runs={[]} command={value => desktop!.command(value)}
          organization={{ id: society.id, focusId: selected || scopeNode.id, focusName: node?.name ?? scopeNode.name, name: society.name, revision: society.revision, building: data.building, constructionStarted: () => { setFollowBuild(true); followed.current = ''; void send({ type: 'read', id: society.id }).then(next => { if (alive.current) activeBuild.current = next.build?.id }).catch(cause => { if (alive.current) setError(problem(cause)) }) }, focus: id => { explore(); const node = society.nodes.find(node => node.id === id); if (node) { setScope(node.parentId ?? node.id); setSelected(node.id); setFloor('all') } }, stopBuilding: () => { void act({ type: 'stopBuild', id }) } }}
          initialSessionId={preferredSession} initialInstruction={queuedInstruction} instructionConsumed={() => setQueuedInstruction(undefined)}
          buildInstitution={instruction => setQueuedInstruction({ key: crypto.randomUUID(), text: instruction })}
          removeRepository={() => undefined} openRun={() => undefined} sources={[]} removeSource={() => undefined} clearSources={() => undefined} />}
        {!!data.programs?.length && <section className="organization-build-progress" aria-label="Institutional workflows"><strong>Work across teams</strong>{data.programs.map(program => <div key={program.id}><p>{program.definition.name} · {program.state}</p>{!!program.groups?.length && <nav aria-label="Workflow hierarchy">{program.groups.map(group => <button className="quiet" key={group.id} onClick={() => { explore(); setRunId(''); setScope(group.target); setSelected(group.target); setFloor('all') }}>{group.parent ? '↳ ' : ''}{group.name} · {group.status}</button>)}</nav>}{reviewAudit && <button type="button" className="quiet" disabled={busy} onClick={() => void reviewWorkflow(program.id, program.definition.name)}>Review decisions</button>}<button type="button" className="quiet" disabled={busy} onClick={() => void exportWorkflowAudit(program.id)}>Export workflow audit</button><small>Includes the launch-time organization, pinned sources, reports and human rulings.</small><p className="muted">Continue keeps this workflow’s original rules. Running again uses current saved rules and the same pinned source, reruns all phases and can incur new charges.</p>{program.previousRunId && <small>Earlier workflow: {data.programs?.find(item => item.id === program.previousRunId)?.definition.name ?? 'saved workflow'} · earlier results preserved</small>}{['complete', 'canceled'].includes(program.state) && <button type="button" className="quiet" disabled={busy || data.building} onClick={() => void act({ type: 'rerunWorkflow', id, programId: program.id, revision: society.revision, requestId: crypto.randomUUID() })} title={'Uses saved revision ' + society.revision}>Run workflow again with current rules</button>}{program.error && <p role="alert">{program.error}</p>}<div className="assistant-actions">{(['pause', 'resume', 'cancel'] as const).map(action => <button type="button" className="quiet" key={action} disabled={busy || ['complete', 'canceled', 'canceling'].includes(program.state) || (action === 'resume' ? program.state === 'running' : action === 'pause' && program.state !== 'running')} onClick={() => void act({ type: 'controlProgram', id, programId: program.id, action })}>{action === 'pause' ? 'Pause workflow' : action === 'resume' ? 'Continue workflow' : 'Cancel workflow'}</button>)}</div><ol>{program.steps.map(step => { const definition = program.definition.steps.find(item => item.id === step.id)!; return <li key={step.id}>{program.composition && <small>{program.composition.units.find(unit => unit.id === step.id)?.path.map(entry => program.composition!.groups.find(group => group.id === entry.group)!.name).join(' / ')}</small>}<button className="quiet" onClick={() => { const place = society.nodes.find(node => node.id === definition.target); setRunId(step.runId); if (place) { setScope(place.id); setSelected(place.id); setFloor('all') } }}>{society.nodes.find(node => node.id === definition.target)?.name ?? definition.target} · {step.status}{step.verdict ? ' · ' + step.verdict : ''}</button>{step.skipped && <small>{step.skipped}</small>}</li> })}</ol></div>)}</section>}
        {auditNotice?.id === id && <section className="organization-build-progress" aria-label="Workflow audit download"><p role="status">Workflow audit download prepared.</p><details><summary>Verify this audit independently</summary><p>Keep this content hash separately to pin the export when verifying it:</p><code style={{ overflowWrap: 'anywhere' }}>{auditNotice.hash}</code><p>Offline verification: merocosm org verify-workflow-bundle --bundle your-file.json --hash this-content-hash</p></details></section>}
        {node?.kind === 'agent' && <section className="organization-build-progress" aria-label="Selected agent activity">
          <strong>{node.name} · activity</strong>
          {(() => { const activity = execution?.agents.find(agent => agent.id === node.id); return activity ? <>
            <p role="status">{activity.state === 'assessment' ? activity.verdict ?? activity.state : activity.state} · {society.nodes.find(place => place.id === execution.target)?.name ?? 'Saved decision'}</p>
            <small>Captured rules from revision {execution.revision}{execution.revision !== society.revision ? ' · current settings have changed' : ''}.</small>
            {activity.text ? <pre>{activity.text}</pre> : <p>No report yet for this agent in this execution.</p>}
          </> : <p>No captured activity for this agent in the displayed execution.</p> })()}
        </section>}
        {!!executions.length && <section className="organization-build-progress" aria-label="Live institutional decisions">
          <strong>Institutional decisions</strong>
          <label>Following execution<select value={execution?.id ?? ''} onChange={event => setRunId(event.target.value)}>{executions.map(run => <option key={run.id} value={run.id}>{society.nodes.find(node => node.id === run.target)?.name ?? run.target} · {run.status} · {run.id.slice(0, 8)}</option>)}</select></label>
          {execution && <><p role="status">{execution.status} {execution.phase ? '· ' + execution.phase : ''} · {execution.spent.inferenceCalls} model calls</p>
            {execution.decision && <p>{execution.decision.verdict} · {execution.decision.reason}</p>}
            {execution.error && <p role="alert">{execution.error}</p>}
            <div className="assistant-actions">{execution.agents.slice(0, 12).map(agent => <button className="quiet" key={agent.id} onClick={() => { const person = society.nodes.find(node => node.id === agent.id); if (person) { setScope(person.parentId ?? person.id); setSelected(person.id); setFloor('all') } }}>{society.nodes.find(node => node.id === agent.id)?.name ?? agent.id} · {agent.state === 'assessment' ? agent.verdict ?? agent.state : agent.state}</button>)}</div>
            {execution.agents.length > 12 && <small>{execution.agents.length - 12} more agents in the execution details below.</small>}
          </>}
        </section>}
        {(data.build || advanced || !embedded) && <details className="organization-build-progress" aria-label="Construction progress" open={data.building || data.build?.state === 'needs-model' || data.build?.state === 'failed' || data.build?.state === 'interrupted'}><summary>{data.building ? 'Building live' : data.build?.state === 'complete' ? 'Recent saved changes' : 'Construction activity'}</summary>
          <div className="organization-actions"><strong>{data.build ? ({ running: 'Building', complete: 'Construction complete', stopped: 'Construction stopped', interrupted: 'Construction interrupted', failed: 'Construction needs attention', 'needs-model': 'Connect an agent model to continue' })[data.build.state] : 'Ready to build'}</strong>
            <label><input type="checkbox" checked={followBuild} onChange={event => setFollowing(event.target.checked)} /> Follow construction</label></div>
          {data.build?.message && <p>{data.build.message}</p>}{data.build?.state === 'needs-model' && <button type="button" className="quiet" onClick={() => setAgentConnectionOpen(true)}>Connect an agent model</button>}
          {data.build?.error && <p role="alert">{problem(data.build.error)}</p>}
          {data.build && ['failed', 'stopped', 'interrupted', 'needs-model'].includes(data.build.state) && <button className="quiet" disabled={busy || data.build.state === 'needs-model' && !preferredInstitutionModel(providers)} onClick={() => void act({ type: 'resumeBuild', id })}>Continue saved construction</button>}
          <ol>{data.build?.changes.slice(-8).map(change => <li key={change.revision}><button className="quiet" onClick={() => { const place = society.nodes.find(node => change.nodeIds.includes(node.id)); if (place) { setScope(place.parentId ?? place.id); setSelected(place.id) } }}>{change.summary}</button><small>Saved revision {change.revision} · {change.nodeCount ?? new Set(change.nodeIds).size} component definitions changed{change.relationshipCount ? ` · ${change.relationshipCount} relationships changed` : ''}</small></li>)}</ol>
        </details>}
      </aside></div>
      <div id="organization-advanced-controls" className="organization-advanced-controls" hidden={!advanced}>{advanced && <><p className="muted">Manual controls for inspecting or overriding the organization. You can also ask your assistant to make these changes.</p><div className="organization-workspace"><section className="panel organization-tree"><h2>{scopeNode.name}</h2><p>{scopeNode.purpose}</p>
        <button className="quiet" onClick={() => setSelected(scopeNode.id)}>Configure this {scopeNode.kind}</button>

        {(search ? society.nodes.filter(node => (node.name + ' ' + node.purpose).toLowerCase().includes(search.toLowerCase())) : children).slice(0, 200).map(item => <div key={item.id} className={'organization-tree-row' + (selected === item.id ? ' selected' : '')}>
          <button className="quiet" onClick={() => { if (search && item.parentId) setScope(item.parentId); setRunId(''); setSelected(item.id) }}><strong>{item.name}</strong><small>{item.kind}{item.agent ? ' · ' + item.agent.role : ''} · floor {(item.position?.floor ?? 0) + 1}{statuses.has(item.id) ? ' · ' + statuses.get(item.id) : ''}</small></button>
          {item.kind !== 'agent' && <button className="quiet" aria-label={'Enter ' + item.name} onClick={() => enter(item.id)}>Enter →</button>}
        </div>)}
        {(search ? society.nodes.length : children.length) > 200 && <p className="muted">Showing up to 200 entries. Search by name to narrow the view. The 3D view includes all places on the selected floor.</p>}
        <button disabled={busy || data.building} className="quiet" onClick={() => {
          const child: SocietyNode = { id: makeId(), name: 'New team', kind: 'team', purpose: '', parentId: scopeNode.id, position: nodePosition({} as SocietyNode, children.length, children.length + 1) }
          void edit([{ type: 'putNode', node: child }]).then(next => { if (next) setSelected(child.id) })
        }}>+ Add a place here</button>
      </section>
      <section className="panel organization-inspector" id="world-detailed-inspector"><button type="button" className="quiet" onClick={() => setAgentConnectionOpen(true)}>Connect an agent model</button><h2>{revisionDraft ? 'Configure ' + revisionDraft.name : 'Select a place or agent'}</h2>
        {revisionDraft && <form onSubmit={event => { event.preventDefault(); try { void edit([{ type: 'putNode', node: societyNode.parse(revisionDraft) }]) } catch (cause) { setError(problem(cause)) } }}>
          <label>Name<input required value={revisionDraft.name} onChange={event => setRevisionDraft({ ...revisionDraft, name: event.target.value })} /></label>
          <div className="organization-fields"><label>Type<select value={revisionDraft.kind} onChange={event => {
            const kind = event.target.value as SocietyNode['kind']; const agentModel = preferredInstitutionModel(providers, chosenProvider?.id); if (kind === 'agent' && !agentModel) { setError('Connect a local model or API connection using Connect an agent model before assigning an institutional agent. Your ChatGPT assistant can still help plan the organization.'); return }; setRevisionDraft({ ...revisionDraft, kind, agent: kind === 'agent' ? { role: 'author', providerId: agentModel?.id ?? '', family: 'authors', instruction: 'Investigate the objective against the pinned source.', maxInputTokens: 32000, maxOutputTokens: 2000, inputMicrosPerMillion: 0, outputMicrosPerMillion: 0 } : undefined })
          }}>{['community', 'company', 'department', 'council', 'team', 'office', 'agent'].map(kind => <option key={kind}>{kind}</option>)}</select></label>
          {revisionDraft.parentId && <label>Belongs to<select value={revisionDraft.parentId} onChange={event => setRevisionDraft({ ...revisionDraft, parentId: event.target.value })}>{society.nodes.filter(item => item.kind !== 'agent' && item.id !== revisionDraft.id && !descendants(society, revisionDraft.id).some(child => child.id === item.id)).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}</div>
          <label>Purpose<textarea value={revisionDraft.purpose} rows={2} onChange={event => setRevisionDraft({ ...revisionDraft, purpose: event.target.value })} /></label>
          <details><summary>Location and floor</summary><div className="organization-fields">{(['x', 'z', 'floor'] as const).map(key => <label key={key}>{key === 'floor' ? 'Floor (0 is ground)' : key.toUpperCase()}<input type="number" step={key === 'floor' ? 1 : 'any'} min={key === 'floor' ? 0 : -10000} max={key === 'floor' ? 100 : 10000} value={revisionDraft.position?.[key] ?? 0} onChange={event => setRevisionDraft({ ...revisionDraft, position: { x: 0, z: 0, floor: 0, ...revisionDraft.position, [key]: Number(event.target.value) } })} /></label>)}</div></details>
          {revisionDraft.kind !== 'agent' && <details><summary>Building appearance</summary><p>You can ask the assistant to choose buildings or change their appearance. These controls override its choice. Community districts show their actual child places.</p><label>Inside this place, show<select value={revisionDraft.appearance?.layout ?? ''} onChange={event => setRevisionDraft({ ...revisionDraft, appearance: { ...revisionDraft.appearance, layout: event.target.value ? event.target.value as 'district' | 'building' | 'room' : undefined, rotation: revisionDraft.appearance?.rotation ?? 0 } })}><option value="">Choose from the place type</option><option value="district">A district or campus of buildings</option><option value="building">Building floors and rooms</option><option value="room">A workplace with people and internal rooms</option></select></label><label>Outdoor setting<select value={revisionDraft.appearance?.landscape ?? ''} onChange={event => setRevisionDraft({ ...revisionDraft, appearance: { ...revisionDraft.appearance, landscape: event.target.value ? event.target.value as 'city' | 'garden' | 'bare' : undefined, rotation: revisionDraft.appearance?.rotation ?? 0 } })}><option value="">Use surrounding setting</option><option value="city">City streets and planted plots</option><option value="garden">Garden paths and trees</option><option value="bare">Open planning grid</option></select></label><label>Room character<select value={revisionDraft.appearance?.roomStyle ?? ''} onChange={event => setRevisionDraft({ ...revisionDraft, appearance: { ...revisionDraft.appearance, roomStyle: event.target.value ? event.target.value as typeof roomStyles[number] : undefined, rotation: revisionDraft.appearance?.rotation ?? 0 } })}><option value="">Choose from the place type</option>{roomStyles.map(style => <option key={style} value={style}>{isLumaRoom(style) ? lumaRoomLabels[style] : style}</option>)}</select></label><label>Architecture asset<select value={revisionDraft.appearance?.asset ? resolvePlaceAsset(revisionDraft.appearance.asset, revisionDraft.id, revisionDraft.kind) : ''} onChange={event => setRevisionDraft({ ...revisionDraft, appearance: selectFacadeAsset(revisionDraft.appearance, event.target.value ? event.target.value as typeof placeAssetIds[number] : undefined) })}><option value="">Choose automatically</option>{placeAssetIds.map(asset => <option key={asset}>{asset}</option>)}</select></label>{revisionDraft.appearance && <label>Building orientation<select value={revisionDraft.appearance.rotation} onChange={event => setRevisionDraft({ ...revisionDraft, appearance: { ...revisionDraft.appearance!, rotation: Number(event.target.value) } })}>{[0, 1, 2, 3].map(value => <option value={value} key={value}>{value * 90}°</option>)}</select></label>}</details>}
          {revisionDraft.agent && <details><summary>Character appearance</summary><label>Character<select value={revisionDraft.appearance?.character ? resolveCharacter(revisionDraft.appearance.character, revisionDraft.id) : ''} onChange={event => setRevisionDraft({ ...revisionDraft, appearance: { ...revisionDraft.appearance, character: event.target.value ? event.target.value as typeof characterAssetIds[number] : undefined, rotation: revisionDraft.appearance?.rotation ?? 0 } })}><option value="">Choose automatically</option>{characterAssetIds.map(id => <option key={id} value={id}>{characterLabels[id]}</option>)}</select></label></details>}
          {revisionDraft.agent && <fieldset><legend>Agent assignment</legend><label>Model<select value={revisionDraft.agent.providerId} onChange={event => setRevisionDraft({ ...revisionDraft, agent: { ...revisionDraft.agent!, providerId: event.target.value } })}>{providers.map(provider => <option value={provider.id} key={provider.id} disabled={!!institutionModelIssue(provider)}>{provider.name} · {provider.model}{institutionModelIssue(provider) ? (provider.kind === "openai-plan" ? " · assistant only" : " · reconnect needed") : ""}</option>)}</select></label><p className="muted">The assistant can use ChatGPT subscriptions. Institutional agent calls use a local model or API connection so the kernel can account for tokens and resource limits.</p>
            <label>Role<select value={revisionDraft.agent.role} onChange={event => setRevisionDraft({ ...revisionDraft, agent: { ...revisionDraft.agent!, role: event.target.value as 'author' | 'reviewer' | 'falsifier' } })}><option value="author">Author · blind investigation</option><option value="reviewer">Reviewer · approve, reject or abstain</option><option value="falsifier">Falsifier · reject or abstain</option></select></label>
            <label>Trust / coalition family<input required value={revisionDraft.agent.family} onChange={event => setRevisionDraft({ ...revisionDraft, agent: { ...revisionDraft.agent!, family: event.target.value } })} /></label>
            <label>Instructions<textarea required value={revisionDraft.agent.instruction} onChange={event => setRevisionDraft({ ...revisionDraft, agent: { ...revisionDraft.agent!, instruction: event.target.value } })} /></label>
            <details><summary>Call limits and economic prices</summary><p className="muted">Prices are configured estimates in microdollars per million tokens. Zero is unpriced. Actual tokens are metered; missing metering fails closed.</p><div className="organization-fields">{(['maxInputTokens', 'maxOutputTokens', 'inputMicrosPerMillion', 'outputMicrosPerMillion'] as const).map(key => <label key={key}>{({ maxInputTokens: 'Input reservation per call', maxOutputTokens: 'Output limit per call', inputMicrosPerMillion: 'Input price', outputMicrosPerMillion: 'Output price' })[key]}<input type="number" min="0" value={revisionDraft.agent![key]} onChange={event => setRevisionDraft({ ...revisionDraft, agent: { ...revisionDraft.agent!, [key]: Number(event.target.value) } })} /></label>)}</div></details>
          </fieldset>}
          {revisionDraft.kind !== 'agent' && <InstitutionWorkflow value={revisionDraft.program} places={society.nodes.filter(place => place.kind !== 'agent' && ancestry(society, place.id).some(parent => parent.id === revisionDraft.id))} change={program => setRevisionDraft({ ...revisionDraft, program })} />}
          {!revisionDraft.agent && <AdaptiveCharter key={society.id + ':' + revisionDraft.id} desktop={desktop} societyId={society.id} node={society.nodes.find(item => item.id === revisionDraft.id)!} revision={society.revision} disabled={busy || !!data.building} apply={act} />}
          <SafetyGameEditor value={revisionDraft.analysis?.safety} gate={!!revisionDraft.kernel?.safetyGate} change={(safety, safetyGate) => { const next = { ...revisionDraft, analysis: { ...revisionDraft.analysis, safety }, kernel: { ...revisionDraft.kernel, safetyGate } }; setRevisionDraft(next); setAnalysis(JSON.stringify(next.analysis, null, 2)); setAnalysisOutput('') }} />
          <StrategicModelEditor value={revisionDraft.analysis?.game} change={game => { const next = { ...revisionDraft, analysis: { ...revisionDraft.analysis, game } }; setRevisionDraft(next); setAnalysis(JSON.stringify(next.analysis, null, 2)); setAnalysisOutput('') }} />
          <KnowledgeModelEditor value={revisionDraft.analysis?.knowledge} change={knowledge => { const next = { ...revisionDraft, analysis: { ...revisionDraft.analysis, knowledge } }; setRevisionDraft(next); setAnalysis(JSON.stringify(next.analysis, null, 2)); setAnalysisOutput('') }} />
          <PolicyEditor node={revisionDraft} society={society} change={setRevisionDraft} />
          <details><summary>Resource allocation</summary><p className="muted">A run reserves this scope's allocation against every enclosing budget and its council budgets. Finished runs debit measured usage. Explicit smaller allocations let units execute concurrently.</p>
            {revisionDraft.parentId && <label><input type="checkbox" checked={Boolean(revisionDraft.budget)} onChange={event => setRevisionDraft({ ...revisionDraft, budget: event.target.checked ? { ...effectiveBudget(society, revisionDraft.id) } : undefined })} /> Set an allocation here (otherwise inherit)</label>}
            <div className="organization-fields">{usageKeys.map(key => <label key={key}>{budgetLabels[key]}<input type="number" min="0" max="100000000000" disabled={!revisionDraft.budget} value={(revisionDraft.budget ?? effectiveBudget(society, revisionDraft.id))[key]} onChange={event => setRevisionDraft({ ...revisionDraft, budget: { ...revisionDraft.budget!, [key]: Number(event.target.value) } })} /></label>)}</div>
          </details>
          <div className="organization-actions"><button type="submit" disabled={busy || data.building}>Save configuration</button>{revisionDraft.parentId && <button className="quiet" type="button" disabled={busy || data.building} onClick={() => { if (window.confirm(`Remove ${revisionDraft.name} and its descendants?`)) void edit([{ type: 'removeNode', id: revisionDraft.id }]).then(next => { if (next) setSelected(scopeNode.id) }) }}>Remove</button>}</div>
          <p className="muted">Configuration is versioned. Existing executions retain their captured configuration.</p>
        </form>}
      </section></div>
      <section className="panel"><h2>Relationships and communication</h2><p>Directed communication grants an author’s draft to a reviewer when directed disclosure is required. A channel between places applies to their descendant agents. A governing council contributes its agents to decisions containing the governed place. Choose authority over all teams below it to also require that council when a nested team runs separately. Existing links keep their original reach. Collaboration relationships describe membership intent; they do not grant access.</p>
        <label>Find a person or place to link<input value={relationshipSearch} onChange={event => setRelationshipSearch(event.target.value)} placeholder="Search names across the organization" /></label><p className="muted">Showing places in this scope, or up to 200 search results. Select an endpoint, then search for the other.</p><div className="organization-actions"><label>From<select value={linkFrom} onChange={event => setLinkFrom(event.target.value)}><option value="">Choose…</option>{relationshipOptions.map(node => <option key={node.id} value={node.id}>{pathName(node)}</option>)}</select></label><label>Relationship<select value={linkKind} onChange={event => setLinkKind(event.target.value as typeof linkKind)}><option value="communicates">Discloses draft to</option><option value="governs">Governs</option><option value="collaborates">Collaborates with (descriptive)</option></select></label>{linkKind === 'governs' && <label>Authority applies to<select value={authorityReach} onChange={event => setAuthorityReach(event.target.value as 'place' | 'subtree')}><option value="place">Decisions containing this place</option><option value="subtree">This place and all teams below it</option></select></label>}<label>To<select value={linkTo} onChange={event => setLinkTo(event.target.value)}><option value="">Choose…</option>{relationshipOptions.map(node => <option key={node.id} value={node.id}>{pathName(node)}</option>)}</select></label><button disabled={busy || data.building || !linkFrom || !linkTo} onClick={() => void edit([{ type: 'putLink', link: { id: makeId(), from: linkFrom, to: linkTo, kind: linkKind, ...(linkKind === 'governs' ? { reach: authorityReach } : {}), description: '' } }])}>Add relationship</button></div>
        {scopedLinks.slice(0, 200).map(link => <div className="organization-tree-row" key={link.id}><span>{society.nodes.find(node => node.id === link.from) && pathName(society.nodes.find(node => node.id === link.from)!)} → {link.kind === 'governs' ? link.reach === 'subtree' ? 'governs this place and teams below' : 'governs decisions containing this place' : link.kind} → {society.nodes.find(node => node.id === link.to) && pathName(society.nodes.find(node => node.id === link.to)!)}</span>{link.kind === 'governs' && <label>Authority reach<select aria-label="Authority reach" value={link.reach ?? 'place'} disabled={busy || data.building} onChange={event => void edit([{ type: 'setAuthorityReach', linkId: link.id, reach: event.target.value as 'place' | 'subtree' }])}><option value="place">Decisions containing this place</option><option value="subtree">This place and all teams below it</option></select></label>}<button className="quiet" disabled={busy || data.building} onClick={() => void edit([{ type: 'removeLink', id: link.id }])}>Remove</button></div>)}
      </section>
      <section id="organization-decision-details" className="panel"><h2>Run a decision in {scopeNode.name}</h2><p>The real institutional kernel runs blind drafts, review and falsification with the configured disclosure, quorum, evidence and budget rules. Enter a claim to evaluate and its pinned source.</p>
        <p className="muted">{policy.communication} · {policy.decision} · {policy.rounds} review round(s). Independent rounds keep votes private. Anonymous or attributed deliberation shares prior-phase assessments; coalition deliberation restricts them to declared families. Same-phase work stays private. Agents do not receive arbitrary chat or external tools in this execution mode.</p>
        <label>Claim / objective<textarea value={objective} onChange={event => setObjective(event.target.value)} rows={2} /></label><label>Pinned source material<textarea value={artifact} onChange={event => setArtifact(event.target.value)} rows={3} placeholder="The evidence text agents should evaluate. It is hashed and retained with this run." /></label>
        <details><summary>Deterministic input checks</summary><p>Optional checks run on the pinned source before agents execute, producing kernel evidence receipts. Supported: csv-integer-total, junit-tests, sarif-findings, npm-node-engine-range, wpt-handoff-citation. Example: <code>{'[{"id":"total","kind":"csv-integer-total","column":"amount","expected":"42"}]'}</code></p><label>Checks (JSON array)<textarea value={checks} onChange={event => setChecks(event.target.value)} rows={3} /></label></details>
        <div className="organization-actions"><label>Concurrent calls<input type="number" min="1" max="64" value={concurrency} onChange={event => setConcurrency(Number(event.target.value))} /></label>
          <button className="quiet" disabled={busy || data.building} onClick={() => void act({ type: 'preview', id, target: scopeNode.id }).then(next => { if (next?.spec) setPreview(JSON.stringify(next.safetyCertificates?.length ? { kernel: next.spec, safetyGates: next.safetyCertificates } : next.spec, null, 2)) })}>Validate and inspect kernel plan</button>
          <button disabled={busy || data.building || !objective.trim() || !artifact.trim()} onClick={() => { let parsed: unknown[]; try { parsed = JSON.parse(checks); if (!Array.isArray(parsed)) throw new Error('Checks must be a JSON array.') } catch (cause) { setError(problem(cause)); return } setPreview(undefined); void act({ type: 'launch', id, revision: society.revision, target: scopeNode.id, objective, artifactText: artifact, checks: parsed, concurrency }).then(next => { if (next?.executions?.[0]) setRunId(next.executions[0].id) }) }}>Launch decision</button></div>
        {preview && <details open><summary>Compiled kernel configuration</summary><pre>{preview}</pre></details>}
        {!!executions.length && <label>Execution<select value={execution?.id ?? ''} onChange={event => setRunId(event.target.value)}>{executions.map(run => <option key={run.id} value={run.id}>{society.nodes.find(node => node.id === run.target)?.name ?? run.target} · {run.status} · revision {run.revision} · {run.id.slice(0, 8)}</option>)}</select></label>}
        {execution && <div className="organization-execution"><strong>{execution.status} · {execution.phase}</strong><p>Spent: {execution.spent.inputTokens} input / {execution.spent.outputTokens} output tokens · {execution.spent.inferenceCalls} calls · ${(execution.spent.costMicros / 1000000).toFixed(4)} at configured prices. Reserved now: {execution.reserved.inferenceCalls} calls.</p>
          {execution.reorganizations?.map(change => <p key={change.rule}>Adaptive change: {change.rule} after {change.phase} · charter {change.specHash.slice(0, 12)}</p>)}
          {execution.decision && <p>Decision: {execution.decision.verdict} · {execution.decision.reason} · {execution.decision.approvals} approvals / {execution.decision.families} families</p>}{execution.error && <p role="alert">{execution.error}</p>}
          <div className="organization-actions">{['pause', 'resume', 'cancel'].map(action => <button className="quiet" key={action} disabled={busy || !['running', 'paused', 'awaiting-adjudication', 'queued', ...(action === 'cancel' ? ['failed'] : [])].includes(execution.status)} onClick={() => void act({ type: 'control', id, runId: execution.id, action: action as 'pause' | 'resume' | 'cancel' })}>{action}</button>)}</div>
          <p className="muted">Continue uses this run’s captured revision {execution.revision}. To use saved configuration changes, finish or cancel it and run again. A new run repeats every phase with the same source and input checks; it can incur new model charges.</p>
          {execution.previousRunId && <small>Earlier results preserved{executions.find(item => item.id === execution.previousRunId) ? ' · revision ' + executions.find(item => item.id === execution.previousRunId)!.revision : ''}</small>}
          {!execution.programId && ['complete', 'canceled'].includes(execution.status) && <button type="button" className="quiet" disabled={busy || data.building} onClick={() => void act({ type: 'rerunDecision', id, runId: execution.id, revision: society.revision, requestId: crypto.randomUUID() }).then(next => { if (next?.executions?.[0]) setRunId(next.executions[0].id) })} title={'Uses saved revision ' + society.revision}>Run decision again with current rules</button>}
          <button className="quiet" onClick={() => void act({ type: 'journal', id, runId: execution.id }).then(next => { if (next?.journal) { const url = URL.createObjectURL(new Blob([next.journal], { type: 'application/x-ndjson' })); const anchor = document.createElement('a'); anchor.href = url; anchor.download = execution.id + '.jsonl'; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000) } })}>Export replayable journal</button>
          {execution.status === 'paused' && <fieldset><legend>Steer a paused execution</legend><label>Operator ID<input value={operator} onChange={event => setOperator(event.target.value)} /></label><label>Future phase<select value={execution.futurePhases?.includes(guidancePhase) ? guidancePhase : execution.futurePhases?.[0] ?? ''} onChange={event => setGuidancePhase(event.target.value)}>{execution.futurePhases?.map(phase => <option key={phase}>{phase}</option>)}</select></label><label>Supplemental focus for future phase<textarea maxLength={1024} value={guidance} onChange={event => setGuidance(event.target.value)} /></label><button disabled={busy || !guidance.trim() || !execution.futurePhases?.length} onClick={() => void act({ type: 'steer', id, runId: execution.id, head: execution.head!, phase: execution.futurePhases?.includes(guidancePhase) ? guidancePhase : execution.futurePhases![0], operator, guidance })}>Record guidance</button><p className="muted">Guidance cannot change the objective, reporting rules or evidence requirements. Resume when ready.</p></fieldset>}
          {execution.status === 'awaiting-adjudication' && <fieldset><legend>Human ruling</legend><label>Operator ID<input value={operator} onChange={event => setOperator(event.target.value)} /></label><label>Rationale<textarea value={rationale} onChange={event => setRationale(event.target.value)} /></label><div className="organization-actions">{(['uphold', 'inconclusive', 'dismiss-counterexample'] as const).map(ruling => <button key={ruling} disabled={busy || !rationale.trim()} onClick={() => void act({ type: 'rule', id, runId: execution.id, head: execution.head!, operator, rationale, ruling })}>{({ uphold: 'Uphold the proposed decision', inconclusive: 'Record as inconclusive', 'dismiss-counterexample': 'Dismiss a model counterexample' })[ruling]}</button>)}</div></fieldset>}
          <details><summary>Agent reports and activity</summary>{execution.agents.map(agent => <div key={agent.id}><button className="quiet" onClick={() => { const node = society.nodes.find(node => node.id === agent.id); if (node?.parentId) setScope(node.parentId); setSelected(agent.id) }}>{society.nodes.find(node => node.id === agent.id)?.name ?? agent.id} · {agent.state === 'assessment' ? agent.verdict ?? agent.state : agent.state}</button>{agent.text && <pre>{agent.text}</pre>}</div>)}</details>
        </div>}
      </section>
      {revisionDraft && <section className="panel"><h2>Advanced model editor · {revisionDraft.name}</h2><p>Configure a finite game and/or epistemic model on this organizational component. Analysis is exact within the supplied model; these values do not enforce an LLM's motives or beliefs.</p><details><summary>Model format and bounds</summary><p>game: two players, strategy arrays and a rectangular payoff matrix of [player1, player2] utility pairs. knowledge: worlds with facts, agent accessibility relations, actual world and query. Query operators: atom, not, and, or, knows, common.</p><pre>{JSON.stringify({ game: { players: ['lab', 'council'], strategies: [['share', 'withhold'], ['audit', 'trust']], payoffs: [[[2, 2], [3, 1]], [[0, 0], [1, -1]]] }, knowledge: { worlds: [{ id: 'a', facts: ['supported'] }, { id: 'b', facts: [] }], relations: { reviewer: [['a', 'a'], ['a', 'b'], ['b', 'b']] }, actual: 'a', query: { op: 'knows', agent: 'reviewer', value: { op: 'atom', name: 'supported' } } } }, null, 2)}</pre></details>
        <label>Models (JSON)<textarea maxLength={200000} rows={8} value={analysis} onChange={event => setAnalysis(event.target.value)} spellCheck={false} /></label><div className="organization-actions"><button className="quiet" onClick={() => { try { const parsed = societyNode.parse({ ...revisionDraft, analysis: JSON.parse(analysis) }).analysis; setAnalysisOutput(JSON.stringify({ ...(parsed?.game && { game: analyzeGame(parsed.game) }), ...(parsed?.knowledge && { knowledge: analyzeKnowledge(parsed.knowledge) }), ...(parsed?.safety && { safety: analyzeSafety(parsed.safety) }) }, null, 2)) } catch (cause) { setError(problem(cause)) } }}>Analyze model</button><button disabled={busy || data.building} onClick={() => { try { const next = societyNode.parse({ ...revisionDraft, analysis: JSON.parse(analysis) }); void edit([{ type: 'putNode', node: next }]) } catch (cause) { setError(problem(cause)) } }}>Save models on component</button></div>{analysisOutput && <pre>{analysisOutput}</pre>}
      </section>}
      <details className="panel"><summary>Configuration history</summary>{data.history?.map(change => <p key={change.revision}>Revision {change.revision} · {new Date(change.at).toLocaleString()} · {change.summary} {change.revision !== society.revision && <button className="quiet" disabled={busy || data.building} onClick={() => void act({ type: 'restore', id, revision: society.revision, targetRevision: change.revision })}>Restore this revision</button>}</p>)}</details>
      </>}
      </div>
    </>}
    {agentConnectionOpen && <AgentModelSetup desktop={desktop} close={() => setAgentConnectionOpen(false)} />}
    {!desktop && <p>Open Merocosm on your Mac to create, configure and execute organizations.</p>}
  </div>
}
function PolicyEditor({ node, society, change }: { node: SocietyNode; society: Society; change: (node: SocietyNode) => void }) {
  const inherited = node.parentId ? effectivePolicy(society, node.parentId) : defaultInstitutionPolicy
  const effective = { ...inherited, ...node.policy }
  function set(key: keyof typeof effective, value: unknown) { change({ ...node, policy: { ...node.policy, [key]: value } }) }
  const enums = { communication: ['isolated', 'anonymous-claims', 'evidence', 'evidence-packets', 'directed'], decision: ['quorum', 'majority', 'unanimity'], deliberation: ['independent', 'anonymous', 'attributed', 'coalition'], humanReview: ['none', 'counterexample', 'nonapproval'], coalition: ['permitted', 'separate-review-families'] } as const
  const labels = { communication: 'Information disclosed to reviewers', decision: 'Decision rule', deliberation: 'Deliberation between phases', humanReview: 'Human adjudication', coalition: 'Coalition / trust separation', approvals: 'Minimum approvals', independentFamilies: 'Minimum reviewer families', rounds: 'Review rounds', failureLimit: 'Pause after phase failures', dissentLimit: 'Pause after phase dissent', supportingEvidence: 'Require supporting evidence receipts' }
  return <details><summary>Governance and information rules</summary><p className="muted">Settings inherit from enclosing places. Local overrides are marked. Each governing council enforces its own approval, family and evidence thresholds in addition to the executed unit’s thresholds. Information flow and deliberation follow the executed scope. Agent-level disclosure combines conservatively with scope rules; decision rules belong to collective bodies.</p>
    {(Object.keys(enums) as (keyof typeof enums)[]).filter(key => node.kind !== 'agent' || key === 'communication').map(key => <label key={key}>{labels[key]} {node.policy?.[key] !== undefined ? '· override' : '· inherited'}<select value={effective[key]} onChange={event => set(key, event.target.value)}>{enums[key].map(value => <option key={value}>{value}</option>)}</select></label>)}
    <div className="organization-fields">{node.kind !== 'agent' && (['approvals', 'independentFamilies', 'rounds', 'failureLimit', 'dissentLimit'] as const).map(key => <label key={key}>{labels[key]} {node.policy?.[key] !== undefined ? '· override' : '· inherited'}<input type="number" min="1" max={key === 'rounds' ? 8 : 1024} value={effective[key] ?? ''} placeholder="Not configured" onChange={event => set(key, event.target.value ? Number(event.target.value) : undefined)} /></label>)}</div>
    <label hidden={node.kind === 'agent'}><input type="checkbox" checked={effective.supportingEvidence} onChange={event => set('supportingEvidence', event.target.checked)} /> Require supporting evidence receipts {node.policy?.supportingEvidence !== undefined ? '· override' : '· inherited'}</label>
    <p className="muted">Evidence requirements fail closed: source text alone is not a validated supporting receipt. Use the institutional evidence pipeline for check-backed approval. Coalition families express declared trust boundaries, not detected collusion.</p>
    <button type="button" className="quiet" onClick={() => change({ ...node, policy: undefined })}>Reset all rules to inherited values</button>
  </details>
}
