import type { Run } from './protocol.js'

export function keepsDependentAttempts(run: Run) {
  return !run.mode || Boolean(run.groupedPlan) || run.definition.tasks.some(task => task.purpose === 'deliverable')
}

export function verifiedDeliverable(run: Pick<Run, 'definition' | 'status' | 'tasks'>) {
  if (run.status !== 'complete') return undefined
  const task = run.definition.tasks.find(task => task.purpose === 'deliverable')
  if (!task) return undefined
  const text = run.tasks[task.id]?.output
  const approved = run.definition.tasks.some(review => review.role === 'verifier' &&
    review.dependsOn.includes(task.id) && run.tasks[review.id]?.verified === true)
  if (text && approved) return { taskId: task.id, title: task.title, text }
}
