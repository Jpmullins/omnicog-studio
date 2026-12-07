import type { TaskRun, Definition, TaskDefinition } from '../shared/protocol.js'

export function queueRetry(state: TaskRun, keepAttempt: boolean, definition?: TaskDefinition, definitionRevision?: number) {
  if (keepAttempt && state.attempt > 0) {
    const { attempt, status, output, error, startedAt, endedAt, verified, executor, provider, operatorEvidence } = state
    state.previousAttempts ??= []
    state.previousAttempts.push({ attempt, status, output, error, startedAt, endedAt, verified, executor, provider, operatorEvidence, ...(definition ? { definition: structuredClone(definition), definitionRevision } : {}) })
    state.startedAt = undefined
    state.endedAt = undefined
  }
  state.status = 'queued'
  state.output = undefined
  state.error = undefined
  state.verified = undefined
  state.operatorEvidence = undefined
}

export function downstreamTasks(definition: Definition, id: string) {
  const dependents = new Map<string, string[]>()
  for (const task of definition.tasks) for (const input of task.dependsOn) {
    const next = dependents.get(input) ?? []
    next.push(task.id)
    dependents.set(input, next)
  }
  const affected = new Set([id])
  for (const taskId of affected) for (const next of dependents.get(taskId) ?? []) affected.add(next)
  return affected
}
