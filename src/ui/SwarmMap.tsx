import { useEffect, useRef, useState } from 'react'
import {
  AdditiveBlending, BufferAttribute, BufferGeometry, CanvasTexture, CircleGeometry, Color, GridHelper,
  Group, LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial, PerspectiveCamera, Points, PointsMaterial, QuadraticBezierCurve3,
  Raycaster, RingGeometry, Scene, Sprite, SpriteMaterial, Vector2, Vector3, WebGLRenderer,
} from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { Crosshair, Focus } from 'lucide-react'
import type { ObservedAgent, ObservedMessage, ObservedState } from "@omnicog/core/shared/observation"
import { AgentStage } from './AgentStage.js'
import { fitSwarmCamera, laneFootprintScale, layoutSwarmMap, sameRosterLayout } from './swarm-map-layout.js'
import type { Lane } from './swarm-map-layout.js'

const stateColors: Record<ObservedState, string> = {
  running: '#6debba', waiting: '#79b5eb', queued: '#9fa6ff', blocked: '#ffb774', interrupted: '#efb78d',
  complete: '#d5f1cf', retired: '#687a88', offline: '#e88285', unknown: '#818ca1',
}
type Input = {
  roster: ObservedAgent[]
  visible: ObservedAgent[]
  messages: ObservedMessage[]
  selected?: string
  lane?: string
  immersive?: boolean
  onSelect: (id: string) => void
}
type View = { update: (input: Input) => void; reset: () => void; focus: () => void; dispose: () => void }

function labelTexture(text: string, color: string): CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = 512
  canvas.height = 64
  const ctx = canvas.getContext('2d')!
  ctx.font = '600 29px system-ui'
  ctx.fillStyle = color
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text.slice(0, 32), 256, 32, 502)
  return new CanvasTexture(canvas)
}

function dotTexture(): CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = 64
  canvas.height = 64
  const ctx = canvas.getContext('2d')!
  const gradient = ctx.createRadialGradient(32, 32, 2, 32, 32, 31)
  gradient.addColorStop(0, 'rgba(255,255,255,1)')
  gradient.addColorStop(.33, 'rgba(255,255,255,.92)')
  gradient.addColorStop(.65, 'rgba(255,255,255,.24)')
  gradient.addColorStop(1, 'rgba(255,255,255,0)')
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, 64, 64)
  return new CanvasTexture(canvas)
}

function memberTexture(): CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 128
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.beginPath()
  ctx.arc(64, 64, 49, 0, Math.PI * 2)
  ctx.fill()
  return new CanvasTexture(canvas)
}

function webglView(element: HTMLElement, start: Input, onLost: () => void): View {
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('webgl2', { antialias: true, alpha: false })
  if (!context) throw new Error('WebGL unavailable')
  const renderer = new WebGLRenderer({ canvas, context, antialias: true, alpha: false, powerPreference: 'high-performance' })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
  const immersive = Boolean(start.immersive)
  renderer.setClearColor(immersive ? '#0c1517' : '#0b141a', 1)
  renderer.domElement.setAttribute('aria-hidden', 'true')
  element.appendChild(renderer.domElement)
  const scene = new Scene()
  const viewportAspect = () => element.clientWidth && element.clientHeight ? element.clientWidth / element.clientHeight : 1
  const camera = new PerspectiveCamera(44, viewportAspect(), .1, 1600)
  const controls = new OrbitControls(camera, renderer.domElement)
  controls.enableDamping = true
  controls.dampingFactor = .12
  controls.maxPolarAngle = Math.PI / 2 - .18
  controls.minDistance = 10
  controls.maxDistance = 700
  const color = new Color()
  const dot = dotTexture()
  const member = memberTexture()
  const pointMaterial = new PointsMaterial({ map: member, size: 3.8, transparent: true, opacity: .97,
    alphaTest: .08, vertexColors: true, depthWrite: false })
  const points = new Points(new BufferGeometry(), pointMaterial)
  points.frustumCulled = false
  scene.add(points)
  const tails = new LineSegments(new BufferGeometry(), new LineBasicMaterial({ vertexColors: true, transparent: true, opacity: .63, depthWrite: false, blending: AdditiveBlending }))
  tails.frustumCulled = false
  scene.add(tails)
  const flow = new LineSegments(new BufferGeometry(), new LineBasicMaterial({ color: '#a9eada', transparent: true, opacity: .24, depthWrite: false }))
  scene.add(flow)
  const pulseMaterial = new LineBasicMaterial({ color: '#e8b873', transparent: true, opacity: .46, depthWrite: false, blending: AdditiveBlending })
  const pulse = new LineSegments(new BufferGeometry(), pulseMaterial)
  pulse.frustumCulled = false
  pulse.visible = false
  scene.add(pulse)
  const travelers = new Points(new BufferGeometry(), new PointsMaterial({
    map: dot, size: 2, color: '#fac884', transparent: true, depthWrite: false, blending: AdditiveBlending,
  }))
  travelers.frustumCulled = false
  scene.add(travelers)
  const selected = new Sprite(new SpriteMaterial({ map: dot, color: '#f9cc88', transparent: true, opacity: .72, depthWrite: false, blending: AdditiveBlending }))
  const highlightSize = immersive ? 3.7 : 4.8
  selected.scale.set(highlightSize, highlightSize, 1)
  selected.visible = false
  scene.add(selected)
  const selectionLabel = new Sprite(new SpriteMaterial({ transparent: true, depthTest: false, depthWrite: false }))
  selectionLabel.scale.set(12, 1.55, 1)
  selectionLabel.visible = false
  scene.add(selectionLabel)
  const grid = new GridHelper(440, 88, '#1e4748', '#153036')
  grid.material.transparent = true
  grid.material.opacity = .44
  grid.position.y = -.15
  grid.visible = !immersive
  scene.add(grid)
  const markers = new Group()
  scene.add(markers)
  let data = start
  let map = layoutSwarmMap([])
  let laneLabel: Sprite | undefined
  let selectedName: string | undefined
  let visible: ObservedAgent[] = []
  let visibleIds = new Set<string>()
  let recentMessages: ObservedMessage[] = []
  let linePairs: [Vector3, Vector3][] = []
  let pulsePaths: QuadraticBezierCurve3[] = []
  let animationId = 0
  let contextLost = false
  let movingFrom = performance.now()
  let lastEvent = ''
  let first = true
  let automaticFrame = true
  const ray = new Raycaster()
  ray.params.Points = { threshold: 1.35 }

  function clearMarkers() {
    for (const marker of [...markers.children]) {
      markers.remove(marker)
      if (marker instanceof Mesh) { marker.geometry.dispose(); marker.material.dispose() }
      if (marker instanceof Sprite) { marker.material.map?.dispose(); marker.material.dispose() }
    }
    laneLabel = undefined
  }

  function addLaneLabel(lane: Lane) {
    const label = new Sprite(new SpriteMaterial({ map: labelTexture(lane.name, lane.color), transparent: true, depthTest: false, depthWrite: false }))
    label.position.set(lane.position.x, Math.max(6.4, lane.radius + .8), lane.position.z)
    label.scale.set(Math.max(9, lane.radius * 2), 1.5, 1)
    label.userData.lane = lane.name
    markers.add(label)
    return label
  }

  function reset() {
    const lane = map.lanes.find(item => item.name === data.lane)
    const direction = new Vector3(.88, immersive ? 1.44 : 1.18, 1.5)
    const length = direction.length()
    direction.divideScalar(length)
    camera.aspect = viewportAspect()
    controls.target.set(lane?.position.x ?? 0, 2, lane?.position.z ?? 0)
    const verticalFov = camera.fov * Math.PI / 180
    const preferredDistance = lane || map.dense ? (lane ? lane.radius + 3 : map.extent) * 1.08 / Math.tan(verticalFov / 2)
      : map.extent * (immersive ? .75 : data.roster.length <= 18 ? .77 : .96) * length
    const distance = Math.max(preferredDistance / Math.min(1, camera.aspect),
      fitSwarmCamera(lane ? [lane] : map.lanes, controls.target, direction, verticalFov, camera.aspect))
    controls.maxDistance = Math.max(700, distance * 4)
    camera.far = Math.max(1600, distance * 7)
    camera.updateProjectionMatrix()
    camera.position.copy(controls.target).addScaledVector(direction, distance)
    controls.update()
    automaticFrame = true
  }

  function layoutRoster(roster: ObservedAgent[]) {
    map = layoutSwarmMap(roster, immersive)
    clearMarkers()
    for (const lane of map.lanes) {
      if (!map.dense) addLaneLabel(lane)
      if (immersive) continue
      const disk = new Mesh(new CircleGeometry(lane.radius * laneFootprintScale, 48), new MeshBasicMaterial({
        color: lane.color, transparent: true, opacity: .085, depthWrite: false,
      }))
      disk.rotation.x = -Math.PI / 2
      disk.position.copy(lane.position)
      markers.add(disk)
      const ring = new Mesh(new RingGeometry(lane.radius * .99, lane.radius * 1.023, 48), new MeshBasicMaterial({
        color: lane.color, transparent: true, opacity: .4, depthWrite: false,
      }))
      ring.rotation.x = -Math.PI / 2
      ring.position.set(lane.position.x, .045, lane.position.z)
      markers.add(ring)
    }
  }

  function updateLaneLabels(laneName?: string) {
    if (map.dense) {
      if (laneLabel) {
        markers.remove(laneLabel)
        laneLabel.material.map?.dispose()
        laneLabel.material.dispose()
        laneLabel = undefined
      }
      const lane = map.lanes.find(item => item.name === laneName)
      if (lane) laneLabel = addLaneLabel(lane)
    } else {
      for (const marker of markers.children) if (marker instanceof Sprite) marker.visible = !laneName || marker.userData.lane === laneName
    }
  }

  function updateMembers(input: Input) {
    const positions = []
    const colors = []
    const tailPositions = []
    const tailColors = []
    const lanes = new Map(map.lanes.map(lane => [lane.name, lane]))
    visible = []
    for (const agent of input.visible) {
      const position = map.points.get(agent.id)
      if (!position) continue
      positions.push(position.x, position.y, position.z)
      const lane = lanes.get(agent.group)
      const needsAttention = ['blocked', 'offline', 'interrupted'].includes(agent.state)
      color.set(immersive && !needsAttention ? lane?.color ?? stateColors[agent.state] : stateColors[agent.state])
      if (immersive && agent.state !== 'running' && !needsAttention) color.multiplyScalar(agent.state === 'complete' ? .74 : .46)
      colors.push(color.r, color.g, color.b)
      if (immersive && lane && agent.state !== 'retired') {
        const x = position.x - lane.position.x
        const z = position.z - lane.position.z
        const radius = Math.hypot(x, z)
        const turn = (agent.state === 'running' ? 3.7 : 1.6) / Math.max(4, radius)
        for (let step = 0; step < 4; step += 1) {
          for (const fraction of [step / 4, (step + 1) / 4]) {
            const angle = -turn * fraction
            tailPositions.push(lane.position.x + x * Math.cos(angle) - z * Math.sin(angle), position.y - .35 * fraction,
              lane.position.z + x * Math.sin(angle) + z * Math.cos(angle))
            const light = 1 - .86 * fraction
            tailColors.push(color.r * light, color.g * light, color.b * light)
          }
        }
      }
      visible.push(agent)
    }
    visibleIds = new Set(visible.map(agent => agent.id))
    points.geometry.dispose()
    points.geometry = new BufferGeometry()
    points.geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3))
    points.geometry.setAttribute('color', new BufferAttribute(new Float32Array(colors), 3))
    points.geometry.computeBoundingSphere()
    tails.geometry.dispose()
    tails.geometry = new BufferGeometry()
    if (immersive) {
      tails.geometry.setAttribute('position', new BufferAttribute(new Float32Array(tailPositions), 3))
      tails.geometry.setAttribute('color', new BufferAttribute(new Float32Array(tailColors), 3))
    }
    tails.visible = tailPositions.length > 0
    pointMaterial.size = immersive ? (input.roster.length <= 16 ? 3.6 : input.roster.length <= 100 ? 2.3 : 1.4)
      : input.roster.length <= 16 ? 4.3 : input.roster.length <= 100 ? 2.3 : 1.36
  }

  function updatePaths(selection?: string) {
    const pairSet = new Set<string>()
    linePairs = []
    pulsePaths = []
    const links: Vector3[] = []
    for (const message of recentMessages.toReversed()) {
      if (!message.to || !visibleIds.has(message.from) || !visibleIds.has(message.to) || message.from === message.to) continue
      const key = message.from + ':' + message.to
      const from = map.points.get(message.from)
      const to = map.points.get(message.to)
      if (pairSet.has(key) || !from || !to) continue
      pairSet.add(key)
      linePairs.push([from, to])
      if (!immersive || selection === message.from || selection === message.to) links.push(from, to)
      if (immersive && pulsePaths.length < 3) {
        const mid = from.clone().lerp(to, .5)
        mid.y += Math.min(6, from.distanceTo(to) * .15)
        pulsePaths.push(new QuadraticBezierCurve3(from, mid, to))
      }
      if (linePairs.length === (immersive ? 10 : 24)) break
    }
    flow.geometry.dispose()
    flow.geometry = new BufferGeometry().setFromPoints(links)
    pulse.geometry.dispose()
    pulse.geometry = new BufferGeometry()
    pulse.geometry.setAttribute('position', new BufferAttribute(new Float32Array(pulsePaths.length * 6), 3))
    travelers.geometry.dispose()
    travelers.geometry = new BufferGeometry()
    travelers.geometry.setAttribute('position', new BufferAttribute(new Float32Array((immersive ? pulsePaths.length : linePairs.length) * 3), 3))
  }

  function update(input: Input) {
    const previous = data
    data = input
    const wasDense = map.dense
    const changedRoster = first || !sameRosterLayout(previous.roster, input.roster)
    const changedLane = previous.lane !== input.lane
    if (changedRoster) layoutRoster(input.roster)
    if (changedRoster || changedLane) updateLaneLabels(input.lane)
    if (first || changedLane || wasDense !== map.dense || (changedRoster && automaticFrame)) reset()
    first = false

    const changedMembers = changedRoster || (previous.visible !== input.visible && (input.visible.length !== previous.visible.length ||
      input.visible.some((agent, index) => agent.id !== previous.visible[index].id || agent.state !== previous.visible[index].state)))
    if (changedMembers) updateMembers(input)
    const messages = input.messages.slice(-48)
    const changedMessages = messages.length !== recentMessages.length || messages.some((message, index) => {
      const prior = recentMessages[index]
      return message.id !== prior.id || message.from !== prior.from || message.to !== prior.to
    })
    recentMessages = messages
    const changedSelection = previous.selected !== input.selected
    if (changedMembers || changedMessages || changedSelection) updatePaths(input.selected)
    const latest = input.messages.at(-1)?.id ?? ''
    const newFlight = latest !== lastEvent
    if (newFlight) { lastEvent = latest; movingFrom = performance.now() }
    const target = input.selected && visibleIds.has(input.selected) ? map.points.get(input.selected) : undefined
    selected.visible = Boolean(target)
    let changedName = false
    if (target) {
      selected.position.copy(target)
      if (immersive) {
        const name = input.visible.find(agent => agent.id === input.selected)?.name
        if (name !== selectedName) {
          selectionLabel.material.map?.dispose()
          selectionLabel.material.map = name ? labelTexture(name, '#e6fff6') : null
          selectionLabel.material.needsUpdate = true
          selectedName = name
          changedName = true
        }
        selectionLabel.position.copy(target).add(new Vector3(0, 2.1, 0))
      }
    }
    selectionLabel.visible = Boolean(immersive && target && selectedName)
    if (changedLane || changedMembers || changedMessages || changedSelection || changedName || newFlight) requestFrame()
  }

  let onScreen = false
  function stopFrames() {
    cancelAnimationFrame(animationId)
    animationId = 0
  }
  function requestFrame() {
    if (onScreen && !contextLost && !animationId) animationId = requestAnimationFrame(frame)
  }
  function loseContext() {
    if (contextLost) return
    contextLost = true
    stopFrames()
    onLost()
  }
  const size = new ResizeObserver(() => {
    const { clientWidth, clientHeight } = element
    onScreen = Boolean(clientWidth && clientHeight)
    if (!onScreen) { stopFrames(); return }
    if (contextLost) return
    if (automaticFrame) reset()
    else {
      const aspect = clientWidth / clientHeight
      const fitChange = Math.min(1, camera.aspect) / Math.min(1, aspect)
      if (fitChange !== 1) {
        const distance = camera.position.distanceTo(controls.target) * fitChange
        camera.position.sub(controls.target).setLength(Math.max(controls.minDistance, distance)).add(controls.target)
        controls.maxDistance = Math.max(controls.maxDistance, distance * 4)
        camera.far = Math.max(camera.far, distance * 7)
      }
      camera.aspect = aspect
      camera.updateProjectionMatrix()
    }
    renderer.setSize(clientWidth, clientHeight, false)
    requestFrame()
  })
  size.observe(element)
  let pointerStart: { x: number; y: number } | undefined
  function down(event: PointerEvent) { pointerStart = { x: event.clientX, y: event.clientY } }
  function up(event: PointerEvent) {
    if (!pointerStart || Math.hypot(event.clientX - pointerStart.x, event.clientY - pointerStart.y) > 5) return
    const box = renderer.domElement.getBoundingClientRect()
    ray.setFromCamera(new Vector2((event.clientX - box.left) / box.width * 2 - 1, 1 - (event.clientY - box.top) / box.height * 2), camera)
    const hit = ray.intersectObject(points)[0]?.index
    const agent = hit !== undefined ? visible[hit] : undefined
    if (agent) data.onSelect(agent.id)
  }
  canvas.addEventListener('pointerdown', down)
  canvas.addEventListener('pointerup', up)
  canvas.addEventListener('webglcontextlost', loseContext)
  const particle = new Vector3()
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
  const frame = (now: number) => {
    animationId = 0
    if (!onScreen || contextLost) return
    controls.update()
    const flight = (now - movingFrom) / 1550
    const flightCount = immersive ? pulsePaths.length : linePairs.length
    travelers.visible = !motion.matches && flightCount > 0 && flight < 1 + flightCount * .05
    pulse.visible = immersive && travelers.visible
    if (pulse.visible) {
      const dots = travelers.geometry.getAttribute('position')
      const streaks = pulse.geometry.getAttribute('position')
      for (const [index, path] of pulsePaths.entries()) {
        const t = Math.max(0, Math.min(1, flight - index * .05))
        path.getPoint(t, particle)
        dots.setXYZ(index, particle.x, particle.y, particle.z)
        streaks.setXYZ(index * 2, particle.x, particle.y, particle.z)
        path.getPoint(Math.max(0, t - .075), particle)
        streaks.setXYZ(index * 2 + 1, particle.x, particle.y, particle.z)
      }
      dots.needsUpdate = true
      streaks.needsUpdate = true
    } else if (travelers.visible) {
      const attribute = travelers.geometry.getAttribute('position')
      for (const [index, [from, to]] of linePairs.entries()) {
        const t = Math.max(0, Math.min(1, flight - index * .05))
        particle.lerpVectors(from, to, t)
        attribute.setXYZ(index, particle.x, particle.y + Math.sin(Math.PI * t) * 1.1, particle.z)
      }
      attribute.needsUpdate = true
    }
    renderer.render(scene, camera)
    if (travelers.visible) requestFrame()
  }
  controls.addEventListener('change', requestFrame)
  function takeCameraControl() { automaticFrame = false }
  controls.addEventListener('start', takeCameraControl)
  motion.addEventListener('change', requestFrame)
  update(start)
  return {
    update, reset,
    focus: () => {
      const point = data.selected ? map.points.get(data.selected) : undefined
      if (!point) return
      takeCameraControl()
      const direction = camera.position.clone().sub(controls.target).normalize().multiplyScalar(20)
      controls.target.copy(point)
      camera.position.copy(point).add(direction)
      controls.update()
    },
    dispose: () => {
      stopFrames()
      size.disconnect()
      canvas.removeEventListener('pointerdown', down)
      canvas.removeEventListener('pointerup', up)
      canvas.removeEventListener('webglcontextlost', loseContext)
      controls.removeEventListener('change', requestFrame)
      controls.removeEventListener('start', takeCameraControl)
      motion.removeEventListener('change', requestFrame)
      controls.dispose()
      clearMarkers()
      for (const mesh of [points, tails, flow, pulse, travelers, grid]) { mesh.geometry.dispose(); mesh.material.dispose() }
      selected.material.dispose()
      selectionLabel.material.map?.dispose()
      selectionLabel.material.dispose()
      dot.dispose()
      member.dispose()
      renderer.dispose()
      canvas.remove()
    },
  }
}

type FlatLane = { x: number; y: number; radius: number; name: string; color: string }
type LabelBounds = { left: number; top: number; right: number; bottom: number }

function drawLaneLabels(ctx: CanvasRenderingContext2D, lanes: FlatLane[], width: number, height: number) {
  ctx.font = '11px system-ui'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const labels: LabelBounds[] = []
  for (const lane of lanes) {
    const halfWidth = ctx.measureText(lane.name).width / 2 + 2
    const halfHeight = 7
    const vertical = lane.radius + halfHeight + 6
    const horizontal = lane.radius + halfWidth + 6
    const positions = [[lane.x, lane.y - vertical], [lane.x, lane.y + vertical],
      [lane.x - horizontal, lane.y], [lane.x + horizontal, lane.y]]
    for (const [x, y] of positions) {
      const bounds = { left: x - halfWidth, top: y - halfHeight, right: x + halfWidth, bottom: y + halfHeight }
      if (bounds.left < 2 || bounds.top < 2 || bounds.right > width - 2 || bounds.bottom > height - 2) continue
      if (labels.some(label => label.left < bounds.right && label.right > bounds.left &&
        label.top < bounds.bottom && label.bottom > bounds.top)) continue
      if (lanes.some(other => {
        const dx = Math.max(bounds.left - other.x, other.x - bounds.right, 0)
        const dy = Math.max(bounds.top - other.y, other.y - bounds.bottom, 0)
        return Math.hypot(dx, dy) <= other.radius + 2
      })) continue
      ctx.fillStyle = lane.color
      ctx.fillText(lane.name, x, y)
      labels.push(bounds)
      break
    }
  }
}

function flatView(element: HTMLElement, start: Input): View {
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas unavailable')
  canvas.setAttribute('aria-hidden', 'true')
  element.appendChild(canvas)
  let data = start
  let map = layoutSwarmMap(start.roster, start.immersive)
  let hit: { id: string; x: number; y: number }[] = []
  function draw() {
    const { clientWidth: w, clientHeight: h } = element
    if (!w || !h) return
    const ratio = Math.min(window.devicePixelRatio, 2)
    canvas.width = w * ratio
    canvas.height = h * ratio
    canvas.style.width = w + 'px'
    canvas.style.height = h + 'px'
    ctx!.scale(ratio, ratio)
    ctx!.fillStyle = data.immersive ? '#0c1517' : '#0b141a'
    ctx!.fillRect(0, 0, w, h)
    const chosen = map.lanes.find(lane => lane.name === data.lane)
    const scale = Math.min(w, h) * .46 / (chosen ? chosen.radius + 3 : map.extent)
    const project = (point: Vector3) => ({ x: w * .5 + (point.x - (chosen?.position.x ?? 0)) * scale, y: h * .5 + (point.z - (chosen?.position.z ?? 0)) * scale })
    const lanes = (chosen ? [chosen] : map.lanes).map(lane => ({ ...project(lane.position),
      name: lane.name, color: lane.color, radius: lane.radius * scale }))
    for (const lane of lanes) {
      ctx!.strokeStyle = lane.color + '75'
      ctx!.beginPath()
      ctx!.arc(lane.x, lane.y, lane.radius, 0, Math.PI * 2)
      ctx!.stroke()
    }
    if (chosen || !map.dense) drawLaneLabels(ctx!, lanes, w, h)
    const visibleIds = new Set(data.visible.map(agent => agent.id))
    for (const message of data.messages.slice(-24)) {
      if (!message.to || !visibleIds.has(message.from) || !visibleIds.has(message.to)) continue
      const from = map.points.get(message.from)
      const to = map.points.get(message.to)
      if (!from || !to) continue
      const a = project(from), b = project(to)
      ctx!.strokeStyle = '#91d9cc55'
      ctx!.beginPath()
      ctx!.moveTo(a.x, a.y)
      ctx!.lineTo(b.x, b.y)
      ctx!.stroke()
    }
    hit = []
    for (const agent of data.visible) {
      const point = map.points.get(agent.id)
      if (!point) continue
      const at = project(point)
      const radius = data.visible.length > 60 ? 2.6 : 6.4
      ctx!.fillStyle = stateColors[agent.state]
      ctx!.beginPath()
      ctx!.arc(at.x, at.y, radius, 0, Math.PI * 2)
      ctx!.fill()
      if (data.selected === agent.id) {
        ctx!.strokeStyle = '#ffc985'
        ctx!.beginPath()
        ctx!.arc(at.x, at.y, radius + 4, 0, Math.PI * 2)
        ctx!.stroke()
      }
      hit.push({ ...at, id: agent.id })
    }
  }
  function click(event: MouseEvent) {
    const rect = canvas.getBoundingClientRect()
    const item = hit.map(point => ({ ...point, distance: Math.hypot(point.x - event.clientX + rect.left, point.y - event.clientY + rect.top) }))
      .filter(point => point.distance < 12).sort((a, b) => a.distance - b.distance)[0]
    if (item) data.onSelect(item.id)
  }
  const observer = new ResizeObserver(draw)
  observer.observe(element)
  canvas.addEventListener('click', click)
  draw()
  return {
    update: input => {
      if (!sameRosterLayout(data.roster, input.roster) || data.immersive !== input.immersive) {
        map = layoutSwarmMap(input.roster, input.immersive)
      }
      data = input
      draw()
    },
    reset: draw, focus: draw,
    dispose: () => { observer.disconnect(); canvas.removeEventListener('click', click); canvas.remove() },
  }
}

function SpatialSwarmMap(input: Input) {
  const surface = useRef<HTMLDivElement>(null)
  const view = useRef<View>(undefined)
  const latest = useRef(input)
  const restore = useRef<() => void>(undefined)
  const [graphics, setGraphics] = useState<{ mode: '3D' | '2D' | 'List'; recoverable: boolean }>({ mode: '3D', recoverable: false })
  useEffect(() => {
    latest.current = input
    view.current?.update(input)
  }, [input])
  useEffect(() => {
    if (!surface.current) return
    const element: HTMLDivElement = surface.current
    let disposed = false
    let generation = 0
    function clear() {
      view.current?.dispose()
      view.current = undefined
      element.replaceChildren()
    }
    function mountFlat(recoverable: boolean) {
      clear()
      try {
        view.current = flatView(element, latest.current)
        setGraphics({ mode: '2D', recoverable })
      } catch { setGraphics({ mode: 'List', recoverable }) }
    }
    function mount3D(recoverable = false) {
      const attempt = ++generation
      clear()
      try {
        view.current = webglView(element, latest.current, () => queueMicrotask(() => {
          if (!disposed && generation === attempt) mountFlat(true)
        }))
        setGraphics({ mode: '3D', recoverable: false })
      } catch { mountFlat(recoverable) }
    }
    restore.current = () => mount3D(true)
    const visibility = new ResizeObserver(() => {
      if (disposed || !element.clientWidth || !element.clientHeight) return
      visibility.disconnect()
      mount3D()
    })
    if (element.clientWidth && element.clientHeight) mount3D()
    else visibility.observe(element)
    return () => {
      disposed = true
      visibility.disconnect()
      clear()
      restore.current = undefined
    }
  }, [])
  const { mode, recoverable } = graphics
  return <div className="swarm-map">
    <div className="swarm-map-surface" ref={surface} aria-label={mode + ' swarm map'} role="img" data-renderer={mode} />
    {mode === 'List' && <p className="map-empty">Graphics unavailable. Agents are listed in the members panel.</p>}
    <div className="swarm-map-tools">
      <span className="map-render-label" aria-live="polite">{mode}</span>
      {recoverable && <button type="button" className="icon-button map-restore-graphics" onClick={() => restore.current?.()}>Restore 3D</button>}
      <button className="icon-button" aria-label="Reset swarm camera" title="Reset camera" onClick={() => view.current?.reset()}><Focus size={15} /></button>
      <button className="icon-button" aria-label="Focus selected agent" title="Focus selected agent" disabled={!input.selected || mode !== '3D'} onClick={() => view.current?.focus()}><Crosshair size={15} /></button>
    </div>
  </div>
}

export default function SwarmMap(input: Input) {
  return input.visible.length > 0 && input.visible.length <= 24
    ? <AgentStage agents={input.visible} messages={input.messages} selected={input.selected} onSelect={input.onSelect} />
    : <SpatialSwarmMap {...input} />
}
