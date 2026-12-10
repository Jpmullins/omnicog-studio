import { z } from 'zod'
import { repositorySchema } from './coding.js'
import { observeRun } from './observation.js'
import type { Observation } from './observation.js'
import { definitionSchema, mcpReceiptSchema, sourceSchema, workflowLimits } from './protocol.js'
import type { SwarmSource } from './protocol.js'
import { researchPageSchema } from './research.js'
import { institutionObservationSchema } from './institution-observation.js'

export const recordingBytes = 32 * 1024 * 1024
const timestamp = z.number().int().min(-8_640_000_000_000_000).max(8_640_000_000_000_000)
const date = z.iso.datetime({ offset: true }).refine(value => Number.isFinite(Date.parse(value)))
const text = z.string()
const id = text.min(1).max(512)
const role = z.enum(['worker', 'verifier'])
const taskState = z.enum(['queued', 'running', 'waiting', 'complete', 'blocked', 'interrupted', 'retired'])
const state = z.enum([...taskState.options, 'offline', 'unknown'])
const agent = z.object({
  id, name: text, group: text, state, model: text.optional(), executor: text.optional(), role: text.optional(),
  kind: role.optional(), detail: text.optional(), heartbeat: timestamp.optional(), joinedAt: timestamp.optional(),
})
const worker = z.object({ name: text, model: text })
const executor = worker.extend({ id, instanceId: id, remoteTaskId: id.optional() })
const event = z.object({ at: timestamp, agent: id, state, worker: worker.optional(), model: text.optional() })
const message = z.object({ id, at: timestamp, from: id, author: text, channel: id, text, to: id.optional(), thread: id.optional() })
const research = z.object({
  seeds: z.array(text).max(8), interactive: z.boolean().optional(), signedIn: z.boolean().optional(), submitForms: z.boolean().optional(),
  visits: z.array(z.object({
    id, agent: id, attempt: z.number().int().nonnegative(), at: date, address: text, finishedAt: date.optional(),
    inference: z.object({ model: text, executor: z.object({ id, name: text, instanceId: id }).optional() }).optional(),
    action: z.object({ type: z.enum(['inspect', 'click', 'fill', 'select', 'submit']), label: text.optional(), value: text.optional() }).optional(),
    page: researchPageSchema.optional(), error: text.optional(),
  })).max(32_000),
})
const sources = z.array(sourceSchema).max(5).optional()

const recordingSchema = z.object({
  format: z.literal('merocosm.swarm-recording'), version: z.literal(1), objective: text.optional(), sources,
  observation: z.object({
    id, title: text, source: z.enum(['local', 'recorded', 'legion']), live: z.literal(false), updatedAt: timestamp,
    agents: z.array(agent).max(10_010),
    departedAgents: z.array(agent.extend({ leftAt: timestamp })).max(10_000).optional(),
    messages: z.array(message).max(100_000),
    states: z.array(event).max(200_000),
    channels: z.array(z.object({ id, name: text })).max(10_000),
    currentChannel: id.optional(), research: research.optional(),
    mcpReceipts: z.array(mcpReceiptSchema).max(workflowLimits.tasks).optional(),
    institution: institutionObservationSchema.optional(),
    deliverable: z.object({ taskId: id, title: text, text, publishedAt: timestamp }).optional(),
    stats: z.object({ queued: z.number().nonnegative(), workers: z.number().nonnegative(), cost: z.number().optional(), alerts: z.array(text).max(1000).optional() }).optional(),
  }),
})
export type SwarmRecording = z.infer<typeof recordingSchema>

const legacyRun = z.object({
  id, createdAt: date, status: z.enum(['running', 'paused', 'complete', 'canceled']), sample: z.literal(true).optional(),
  definition: z.object(definitionSchema.shape),
  tasks: z.record(id, z.object({
    status: taskState, attempt: z.number().int().nonnegative(), startedAt: date.optional(), endedAt: date.optional(),
    output: text.optional(), error: text.optional(), verified: z.boolean().optional(),
    provider: worker.extend({ id }).optional(), executor: executor.optional(),
  })),
  activity: z.array(event).max(200_000).optional(),
  messages: z.array(z.object({ id: z.number().int(), at: date, from: id, to: id, text })).max(100_000),
  research: research.optional(),
  mcpReceipts: z.record(id, mcpReceiptSchema).optional(),
  repository: z.object({ model: repositorySchema.shape.model, runtime: repositorySchema.shape.runtime }).optional(),
}).refine(run => Object.keys(run.tasks).length <= workflowLimits.tasks && new Set(run.definition.tasks.map(task => task.id)).size === run.definition.tasks.length &&
  run.definition.tasks.every(task => Object.hasOwn(run.tasks, task.id)), { path: ['tasks'], message: 'The run is missing assignment states or has duplicate assignments.' })

export function swarmRecording(observation: Observation, definition?: { objective: string; sources?: SwarmSource[] }): SwarmRecording {
  return recordingSchema.parse({
    format: 'merocosm.swarm-recording', version: 1, objective: definition?.objective, sources: definition?.sources,
    observation: { ...observation, live: false },
  })
}

export function readSwarmRecording(input: string): SwarmRecording {
  let document: unknown
  try { document = JSON.parse(input) }
  catch { throw new Error('This file does not contain valid JSON.') }

  if (document && typeof document === 'object' && 'format' in document) {
    if (document.format !== 'merocosm.swarm-recording') throw new Error('Choose an Merocosm recording or a previously exported run.')
    if (!('version' in document) || document.version !== 1) throw new Error('This Merocosm recording uses an unsupported version.')
    const parsed = recordingSchema.safeParse(document)
    if (parsed.success) return parsed.data
  } else {
    const parsed = legacyRun.safeParse(document)
    if (parsed.success) return swarmRecording(observeRun(parsed.data), parsed.data.definition)
  }
  throw new Error('This file is missing valid swarm history or contains unsupported data.')
}
