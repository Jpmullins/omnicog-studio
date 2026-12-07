import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, Crosshair, Focus, Play } from 'lucide-react'
import {
  AmbientLight, BoxGeometry, BufferGeometry, Color, DirectionalLight, Group,
  LineBasicMaterial, LineSegments, MathUtils, Mesh, MeshBasicMaterial, MeshStandardMaterial, OctahedronGeometry,
  PerspectiveCamera, QuadraticBezierCurve3, Raycaster, RingGeometry, Scene, Vector2, Vector3, WebGLRenderer,
} from 'three'
import type { Object3D } from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import type { ObservedAgent, ObservedMessage } from "@omnicog/core/shared/observation"
import { AgentIcon, agentStateLabel, agentStateTone } from './AgentIdentity.js'
import { makeStationModels } from "@omnicog/worlds/ui/agent-station-models"

type Input = {
  agents: readonly ObservedAgent[]
  messages: readonly ObservedMessage[]
  selected?: string
  onSelect: (id: string) => void
}
type Station = {
  agent: ObservedAgent
  point: Vector3
  model: ReturnType<ReturnType<typeof makeStationModels>['create']>
}
type Flight = {
  path: QuadraticBezierCurve3
  started: number
  from: Station
  to: Station
  outgoing: number
  incoming: number
}
type SceneHandle = { update: (input: Input) => void; fit: () => void; focus: () => void; replay: () => void; close: () => void }

const statusLight = { working: '#62f4c3', attention: '#ffc175', waiting: '#94c3ff', done: '#b1e6cb' }
const groupOrder = ['Operators', 'Coordination', 'Workers', 'Verification']
const release = .19
const arrival = .83
function groupAgents(agents: readonly ObservedAgent[]) {
  const groups = new Map<string, ObservedAgent[]>()
  for (const agent of agents) {
    const row = groups.get(agent.group) ?? []
    row.push(agent)
    groups.set(agent.group, row)
  }
  const priority = (name: string) => groupOrder.indexOf(name) < 0 ? groupOrder.length : groupOrder.indexOf(name)
  return [...groups].sort(([a], [b]) => priority(a) - priority(b) || a.localeCompare(b))
}

function openStage(surface: HTMLDivElement, labels: Map<string, HTMLButtonElement>, start: Input, onLost: () => void,
  onMessage: (message?: ObservedMessage) => void): SceneHandle {
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('webgl2', { antialias: true, alpha: true })
  if (!context) throw new Error('WebGL unavailable')
  const renderer = new WebGLRenderer({ canvas, context, alpha: true, antialias: true, powerPreference: 'low-power' })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 3))
  canvas.setAttribute('aria-hidden', 'true')
  surface.appendChild(canvas)

  const scene = new Scene()
  const camera = new PerspectiveCamera(42, 1, .1, 300)
  const controls = new OrbitControls(camera, canvas)
  controls.enableDamping = true
  controls.enablePan = false
  controls.minDistance = 7
  controls.maxDistance = 112
  controls.maxPolarAngle = Math.PI / 2 - .2
  scene.add(new AmbientLight('#acc3f0', 1.6))
  const key = new DirectionalLight('#e7eaff', 3.5)
  key.position.set(-10, 16, 10)
  const rim = new DirectionalLight('#51bbff', 3)
  rim.position.set(9, 7, -13)
  scene.add(key, rim)

  const landscape = new Group()
  scene.add(landscape)
  const models = makeStationModels()
  const plinth = new MeshStandardMaterial({ color: '#121d2b', metalness: .46, roughness: .58 })
  const floor = new MeshStandardMaterial({ color: '#26364e', metalness: .22, roughness: .82 })
  const deckMaterial = new MeshStandardMaterial({ color: '#31485d', metalness: .42, roughness: .58 })
  const border = new LineBasicMaterial({ color: '#81abc9', transparent: true, opacity: .29 })
  const gridMaterial = new LineBasicMaterial({ color: '#91bee2', transparent: true, opacity: .11 })
  const edge = new MeshBasicMaterial({ color: '#bddeff', transparent: true, opacity: .58 })
  const packet = new Mesh(new OctahedronGeometry(.27, 0), new MeshBasicMaterial({ color: '#efffff' }))
  packet.visible = false
  scene.add(packet)
  const trail = Array.from({ length: 11 }, (_, i) => {
    const segment = new Mesh(new BoxGeometry(.15 - i * .009, .15 - i * .009, 1),
      new MeshBasicMaterial({ transparent: true, opacity: .93 - i * .071, depthWrite: false }))
    segment.visible = false
    scene.add(segment)
    return segment
  })
  const pulses = Array.from({ length: 2 }, () => {
    const pulse = new Mesh(new RingGeometry(.87, .95, 48), new MeshBasicMaterial({ transparent: true, depthWrite: false }))
    pulse.rotation.x = -Math.PI / 2
    pulse.visible = false
    scene.add(pulse)
    return pulse
  })

  let input = start
  let stations = new Map<string, Station>()
  let footprint = new Vector3(12, 0, 8)
  let flight: Flight | undefined
  let frame = 0
  let attached = false
  let disposed = false
  let manuallyFramed = false
  let lastMessage: ObservedMessage | undefined
  let compact = false
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
  const position = new Vector3()
  const behind = new Vector3()
  const projected = new Vector3()
  const labelOffset = new Vector3(0, 3.59, .3)
  const ray = new Raycaster()
  const pointer = new Vector2()

  function clearLayout() {
    for (const station of stations.values()) station.model.character.dispose()
    for (const child of landscape.children) {
      child.traverse(object => {
        if (object instanceof Mesh || object instanceof LineSegments) {
          if (!object.geometry.userData.sharedCharacterAsset && !object.geometry.userData.sharedPlaceAsset) object.geometry.dispose()
          if (object instanceof Mesh && object.userData.ownedMaterial) object.material.dispose()
        }
      })
    }
    landscape.clear()
    stations = new Map()
  }

  function setup(agents: readonly ObservedAgent[]) {
    clearLayout()
    const groups = groupAgents(agents).flatMap(([, members]) => {
      const span = compact ? 4 : 5
      return Array.from({ length: Math.ceil(members.length / span) }, (_, index) => members.slice(index * span, (index + 1) * span))
    })
    const columns = Math.min(compact ? 2 : 6, groups.length)
    const pitch = 6.4
    const spacing = 4.5
    let depth = 0
    for (let first = 0; first < groups.length; first += columns) {
      const strips = groups.slice(first, first + columns)
      const rowSize = Math.max(...strips.map(members => members.length))
      for (const [column, members] of strips.entries()) {
        const x = (column - (columns - 1) / 2) * pitch
        const startZ = depth + (rowSize - members.length) * spacing / 2
        const deck = new Mesh(new RoundedBoxGeometry(5.32, .2, members.length * spacing - .32, 2, .09), deckMaterial)
        deck.position.set(x, .06, startZ + (members.length - 1) * spacing / 2)
        landscape.add(deck)
        for (const [row, agent] of members.entries()) {
          const point = new Vector3(x, .16, startZ + row * spacing)
          const model = models.create(agent)
          model.station.position.copy(point)
          model.lamp.userData.ownedMaterial = true
          landscape.add(model.station)
          stations.set(agent.id, { agent, point, model })
        }
      }
      depth += rowSize * spacing + .44
    }
    const width = columns * pitch + 1.05
    const length = depth + .35
    const center = depth / 2 - spacing / 2
    for (const station of stations.values()) station.model.character.dispose()
    for (const child of landscape.children) child.position.z -= center
    for (const station of stations.values()) station.point.z -= center
    footprint.set(width, 0, Math.max(6, length))
    const foundation = new Mesh(new RoundedBoxGeometry(width, .66, length, 3, .22), plinth)
    foundation.position.y = -.53
    const top = new Mesh(new RoundedBoxGeometry(width - .48, .28, length - .48, 3, .12), floor)
    top.position.y = -.18
    const segments: Vector3[] = []
    for (let x = -width / 2 + .5; x < width / 2 - .44; x += .75) {
      segments.push(new Vector3(x, -.035, -length / 2 + .45), new Vector3(x, -.035, length / 2 - .45))
    }
    for (let z = -length / 2 + .5; z < length / 2 - .44; z += .75) {
      segments.push(new Vector3(-width / 2 + .45, -.035, z), new Vector3(width / 2 - .45, -.035, z))
    }
    const grid = new LineSegments(new BufferGeometry().setFromPoints(segments), gridMaterial)
    const corners = [
      new Vector3(-width / 2 + .39, -.027, -length / 2 + .39), new Vector3(width / 2 - .39, -.027, -length / 2 + .39),
      new Vector3(width / 2 - .39, -.027, length / 2 - .39), new Vector3(-width / 2 + .39, -.027, length / 2 - .39),
    ]
    const trim = new LineSegments(new BufferGeometry().setFromPoints(corners.flatMap((a, i) => [a, corners[(i + 1) % 4]!])), border)
    landscape.add(foundation, top, grid, trim)
    for (const x of [-width / 2 + 1.04, 0, width / 2 - 1.04]) {
      const light = new Mesh(new BoxGeometry(1.17, .045, .045), edge)
      light.position.set(x, -.53, length / 2 + .007)
      landscape.add(light)
    }
  }

  function refreshLamps() {
    for (const [id, station] of stations) {
      const tone = agentStateTone(station.agent.state)
      const color = new Color(statusLight[tone])
      const selected = id === input.selected
      station.model.lamp.material.color.copy(color)
      station.model.lamp.material.emissive.copy(color)
      station.model.lamp.material.emissiveIntensity = selected ? 1.25 : tone === 'working' ? .63 : .27
      station.model.base.scale.set(selected ? 1.08 : 1, 1, selected ? 1.07 : 1)
    }
  }

  function schedule() {
    if (attached && !disposed && !frame) frame = requestAnimationFrame(draw)
  }

  function fit() {
    manuallyFramed = false
    const direction = new Vector3(compact ? .07 : .3, 1.18, 1).normalize()
    const span = Math.max((footprint.x + footprint.z * direction.x * .6) / camera.aspect,
      footprint.z * .78 + footprint.x * direction.x * .6 + 3)
    const range = Math.max(12, span * .69 / Math.tan(camera.fov * Math.PI / 360))
    controls.maxDistance = Math.max(112, range * 2)
    controls.target.set(0, .14, 0)
    camera.position.copy(direction.multiplyScalar(range))
    controls.update()
    schedule()
  }

  function startFlight(message: ObservedMessage) {
    const from = stations.get(message.from)
    const to = message.to && stations.get(message.to)
    if (!from || !to || from === to) return
    onMessage(message)
    if (motion.matches) return
    stopFlight()
    const dx = to.point.x - from.point.x
    const dz = to.point.z - from.point.z
    const outgoing = Math.atan2(dx, dz)
    const incoming = Math.atan2(-dx, -dz)
    const a = from.model.character.handAt(outgoing, false)
    const b = to.model.character.handAt(incoming, true)
    const middle = a.clone().lerp(b, .5)
    middle.y += Math.min(4.4, .7 + a.distanceTo(b) * .17)
    flight = { from, to, outgoing, incoming, path: new QuadraticBezierCurve3(a, middle, b), started: performance.now() }
    for (const [i, segment] of trail.entries()) segment.material.color.copy(from.model.color).lerp(to.model.color, i / (trail.length - 1))
    for (const [i, station] of [from, to].entries()) {
      const pulse = pulses[i]!
      pulse.position.copy(station.point)
      pulse.position.y += .57
      pulse.material.color.copy(station.model.color)
    }
    surface.dataset.handoff = message.id
    schedule()
  }

  function stopFlight() {
    if (flight) {
      flight.from.model.character.reach(0, 0, false)
      flight.to.model.character.reach(0, 0, true)
      flight = undefined
    }
    packet.visible = false
    for (const marker of [...trail, ...pulses]) marker.visible = false
    delete surface.dataset.handoff
  }

  function update(next: Input) {
    const before = input.agents
    input = next
    if (!attached) return
    if (!stations.size || before.length !== next.agents.length || next.agents.some((agent, index) =>
      agent.id !== before[index]?.id || agent.group !== before[index]?.group)) {
      if (flight) stopFlight()
      setup(next.agents)
      if (!manuallyFramed) fit()
    }
    for (const agent of next.agents) {
      const station = stations.get(agent.id)
      if (station) station.agent = agent
    }
    refreshLamps()
    const recent = next.messages.findLast(message => message.to && stations.has(message.to)
      && stations.has(message.from) && message.from !== message.to)
    if (recent && recent.id !== lastMessage?.id && (!lastMessage || recent.at >= lastMessage.at)) startFlight(recent)
    if (!recent || (lastMessage && recent.at < lastMessage.at)) {
      stopFlight()
      onMessage(recent)
    }
    lastMessage = recent
    schedule()
  }

  function draw(now: number) {
    frame = 0
    if (disposed || !attached) return
    controls.update()
    if (flight) {
      const { path, started, from, to, outgoing, incoming } = flight
      const progress = Math.max(0, (now - started) / 1890)
      if (progress < 1.17 && !motion.matches) {
        const send = MathUtils.smoothstep(progress, 0, release) * (1 - MathUtils.smoothstep(progress, release, .5))
        const receive = MathUtils.smoothstep(progress, .57, arrival) * (1 - MathUtils.smoothstep(progress, .89, 1.17))
        from.model.character.reach(send, outgoing, false)
        to.model.character.reach(receive, incoming, true)
        const travel = (progress - release) / (arrival - release)
        path.getPoint(MathUtils.clamp(travel, 0, 1), position)
        packet.position.copy(position)
        packet.rotation.set(travel * 7, travel * 9, 0)
        packet.visible = travel >= 0 && travel < 1
        for (const [i, segment] of trail.entries()) {
          const sample = travel - (i + 1) * .018
          segment.visible = sample > 0 && sample < 1
          if (!segment.visible) continue
          path.getPoint(sample, behind)
          path.getPoint(Math.min(1, sample + .019), position)
          segment.position.copy(behind).lerp(position, .5)
          segment.scale.z = Math.max(.02, behind.distanceTo(position))
          segment.lookAt(position)
        }
        for (const [i, pulse] of pulses.entries()) {
          const phase = i === 0 ? travel / .3 : (progress - arrival) / .33
          pulse.visible = phase >= 0 && phase < 1
          if (!pulse.visible) continue
          pulse.scale.setScalar(.85 + 1.55 * phase)
          pulse.material.opacity = .91 * (1 - phase)
        }
        schedule()
      } else stopFlight()
    }
    renderer.render(scene, camera)
    for (const [id, station] of stations) {
      const label = labels.get(id)
      if (!label) continue
      projected.copy(station.point).add(labelOffset).project(camera)
      label.hidden = projected.z > 1 || projected.z < -1 || Math.abs(projected.x) > 1 || Math.abs(projected.y) > 1
      if (label.hidden) continue
      label.style.left = (50 + projected.x * 50) + '%'
      label.style.top = (50 - projected.y * 50) + '%'
    }
  }

  let down: PointerEvent | undefined
  const startPoint = (event: PointerEvent) => { down = event }
  const selectPoint = (event: PointerEvent) => {
    if (!down || down.button !== 0 || Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) > 5) return
    const bounds = canvas.getBoundingClientRect()
    pointer.set((event.clientX - bounds.left) / bounds.width * 2 - 1, 1 - (event.clientY - bounds.top) / bounds.height * 2)
    ray.setFromCamera(pointer, camera)
    for (const hit of ray.intersectObject(landscape, true)) {
      for (let object: Object3D | null = hit.object; object && object !== landscape; object = object.parent) {
        const id = object.userData.agent
        if (typeof id === 'string') { input.onSelect(id); return }
      }
    }
  }
  const takeCamera = () => { manuallyFramed = true }
  controls.addEventListener('change', schedule)
  controls.addEventListener('start', takeCamera)
  canvas.addEventListener('pointerdown', startPoint)
  canvas.addEventListener('pointerup', selectPoint)
  canvas.addEventListener('webglcontextlost', onLost)
  motion.addEventListener('change', schedule)
  const resize = new ResizeObserver(() => {
    const { clientWidth, clientHeight } = surface
    attached = Boolean(clientWidth && clientHeight)
    if (!attached || disposed) return
    camera.aspect = clientWidth / clientHeight
    camera.updateProjectionMatrix()
    renderer.setSize(clientWidth, clientHeight, false)
    const newCompact = clientWidth < 620
    if (compact !== newCompact && stations.size) {
      compact = newCompact
      stopFlight()
      setup(input.agents)
      fit()
    }
    compact = newCompact
    if (!stations.size) update(input)
    if (!manuallyFramed) fit()
    schedule()
  })
  void models.ready.then(() => { if (!disposed) schedule() }, () => { if (!disposed) surface.dataset.characterAssetError = 'Character assets could not load.' })
  resize.observe(surface)
  return { update, fit,
    replay() {
      if (lastMessage) startFlight(lastMessage)
    },
    focus() {
      const station = input.selected && stations.get(input.selected)
      if (!station) return
      manuallyFramed = true
      const direction = camera.position.clone().sub(controls.target).normalize().multiplyScalar(13)
      controls.target.copy(station.point)
      controls.target.y += 1.18
      camera.position.copy(controls.target).add(direction)
      controls.update()
      schedule()
    },
    close() {
      disposed = true
      cancelAnimationFrame(frame)
      resize.disconnect()
      controls.dispose()
      canvas.removeEventListener('pointerdown', startPoint)
      canvas.removeEventListener('pointerup', selectPoint)
      canvas.removeEventListener('webglcontextlost', onLost)
      motion.removeEventListener('change', schedule)
      clearLayout()
      for (const material of [plinth, floor, deckMaterial, border, gridMaterial, edge]) material.dispose()
      for (const mesh of [packet, ...trail, ...pulses]) { mesh.geometry.dispose(); mesh.material.dispose() }
      models.dispose()
      renderer.dispose()
      canvas.remove()
    },
  }
}

export function AgentStage(input: Input) {
  const surface = useRef<HTMLDivElement>(null)
  const view = useRef<SceneHandle>(undefined)
  const latest = useRef(input)
  const labels = useRef(new Map<string, HTMLButtonElement>())
  const [unavailable, setUnavailable] = useState(false)
  const [message, setMessage] = useState<ObservedMessage>()
  const members = useMemo(() => new Map(input.agents.map(agent => [agent.id, agent.name])), [input.agents])
  useEffect(() => { latest.current = input; view.current?.update(input) }, [input])
  useEffect(() => {
    if (!surface.current) return
    function onLost() {
      view.current?.close()
      view.current = undefined
      setUnavailable(true)
    }
    try { view.current = openStage(surface.current, labels.current, latest.current, onLost, setMessage) }
    catch { setUnavailable(true) }
    return () => { view.current?.close(); view.current = undefined }
  }, [])
  const from = message && members.get(message.from)
  const to = message?.to && members.get(message.to)

  return <div className={'agent-stage' + (unavailable ? ' is-fallback' : '')} role="group"
    aria-label={unavailable ? 'Swarm agents' : '3D swarm operations'}>
    <div className="agent-stage-surface" aria-hidden="true" ref={surface} data-renderer={unavailable ? 'List' : '3D'} />
    {!unavailable && from && to && <>
      <button type="button" className="agent-stage-transfer" aria-label={'Replay handoff from ' + from + ' to ' + to}
        title="Replay this handoff" onClick={() => view.current?.replay()}>
        <Play size={13} aria-hidden="true" /><span>{from}</span><ArrowRight size={14} aria-hidden="true" /><span>{to}</span>
      </button>
      <div className="agent-stage-transfer stage-transfer-static" aria-label={'Latest handoff from ' + from + ' to ' + to}>
        <span>{from}</span><ArrowRight size={14} aria-hidden="true" /><span>{to}</span>
      </div>
    </>}
    <div className="agent-stage-labels">
      {input.agents.map(agent => <button type="button" className={'agent-stage-label ' + agentStateTone(agent.state)} key={agent.id}
        data-agent-id={agent.id}
        ref={button => {
          if (!button) { labels.current.delete(agent.id); return }
          labels.current.set(agent.id, button)
          if (unavailable) button.hidden = false
          else if (!button.style.left) button.hidden = true
        }}
        aria-pressed={input.selected === agent.id} onClick={() => input.onSelect(agent.id)}>
        <span className="agent-stage-icon"><AgentIcon agent={agent} size={16} /></span>
        <span><strong>{agent.name}</strong><small>{agentStateLabel[agent.state]}</small></span>
      </button>)}
    </div>
    {unavailable ? <p className="agent-stage-fallback-note">3D rendering is unavailable. Select an agent to inspect its activity.</p>
      : <div className="swarm-map-tools">
        <button type="button" className="icon-button" aria-label="Fit all agents" title="Fit all agents" onClick={() => view.current?.fit()}><Focus size={15} /></button>
        <button type="button" className="icon-button" aria-label="Focus selected agent" title="Focus selected agent" disabled={!input.selected}
          onClick={() => view.current?.focus()}><Crosshair size={15} /></button>
      </div>}
  </div>
}
