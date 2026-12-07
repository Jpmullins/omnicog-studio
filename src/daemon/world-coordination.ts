import type { Society } from '../shared/society.js'
import type { WorldAgreement, WorldEvolutionState, WorldOffer, WorldParticipant } from "../shared/world-evolution.js"
import { availableWorldCapacity, worldAllocation } from "../shared/world-evolution.js"

export function worldRoster(graph: Society, state: Pick<WorldEvolutionState, 'legacyProfiles'>) {
  const nodes = new Map(graph.nodes.map(node => [node.id, node]))
  const profile = (id: string) => nodes.get(id)?.resources ?? state.legacyProfiles?.[id]
  const root = graph.nodes.find(node => !node.parentId)!.id
  const representatives = new Map<string, string>()
  const within = (actor: string, group: string) => {
    for (let current = nodes.get(actor); current; current = nodes.get(current.parentId ?? '')) if (current.id === group) return true
    return false
  }
  for (const actor of graph.nodes) if (actor.agent) {
    for (let current = actor.parentId; current; current = nodes.get(current)?.parentId) {
      if (!representatives.has(current)) representatives.set(current, actor.id)
    }
  }
  const participants: WorldParticipant[] = graph.nodes.flatMap(node => {
    const config = profile(node.id)
    if (!config?.demand) return []
    const delegate = config.representative
    const agentId = node.agent ? node.id : delegate ? (nodes.get(delegate)?.agent && within(delegate, node.id) ? delegate : undefined) : representatives.get(node.id)
    return [{ id: node.id, name: node.name, demand: config.demand, agentId }]
  })
  const specialists = graph.nodes.flatMap(node => {
    const savings = profile(node.id)?.specialistSavings
    return savings && node.agent && node.parentId === root ? [{ id: node.id, name: node.name, origin: root, savings }] : []
  })
  return { nodes, root, participants, specialists }
}

type Terms = Omit<WorldOffer, 'id' | 'graphRevision' | 'reason'>
export function coordinationChoices(roster: ReturnType<typeof worldRoster>, state: WorldEvolutionState) {
  const { participants, specialists } = roster
  const capacity = availableWorldCapacity(state)
  const current = worldAllocation(capacity, participants, state.agreements)
  const committed = new Set(state.agreements.flatMap(agreement => agreement.relief.map(item => item.id)))
  const claimants = participants.filter((actor, index) => actor.agentId && current.granted[index] < current.demand[index] && !committed.has(actor.id))
  const proposer = state.offer ? claimants.find(item => item.id === state.offer!.proposer) : claimants[state.attempts % claimants.length]
  if (!proposer?.agentId) return { current, choices: [] as Terms[] }
  const base = { proposer: proposer.id, proposerAgent: proposer.agentId }
  const choices: Terms[] = []
  if (state.laws.alliances && proposer.demand > 1) {
    for (const other of participants) {
      if (choices.length >= 6) break
      if (!other.agentId || other.agentId === proposer.agentId || other.demand <= 1 || committed.has(other.id)) continue
      const savings = state.laws.allianceSavings ?? 1
      choices.push({ ...base, kind: 'alliance', target: other.id, recipient: other.agentId,
        relief: [{ id: proposer.id, slots: Math.min(savings, proposer.demand - 1) }, { id: other.id, slots: Math.min(savings, other.demand - 1) }] })
    }
  }
  if (state.laws.appointments && proposer.id !== roster.root && !roster.nodes.get(proposer.id)?.agent && proposer.demand > 1) {
    for (const specialist of specialists) {
      if (choices.length >= 12) break
      if (specialist.id === proposer.agentId) continue
      choices.push({ ...base, kind: 'appointment', target: specialist.id, recipient: specialist.id, origin: specialist.origin,
        relief: [{ id: proposer.id, slots: Math.min(specialist.savings, proposer.demand - 1) }] })
    }
  }
  return { current, proposer, choices }
}

export function migrationAgreement(source: { kind: WorldAgreement['kind']; proposer: number; reason: string; expiresAt: number; acceptedBy: string },
  teams: { id: string; agentId: string }[], specialist: string, root: string): WorldAgreement {
  const proposer = teams[source.proposer], other = teams.find(team => team !== proposer)!
  const alliance = source.kind === 'alliance'
  return { id: 'legacy-agreement', kind: source.kind, proposer: proposer.id, proposerAgent: proposer.agentId,
    target: alliance ? other.id : specialist, recipient: alliance ? other.agentId : specialist,
    relief: alliance ? [{ id: proposer.id, slots: 1 }, { id: other.id, slots: 1 }] : [{ id: proposer.id, slots: 2 }],
    graphRevision: 0, reason: source.reason, expiresAt: source.expiresAt, acceptedBy: source.acceptedBy,
    ...(alliance ? { linkId: 'evolution-alliance' } : { origin: root }) }
}
