import { z } from 'zod'
import { identifier } from '../kernel/spec.js'

export const finiteGame = z.strictObject({
  players: z.tuple([identifier, identifier]), strategies: z.tuple([z.array(identifier).min(1).max(32), z.array(identifier).min(1).max(32)]),
  payoffs: z.array(z.array(z.tuple([z.number().finite(), z.number().finite()])).min(1).max(32)).min(1).max(32),
}).superRefine((game, ctx) => {
  if (game.players[0] === game.players[1] || game.strategies.some(strategies => new Set(strategies).size !== strategies.length)) ctx.addIssue({ code: 'custom', message: 'Players and each player’s strategies must be distinct.' })
  if (game.payoffs.length !== game.strategies[0].length || game.payoffs.some(row => row.length !== game.strategies[1].length)) ctx.addIssue({ code: 'custom', message: 'Payoffs must have one row per first-player strategy and one column per second-player strategy.' })
})
export type FiniteGame = z.infer<typeof finiteGame>
export function analyzeGame(input: unknown) {
  const game = finiteGame.parse(input); const [rows, cols] = game.strategies; const p = game.payoffs
  const equilibria: { strategies: string[]; payoff: number[] }[] = []
  for (let i = 0; i < rows.length; i++) for (let j = 0; j < cols.length; j++) {
    if (rows.every((_, k) => p[k][j][0] <= p[i][j][0]) && cols.every((_, k) => p[i][k][1] <= p[i][j][1])) equilibria.push({ strategies: [rows[i], cols[j]], payoff: p[i][j] })
  }
  const strictlyDominant = [rows.filter((_, i) => rows.every((_, k) => i === k || cols.every((_, j) => p[i][j][0] > p[k][j][0]))),
    cols.filter((_, j) => cols.every((_, k) => j === k || rows.every((_, i) => p[i][j][1] > p[i][k][1])))]
  const guarantees = [rows.map((strategy, i) => ({ strategy, minimumPayoff: Math.min(...cols.map((_, j) => p[i][j][0])) })),
    cols.map((strategy, j) => ({ strategy, minimumPayoff: Math.min(...rows.map((_, i) => p[i][j][1])) }))]
  const maximin = guarantees.map(list => { const best = Math.max(...list.map(item => item.minimumPayoff)); return list.filter(item => item.minimumPayoff === best) })
  return { pureNashEquilibria: equilibria, strictlyDominant, pureMaximin: maximin,
    zeroSum: p.every(row => row.every(([a, b]) => Math.abs(a + b) <= 1e-9)),
    scope: 'Finite two-player, pure-strategy analysis of supplied payoffs. No mixed-strategy solver, empirical utility estimate, equilibrium enforcement, or general no-winning-strategy theorem.' }
}
export type EpistemicFormula = { op: 'atom'; name: string } | { op: 'not'; value: EpistemicFormula } | { op: 'and'; values: EpistemicFormula[] } | { op: 'or'; values: EpistemicFormula[] }
  | { op: 'knows'; agent: string; value: EpistemicFormula } | { op: 'common'; agents: string[]; value: EpistemicFormula }
const formula: z.ZodType<EpistemicFormula> = z.lazy(() => z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('atom'), name: identifier }), z.strictObject({ op: z.literal('not'), value: formula }),
  z.strictObject({ op: z.literal('and'), values: z.array(formula).min(1).max(32) }), z.strictObject({ op: z.literal('or'), values: z.array(formula).min(1).max(32) }),
  z.strictObject({ op: z.literal('knows'), agent: identifier, value: formula }),
  z.strictObject({ op: z.literal('common'), agents: z.array(identifier).min(1).max(32), value: formula }),
]))
export const epistemicModel = z.strictObject({
  worlds: z.array(z.strictObject({ id: identifier, facts: z.array(identifier).max(256) })).min(1).max(256),
  relations: z.record(identifier, z.array(z.tuple([identifier, identifier])).max(65536)), actual: identifier,
  // A bounded serialized formula is checked for depth before recursive schema parsing.
  query: z.unknown(),
})
export type EpistemicModel = z.infer<typeof epistemicModel>
export function epistemicFormula(input: unknown): EpistemicFormula {
  let nodes = 0
  const walk = (value: unknown, depth: number): void => {
    if (++nodes > 100000) throw new Error('Use at most 100,000 items in a knowledge formula.')
    if (depth > 32) throw new Error('Use at most 32 levels in a knowledge formula.')
    if (value && typeof value === 'object') for (const child of Object.values(value)) { if (Array.isArray(child)) for (const item of child) walk(item, depth + 1); else walk(child, depth + 1) }
  }; walk(input, 0)
  return formula.parse(input)
}
export function analyzeKnowledge(input: unknown) {
  const model = epistemicModel.parse(input)
  const query = epistemicFormula(model.query); const worlds = new Map(model.worlds.map(world => [world.id, new Set(world.facts)]))
  if (worlds.size !== model.worlds.length || !worlds.has(model.actual)) throw new Error('Use distinct worlds and an existing actual world.')
  if (Object.keys(model.relations).length > 32) throw new Error('Use at most 32 agents in an epistemic model.')
  for (const edges of Object.values(model.relations)) for (const [a, b] of edges) if (!worlds.has(a) || !worlds.has(b)) throw new Error('Accessibility edges must reference existing worlds.')
  const validateAgents = (value: EpistemicFormula): void => {
    if (value.op === 'knows' && !Object.hasOwn(model.relations, value.agent) || value.op === 'common' && value.agents.some(agent => !Object.hasOwn(model.relations, agent))) throw new Error('Every queried agent needs an explicit accessibility relation.')
    if ('value' in value) validateAgents(value.value)
    if ('values' in value) value.values.forEach(validateAgents)
  }; validateAgents(query)
  const adjacency = new Map<string, Map<string, Set<string>>>()
  let edgeCount = 0
  for (const [agent, edges] of Object.entries(model.relations)) {
    edgeCount += edges.length; if (edgeCount > 100000) throw new Error('Use at most 100,000 accessibility edges.')
    const graph = new Map<string, Set<string>>()
    for (const [from, to] of edges) { const next = graph.get(from) ?? new Set(); next.add(to); graph.set(from, next) }
    adjacency.set(agent, graph)
  }
  let evaluations = 0
  const memo = new WeakMap<EpistemicFormula, Map<string, boolean>>()
  const evaluate = (world: string, value: EpistemicFormula): boolean => {
    const cached = memo.get(value)?.get(world); if (cached !== undefined) return cached
    if (++evaluations > 1000000) throw new Error('The query exceeds the bounded model-checking work limit.')
    const compute = (): boolean => {
      if (value.op === 'atom') return worlds.get(world)!.has(value.name)
      if (value.op === 'not') return !evaluate(world, value.value)
      if (value.op === 'and') return value.values.every(item => evaluate(world, item))
      if (value.op === 'or') return value.values.some(item => evaluate(world, item))
      const agents = value.op === 'knows' ? [value.agent] : value.agents
      if (agents.some(agent => !adjacency.has(agent))) throw new Error('Every queried agent needs an explicit accessibility relation.')
      const reachable = new Set<string>(value.op === 'common' ? [world] : [])
      const frontier = [world]
      for (let i = 0; i < frontier.length; i++) {
        for (const agent of agents) for (const to of adjacency.get(agent)!.get(frontier[i]) ?? []) if (!reachable.has(to)) { reachable.add(to); if (value.op === 'common') frontier.push(to) }
      }
      return [...reachable].every(next => evaluate(next, value.value))
    }
    const result = compute(); const cache = memo.get(value) ?? new Map(); cache.set(world, result); memo.set(value, cache); return result
  }
  return { holds: evaluate(model.actual, query), worlds: model.worlds.map(world => ({ world: world.id, holds: evaluate(world.id, query) })),
    scope: 'Exact finite Kripke-model query over supplied facts and accessibility edges. Empty accessibility makes knowledge vacuously true; reflexivity is not assumed. This is a model check, not a guarantee about an LLM’s internal beliefs.' }
}
