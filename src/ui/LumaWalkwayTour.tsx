import { useEffect, useMemo, useRef, useState } from 'react'
import { characterAssetIds, characterLabels } from "@merocosm/worlds/shared/character-assets"
import type { CharacterAssetId } from "@merocosm/worlds/shared/character-assets"
import { planWalkwayRoutes } from "@merocosm/worlds/shared/luma-pedestrian-route"
import type { SiteLayout } from '../shared/society.js'
import type { WalkReport, WalkwayPreview } from "@merocosm/worlds/ui/luma-walkway-preview"

export function useWalkwayTour(layouts: readonly SiteLayout[], scope: string, available: boolean) {
  const graph = useMemo(() => planWalkwayRoutes(available ? layouts : []),[layouts,available])
  const [choice,setChoice] = useState<{ scope: string; from?: number; to?: number; character?: CharacterAssetId }>()
  const [session,setSession] = useState<{ scope: string; graph: typeof graph; view: WalkwayPreview }>()
  const [report,setReport] = useState<{ view: WalkwayPreview; status: WalkReport }>()
  const [follow,setFollow] = useState(false)
  const selected = choice?.scope === scope ? choice : undefined
  const from = graph.endpoints.find(end => end.index === selected?.from) ?? graph.endpoints[0]
  const ends = useMemo(() => from ? graph.destinations(from) : [],[graph,from])
  const to = ends.find(end => end.index === selected?.to) ?? ends[0]
  const route = useMemo(() => from && to ? graph.route(from,to) : undefined,[graph,from,to])
  const character = selected?.character ?? 'luma-field'
  const preview = session?.scope === scope && session.graph === graph ? session.view : undefined
  const state = preview && report?.view === preview ? report.status : undefined
  function choose(update: Partial<Omit<NonNullable<typeof choice>,'scope'>>) {
    setChoice({ ...selected,scope,...update })
    setSession(undefined)
  }
  function play(frameOnStart = true, eyeLevel = false) {
    if (!route) return
    const view: WalkwayPreview = { route, character, metres: 0, paused: false, follow, frameOnStart, eyeLevel, report: status => setReport({ view,status }) }
    setSession({ scope,graph,view })
  }
  function walkAtEyeLevel() { play(false, true) }
  function pause() {
    if (!preview) return
    preview.paused = !preview.paused
    setReport({ view: preview, status: { phase: preview.paused ? 'paused' : 'walking', metres: preview.metres } })
  }
  function followCharacter(enabled: boolean) {
    setFollow(enabled)
    if (preview) preview.follow = enabled
  }
  return { graph, from, to, ends, route, character, preview, state, choose, play, walkAtEyeLevel, pause, follow, followCharacter, stop: () => setSession(undefined) }
}

const statusText = { loading: 'Loading the character…', walking: 'Walking', riding: 'Riding lift', ferry: 'Crossing by ferry',
  waiting: 'Waiting for the ferry', paused: 'Walk paused', still: 'Reduce Motion holds the character still',
  arrived: 'Walk complete', unavailable: 'The character could not load' }

export function LumaWalkwayTour({ tour, disabled }: { tour: ReturnType<typeof useWalkwayTour>; disabled: boolean }) {
  const startWalk = useRef<HTMLButtonElement>(null)
  const wasEyeLevel = useRef(false)
  const eyeLevel = !!tour.preview?.eyeLevel
  useEffect(() => {
    if (!eyeLevel && wasEyeLevel.current) startWalk.current?.focus({ preventScroll: true })
    wasEyeLevel.current = eyeLevel
  }, [eyeLevel])
  if (!tour.route || !tour.from || !tour.to) return null
  const phase = tour.state?.phase ?? 'loading'
  const running = !!tour.preview && !['arrived','unavailable'].includes(phase)
  return <section className="campus-tram walkway-tour" aria-label="Guided walk">
    <h2>Guided walk</h2>
    <div className="walkway-tour-points">
      <label>Start<select value={tour.from.index} disabled={disabled} onChange={event => tour.choose({ from: Number(event.currentTarget.value), to: undefined })}>
        {tour.graph.endpoints.map(end => <option key={end.index} value={end.index}>{end.label}</option>)}
      </select></label>
      <label>Destination<select value={tour.to.index} disabled={disabled} onChange={event => tour.choose({ to: Number(event.currentTarget.value) })}>
        {tour.ends.map(end => <option key={end.index} value={end.index}>{end.label}</option>)}
      </select></label>
    </div>
    <label>Character<select value={tour.character} disabled={disabled} onChange={event => tour.choose({ character: event.currentTarget.value as CharacterAssetId })}>
      {characterAssetIds.map(id => <option key={id} value={id}>{characterLabels[id].replace('LUMA · ','')}</option>)}
    </select></label>
    <label className="walkway-follow"><input type="checkbox" checked={tour.follow} onChange={event => tour.followCharacter(event.currentTarget.checked)} /> Follow character</label>
    {tour.preview ? <>
      <output aria-live="polite">{statusText[phase]}</output>
      <progress aria-label="Walkway distance covered" value={tour.state?.metres ?? 0} max={tour.preview.route.length} />
    </> : <p>{tour.route.length.toFixed(1)} m along the walkway</p>}
    <footer>
      <button type="button" className="quiet" ref={startWalk} disabled={disabled} onClick={tour.walkAtEyeLevel}>Walk at eye level</button>
      {running ? <button type="button" disabled={disabled || phase === 'loading' || phase === 'still'} onClick={tour.pause}>{phase === 'paused' ? 'Resume walk' : 'Pause walk'}</button>
        : <button type="button" disabled={disabled} onClick={() => tour.play()}>{phase === 'arrived' ? 'Walk again' : 'Preview walk'}</button>}
      {tour.preview && <button className="quiet" type="button" onClick={tour.stop}>Close preview</button>}
    </footer>
  </section>
}

export function LumaEyeWalk({ tour }: { tour: ReturnType<typeof useWalkwayTour> }) {
  const back = useRef<HTMLButtonElement>(null)
  const { preview, state, stop, pause, walkAtEyeLevel } = tour
  const stopWalk = useRef(stop)
  stopWalk.current = stop
  useEffect(() => {
    back.current?.focus({ preventScroll: true })
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); stopWalk.current() }
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [])
  if (!preview) return null
  const phase = state?.phase ?? 'walking'
  return <section className="walkway-eye-controls" aria-label="Eye-level walk">
    <div>
      <output aria-live="polite">{phase === 'still' ? 'Reduce Motion holds the view still' : statusText[phase]}</output>
      <progress aria-label="Walkway distance covered" value={state?.metres ?? 0} max={preview.route.length} />
    </div>
    {phase === 'arrived'
      ? <button type="button" className="quiet" onClick={walkAtEyeLevel}>Walk again</button>
      : <button type="button" className="quiet" onClick={pause} disabled={phase === 'still'}>{phase === 'paused' ? 'Resume walk' : 'Pause walk'}</button>}
    <button className="quiet" ref={back} type="button" onClick={stop}>Back to map</button>
  </section>
}
