import { z } from 'zod'
import { definitionSchema, workflowLimits } from '../shared/protocol.js'
import type { Run, TaskDefinition } from '../shared/protocol.js'
import { codingIntentSchema } from "@omnicog/core/shared/coding"
import { swarmRoutingSchema, swarmTeamLimits, swarmTopologies, swarmTopologySchema } from "@omnicog/core/shared/topology"
import type { SwarmTopology } from "@omnicog/core/shared/topology"
import { groupReviewId, isGroupReview, isSectionReview, sectionReview, sectionReviews } from './grouped-swarm.js'
import { addDeliverable, deliverablePlan } from './swarm-deliverable.js'

const recruitSchema = z.object({
  agent: z.string().trim().min(1).max(80),
  lane: z.string().trim().min(1).max(80).nullable().transform(lane => lane ?? undefined).optional(),
  title: z.string().trim().min(1).max(120),
  brief: z.string().trim().min(1).max(8000),
  codingIntent: codingIntentSchema.nullable().transform(intent => intent ?? undefined).optional(),
})

export const rosterResponse = z.object({
  name: z.string().trim().min(1).max(100),
  briefing: z.string().trim().min(1).max(1400),
  topology: swarmTopologySchema.nullable().transform(topology => topology ?? undefined).optional(),
  deliverable: deliverablePlan,
  workers: z.array(recruitSchema).min(1).max(swarmTeamLimits.flat),
})

export const workerResponse = z.object({
  action: z.enum(['report', 'wait']),
  report: z.string().trim().min(1).max(40_000),
  messages: z.array(z.object({
    to: z.string().max(50), text: z.string().trim().min(1).max(1600),
  })).max(3).default([]),
})

export const verificationResult = z.object({ passed: z.boolean(), report: z.string().trim().min(1) })

export const coordinatorResponse = z.object({
  reply: z.string().trim().min(1).max(4000),
  recruit: recruitSchema.optional(),
  handoff: z.object({ to: z.string().max(50), text: z.string().trim().min(1).max(1600) }).optional(),
  routing: swarmRoutingSchema.optional(),
})

export function makeTeam(objective: string, briefing: z.infer<typeof rosterResponse>, topology: SwarmTopology, concurrency = 4) {
  const workerIds = briefing.workers.map((_, index) => 'agent-' + (index + 1))
  const workers: TaskDefinition[] = briefing.workers.map((worker, index) => ({
    id: workerIds[index], ...worker, role: 'worker', dependsOn: topology === 'pipeline' ? workerIds.slice(0, index) : [],
  }))
  const verifier: TaskDefinition = {
    id: 'verifier', agent: 'Verifier', title: 'Review the team’s work', role: 'verifier',
    brief: 'Independently check the reports for unsupported claims and unresolved questions. Verify against the supplied evidence.',
    dependsOn: workers.map(worker => worker.id),
  }
  addDeliverable(workers, verifier, briefing.deliverable)
  return definitionSchema.parse({ version: 1, objective, name: briefing.name, concurrency, tasks: [...workers, verifier] })
}

export function addToTeam(run: Run, recruit: z.infer<typeof recruitSchema>, providerId?: string, workerId?: string): TaskDefinition {
  const workers = run.definition.tasks.filter(task => task.role === 'worker' && !task.purpose)
  const deliverable = run.definition.tasks.find(task => task.purpose === 'deliverable')
  const reviews = run.definition.tasks.filter(task => task.role === 'verifier')
  const limit = run.groupedPlan ? swarmTeamLimits.grouped : run.execution || workers.length > 8 ? swarmTeamLimits.flat : 8
  if (workers.length >= limit) throw new Error('This swarm already has the maximum number of agents.')
  const verifier = reviews.at(-1)
  if (!verifier || reviews.some(task => run.tasks[task.id].attempt)) throw new Error('Create a follow-up swarm to recruit after verification has started.')
  if (deliverable && run.tasks[deliverable.id].attempt) throw new Error('Create a follow-up swarm to recruit after assembly has started.')
  let id = 'agent-' + (workers.length + 1)
  while (run.tasks[id]) id += '-new'
  const dependencyIds = run.topology === 'pipeline' ? run.groupedPlan ? [...(deliverable?.dependsOn ?? verifier.dependsOn)] : workers.map(task => task.id) : []
  const task: TaskDefinition = { id, role: 'worker', ...recruit, providerId, workerId, dependsOn: dependencyIds }
  if (run.repository) task.codingIntent ??= 'edit'
  const position = run.definition.tasks.indexOf(deliverable ?? verifier)
  if (run.groupedPlan) {
    const groupReviews = reviews.filter(isGroupReview)
    const sameLane = new Set(workers.filter(worker => worker.lane === task.lane).map(worker => worker.id))
    const group = run.topology !== 'pipeline' && groupReviews.find(review =>
      review.dependsOn.length < swarmTeamLimits.groupSize && review.dependsOn.some(peer => sameLane.has(peer)))
    const tooLarge = (added: number) => run.definition.tasks.length + added > workflowLimits.tasks
    if (group) {
      if (tooLarge(1)) throw new Error('This swarm is at the assignment limit.')
      group.dependsOn.push(id)
      run.definition.tasks.splice(position, 0, task)
    } else {
      const review: TaskDefinition = { id: groupReviewId(groupReviews.length), role: 'verifier', lane: 'Verification',
        title: ('Review ' + (task.agent ?? task.title)).slice(0, 120), dependsOn: [id, ...dependencyIds],
        brief: 'Check the new assignment against its brief and evidence. Preserve supported findings from this assignment and any previous pipeline handoff.' }
      const currentInputs = deliverable?.dependsOn ?? verifier.dependsOn
      const reviewSections = reviews.filter(isSectionReview)
      const lastSection = reviewSections.at(-1)
      let additionalSections: TaskDefinition[] = []
      let appendToSection: TaskDefinition | undefined
      let inputs = [review.id]
      if (run.topology !== 'pipeline') {
        if (lastSection && lastSection.dependsOn.length < swarmTeamLimits.sectionSize) {
          appendToSection = lastSection
          inputs = currentInputs
        } else if (lastSection) {
          additionalSections = [sectionReview(reviewSections.length, [review])]
          inputs = [...currentInputs, additionalSections[0].id]
        } else if (groupReviews.length >= swarmTeamLimits.directGroupReviews) {
          additionalSections = sectionReviews([...groupReviews, review])
          inputs = additionalSections.map(section => section.id)
        } else inputs = [...currentInputs, review.id]
      }
      const newTasks = [task, review, ...additionalSections]
      if (tooLarge(newTasks.length)) throw new Error('A new group and its review exceed this swarm’s assignment limit.')
      appendToSection?.dependsOn.push(review.id)
      if (deliverable) deliverable.dependsOn = inputs
      verifier.dependsOn = deliverable ? [...inputs, deliverable.id] : inputs
      run.definition.tasks.splice(position, 0, ...newTasks)
      for (const added of newTasks.slice(1)) run.tasks[added.id] = { status: 'queued', attempt: 0 }
    }
  } else {
    verifier.dependsOn = [...verifier.dependsOn, id]
    deliverable?.dependsOn.push(id)
    run.definition.tasks.splice(position, 0, task)
  }
  run.tasks[id] = { status: 'queued', attempt: 0 }
  run.revision += 1
  return task
}

export function inbox(run: Run, worker: string, since: number) {
  return run.messages.filter(entry => entry.id > since && (entry.to === worker || entry.to === 'all'))
    .slice(-24)
}

export function workerRecipients(run: Run, sender: TaskDefinition) {
  const live = run.definition.tasks.filter(task => task.id !== sender.id && !task.purpose && run.tasks[task.id].status !== 'retired')
  switch (run.topology ?? 'mesh') {
    case 'hub': return ['coordinator']
    case 'lanes': {
      const lane = (task: TaskDefinition) => (task.lane ?? 'Workers').toLowerCase()
      return ['coordinator', ...live.filter(task => task.role === 'worker' && lane(task) === lane(sender)).map(task => task.id)]
    }
    case 'pipeline': {
      if (run.groupedPlan) {
        const review = run.definition.tasks.find(task => isGroupReview(task) && task.dependsOn.includes(sender.id))
        const next = live.filter(task => task.role === 'worker' && review && task.dependsOn.includes(review.id))
        return ['coordinator', ...next.map(task => task.id)]
      }
      const next = live.find(task => task.role === 'worker' && task.dependsOn.includes(sender.id))
      return next ? ['coordinator', next.id] : ['coordinator']
    }
    case 'mesh': return ['coordinator', 'all', ...live.map(task => task.id)]
  }
}

export function workerDirectory(run: Run, sender: TaskDefinition, messages: ReturnType<typeof inbox>) {
  const recipients = workerRecipients(run, sender)
  const summarize = ({ id, agent, title }: TaskDefinition) => ({ id, agent, title, you: id === sender.id })
  if (!run.groupedPlan) return [
    'Agent roster (use IDs to address other agents): ' + JSON.stringify(run.definition.tasks.map(summarize)),
    'Message recipients allowed by the selected topology: ' + JSON.stringify(recipients),
  ]
  const available = new Set(recipients)
  const inbound = new Set(messages.map(message => message.from))
  const others = run.definition.tasks.filter(task => available.has(task.id))
  const near = others.filter(task => task.lane === sender.lane || inbound.has(task.id))
  const suggested = [...near, ...others.filter(task => task.lane !== sender.lane && !inbound.has(task.id))].slice(0, 16)
  const ids = [...recipients.filter(id => id === 'coordinator' || id === 'all'), ...suggested.map(task => task.id)]
  return [
    'Suggested contacts (use agent IDs): ' + JSON.stringify(suggested.map(summarize)),
    'Message recipients shown here: ' + JSON.stringify(ids) + '. Routing: ' + swarmTopologies[run.topology ?? 'mesh'].description,
    'Send a message to the coordinator if you need help finding another member.',
  ]
}

export function post(run: Run, from: string, to: string, text: string, submissionId?: string) {
  if (to === from || (to !== 'coordinator' && to !== 'all' && !Object.hasOwn(run.tasks, to))) return false
  if (run.tasks[to]?.status === 'retired') return false
  const sender = run.definition.tasks.find(task => task.id === from)
  if (sender?.role === 'worker' && !workerRecipients(run, sender).includes(to)) return false
  const targets = to === 'all' ? run.definition.tasks.filter(task => task.id !== from && task.role === 'worker')
    : run.definition.tasks.filter(task => task.id === to)
  const next = (run.messages.at(-1)?.id ?? 0) + 1
  run.messages.push({ id: next, at: new Date().toISOString(), from, to, text, ...(submissionId && { submissionId }) })
  for (const task of targets) {
    const state = run.tasks[task.id]
    if (state.status === 'waiting') state.status = 'queued'
    if (to !== 'all' && task.role === 'worker' && ['complete', 'blocked'].includes(state.status) && state.attempt - (state.retryFromAttempt ?? 0) < 6) {
      const reviewActive = run.definition.tasks.some(candidate => candidate.purpose ? run.tasks[candidate.id].attempt > 0 :
        candidate.role === 'verifier' && (run.groupedPlan ? run.tasks[candidate.id].attempt > 0 : run.tasks[candidate.id].status === 'running'))
      if (!reviewActive) {
        state.status = 'queued'
        state.error = undefined
        state.verified = undefined
      }
    }
  }
  return true
}
