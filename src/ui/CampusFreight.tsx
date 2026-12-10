import { useMemo, useState } from 'react'
import type { SocietyNode } from '../shared/society.js'
import { createCampusFreight } from "@merocosm/worlds/ui/luma-campus-freight"
import type { CampusFreightView, FreightFrame, FreightStage } from "@merocosm/worlds/ui/luma-campus-freight"
import type { RoverCampus } from "@merocosm/worlds/ui/luma-rover-route"

type Selection = { scope: string; from?: string; to?: string }
type Simulation = NonNullable<ReturnType<typeof createCampusFreight>>

export function useCampusFreight(nodes: readonly SocietyNode[], campus: RoverCampus | undefined, scope: string) {
  const [selection, setSelection] = useState<Selection>()
  const [shown, setShown] = useState<{ source: Simulation; stage: FreightStage; reduced: boolean }>()
  const stops = nodes.filter(node => campus?.roverStops.has(node.id))
  const choice = selection?.scope === scope ? selection : undefined
  const from = stops.find(node => node.id === choice?.from) ?? stops[0]
  const sameFloor = stops.filter(node => node.id !== from?.id && campus?.roverStops.get(node.id)?.position.floor === campus?.roverStops.get(from?.id ?? '')?.position.floor)
  const to = sameFloor.find(node => node.id === choice?.to) ?? sameFloor[0]
  const key = campus && stops.length > 1 ? JSON.stringify([...campus.roverStops.values()]) : ''
  const routesKey = key ? JSON.stringify(campus?.routes) : ''
  const simulation = useMemo(() => campus && from && to ? createCampusFreight(campus, from.id, to.id) : undefined,
    [scope, key, routesKey, from?.id, to?.id])

  function report(frame: FreightFrame, reduced: boolean) {
    if (!simulation) return
    setShown(previous => previous?.source === simulation && previous.stage === frame.stage && previous.reduced === reduced
      ? previous : { source: simulation, stage: frame.stage, reduced })
  }
  const view = useMemo<CampusFreightView | undefined>(() => simulation && campus && ({ docks: [...campus.roverStops.values()], key,
    advance: simulation.advance, report }), [simulation, key])
  const status = shown?.source === simulation && shown ? shown.stage : simulation?.frame().stage ?? 'ready'
  const blockedMotion = shown?.source === simulation ? shown?.reduced : undefined
  const running = !['ready', 'complete'].includes(status)
  function choose(next: Partial<Omit<Selection, 'scope'>>) {
    setSelection({ from: from?.id, to: to?.id, ...next, scope })
  }

  return { view, stops, from, to, sameFloor, choose, status, running, blockedMotion,
    canStart: !!simulation && !running,
    start() { if (simulation) { simulation.start(); report(simulation.frame(), !!blockedMotion) } },
    stop() { if (simulation) { simulation.stop(); report(simulation.frame(), !!blockedMotion) } },
  }
}

const activity: Record<FreightStage, string> = {
  ready: 'Field kit ready', loading: 'Loading the field kit', driving: 'Delivering the field kit', yielding: 'Waiting at the crossing',
  unloading: 'Unloading at the receiving dock', returning: 'Returning empty', complete: 'Delivery complete',
}

export function CampusFreight({ freight, disabled, focus }: { freight: ReturnType<typeof useCampusFreight>; disabled: boolean; focus: (id: string) => void }) {
  if (freight.stops.length < 2) return null
  return <section className="campus-tram campus-freight" aria-label="Campus freight">
    <h2>Campus freight</h2>
    <div className="walkway-tour-points">
      <label>From<select disabled={disabled || freight.running} value={freight.from?.id ?? ''} onChange={event => freight.choose({ from: event.currentTarget.value, to: undefined })}>
        {freight.stops.map(node => <option value={node.id} key={node.id}>{node.name}</option>)}
      </select></label>
      <label>To<select disabled={disabled || freight.running || !freight.sameFloor.length} value={freight.to?.id ?? ''} onChange={event => freight.choose({ to: event.currentTarget.value })}>
        {!freight.sameFloor.length && <option value="">No same-floor depot</option>}
        {freight.sameFloor.map(node => <option value={node.id} key={node.id}>{node.name}</option>)}
      </select></label>
    </div>
    <output aria-live="polite" data-stage={freight.status}>{!freight.view ? 'Connect the depots with a clear campus path.'
      : freight.running && freight.blockedMotion ? 'Reduce Motion holds the freight preview' : activity[freight.status]}</output>
    <footer>
      {freight.running ? <button type="button" className="quiet" onClick={freight.stop}>Stop freight preview</button>
        : <button type="button" disabled={disabled || !freight.canStart} onClick={freight.start}>Deliver field kit</button>}
      {freight.from && <button className="quiet" type="button" onClick={() => focus(freight.from!.id)}>Focus loading bay</button>}
      {freight.to && <button className="quiet" type="button" onClick={() => focus(freight.to!.id)}>Focus receiving bay</button>}
    </footer>
  </section>
}
