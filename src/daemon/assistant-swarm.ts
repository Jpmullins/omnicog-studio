import type { AssistantAction } from '../shared/assistant.js'
import type { Engine } from './engine.js'
import type { Store } from './store.js'

export async function editSwarmAgent(store: Store, engine: Engine, { runId, taskId, revision, changes }: Extract<AssistantAction, { type: 'editSwarmAgent' }>) {
  const run = store.getRun(runId); const task = run?.definition.tasks.find(task => task.id === taskId)
  if (!run || !task) throw new Error('This agent is no longer available.')
  const providerId = changes.providerId === undefined ? run.repository || run.execution ? undefined : task.providerId : changes.providerId ?? undefined
  const workerId = changes.workerId === undefined ? run.repository ? undefined : task.workerId : changes.workerId ?? undefined
  await engine.command({ type: 'agentControl', action: 'configure', runId, taskId, revision, agent: changes.agent, brief: changes.brief, providerId, workerId })
}
