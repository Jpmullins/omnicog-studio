import { hashJson } from './canonical.js'
import type { ReorganizationPlan } from './events.js'
import type { OrgState } from './reducer.js'
import { usageKeys } from './spec.js'
import type { OrgSpec } from './spec.js'

export function verifyFutureSpecification(source: OrgSpec, target: OrgSpec, closedPhases: number) {
  const frozen = source.phases.slice(0, closedPhases)
  if (target.id !== source.id || target.phases.length <= closedPhases
    || hashJson(frozen) !== hashJson(target.phases.slice(0, closedPhases))) {
    throw new Error('Preserve the organization, the completed phases, and a remaining phase.')
  }
  const participated = new Set(frozen.flatMap(phase => phase.participants))
  const replacements = new Map(target.roles.map(role => [role.id, role]))
  if (source.roles.some(role => participated.has(role.id) && hashJson(role) !== hashJson(replacements.get(role.id) ?? null))) {
    throw new Error('The future specification cannot change roles whose work it inherits.')
  }
}

export function validateReorganizationPlan(initial: OrgSpec, plan: ReorganizationPlan) {
  if (plan.maximumChanges > plan.rules.length || new Set(plan.rules.map(rule => rule.id)).size !== plan.rules.length) {
    throw new Error('Set a feasible reorganization limit and unique rule IDs.')
  }
  const initialHash = hashJson(initial)
  const catalog = new Map([[initialHash, initial]])
  const bindings = new Map(initial.roles.map(role => [role.id, hashJson(role)]))
  for (const rule of plan.rules) {
    const target = hashJson(rule.spec)
    if (rule.from === target || rule.compilation.specHash !== target) throw new Error('Pin a distinct, compiled target for each reorganization rule.')
    catalog.set(target, rule.spec)
    for (const role of rule.spec.roles) {
      const binding = hashJson(role)
      const known = bindings.get(role.id)
      if (known && known !== binding) throw new Error('Use a new role ID for a changed role definition.')
      bindings.set(role.id, binding)
    }
  }

  const reachable = new Map<string, Map<number, number>>([[initialHash, new Map([[0, 0]])]])
  const boundaries = plan.rules.map(rule => {
    const source = catalog.get(rule.from)
    if (!source) throw new Error('A reorganization source is outside the pinned charter catalog.')
    const index = source.phases.findIndex(phase => phase.id === rule.afterPhase)
    if (index < 0 || index + 1 === source.phases.length) throw new Error('Choose a nonterminal phase boundary in the source charter.')
    const trigger = rule.trigger
    if (trigger.kind === 'disagreement' && (source.phases[index].kind !== 'review' || 2 * trigger.minimumPerSide > source.phases[index].participants.length)) {
      throw new Error('A disagreement rule requires enough reviewers for both sides.')
    }
    if (trigger.kind === 'budget-burn' && (!source.budget[trigger.unit] || trigger.plannedBasisPoints + trigger.excessBasisPoints > 10_000)) {
      throw new Error('A budget-burn trigger requires a positive budget and a threshold within it.')
    }
    verifyFutureSpecification(source, rule.spec, index + 1)
    if (hashJson(source.adjudication) !== hashJson(rule.spec.adjudication) || usageKeys.some(unit => rule.spec.budget[unit] > source.budget[unit])) {
      throw new Error('A reorganization must retain the adjudication policy and stay within the source budget.')
    }
    if (hashJson(source.viability ?? null) !== hashJson(rule.spec.viability ?? null)) {
      throw new Error('A reorganization must retain the viability policy.')
    }
    return { rule, index }
  })
  // Phase numbers strictly increase even when the active charter changes. Check reachability in that order.
  for (const { rule, index } of boundaries.sort((a, b) => a.index - b.index)) {
    const paths = reachable.get(rule.from)
    const best = Math.min(...[...(paths ?? [])].flatMap(([opensAt, changes]) => opensAt <= index ? [changes] : []))
    if (best >= plan.maximumChanges) throw new Error('A reorganization rule is unreachable within the charter and change limit.')
    const target = rule.compilation.specHash
    const next = reachable.get(target) ?? new Map()
    next.set(index + 1, Math.min(best + 1, next.get(index + 1) ?? Infinity))
    reachable.set(target, next)
  }
}

export function nextReorganization(state: OrgState) {
  const plan = state.reorganization
  const phase = state.spec.phases[state.phase]
  if (state.status !== 'running' || !plan || state.reorganizationHistory.length >= plan.maximumChanges
    || state.phase + 1 >= state.spec.phases.length) return undefined
  const outcomes = state.outcomes.filter(outcome => outcome.phase === state.phase)
  if (phase.kind === 'draft' && outcomes.every(({ outcome }) => outcome.kind === 'failure')) return undefined
  return plan.rules.find(({ from, afterPhase, spec, trigger }) => {
    if (from !== state.specHash || afterPhase !== phase.id || usageKeys.some(unit => state.spent[unit] > spec.budget[unit])) return false
    if (trigger.kind === 'budget-burn') {
      return state.spent[trigger.unit] * 10_000 >= (trigger.plannedBasisPoints + trigger.excessBasisPoints) * state.spec.budget[trigger.unit]
    }
    const votes = outcomes.flatMap(({ outcome }) => outcome.kind === 'assessment' ? [outcome.verdict] : [])
    return votes.filter(vote => vote === 'approve').length >= trigger.minimumPerSide
      && votes.filter(vote => vote === 'reject').length >= trigger.minimumPerSide
  })
}
