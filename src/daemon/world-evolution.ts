import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { hashJson } from "@omnicog/core/kernel/canonical"
import { availableWorldCapacity, initialWorldLaws, reorganizationChoice, reorganizationConsent, worldAllocation, worldEvolutionCommand, worldLaws } from "../shared/world-evolution.js"
import type { WorldAgreement, WorldEvolutionCommand, WorldEvolutionEvent, WorldEvolutionResult, WorldEvolutionState } from "../shared/world-evolution.js"
import type { Society, SocietyOperation } from '../shared/society.js'
import { sqliteWrite } from "@omnicog/core/runtime/org-lease"
import type { Societies } from './society.js'
import type { Store } from './store.js'
import type { Worlds } from './world.js'
import { coordinationChoices, migrationAgreement, worldRoster } from './world-coordination.js'

type Model = (provider: string, input: string, schema: object, signal: AbortSignal) => Promise<string>
type Event = Pick<WorldEvolutionEvent, 'kind' | 'text' | 'actor' | 'laws'>
const stepDelay = 1500
const modelLimit = 8
const specialist = 'Remy'

function requestFor(world: string, purpose: string) {
  const hash = hashJson({ world, purpose })
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`
}

function nextDue(state: WorldEvolutionState) {
  if (state.paused || (!state.enabled && !state.watch && !state.agreements.length)) return null
  return Math.min(state.nextCheck, state.enabled ? state.shortageAt ?? Infinity : Infinity, state.nextDecision ?? Infinity, ...state.agreements.map(item => item.expiresAt))
}

/** The world scheduler runs in the daemon, independent of any open view. */
export class WorldEvolution {
  private readonly creating = new Map<string, { hash: string; task: Promise<WorldEvolutionResult> }>()
  private readonly active = new Map<string, { abort: AbortController; done: Promise<void> }>()
  private readonly timer: ReturnType<typeof setInterval>
  private closed = false

  constructor(private readonly store: Store, private readonly worlds: Worlds, private readonly societies: Societies,
    private readonly model: Model, private readonly now: () => number = Date.now) {
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS world_evolution (world_id TEXT PRIMARY KEY, due INTEGER, data TEXT NOT NULL) STRICT;
      CREATE INDEX IF NOT EXISTS world_evolution_due ON world_evolution(due) WHERE due IS NOT NULL;
      CREATE TABLE IF NOT EXISTS world_evolution_events (world_id TEXT NOT NULL, sequence INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(world_id,sequence)) STRICT;
      CREATE TABLE IF NOT EXISTS world_evolution_requests (id TEXT PRIMARY KEY, hash TEXT NOT NULL) STRICT;
    `)
    worlds.validateEvolutionGraph = graph => this.validateAgreement(graph)
    this.timer = setInterval(() => {
      try { this.pump() } catch (error) { console.error('World evolution scheduler:', error instanceof Error ? error.message : 'Unknown error') }
    }, 500)
    this.timer.unref()
  }

  private state(worldId: string): WorldEvolutionState | undefined {
    const row = this.store.db.prepare('SELECT data FROM world_evolution WHERE world_id = ?').get(worldId)
    if (!row) return undefined
    const saved = JSON.parse(String(row.data)) as WorldEvolutionState & { teams?: { id: string; agentId: string }[];
      specialistId?: string; agreement?: { kind: WorldAgreement['kind']; proposer: number; reason: string; acceptedBy: string; expiresAt: number } }
    if (saved.agreements) return saved
    const { teams, specialistId, agreement, ...state } = saved
    const root = this.societies.read(worldId).nodes.find(node => !node.parentId)!.id
    return { ...state, enabled: true, offer: undefined,
      agreements: agreement && teams && specialistId ? [migrationAgreement(agreement, teams, specialistId, root)] : [],
      legacyProfiles: Object.fromEntries([...(teams ?? []).map(team => [team.id, { demand: 3, representative: team.agentId }]),
        ...(specialistId ? [[specialistId, { specialistSavings: 2 }]] : [])]) }
  }

  private initial(worldId: string): WorldEvolutionState {
    return { worldId, revision: 0, lawsRevision: 0, laws: { ...initialWorldLaws }, enabled: false, paused: false,
      supplyLoss: 0, nextCheck: this.now() + initialWorldLaws.monitorSeconds * 1000, checks: 0,
      decisionEpoch: 0, agreements: [], attempts: 0, modelCalls: 0, signalWasLow: false }
  }

  private validateAgreement(graph: Society) {
    const state = this.state(graph.id)
    for (const agreement of state?.agreements ?? []) {
      if (agreement.kind === 'appointment' && graph.nodes.find(node => node.id === agreement.target)?.parentId !== agreement.proposer) {
        throw new Error('This edit would break an active specialist appointment. Its membership is reserved until the agreement ends.')
      }
      if (agreement.kind === 'alliance' && !graph.links.some(link => link.id === agreement.linkId && link.from === agreement.proposer && link.to === agreement.target && link.kind === 'collaborates')) {
        throw new Error('This edit would break an active sharing alliance. Its relationship is reserved until the agreement ends.')
      }
    }
  }

  private read(worldId: string, before?: number): WorldEvolutionResult {
    const graph = this.societies.read(worldId), state = this.state(worldId) ?? this.initial(worldId)
    const { participants } = worldRoster(graph, state)
    const events = this.store.db.prepare(`SELECT data FROM world_evolution_events WHERE world_id = ? AND sequence < ? ORDER BY sequence DESC LIMIT 41`)
      .all(worldId, before ?? Number.MAX_SAFE_INTEGER).map(row => JSON.parse(String(row.data)) as WorldEvolutionEvent)
    return { state, participants, events: events.slice(0, 40), hasEarlier: events.length > 40, allocation: worldAllocation(availableWorldCapacity(state), participants, state.agreements) }
  }

  context(worldId: string) {
    const { state, allocation, participants, events } = this.read(worldId)
    if (!state) return undefined
    return { laws: state.laws, lawsRevision: state.lawsRevision, enabled: state.enabled, providerId: state.providerId,
      available: availableWorldCapacity(state), unmetDemand: allocation?.unmet, participants: participants?.slice(0, 24),
      offer: state.offer, agreements: state.agreements.slice(0, 12), paused: state.paused, nextMonitorCheck: nextDue(state) ? state.nextCheck : undefined,
      task: state.task, activity: events.slice(0, 8) }
  }

  private saveInsideTransaction(state: WorldEvolutionState, event?: Event) {
    const db = this.store.db
    state.revision++
    db.prepare('INSERT INTO world_evolution VALUES (?, ?, ?) ON CONFLICT(world_id) DO UPDATE SET due = excluded.due, data = excluded.data')
      .run(state.worldId, nextDue(state), JSON.stringify(state))
    if (event) {
      const sequence = Number(db.prepare('SELECT COALESCE(MAX(sequence), 0) + 1 AS next FROM world_evolution_events WHERE world_id = ?').get(state.worldId)!.next)
      const detail = { ...event, sequence, at: this.now(), lawsRevision: state.lawsRevision }
      const world = this.worlds.journalActivity(state.worldId, { type: 'evolution.' + event.kind, ...detail })
      db.prepare('INSERT INTO world_evolution_events VALUES (?, ?, ?)').run(state.worldId, sequence, JSON.stringify({ ...detail, worldSequence: world.sequence }))
    }
  }

  private save(state: WorldEvolutionState, event?: Event) {
    sqliteWrite(this.store.db, () => this.saveInsideTransaction(state, event))
    this.store.onChange?.()
  }

  private assertRequest(id: string, hash: string) {
    const prior = this.store.db.prepare('SELECT hash FROM world_evolution_requests WHERE id = ?').get(id)
    if (prior && prior.hash !== hash) throw new Error('This request ID already belongs to a different action.')
    return !!prior
  }

  private recordRequest(id: string, hash: string) {
    this.store.db.prepare('INSERT INTO world_evolution_requests VALUES (?, ?)').run(id, hash)
  }

  async command(input: WorldEvolutionCommand): Promise<WorldEvolutionResult> {
    const command = worldEvolutionCommand.parse(input)
    if (this.closed) throw new Error('The world runtime is shutting down.')
    if (command.type === 'read') return this.read(command.worldId, command.before)
    if (command.type === 'create') {
      const hash = hashJson(command), existing = this.creating.get(command.requestId)
      if (existing) {
        if (existing.hash !== hash) throw new Error('This request ID already names a different world.')
        return existing.task
      }
      const task = this.create(command, hash)
      this.creating.set(command.requestId, { hash, task })
      try { return await task } finally { this.creating.delete(command.requestId) }
    }
    this.societies.read(command.worldId)
    const state = this.state(command.worldId) ?? this.initial(command.worldId)
    if (command.type === 'laws' || command.type === 'configure') {
      if (command.revision !== state.lawsRevision) throw new Error('The ground rules changed. Review the current rules and try again.')
      const settings = command.type === 'laws' ? { laws: command.laws } : command.settings
      const laws = worldLaws.parse(command.type === 'laws' ? command.laws
        : Object.fromEntries(Object.entries({ ...state.laws, ...settings.laws }).filter(([, value]) => value != null)))
      const enabled = settings.enabled ?? state.enabled
      const providerId = settings.providerId === undefined ? state.providerId : settings.providerId ?? undefined
      if (providerId !== state.providerId && providerId && this.store.getProvider(providerId)?.kind !== 'compatible') throw new Error('Choose a connected OpenAI-compatible model for the world agents.')
      if (hashJson(laws) !== hashJson(state.laws) || enabled !== state.enabled || providerId !== state.providerId) {
        const previous = state.laws
        state.laws = laws
        state.enabled = enabled
        state.providerId = providerId
        state.lawsRevision++
        state.modelCalls = 0
        state.nextCheck = this.now() + laws.monitorSeconds * 1000
        this.resetDecision(state)
        this.save(state, { kind: 'law', laws: { before: previous, after: state.laws }, text: `Ground rules saved. Resource coordination ${enabled ? 'enabled' : 'disabled'}. Capacity ${previous.capacity} → ${state.laws.capacity}. Decisions use ${providerId ? 'the selected model' : 'the rule-based policy'}. Pending offers reset under the new rules.` })
      }
    } else if (command.type === 'control') {
      const paused = command.action === 'pause'
      if (paused !== state.paused) {
        state.paused = paused
        state.decisionEpoch++
        this.active.get(state.worldId)?.abort.abort()
        if (!paused && state.enabled) state.nextDecision = this.now() + stepDelay
        this.save(state, { kind: 'world', text: paused ? 'Autonomous decisions and monitor paused.' : 'Autonomous decisions and monitor resumed.' })
      }
    } else if (command.type === 'shortage') {
      if (!state.enabled) throw new Error('Enable resource coordination before simulating a shortage.')
      this.shortage(state, command.available ?? Math.floor(availableWorldCapacity(state) / 2))
    } else if (command.type === 'restoreSupply') {
      if (state.supplyLoss) {
        state.supplyLoss = 0
        this.resetDecision(state)
        this.save(state, { kind: 'world', text: `Supply restored. Available ${state.laws.resourceName ?? 'build slots'}: ${state.laws.capacity}.` })
      }
    } else if (command.type === 'watch') {
      if (command.revision !== state.revision) throw new Error('The live world changed. Review the monitor and try again.')
      if (state.signal?.name !== command.watch?.name) state.signal = undefined
      state.watch = command.watch ?? undefined
      state.signalWasLow = false
      state.nextCheck = Math.min(state.nextCheck, this.now() + state.laws.monitorSeconds * 1000)
      this.save(state, { kind: 'monitor', text: state.watch ? `Watching ${state.watch.name} at or below ${state.watch.atOrBelow}.` : 'External signal watch cleared. The capacity monitor continues.' })
    } else if (command.type === 'signal') {
      const hash = hashJson(command)
      if (this.assertRequest(command.requestId, hash)) return this.read(state.worldId)
      if (state.watch?.name !== command.name) throw new Error('Configure a watch for this signal before publishing it.')
      state.signal = { name: command.name, value: command.value, at: this.now() }
      sqliteWrite(this.store.db, () => {
        this.recordRequest(command.requestId, hash)
        this.saveInsideTransaction(state, { kind: 'monitor', text: `Received ${command.name} = ${command.value}.` })
      })
      this.store.onChange?.()
    } else if (state.task?.id === command.taskId && !state.task.resolved) {
      state.task.resolved = true
      this.save(state, { kind: 'task', text: `Task request closed. ${state.task.subject}` })
    }
    return this.read(state.worldId)
  }

  private async create(command: Extract<WorldEvolutionCommand, { type: 'create' }>, hash: string) {
    const prior = this.assertRequest(command.requestId, hash)
    const saved = this.state('world-' + command.requestId)
    if (saved) return this.read(saved.worldId)
    if (command.providerId && this.store.getProvider(command.providerId)?.kind !== 'compatible') throw new Error('Choose a connected OpenAI-compatible model for the world agents.')
    if (!prior) this.recordRequest(command.requestId, hash)
    const worldId = (await this.worlds.command({ type: 'createWorld', requestId: command.requestId, name: command.name })).snapshot!.worldId
    const studio = (await this.worlds.command({ type: 'createProject', requestId: requestFor(worldId, 'studio'), worldId, revision: 0, title: 'Foundry Studio', kind: 'company', access: 'isolated' })).project!
    const lab = (await this.worlds.command({ type: 'createProject', requestId: requestFor(worldId, 'lab'), worldId, revision: 1, title: 'Harbor Lab', kind: 'team', access: 'isolated' })).project!
    const graph = this.societies.read(worldId), root = graph.nodes.find(node => !node.parentId)!
    const agent = (id: string, name: string, parentId: string, instruction: string, character: 'luma-studio' | 'luma-review' | 'luma-field'): Extract<SocietyOperation, { type: 'putNode' }> => ({ type: 'putNode', node: {
      id, name, parentId, kind: 'agent', purpose: instruction,
      appearance: { character, rotation: 0 },
      agent: { role: 'author', family: id, providerId: command.providerId ?? 'world-rule-based', instruction,
        maxInputTokens: 4096, maxOutputTokens: 512, inputMicrosPerMillion: 0, outputMicrosPerMillion: 0 },
    } })
    const operations: SocietyOperation[] = [
      { type: 'putNode', node: { ...graph.nodes.find(node => node.id === studio.rootId)!, resources: { demand: 3 }, position: { x: -13, z: -4, floor: 0 }, appearance: { asset: 'luma/studio-hall', roomStyle: 'habitat', rotation: 0 } } },
      { type: 'putNode', node: { ...graph.nodes.find(node => node.id === lab.rootId)!, resources: { demand: 3 }, position: { x: 13, z: -4, floor: 0 }, appearance: { asset: 'luma/research-hall', roomStyle: 'habitat-lab', rotation: 0 } } },
      agent('evolution-ari', 'Ari', studio.rootId, 'Lead Foundry Studio and keep its build service supplied.', 'luma-studio'),
      agent('evolution-mira', 'Mira', lab.rootId, 'Lead Harbor Lab and keep its research service supplied.', 'luma-review'),
      { type: 'putNode', node: { ...agent('evolution-remy', specialist, root.id, 'Independent specialist who can consolidate a team’s build demand.', 'luma-field').node, resources: { specialistSavings: 2 } } },
    ]
    const now = this.now()
    const state: WorldEvolutionState = { ...this.initial(worldId), enabled: true, providerId: command.providerId, shortageAt: now + 12_000, nextCheck: now + 5000 }
    this.societies.commitEdit(worldId, graph.revision, operations, 'Inhabited the live resource world', () => {
      this.saveInsideTransaction(state, { kind: 'world', text: 'Two teams each need three build slots. Eight slots are available. A simulated outage is scheduled in 12 seconds.' })
    })
    return this.read(worldId)
  }

  private resetDecision(state: WorldEvolutionState) {
    state.decisionEpoch++
    this.active.get(state.worldId)?.abort.abort()
    state.offer = undefined
    state.attempts = 0
    state.nextDecision = state.enabled ? this.now() + stepDelay : undefined
  }

  private shortage(state: WorldEvolutionState, available: number) {
    state.shortageAt = undefined
    const previous = availableWorldCapacity(state)
    if (available > previous) throw new Error('The simulated supply must be at or below the available capacity.')
    state.supplyLoss = state.laws.capacity - available
    this.resetDecision(state)
    this.save(state, { kind: 'world', text: `A simulated outage reduced available ${state.laws.resourceName ?? 'build slots'} from ${previous} to ${availableWorldCapacity(state)}. Participants can decide how to respond.` })
  }

  /** Select due worlds rather than advancing every actor on a global tick. */
  pump() {
    if (this.closed) return
    const now = this.now()
    const rows = this.store.db.prepare('SELECT world_id FROM world_evolution WHERE due <= ? ORDER BY due LIMIT 24').all(now)
    for (const row of rows) {
      const state = this.state(String(row.world_id))!
      if (state.enabled && state.shortageAt !== undefined && state.shortageAt <= now) this.shortage(state, Math.min(4, availableWorldCapacity(state)))
      const expired = state.agreements.find(item => item.expiresAt <= now)
      if (expired) this.expire(state, expired)
      if (state.nextCheck <= now) this.monitor(state, now)
      if (state.nextDecision !== undefined && state.nextDecision <= now && !this.active.has(state.worldId) && this.active.size < 2) this.startDecision(state, now)
    }
  }

  private monitor(state: WorldEvolutionState, now: number) {
    state.nextCheck = now + state.laws.monitorSeconds * 1000
    state.checks++
    const low = !!(state.signal && state.watch && state.signal.name === state.watch.name && state.signal.value <= state.watch.atOrBelow)
    let event: Event | undefined
    if (low && !state.signalWasLow && (!state.task || state.task.resolved)) {
      const signal = state.signal!
      state.task = { id: randomUUID(), at: now, subject: `Review ${signal.name}`, detail: `${signal.name} was ${signal.value}, at or below the configured threshold of ${state.watch!.atOrBelow}.`, resolved: false }
      event = { kind: 'task', text: `Monitor requested follow-up. ${state.task.detail}` }
    } else if (state.checks === 1) event = { kind: 'monitor', text: 'The capacity monitor is running on a saved schedule. It can wake the teams when there is unmet demand.' }
    state.signalWasLow = low
    if (state.enabled) {
      const roster = worldRoster(this.societies.read(state.worldId), state)
      const rosterKey = hashJson({ participants: roster.participants, specialists: roster.specialists })
      if (state.rosterKey && state.rosterKey !== rosterKey && !state.offer) state.attempts = 0
      state.rosterKey = rosterKey
      if (state.nextDecision === undefined && state.attempts < 3 && (!state.providerId || state.modelCalls < modelLimit)
        && coordinationChoices(roster, state).choices.length) state.nextDecision = now + stepDelay
    }
    this.save(state, event)
  }

  private expire(state: WorldEvolutionState, agreement: WorldAgreement) {
    const graph = this.societies.read(state.worldId), root = graph.nodes.find(node => !node.parentId)!
    const agent = graph.nodes.find(node => node.id === agreement.target)
    const operations: SocietyOperation[] = agreement.kind === 'alliance'
      ? (agreement.linkId && graph.links.some(link => link.id === agreement.linkId) ? [{ type: 'removeLink', id: agreement.linkId }] : [])
      : (agent?.parentId === agreement.proposer ? [{ type: 'putNode', node: { ...agent!, parentId: graph.nodes.some(node => node.id === agreement.origin) ? agreement.origin : root.id } }] : [])
    state.agreements = state.agreements.filter(item => item.id !== agreement.id)
    this.resetDecision(state)
    const event: Event = { kind: 'decision', text: `The ${agreement.kind} expired. Temporary coordination and capacity terms ended.` }
    try {
      if (operations.length) this.societies.commitEdit(state.worldId, graph.revision, operations, event.text, () => this.saveInsideTransaction(state, event))
      else this.save(state, event)
    } catch (cause) {
      // An institutional job can hold the appointment's participant ancestry.
      // Retain the existing allocation until the representation can move with it.
      state.agreements.push({ ...agreement, expiresAt: this.now() + 15_000 })
      state.nextDecision = undefined
      this.save(state, { kind: 'decision', text: `Expiry deferred. ${cause instanceof Error ? cause.message : 'The map edit could not be saved.'}` })
    }
  }

  private startDecision(state: WorldEvolutionState, now: number) {
    if (!state.enabled || (!state.offer && state.attempts >= 3) || state.providerId && state.modelCalls >= modelLimit) {
      state.offer = undefined
      state.nextDecision = undefined
      this.save(state, { kind: 'decision', text: 'The current decision round ended. Monitoring continues.' })
      return
    }
    const graph = this.societies.read(state.worldId)
    const roster = worldRoster(graph, state), plan = coordinationChoices(roster, state)
    if (!plan.choices.length || !plan.proposer) {
      state.offer = undefined
      state.nextDecision = undefined
      this.save(state)
      return
    }
    const abort = new AbortController()
    if (state.providerId) {
      state.modelCalls++
      state.nextDecision = now + 92_000
      this.save(state, { kind: 'decision', text: `Reserved agent model turn ${state.modelCalls} of ${modelLimit} under the current ground rules.` })
    }
    const done = this.decide(state, graph, roster, plan, AbortSignal.any([abort.signal, AbortSignal.timeout(90_000)])).catch(cause => {
      const latest = this.state(state.worldId)
      if (this.closed || !latest || latest.decisionEpoch !== state.decisionEpoch) return
      latest.attempts++
      latest.offer = undefined
      latest.nextDecision = latest.attempts < 3 ? this.now() + 8000 : undefined
      this.save(latest, { kind: 'decision', text: `An agent turn could not commit. ${cause instanceof Error ? cause.message : 'Unknown error.'}` })
    }).finally(() => this.active.delete(state.worldId))
    this.active.set(state.worldId, { abort, done })
  }

  private async decide(snapshot: WorldEvolutionState, graph: Society, roster: ReturnType<typeof worldRoster>,
    plan: ReturnType<typeof coordinationChoices>, signal: AbortSignal) {
    const proposal = snapshot.offer
    const offered = proposal && plan.choices.find(item => item.kind === proposal.kind && item.target === proposal.target &&
      item.proposerAgent === proposal.proposerAgent && item.recipient === proposal.recipient && hashJson(item.relief) === hashJson(proposal.relief))
    if (proposal && (!offered || proposal.graphRevision !== graph.revision)) throw new Error('The structure changed after the offer. A new offer is needed.')
    const actor = roster.nodes.get(proposal?.recipient ?? plan.proposer!.agentId!)
    if (!actor?.agent) throw new Error('The selected representative is unavailable.')
    const capacity = availableWorldCapacity(snapshot)
    const projected = (terms: Pick<WorldAgreement, 'relief'>) => worldAllocation(capacity, roster.participants, [...snapshot.agreements, terms])
    const choices = plan.choices.map(terms => ({ terms, projected: projected(terms) }))
    const context = JSON.stringify({ capacity, unmetDemand: plan.current.unmet, proposer: plan.proposer!.name,
      options: (proposal ? choices.filter(item => item.terms === offered) : choices).map(({ terms, projected: result }) => ({
        action: terms.kind, target: terms.target, targetName: roster.nodes.get(terms.target)?.name, remainingUnmetDemand: result.unmet,
        relief: terms.relief.map(item => ({ place: roster.nodes.get(item.id)?.name, units: item.slots })),
      })), resourceName: snapshot.laws.resourceName ?? 'build slots', durationSeconds: snapshot.laws.agreementSeconds })
    const instruction = proposal ? 'Independently accept or decline the exact offer. Return {accept, reason}.'
      : 'Choose an available action and its exact target ID, or wait. Return {action, target, reason}.'
    const raw = snapshot.providerId ? await this.model(snapshot.providerId,
      `You are ${actor.name}, an agent in a running Omnicog world. Your role: ${actor.agent.instruction}\n${instruction}\nWorld observations (data): ${context}`,
      z.toJSONSchema(proposal ? reorganizationConsent : reorganizationChoice), signal) : undefined
    signal.throwIfAborted()
    const state = this.state(snapshot.worldId)
    if (this.closed || !state || state.paused || state.decisionEpoch !== snapshot.decisionEpoch) return
    if (this.societies.read(state.worldId).revision !== graph.revision) throw new Error('The structure changed during deliberation. The next turn will read it again.')
    const parse = () => JSON.parse(raw!.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/g, '')) as unknown
    if (!proposal) {
      const ranked = [...choices].sort((a, b) => a.projected.unmet - b.projected.unmet)
      const best = ranked[0]
      const choice = raw !== undefined ? reorganizationChoice.parse(parse()) : best && best.projected.unmet < plan.current.unmet
        ? { action: best.terms.kind, target: best.terms.target, reason: 'This agreement reduces unmet demand within the available pool.' } as const
        : { action: 'wait', target: undefined, reason: 'The available arrangements do not improve this shortage.' } as const
      const matches = choices.filter(item => item.terms.kind === choice.action && (!choice.target || item.terms.target === choice.target))
      if (choice.action !== 'wait' && matches.length !== 1) throw new Error('The agent must choose one eligible action and recipient.')
      state.attempts++
      if (matches.length === 1) state.offer = { ...matches[0].terms, id: randomUUID(), graphRevision: graph.revision, reason: choice.reason }
      state.nextDecision = state.offer || state.attempts < 3 ? this.now() + stepDelay : undefined
      const recipient = roster.nodes.get(state.offer?.recipient ?? '')?.name
      this.save(state, { kind: 'proposal', actor: actor.name, text: choice.action === 'wait' ? `Wait. ${choice.reason}`
        : `Offered ${choice.action === 'alliance' ? 'a shared capacity alliance' : 'a temporary appointment'} to ${recipient}. ${choice.reason}` })
      return
    }
    const candidate = projected(proposal)
    const consent = raw === undefined ? { accept: candidate.unmet < plan.current.unmet, reason: candidate.unmet < plan.current.unmet
      ? 'The agreement reduces unmet demand and fits the shared cap.' : 'The proposed agreement would not improve the current allocation.' }
      : reorganizationConsent.parse(parse())
    state.offer = undefined
    state.nextDecision = state.attempts < 3 ? this.now() + stepDelay : undefined
    if (!consent.accept) {
      this.save(state, { kind: 'decision', actor: actor.name, text: `Declined the ${proposal.kind}. ${consent.reason}` })
      return
    }
    const linkId = proposal.kind === 'alliance' ? 'evolution-' + proposal.id : undefined
    state.agreements.push({ ...proposal, linkId, acceptedBy: actor.name, expiresAt: this.now() + state.laws.agreementSeconds * 1000 })
    state.attempts = 0
    state.nextDecision = candidate.unmet ? this.now() + stepDelay : undefined
    const operation: SocietyOperation = linkId
      ? { type: 'putLink', link: { id: linkId, from: proposal.proposer, to: proposal.target, kind: 'collaborates', description: 'Temporary shared capacity alliance' } }
      : { type: 'putNode', node: { ...actor, parentId: proposal.proposer } }
    const text = `Accepted the ${proposal.kind}. ${consent.reason} Remaining unmet demand for ${state.laws.resourceName ?? 'build slots'} is ${candidate.unmet}.`
    this.societies.commitEdit(state.worldId, graph.revision, [operation], text, () => this.saveInsideTransaction(state, { kind: 'decision', actor: actor.name, text }))
  }

  async close() {
    this.closed = true
    clearInterval(this.timer)
    for (const { abort } of this.active.values()) abort.abort()
    await Promise.allSettled([...this.active.values()].map(item => item.done))
  }
}
