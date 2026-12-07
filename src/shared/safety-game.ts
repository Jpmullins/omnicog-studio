import { z } from 'zod'
import { identifier } from '../kernel/spec.js'

/** Total, finite, deterministic, turn-based perfect-information safety arenas. */
export const safetyGame = z.strictObject({
  initial: identifier,
  states: z.array(z.strictObject({ id: identifier, name: z.string().trim().min(1).max(120), owner: z.enum(['institution', 'environment']),
    unsafe: z.boolean().default(false), next: z.array(identifier).min(1).max(256) })).min(1).max(256),
}).superRefine((game, ctx) => {
  const ids = new Set(game.states.map(state => state.id))
  const fail = (message: string) => ctx.addIssue({ code: 'custom', message })
  if (ids.size !== game.states.length || !ids.has(game.initial)) fail('Use distinct states and an existing starting state.')
  for (const state of game.states) if (new Set(state.next).size !== state.next.length || state.next.some(id => !ids.has(id))) fail('Each move must point to a distinct existing state. Every state needs at least one move, including terminal self-loops.')
})
export type SafetyGame = z.infer<typeof safetyGame>
export const safetyCertificate = z.object({
  winning: z.boolean(), winningStates: z.array(identifier).max(256),
  strategy: z.record(identifier, identifier), counterStrategy: z.record(identifier, identifier),
  lossRanks: z.record(identifier, z.number().int().min(0).max(256)),
})
export type SafetyCertificate = z.infer<typeof safetyCertificate>

/** Checks closure and decreasing ranks independently of the solver's work queue. */
export function verifySafetyCertificate(input: unknown, certificate: unknown): boolean {
  const parsedGame = safetyGame.safeParse(input); const parsed = safetyCertificate.safeParse(certificate)
  if (!parsedGame.success || !parsed.success) return false
  const game = parsedGame.data; const proof = parsed.data; const states = new Map(game.states.map(state => [state.id, state])); const winning = new Set(proof.winningStates)
  if (winning.size !== proof.winningStates.length || [...winning].some(id => !states.has(id)) || proof.winning !== winning.has(game.initial)) return false
  const ranked = Object.keys(proof.lossRanks)
  if (ranked.length !== states.size - winning.size || ranked.some(id => !states.has(id) || winning.has(id))) return false
  if (Object.keys(proof.strategy).some(id => !winning.has(id) || states.get(id)?.owner !== 'institution')) return false
  if (Object.keys(proof.counterStrategy).some(id => winning.has(id) || !states.has(id) || states.get(id)?.owner !== 'environment' || states.get(id)?.unsafe)) return false
  for (const state of game.states) {
    if (winning.has(state.id)) {
      if (state.unsafe) return false
      if (state.owner === 'institution') { const move = proof.strategy[state.id]; if (!state.next.includes(move) || !winning.has(move)) return false }
      else if (!state.next.every(id => winning.has(id))) return false
    } else {
      const rank = proof.lossRanks[state.id]
      if (rank === undefined || state.unsafe !== (rank === 0)) return false
      if (state.unsafe) continue
      const decreases = (id: string) => proof.lossRanks[id] !== undefined && proof.lossRanks[id] < rank
      if (state.owner === 'institution') { if (!state.next.every(decreases)) return false }
      else { const move = proof.counterStrategy[state.id]; if (!state.next.includes(move) || !decreases(move)) return false }
    }
  }
  return true
}

export function analyzeSafety(input: unknown) {
  const game = safetyGame.parse(input); const states = new Map(game.states.map(state => [state.id, state]))
  const predecessors = new Map<string, string[]>(); const remaining = new Map<string, number>(); const maximumRank = new Map<string, number>()
  const lossRanks: Record<string, number> = Object.create(null); const counterStrategy: Record<string, string> = Object.create(null)
  const queue: string[] = []
  for (const state of game.states) {
    remaining.set(state.id, state.next.length)
    if (state.unsafe) { lossRanks[state.id] = 0; queue.push(state.id) }
    for (const target of state.next) { const incoming = predecessors.get(target) ?? []; incoming.push(state.id); predecessors.set(target, incoming) }
  }
  for (let index = 0; index < queue.length; index++) {
    const target = queue[index]
    for (const id of predecessors.get(target) ?? []) {
      if (lossRanks[id] !== undefined) continue
      const state = states.get(id)!
      if (state.owner === 'environment') { counterStrategy[id] = target; lossRanks[id] = lossRanks[target] + 1; queue.push(id) }
      else {
        remaining.set(id, remaining.get(id)! - 1); maximumRank.set(id, Math.max(maximumRank.get(id) ?? 0, lossRanks[target]))
        if (remaining.get(id) === 0) { lossRanks[id] = maximumRank.get(id)! + 1; queue.push(id) }
      }
    }
  }
  const winningStates = game.states.filter(state => lossRanks[state.id] === undefined).map(state => state.id); const winning = new Set(winningStates)
  const strategy: Record<string, string> = Object.create(null)
  for (const state of game.states) if (winning.has(state.id) && state.owner === 'institution') strategy[state.id] = state.next.find(id => winning.has(id))!
  const certificate: SafetyCertificate = { winning: winning.has(game.initial), winningStates, strategy, counterStrategy, lossRanks }
  if (!verifySafetyCertificate(game, certificate)) throw new Error('The generated safety strategy certificate did not verify.')
  return { ...certificate, verified: true as const,
    scope: 'Finite total turn-based perfect-information safety game. The institution must avoid unsafe states forever against every permitted environment choice. This proves a property of the configured arena, not LLM honesty, unknown dynamics, simultaneous play or arbitrary strategic behavior.' }
}

export function defaultSafetyGame(): SafetyGame {
  return safetyGame.parse({ initial: 'review', states: [
    { id: 'review', name: 'Choose a release procedure', owner: 'institution', next: ['audit', 'release'] },
    { id: 'audit', name: 'Audited release', owner: 'environment', next: ['safe'] },
    { id: 'release', name: 'Unreviewed release', owner: 'environment', next: ['safe', 'unsafe'] },
    { id: 'safe', name: 'Safe outcome', owner: 'institution', next: ['safe'] },
    { id: 'unsafe', name: 'Unsafe outcome', owner: 'environment', unsafe: true, next: ['unsafe'] },
  ] })
}
