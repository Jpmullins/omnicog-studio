import { useEffect, useRef, useState } from 'react'
import { surveyLiveries } from "@merocosm/worlds/shared/luma-survey-liveries"
import type { FormationPerspective, FormationView } from "@merocosm/worlds/ui/luma-formation-camera"
import type { SurveyFlight } from "@merocosm/worlds/ui/luma-survey-fleet"
import type { SurveyStage, SurveyStatus } from "@merocosm/worlds/ui/luma-campus-survey"

export function useFormationWatch(flight: SurveyFlight | undefined, scope: string, available: boolean) {
  const [session, setSession] = useState<{ scope: string; flight: SurveyFlight; view: FormationView }>()
  const button = useRef<HTMLButtonElement>(null)
  const enabled = available && !!flight?.formations?.length
  const view = enabled && session?.scope === scope && session.flight === flight ? session.view : undefined
  const wasWatching = useRef(false)
  useEffect(() => {
    setSession(previous => available && previous?.scope === scope && previous.flight === flight ? previous : undefined)
  }, [available, scope, flight])
  useEffect(() => {
    if (!view && wasWatching.current) button.current?.focus({ preventScroll: true })
    wasWatching.current = !!view
  }, [view])
  function open() {
    const formation = flight?.formations?.[0]
    if (available && flight && formation) setSession({ scope, flight, view: { formation, perspective: 'formation' } })
  }
  function choose(id: string, perspective: FormationPerspective) {
    const formation = flight?.formations?.find(item => item.id === id)
    if (view && flight && formation) setSession({ scope, flight, view: { formation, perspective } })
  }
  return { enabled, view, button, open, choose, close: () => setSession(undefined) }
}

const flightStage: Record<SurveyStage, string> = {
  ready: 'On the pads', launch: 'Taking off', survey: 'Surveying', return: 'Returning', charge: 'Recharging', complete: 'Ready for another flight',
}

export function LumaFormationWatch({ watch, flight, status, run, canLaunch, canRecall }: {
  watch: ReturnType<typeof useFormationWatch>; flight?: SurveyFlight; status: SurveyStatus;
  run: (recall?: boolean) => void; canLaunch: boolean; canRecall: boolean;
}) {
  const back = useRef<HTMLButtonElement>(null)
  const stop = useRef(watch.close)
  stop.current = watch.close
  const [reduced, setReduced] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  useEffect(() => {
    back.current?.focus({ preventScroll: true })
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); stop.current() }
    }
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const changed = () => setReduced(motion.matches)
    motion.addEventListener('change', changed)
    window.addEventListener('keydown', escape)
    return () => { motion.removeEventListener('change', changed); window.removeEventListener('keydown', escape) }
  }, [])
  const view = watch.view, formations = flight?.formations
  if (!view || !formations) return null
  const group = status.groups?.find(item => (item.yardId ?? item.airframe) === view.formation.id) ?? status
  const livery = view.formation.livery && surveyLiveries[view.formation.livery]
  const running = status.stage !== 'ready' && status.stage !== 'complete'
  return <section className="formation-watch-controls" aria-label="Formation camera">
    <div className="formation-watch-status" aria-live="polite" data-livery={view.formation.livery}>
      <strong className="survey-team-name">{livery && <span className="survey-team-swatch" style={{ background: livery.color }} title={livery.name + ' livery'} aria-hidden="true" />}
        {flightStage[group.stage]} · {group.airborne}/{view.formation.poses.length} airborne</strong>
      {group.target && <span>{group.target}</span>}
      {reduced && <span>Reduce Motion holds the camera still</span>}
    </div>
    {formations.length > 1 && <label>Formation<select value={view.formation.id}
      onChange={event => watch.choose(event.currentTarget.value, view.perspective)}>
      {formations.map(formation => <option key={formation.id} value={formation.id}>{formation.name}</option>)}
    </select></label>}
    <label>Camera view<select value={view.perspective}
      onChange={event => watch.choose(view.formation.id, event.currentTarget.value as FormationPerspective)}>
      <option value="formation">Whole formation</option><option value="lead">Lead aircraft</option>
    </select></label>
    {running
      ? <button type="button" className="quiet" disabled={!canRecall} onClick={() => run(true)}>Recall fleet</button>
      : <button type="button" disabled={!canLaunch} onClick={() => run()}>Run survey</button>}
    <button type="button" className="quiet" ref={back} onClick={watch.close}>Back to map</button>
  </section>
}
