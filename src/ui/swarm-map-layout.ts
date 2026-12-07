import { Vector3 } from 'three'
import type { ObservedAgent } from "@omnicog/core/shared/observation"

const laneColors = ['#70e0c0', '#88b8ff', '#c7a4f2', '#f9ac81', '#e3df98', '#f39fa8', '#82d9f1', '#a9dcc0']
const immersiveColors = ['#69e8bd', '#f5ad70', '#9e9af8', '#78bdff', ...laneColors]

type Roster = readonly Pick<ObservedAgent, 'id' | 'group'>[]
export type Lane = { name: string; color: string; position: Vector3; radius: number }
export const laneFootprintScale = 1.05
const laneGap = 4

export function sameRosterLayout(previous: Roster, next: Roster) {
  return previous === next || (previous.length === next.length &&
    previous.every((agent, index) => agent.id === next[index].id && agent.group === next[index].group))
}

function hash(value: string) {
  let result = 2166136261
  for (let i = 0; i < value.length; i += 1) result = Math.imul(result ^ value.charCodeAt(i), 16777619)
  return (result >>> 0) / 4294967296
}

function separationScale(lanes: Lane[]) {
  const largest = lanes.reduce((radius, lane) => Math.max(radius, lane.radius), 0)
  const cellSize = largest * 2 * laneFootprintScale + laneGap
  const cells = new Map<string, Lane[]>()
  let scale = 1
  for (const lane of lanes) {
    const column = Math.floor(lane.position.x / cellSize)
    const row = Math.floor(lane.position.z / cellSize)
    // Two footprints can intersect only in the same cell or a neighboring cell.
    for (let x = column - 1; x <= column + 1; x += 1) {
      for (let z = row - 1; z <= row + 1; z += 1) {
        const neighbors = cells.get(`${x}:${z}`)
        if (!neighbors) continue
        for (const other of neighbors) {
          const required = (lane.radius + other.radius) * laneFootprintScale + laneGap
          scale = Math.max(scale, required / lane.position.distanceTo(other.position))
        }
      }
    }
    const key = `${column}:${row}`
    const cell = cells.get(key)
    if (cell) cell.push(lane)
    else cells.set(key, [lane])
  }
  return scale
}

export function layoutSwarmMap(roster: Roster, immersive = false) {
  const counts = new Map<string, number>()
  let largest = 1
  for (const agent of roster) {
    const count = (counts.get(agent.group) ?? 0) + 1
    counts.set(agent.group, count)
    largest = Math.max(largest, count)
  }
  const groups = [...counts.keys()].sort()
  const spacing = 12 + Math.min(19, Math.sqrt(largest) * .52)
  const dense = groups.length > 18
  const outer = dense ? Math.sqrt(groups.length - 1) * spacing
    : groups.length > 1 ? Math.max(spacing, groups.length * spacing / 4.1) : 0
  const ordered = dense && counts.has('Coordination') ? ['Coordination', ...groups.filter(name => name !== 'Coordination')] : groups
  const palette = immersive ? immersiveColors : laneColors
  const lanes = ordered.map((name, index): Lane => {
    const angle = (dense ? index * Math.PI * (3 - Math.sqrt(5)) : index * Math.PI * 2 / groups.length) - Math.PI / 2
    const distance = dense ? Math.sqrt(index) * spacing : outer
    const count = counts.get(name)!
    const radius = immersive ? 4.2 + Math.min(14, Math.sqrt(count) * 1.14) : 3.8 + Math.min(8.8, Math.sqrt(count) * .36)
    return { name, color: palette[index % palette.length], radius,
      position: new Vector3(Math.cos(angle) * distance, 0, Math.sin(angle) * distance) }
  })
  const scale = separationScale(lanes)
  for (const lane of lanes) lane.position.multiplyScalar(scale)

  const byLane = new Map(lanes.map(lane => [lane.name, lane]))
  const points = new Map<string, Vector3>()
  for (const agent of roster) {
    const lane = byLane.get(agent.group)!
    const r = Math.sqrt(hash(agent.id + '/radius')) * lane.radius * (immersive ? 1 : .8)
    const a = hash(agent.id + '/angle') * Math.PI * 2 + (immersive ? r * .18 : 0)
    points.set(agent.id, new Vector3(
      lane.position.x + Math.cos(a) * r,
      2.2 + hash(agent.id + '/height') * (lane.radius * .53 + 1.8),
      lane.position.z + Math.sin(a) * r,
    ))
  }
  return { points, lanes, extent: outer * scale + spacing + laneGap, dense }
}

export function fitSwarmCamera(lanes: Lane[], target: Vector3, direction: Vector3, verticalFovRadians: number, aspect: number) {
  const vertical = Math.tan(verticalFovRadians / 2) * .92
  const horizontal = vertical * aspect
  const right = new Vector3(0, 1, 0).cross(direction).normalize()
  const up = new Vector3().crossVectors(direction, right)
  const offset = new Vector3()
  let distance = 0
  for (const lane of lanes) {
    const radius = Math.max(lane.radius * laneFootprintScale, 4.5) + .8
    const top = Math.max(6.4, lane.radius + .8) + .8
    for (const x of [-radius, radius]) {
      for (const z of [-radius, radius]) {
        for (const y of [0, top]) {
          offset.set(lane.position.x + x, y, lane.position.z + z).sub(target)
          const depth = offset.dot(direction)
          distance = Math.max(distance, depth + Math.max(Math.abs(offset.dot(right)) / horizontal, Math.abs(offset.dot(up)) / vertical))
        }
      }
    }
  }
  return distance
}
