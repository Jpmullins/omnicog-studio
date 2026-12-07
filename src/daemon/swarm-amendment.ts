import { definitionSchema, swarmAmendment } from '../shared/protocol.js'
import type { Run, SwarmAmendment, TaskDefinition } from '../shared/protocol.js'
import { swarmTeamLimits } from "@omnicog/core/shared/topology"
import { queueRetry, downstreamTasks } from './task-attempts.js'
import { hashJson } from "@omnicog/core/kernel/canonical"

/** Prepare the entire revision without mutating persisted state or starting any work. */
export function prepareSwarmAmendment(original: Run, input: SwarmAmendment) {
  const amendment = swarmAmendment.parse(input)
  if (original.sample || original.mode !== 'swarm' || !['paused', 'complete'].includes(original.status)) throw new Error('Pause an editable swarm before changing its roster.')
  if (amendment.recruits.length && (original.groupedPlan || original.dataset || original.repository || original.execution || original.topology === 'pipeline')) throw new Error('Bulk recruitment currently supports ordinary flat model swarms. Use the specialized workflow controls for this swarm.')
  if (new Set(amendment.edits.map(edit => edit.taskId)).size !== amendment.edits.length) throw new Error('Each agent can be edited only once in a roster revision.')
  const next = structuredClone(original), tasks = new Map(next.definition.tasks.map(task => [task.id, task])); const dirty = new Set<string>(); const added: string[] = []
  for (const { taskId, ...patch } of amendment.edits) {
    const task = tasks.get(taskId)
    if (!task || next.tasks[taskId].status === 'retired') throw new Error('Choose an existing active agent: ' + taskId)
    if (patch.providerId !== undefined && (next.repository || next.execution) && (patch.providerId ?? undefined) !== task.providerId) throw new Error('Choose the model through this agent’s execution runtime.')
    if (patch.workerId && !next.execution) throw new Error('This swarm does not use paired executors.')
    if (patch.dependsOn && (task.purpose === 'deliverable' || task.role === 'verifier') && task.dependsOn.some(id => next.tasks[id].status !== 'retired' && !patch.dependsOn!.includes(id))) throw new Error('Keep existing delivery and review inputs; amendments cannot remove their active evidence.')
    if (patch.dependsOn && hashJson(patch.dependsOn) !== hashJson(task.dependsOn)) dirty.add(taskId)
    if (patch.brief !== undefined && patch.brief !== task.brief || patch.providerId !== undefined && (patch.providerId ?? undefined) !== task.providerId || patch.workerId !== undefined && (patch.workerId ?? undefined) !== task.workerId) dirty.add(taskId)
    if (patch.dependsOn) task.dependsOn = [...patch.dependsOn]
    if (patch.agent !== undefined) task.agent = patch.agent
    if (patch.title !== undefined) task.title = patch.title
    if (patch.brief !== undefined) task.brief = patch.brief
    if (patch.providerId !== undefined) task.providerId = patch.providerId ?? undefined
    if (patch.workerId !== undefined) task.workerId = patch.workerId ?? undefined
  }
  const workers = next.definition.tasks.filter(task => task.role === 'worker' && !task.purpose)
  if (amendment.recruits.length && workers.length + amendment.recruits.length > swarmTeamLimits.flat) throw new Error('A flat swarm supports at most ' + swarmTeamLimits.flat + ' workers. Use a grouped swarm or institution for larger communities.')
  const reviewers = next.definition.tasks.filter(task => task.role === 'verifier')
  if (amendment.recruits.length && !reviewers.length) throw new Error('The swarm needs a verifier before adding members.')
  for (const recruit of amendment.recruits) {
    let number = 1; while (tasks.has('agent-' + number)) number++
    const { id: requestedId, dependsOn, ...member } = recruit; const id = requestedId ?? 'agent-' + number
    if (tasks.has(id)) throw new Error('The recruited agent ID already exists: ' + id)
    const task: TaskDefinition = { id, role: 'worker', dependsOn: dependsOn ?? [], ...member }
    tasks.set(task.id, task); added.push(task.id); next.tasks[task.id] = { status: 'queued', attempt: 0 }
    const index = next.definition.tasks.findIndex(task => task.purpose === 'deliverable' || task.role === 'verifier')
    next.definition.tasks.splice(index < 0 ? next.definition.tasks.length : index, 0, task)
  }
  if (added.length) for (const task of next.definition.tasks) if (task.purpose === 'deliverable' || task.role === 'verifier') {
    task.dependsOn = [...new Set([...task.dependsOn, ...added])]; dirty.add(task.id)
  }
  next.definition = definitionSchema.parse(next.definition)
  const affected = new Set<string>()
  for (const id of dirty) for (const dependent of downstreamTasks(next.definition, id)) affected.add(dependent)
  for (const id of affected) {
    const state = next.tasks[id]
    if (state.status !== 'queued') queueRetry(state, true, original.definition.tasks.find(task => task.id === id), original.revision)
    state.retryFromAttempt = state.attempt
  }
  next.status = 'paused'; next.pauseReason = 'user'; next.revision = original.revision + 1
  return { run: next, added, affected: [...affected], changed: next.definition.tasks.filter(task => { const before = original.definition.tasks.find(prior => prior.id === task.id); return !before || hashJson(task) !== hashJson(before) }).map(task => task.id) }
}
