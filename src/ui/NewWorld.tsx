import { useRef, useState } from 'react'
import type { DesktopBridge, Provider } from '../shared/protocol.js'
import type { WorldStarter } from '../shared/world.js'
import { siteKit } from "@merocosm/worlds/shared/luma-site-kit"
import { readWorldScene,sceneContents,worldSceneFileByteLimit } from '../shared/world-scene-file.js'
import type { WorldSceneBlueprint } from '../shared/world-scene-file.js'
import { Modal } from "@merocosm/worlds/ui/Modal"

const campusStarters = {
  'generated-district': { name: 'Generated district', thumbnail: '', alt: '',
    description: 'Create a 3D courtyard or promenade from a short description, with animated objects and a working field-notes panel.' },
  'survey-campus': { name: 'LUMA Survey Campus', thumbnail: 'field-operations', alt: 'LUMA Field Operations pavilion',
    description: 'Explore furnished buildings and run the campus tram. Choose Two-yard survey to fly 16 drones from the hangar and field outpost.' },
  'living-campus': { name: 'LUMA Living Campus', thumbnail: 'promenade-gate', alt: 'Glazed LUMA promenade gate',
    description: 'Start a campus preview to launch 48 survey drones, run the tram, and walk the promenade through the gardens.' },
  'survey-range': { name: 'LUMA Survey Range', thumbnail: 'layout-range-survey-gallery', alt: 'Ash canopies over a walkway and mechanical flight atlas',
    description: 'Run a four-yard survey with 96 drones. Follow the crews in flight or see their positions on the gallery atlas.' },
  'arcade-district': { name: 'LUMA Arcade District', thumbnail: 'skybridge-studios', alt: 'Two glazed studio towers with a skybridge',
    description: 'Explore a sunroom, workshop, growing terraces, and two studios joined by a skybridge. Garden paths connect the furnished buildings.' },
  'market-quarter': { name: 'LUMA Market Quarter', thumbnail: 'market-hall', alt: 'Porcelain market arcade with glazed stalls and a curved skylight',
    description: 'Walk through the public court, visit the reading gallery, or customize the market facades.' },
  'pebble-court': { name: 'LUMA Pebble Court', thumbnail: 'layout-pebble-service-court', alt: 'Planted stone court with a marked sweeping lane and an induction dock',
    description: 'Follow the courtyard sweeper as it yields at the pedestrian crossing and returns to its charging dock.' },
  'transit-garden': { name: 'LUMA Transit Garden', thumbnail: 'layout-moving-promenade', alt: 'Glass-sided moving walkways with ash landings and a porcelain shelter',
    description: 'Walk through the shaded garden on the moving promenade, or run the tram between its two stops.' },
  'sky-garden': { name: 'LUMA Sky Garden', thumbnail: siteKit['luma/sky-garden-lift'].file.replace(/\.glb$/, ''),
    alt: 'Glazed garden lift with porcelain columns and bronze guide rails',
    description: 'Ride the lift from a garden path to a planted terrace seven metres above the ground.' },
  'tide-ferry': { name: 'LUMA Tide Ferry', thumbnail: siteKit['luma/tide-ferry-crossing'].file.replace(/\.glb$/, ''),
    alt: 'Ivory solar ferry with blue canopy panels and two ash landings',
    description: 'Board the electric catamaran and cross its reed-lined basin between the tide gardens.' },
  'waterfront': { name: 'LUMA Waterfront', thumbnail: 'layout-quay-crossing', alt: 'Limestone canal and glazed arch footbridge',
    description: 'Follow a field technician across the quay, watch the tide samplers drift, and explore the gardens on both banks.' },
  orchard: { name: 'LUMA Orchard', thumbnail: 'layout-orchard-survey-plot', alt: 'Apricot orchard with a celadon irrigation rill and canopy scanner',
    description: 'Send 48 Skylarks over flowering and fruiting apricot rows. The airborne optics sweep both plots before the crews return to recharge.' },
  forum: { name: 'LUMA Forum', thumbnail: 'assembly-hall', alt: 'Porcelain colonnade, terracotta screens and a planted roof',
    description: 'Explore the assembly hall, glass conservatory, observatory and exchange. Walk the shaded promenade or visit a furnished room.' },
  estuary: { name: 'LUMA Estuary', thumbnail: 'layout-estuary-observation-bank', alt: 'Three-lens Waterline profiler between planted reed banks',
    description: 'Fly 24 Kingfishers along the shoreline and 24 survey drones across the dry bank. Walk the quay and watch the tide instruments drift.' },
  trailhead: { name: 'LUMA Trailhead', thumbnail: 'layout-trailhead-walk', alt: 'Enamel ribbon sculpture and timber shelter beside a woodland path',
    description: 'Walk at eye level through a planted woodland, past a turning solar sculpture and a sheltered trail field desk.' },
  'rain-garden': { name: 'LUMA Rain Garden', thumbnail: 'layout-rainharp-courtyard', alt: 'Glazed Rainharp collector and cascade basin beside a covered path',
    description: 'Walk past a sculpted rain collector and rippling basin. Change the weather to see the courtyard in clear skies.' },
  'lantern-court': { name: 'LUMA Lantern Court', thumbnail: 'layout-lantern-promenade', alt: 'Lantern tea kiosks and opal street lamps along a promenade',
    description: 'Walk through a blue-hour tea court with adjustable awnings and a coordinated palette of kiosks, seats, and lamps.' },
  'alder-run': { name: 'LUMA Alder Run', thumbnail: 'layout-alder-stream-crossing', alt: 'Arched ash bridge over a rocky woodland stream',
    description: 'Cross a spring-fed creek at eye level and watch the cascade drift through mossy banks and reeds.' },
  'alder-canopy': { name: 'LUMA Alder Canopy', thumbnail: 'layout-alder-canopy-ascent', alt: 'Curving ash ascent and louvered woodland lookout',
    description: 'Cross the creek, climb to the canopy lookout, or fly a four-drone survey over the alders.' },
  'meridian-deck': { name: 'LUMA Meridian Night Deck', thumbnail: 'layout-meridian-night-terrace', alt: 'Porcelain telescope and illuminated chart console on an open deck',
    description: 'Walk onto a starlit observation terrace and watch the Moonwatch refractor open and turn at dusk.' },
  'saltglass-reach': { name: 'LUMA Saltglass Reach', thumbnail: 'layout-saltglass-harbor-walk', alt: 'Porcelain lighthouse overlooking a tidal inlet',
    description: 'Walk the chalk coastline, watch the Tideglass skiff sample the inlet, or visit the working coastal lab.' },
  'windward-station': { name: 'LUMA Windward Station', thumbnail: 'layout-windward-weather-walk', alt: 'A tethered blue-and-ivory weather aerostat over a meadow walk',
    description: 'Walk past a tethered weather sampler, visit the atmospheric lab, or send twelve drones to the meadow calibration plot.' },
} satisfies Record<WorldStarter, { name: string; thumbnail: string; alt: string; description: string }>

const sceneCopyName = (title:string)=>title.slice(0,155)+' copy'

export function NewWorld({ desktop, providers, onCancel, onCreated, modal = false }: { desktop: DesktopBridge; modal?: boolean; providers: Provider[]; onCancel: () => void; onCreated: (id: string) => void | Promise<void> }) {
  const [name, setName] = useState('')
  const [kind, setKind] = useState<'empty' | 'live' | 'import' | WorldStarter>('empty')
  const [brief, setBrief] = useState('')
  const [provider, setProvider] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sceneFile,setSceneFile] = useState<{ key:string; filename:string; scene:WorldSceneBlueprint; contents:ReturnType<typeof sceneContents> }>()
  const [reading,setReading] = useState(false)
  const scenePicker = useRef<HTMLInputElement>(null)
  const request = useRef<{ intent: string; id: string }>(undefined)
  const sending = useRef(false)
  const template = kind === 'empty' || kind === 'live' || kind === 'import' ? undefined : kind
  const starter = template && campusStarters[template]
  const importable = kind!=='import' || !!sceneFile
  async function chooseScene(file:File) {
    setReading(true)
    setError('')
    setSceneFile(undefined)
    try {
      if (file.size>worldSceneFileByteLimit) throw new Error('This scene exceeds the 16 MiB scene file limit.')
      const scene = readWorldScene(await file.text())
      setSceneFile({ key:crypto.randomUUID(),filename:file.name,scene,contents:sceneContents(scene) })
      setName(current=>!current.trim() || (sceneFile && current===sceneCopyName(sceneFile.scene.title)) ? sceneCopyName(scene.title) : current)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The scene could not be read.')
    } finally { setReading(false) }
  }
  async function create() {
    if (!name.trim() || sending.current || reading || !importable) return
    sending.current = true
    setBusy(true); setError('')
    const designBrief = kind === 'generated-district' ? brief.trim() || undefined : undefined
    const intent = JSON.stringify([name.trim(),kind,provider,designBrief,kind==='import' ? sceneFile?.key : undefined])
    if (request.current?.intent !== intent) request.current = { intent, id: crypto.randomUUID() }
    const requestId = request.current.id
    try {
      const worldId = kind === 'live' ? (await desktop.worldEvolution!({ type: 'create', requestId, name, providerId: provider || undefined })).state?.worldId
        : (await desktop.world!({ type:'createWorld',requestId,name,template,designBrief,
          blueprint:kind==='import' ? sceneFile?.scene : undefined,
        })).snapshot?.worldId
      if (!worldId) throw new Error('The world could not be opened.')
      await onCreated(worldId)
    } catch (cause) { setError((cause instanceof Error ? cause.message : String(cause)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')) }
    finally { sending.current = false; setBusy(false) }
  }
  const form = <form className="evolution-new-world" aria-label="Create a world" onSubmit={event => { event.preventDefault(); void create() }} onKeyDown={event => {
    if (event.key === 'Escape' && !busy) { event.preventDefault(); onCancel() }
  }}>
    <label>World name<input autoFocus required maxLength={160} value={name} onChange={event => setName(event.target.value)} placeholder="Name your world" /></label>
    <label>Start with<select value={kind} disabled={busy||reading} onChange={event => {
      const next = event.target.value as typeof kind
      setKind(next)
      setError('')
      if (next==='import' && (!name.trim() || name===starter?.name)) setName(sceneFile ? sceneCopyName(sceneFile.scene.title) : '')
      if (next !== 'empty' && next !== 'live' && next!=='import' && (!name.trim() || name === starter?.name)) setName(campusStarters[next].name)
    }}>
      <option value="empty">Empty world</option>
      <option value="import">Import scene</option>
      {Object.entries(campusStarters).map(([value, entry]) => <option key={value} value={value}>{entry.name}</option>)}
      {desktop.worldEvolution && <option value="live">Live resource world</option>}
    </select></label>
    {kind==='import' && <div className="world-scene-import">
      <div className="world-scene-file-choice">
        <button type="button" className="quiet" disabled={busy||reading} onClick={()=>scenePicker.current?.click()}>
          {sceneFile ? 'Choose another file' : 'Choose scene file'}
        </button>
        {sceneFile && <small title={sceneFile.filename}>{sceneFile.filename}</small>}
      </div>
      <input type="file" hidden ref={scenePicker} aria-label="Scene file" accept=".json,application/json" disabled={busy||reading} onChange={event=>{
        const file = event.currentTarget.files?.[0]
        event.currentTarget.value = ''
        if (file) void chooseScene(file)
      }}/>
      {reading ? <p role="status">Reading scene…</p> : sceneFile && <p role="status">
        <strong>{sceneFile.scene.title}</strong>
        <span>{sceneFile.contents.places} {sceneFile.contents.places===1?'place':'places'} · {sceneFile.contents.objects} generated objects · {sceneFile.contents.artifacts} artifacts</span>
      </p>}
    </div>}
    {starter && <div className="survey-campus-template">
      {starter.thumbnail && <img src={new URL((import.meta.env.DEV ? '/' : './') + 'luma-thumbnails/' + starter.thumbnail + '.webp', document.baseURI).href}
        width={360} height={248} alt={starter.alt} />}
      <p>{starter.description}</p>
    </div>}
    {kind === 'generated-district' && <label className="world-design-brief">World brief<textarea rows={3} value={brief} maxLength={360}
      placeholder="A coral seed market on a promenade" onChange={event => setBrief(event.target.value)} /></label>}
    {kind === 'live' && <><label>Decision engine<select value={provider} onChange={event => setProvider(event.target.value)}>
      <option value="">Rule-based agents · no model needed</option>{providers.filter(item => item.kind === 'compatible' && item.available !== false)
        .map(item => <option value={item.id} key={item.id}>{item.name} · {item.model}</option>)}
    </select></label><p className="muted">Two teams and an independent specialist respond to an outage. A connected model can make up to eight decisions under each saved set of ground rules.</p></>}
    <div className="evolution-buttons"><button className="primary" type="submit" disabled={busy||reading||!importable||!name.trim()}>
      {busy ? 'Creating…' : kind==='import' ? 'Import scene' : 'Create world'}
    </button><button type="button" className="quiet" disabled={busy} onClick={onCancel}>Cancel</button></div>
    {error && <p className="error" role="alert">{error}</p>}
  </form>
  return modal ? <Modal title="New world" close={() => { if (!busy) onCancel() }}>
    <div className="world-create-modal">{form}</div>
  </Modal> : form
}
