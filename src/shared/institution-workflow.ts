import { hashJson } from '../kernel/canonical.js'
import { usageKeys, zeroUsage } from '../kernel/spec.js'
import type { Usage } from '../kernel/spec.js'
import { ancestry } from './institutional-graph.js'
import type { InstitutionalGraph } from './institutional-graph.js'
import { institutionProgram, workflowComposition } from './institution-program.js'
import type { InstitutionProgram, ProgramRun, ProgramSummary, WorkflowComposition } from './institution-program.js'

type Step = InstitutionProgram['steps'][number]
type Expansion = { steps: Step[]; roots: string[]; terminals: string[] }

/** Captures a bounded hierarchy as one controller DAG of independently journaled
 * decisions. Dependencies enter at roots and leave through terminal decisions;
 * internal reports are never implicitly exposed at a workflow boundary.
 */
export function compileInstitutionWorkflow(society: InstitutionalGraph, target: string): { definition: InstitutionProgram; composition?: WorkflowComposition } {
  const nodes = new Map(society.nodes.map(node => [node.id, node]))
  const root = nodes.get(target)?.program
  if (!root) throw new Error('Configure a workflow on this place before starting it.')
  const nested = root.steps.some(step => step.invoke)
  const groups: WorkflowComposition['groups'] = [], units: WorkflowComposition['units'] = []
  const chain = new Set<string>()
  let unitCount = 0
  const contains = (owner: string, child: string) => ancestry(society, child).some(node => node.id === owner)
  function expand(owner: string, path: string[], parents: WorkflowComposition['units'][number]['path'], objectives: string[], budget?: Usage): Expansion {
    if (chain.has(owner)) throw new Error('Workflow invocations cannot contain a cycle.')
    if (parents.length >= 32 || groups.length >= 256) throw new Error('Use at most 32 workflow levels and 256 workflow groups per launch.')
    const program = nodes.get(owner)?.program
    if (!program) throw new Error(`${nodes.get(owner)?.name ?? owner} needs a configured workflow before it can be invoked.`)
    chain.add(owner)
    const group = { id: 'group-' + hashJson(path), target: owner, name: program.name, parallelUnits: program.parallelUnits,
      ...(parents.length && { parent: parents.at(-1)!.group, branch: parents.at(-1)!.branch }),
      ...(budget && { budget }), units: [] as string[], terminals: [] as string[] }
    groups.push(group)
    const branches = new Map<string, Expansion>()
    for (const step of program.steps) {
      if (!contains(owner, step.target)) throw new Error('Every workflow unit or invocation must belong to the place running that workflow.')
      const branchPath = [...parents, { group: group.id, branch: step.id }]
      if (step.invoke) branches.set(step.id, expand(step.target, [...path, step.id], branchPath, [...objectives, step.objective], step.budget))
      else {
        if (++unitCount > 256) throw new Error('A composed workflow can contain at most 256 unit decisions. Split it into separate launches.')
        const id = nested ? 'unit-' + hashJson([...path, step.id]) : step.id
        const objective = objectives.length ? [...objectives.map(value => `Workflow objective: ${value}`), `Unit objective: ${step.objective}`].join('\n\n') : step.objective
        if (objective.length > 12000) throw new Error('Combined workflow objectives exceed 12,000 characters. Shorten the invocation or unit objectives.')
        const leaf = { ...step, id, objective, after: [] }
        units.push({ id, step: step.id, callsPerUnit: program.callsPerUnit, path: branchPath })
        branches.set(step.id, { steps: [leaf], roots: [id], terminals: [id] })
      }
    }
    const depended = new Set(program.steps.flatMap(step => step.after.map(edge => edge.step)))
    for (const step of program.steps) {
      const branch = branches.get(step.id)!
      const entry = new Set(branch.roots)
      const incoming = step.after.flatMap(edge => branches.get(edge.step)!.terminals.map(source => ({ ...edge, step: source })))
      for (const leaf of branch.steps) if (entry.has(leaf.id)) leaf.after.push(...incoming)
    }
    const result = { steps: [...branches.values()].flatMap(branch => branch.steps),
      roots: program.steps.filter(step => !step.after.length).flatMap(step => branches.get(step.id)!.roots),
      terminals: program.steps.filter(step => !depended.has(step.id)).flatMap(step => branches.get(step.id)!.terminals) }
    group.units = result.steps.map(step => step.id); group.terminals = result.terminals
    chain.delete(owner)
    return result
  }
  const expanded = expand(target, [target], [], [])
  // Check every resulting disclosure edge at its real sending/receiving scopes.
  for (const step of expanded.steps) for (const edge of step.after.filter(edge => edge.share !== 'none')) {
    const source = expanded.steps.find(item => item.id === edge.step)!
    const from = new Set(ancestry(society, source.target).map(node => node.id)), to = new Set(ancestry(society, step.target).map(node => node.id))
    if (!society.links.some(link => link.kind === 'communicates' && from.has(link.from) && to.has(link.to))) throw new Error(`Add an explicit communication relationship from ${source.target} to ${step.target} before sharing a handoff.`)
  }
  const definition = institutionProgram.parse({ ...root, steps: expanded.steps })
  return { definition, ...(nested && { composition: workflowComposition.parse({ groups, units }) }) }
}

export function checkWorkflowAllocations(composition: WorkflowComposition | undefined, allocations: ReadonlyMap<string, Usage>) {
  for (const group of composition?.groups ?? []) if (group.budget) {
    const sum = { ...zeroUsage }
    for (const id of group.units) for (const key of usageKeys) sum[key] += allocations.get(id)![key]
    if (usageKeys.some(key => sum[key] > group.budget![key])) throw new Error(`${group.name}: nested unit allocations exceed the invocation budget. Set smaller unit budgets or revise the requested workflow allocation.`)
  }
}

/** Limits concurrently active direct branches at every enclosing workflow level.
 * An already active child workflow occupies one parent branch, even while its
 * own permitted unit decisions run concurrently.
 */
export function canStartWorkflowUnit(program: Pick<ProgramRun, 'definition' | 'composition' | 'steps'>, stepId: string, activeRuns: ReadonlySet<string>) {
  const active = new Set(program.steps.filter(step => activeRuns.has(step.runId)).map(step => step.id))
  if (!program.composition) return active.size < program.definition.parallelUnits
  const unit = program.composition.units.find(unit => unit.id === stepId)!
  return unit.path.every(({ group, branch }) => {
    const started = new Set(program.composition!.units.filter(unit => active.has(unit.id)).flatMap(unit => unit.path.filter(entry => entry.group === group).map(entry => entry.branch)))
    return started.has(branch) || started.size < program.composition!.groups.find(item => item.id === group)!.parallelUnits
  })
}

export function summarizeWorkflowGroups(program: ProgramSummary): ProgramSummary['groups'] {
  return program.composition?.groups.map(group => {
    const statuses = group.units.map(id => program.steps.find(step => step.id === id)!.status)
    const status = statuses.every(status => status === 'complete') ? 'complete'
      : statuses.includes('running') ? 'running'
      : statuses.includes('awaiting-adjudication') ? 'awaiting-adjudication'
      : statuses.includes('paused') ? 'paused'
      : statuses.some(status => ['failed', 'budget-breached', 'skipped'].includes(status)) ? 'failed'
      : statuses.every(status => status === 'canceled') ? 'canceled' : 'queued'
    return { id: group.id, target: group.target, name: group.name, parent: group.parent, status }
  })
}
