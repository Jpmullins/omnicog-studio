import { z } from 'zod'
import { definitionSchema } from '../shared/protocol.js'
import type { Run, TaskDefinition } from '../shared/protocol.js'
import { swarmTeamLimits, swarmTopologies, swarmTopologySchema } from "@omnicog/core/shared/topology"
import type { SwarmPlanningProgress, SwarmTopology } from "@omnicog/core/shared/topology"
import { modelJson } from "@omnicog/core/daemon/providers"
import { addDeliverable, deliverablePlan, deliverablePlanningInstruction } from './swarm-deliverable.js'

const text = (max: number) => z.string().trim().min(1).max(max)
const outline = z.object({
  name: text(100), briefing: text(1400), topology: swarmTopologySchema.optional(), finalBrief: text(3000),
  deliverable: deliverablePlan,
  sections: z.array(z.tuple([text(64), text(900), text(900)])).min(1).max(4),
})
const roster = z.object({ label: text(64), workers: z.array(z.tuple([
  z.number().int().min(1).max(swarmTeamLimits.grouped), text(72), text(1200),
])).min(1).max(swarmTeamLimits.groupSize) })
const groupScopesSchema = z.array(z.tuple([z.number().int().positive(), text(64), text(480)])).min(1).max(swarmTeamLimits.sectionSize)
const planningParallelism = 4
export const groupReviewId = (index: number) => 'group-review-' + (index + 1)
export const isGroupReview = (task: TaskDefinition) => task.role === 'verifier' && task.id.startsWith('group-review-')
export const isSectionReview = (task: TaskDefinition) => task.role === 'verifier' && task.id.startsWith('section-review-')
const normalized = (value: string) => value.toLowerCase().replace(/\s+/g, ' ').trim()
type Partition = { first: number; last: number }
type GroupScope = { range: Partition; scope: z.infer<typeof outline>['sections'][number]; focus?: [number, string, string] }

export function sectionReview(index: number, groups: TaskDefinition[]): TaskDefinition {
  return {
    id: 'section-review-' + (index + 1), role: 'verifier', lane: 'Verification',
    title: 'Review section ' + (index + 1), dependsOn: groups.map(group => group.id),
    brief: 'Check the assigned group reviews for coverage and supported findings. Carry forward the groups and worker ranges covered, relevant evidence, material disagreements, and limitations in a concise report for the final review. The group reviews compare individual worker reports against their sources.',
  }
}

export function sectionReviews(groups: TaskDefinition[]) {
  return Array.from({ length: Math.ceil(groups.length / swarmTeamLimits.sectionSize) }, (_, section) => {
    const offset = section * swarmTeamLimits.sectionSize
    return sectionReview(section, groups.slice(offset, offset + swarmTeamLimits.sectionSize))
  })
}

export function groupedReviewContext(run: Run, task: TaskDefinition, dependencies: string[]) {
  if (isGroupReview(task)) {
    const workers = dependencies.filter(id => id.startsWith('agent-'))
    return `Group review scope: ${workers.length} assigned workers (${workers.join(', ')}). Check this group’s worker reports against the source and apply the review criteria to this group. The final review checks overall coverage.`
  }
  if (isSectionReview(task)) {
    const groups = run.definition.tasks.filter(candidate => dependencies.includes(candidate.id)).map(group => ({
      group: group.id, workers: group.dependsOn.filter(id => id.startsWith('agent-') && run.tasks[id].status !== 'retired'),
    }))
    const workers = groups.flatMap(group => group.workers)
    return [
      `Section review scope: ${workers.length} assigned workers. Assigned group reviews: ${groups.length}.`,
      workers.length ? `The first assigned worker is ${workers[0]} and the last is ${workers.at(-1)} in plan order.` : '',
      'Compare each group report with its assigned workers below. Distinguish expected coverage from coverage supported by the reports. If you state a range, check its endpoints and count against the group assignments. The final review checks overall coverage.',
      'Expected coverage for this section: ' + JSON.stringify(groups) + '.',
    ].filter(Boolean).join(' ')
  }
  const count = run.definition.tasks.filter(candidate => candidate.role === 'worker' && !candidate.purpose && run.tasks[candidate.id].status !== 'retired').length
  return `Final review scope: ${count} workers in the current swarm. Check overall coverage and supported conclusions from the assigned review evidence. The group reviews perform direct checks of worker reports.`
}

async function draft<T>(infer: (prompt: string) => Promise<string>, prompt: string, schema: z.ZodType<T>, valid: (candidate: T) => boolean) {
  let correction = ''
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await infer(prompt + correction)
    try {
      const parsed = schema.safeParse(modelJson(response))
      if (parsed.success && valid(parsed.data)) return parsed.data
      correction = parsed.success ? '\nUse the exact requested counts, distinct labels or briefs, and assigned numbers.'
        : '\nCorrect these fields: ' + parsed.error.issues.slice(0, 4).map(issue => issue.path.join('.') + ' ' + issue.message).join(', ')
    } catch (cause) {
      if (!(cause instanceof SyntaxError)) throw cause
      correction = '\nReturn valid JSON using the requested shape.'
    }
  }
  return undefined
}

async function refineGroupScopes(objective: string, groups: GroupScope[], infer: (prompt: string) => Promise<string>, onProgress: (completed: number) => void) {
  const requests: { start: number; groups: GroupScope[] }[] = []
  for (let start = 0; start < groups.length;) {
    const scope = groups[start].scope
    const batch = groups.slice(start, start + swarmTeamLimits.sectionSize).filter(group => group.scope === scope)
    requests.push({ start, groups: batch })
    start += batch.length
  }
  let completed = 0
  for (let offset = 0; offset < requests.length; offset += planningParallelism) {
    await Promise.all(requests.slice(offset, offset + planningParallelism).map(async ({ start, groups: batch }) => {
      const [label, scope, criteria] = batch[0].scope
      const focus = await draft(infer, [
        'Give each assigned group in one section of a large Omnicog swarm a distinct focus.',
        'Return only a JSON array with one entry per assigned group. Each entry is [group number, short title, concrete scope sentence].',
        'Use the supplied group numbers exactly once. Include the assigned slots or their particular inputs in each scope. Give each group a focus suitable for its own small roster.',
        'Section: ' + label + '. ' + scope,
        'Review criteria: ' + criteria,
        'Assigned groups and their inclusive worker slots: ' + JSON.stringify(batch.map(({ range }, index) => [start + index + 1, range.first, range.last])),
        'User objective: ' + objective,
      ].join('\n'), groupScopesSchema, candidate => candidate.length === batch.length &&
        new Set(candidate.map(([group]) => group)).size === candidate.length &&
        new Set(candidate.map(([, , brief]) => normalized(brief))).size === candidate.length &&
        candidate.every(([group]) => group > start && group <= start + batch.length))
      if (!focus) throw new Error(`The coordinator could not scope groups ${start + 1}–${start + batch.length}. Try a more specific objective.`)
      for (const item of focus) groups[item[0] - 1].focus = item
      completed += batch.length
      onProgress(completed)
    }))
  }
}

export async function planGroupedSwarm(objective: string, count: number, selected: SwarmTopology | undefined,
  concurrency: number | undefined, infer: (prompt: string) => Promise<string>,
  onProgress: (phase: SwarmPlanningProgress['phase'], completedGroups: number) => void = () => {}, laneNames?: (string | null)[]) {
  const groupCount = Math.ceil(count / swarmTeamLimits.groupSize)
  const partitions = Array.from({ length: groupCount }, (_, index) => ({
    first: 1 + Math.floor(index * count / groupCount), last: Math.floor((index + 1) * count / groupCount),
  }))
  const sectionCount = Math.min(4, groupCount)
  const sections = Array.from({ length: sectionCount }, (_, index) => ({
    first: Math.floor(index * groupCount / sectionCount), end: Math.floor((index + 1) * groupCount / sectionCount),
  }))
  const outlineSchema = selected ? outline.extend({ topology: z.unknown().optional().transform(() => selected) }) : outline
  const plan = await draft(infer, [
    'Plan a large text-only Omnicog swarm. Design genuinely distinct assignments for the requested objective. Agents have model inference and messages, with no browser or code execution.',
    `Return a compact JSON object with name, briefing, ${selected ? '' : 'topology, '}finalBrief, and exactly ${sectionCount} sections. Each section is an array [label, assignment scope, review criteria].`,
    'Keep each section scope and review criterion to one sentence. Phrase the criteria so a group reviewer can apply them to its assigned subset of the section. Use one sentence each for briefing and finalBrief and distinct, short section labels.',
    'The runtime divides each section into its assigned small groups and recruits each group separately. A pipeline final verifier receives the cumulative last handoff.',
    groupCount > swarmTeamLimits.directGroupReviews
      ? 'For a parallel swarm, section verifiers check batches of group reviews. The final verifier receives the resulting section reports and checks overall coverage and supported conclusions.'
      : 'For a parallel swarm, the final verifier receives the group reviews.',
    'Individual worker outputs are available in the run artifacts. The final review should focus on supported conclusions from the review evidence it receives.',
    deliverablePlanningInstruction,
    selected ? `The selected topology is ${selected}. ${swarmTopologies[selected].description}`
      : 'Set topology to exactly one of "mesh", "hub", "lanes", or "pipeline". Use lanes for independent groups by default. Use pipeline when one stage must use verified inputs from a prior stage.',
    'Section order and the order within each section are execution order for pipelines. Each group reviewer in a pipeline carries forward supported prior evidence.',
    'Inclusive worker slot ranges in each section: ' + JSON.stringify(sections.map(section => [partitions[section.first].first, partitions[section.end - 1].last])),
    'User objective: ' + objective,
  ].join('\n'), outlineSchema, value => value.sections.length === sectionCount &&
    new Set(value.sections.map(([label]) => normalized(label))).size === sectionCount)
  if (!plan) throw new Error('The coordinator could not divide the objective into distinct groups. Try a more specific objective.')
  const topology = selected ?? plan.topology ?? 'lanes'
  const groupScopes: GroupScope[] = sections.flatMap((section, index) => partitions.slice(section.first, section.end)
    .map(range => ({ range, scope: plan.sections[index] })))
  if (groupCount > swarmTeamLimits.directGroupReviews) {
    onProgress('scopes', 0)
    await refineGroupScopes(objective, groupScopes, infer, completed => onProgress('scopes', completed))
  }
  const tasks: TaskDefinition[] = []
  const reviews: TaskDefinition[] = []
  const workerBriefs = new Set<string>()
  const labels = new Set<string>()
  onProgress('rosters', 0)
  for (let offset = 0; offset < groupCount; offset += planningParallelism) {
    const groupDrafts = await Promise.all(groupScopes.slice(offset, offset + planningParallelism).map(async ({ range: { first, last }, scope: [label, brief], focus }, index) => {
      const position = offset + index
      const planned = await draft(infer, [
        'Recruit named agents for one group in a text-only Omnicog swarm.',
        `Return JSON with label (short group title) and workers (exactly ${last - first + 1} arrays [slot, name, brief]). Slot is an integer. Use a short name and one sentence per brief.`,
        `Use slots ${first} through ${last} exactly once. Give each worker a distinct concrete assignment and its required deliverable.`,
        'Use the allocated slot when the objective gives each slot a particular input. Repeat the needed input and constraints in the brief.',
        laneNames ? 'Requested lane by worker slot, with null for no lane, starting at ' + first + ': ' + JSON.stringify(laneNames.slice(first - 1, last)) : '',
        'Section: ' + label + '. ' + brief,
        focus ? 'Assigned group focus: ' + focus[1] + '. ' + focus[2] : '',
        topology === 'pipeline' && position > 0 ? 'A verified handoff from the previous group will be available to these workers.' : '',
        'User objective: ' + objective,
      ].filter(Boolean).join('\n'), roster, value => value.workers.length === last - first + 1 &&
        new Set(value.workers.map(([slot]) => slot)).size === value.workers.length && value.workers.every(([slot]) => slot >= first && slot <= last) &&
        new Set(value.workers.map(([, , brief]) => normalized(brief))).size === value.workers.length)
      if (!planned) throw new Error(`The coordinator did not assign each allotted slot in ${label} (${first}–${last}). Try a more specific objective.`)
      return { ...planned, workers: planned.workers.sort(([left], [right]) => left - right) }
    }))
    for (const [index, group] of groupDrafts.entries()) {
      const position = offset + index
      let label = group.label
      let suffix = position + 1
      while (labels.has(normalized(label))) label = `${group.label} · ${suffix++}`
      labels.add(normalized(label))
      const previousReview = topology === 'pipeline' && position > 0 ? [groupReviewId(position - 1)] : []
      const ids: string[] = []
      for (const [slot, agent, brief] of group.workers) {
        const fingerprint = normalized(brief)
        if (workerBriefs.has(fingerprint)) throw new Error('Two groups produced the same assignment. Try a more specific objective.')
        workerBriefs.add(fingerprint)
        const id = 'agent-' + slot
        ids.push(id)
        const title = `${agent} · ${slot}`
        tasks.push({ id, agent: title, title, lane: laneNames ? laneNames[slot - 1] ?? undefined : label, brief, role: 'worker', dependsOn: previousReview })
      }
      const { range: { first, last }, scope: [,, criteria], focus } = groupScopes[position]
      const reviewBrief = [
        `Check the dependency worker reports for slots ${first}–${last}. Apply the section criteria to this assigned subset: ` + criteria,
        focus ? 'The group was assigned this scope: ' + focus[2] : '',
        topology === 'pipeline' ? 'Carry forward the supported conclusions needed by the later stages. Preserve the relevant evidence from earlier work.' : '',
      ].filter(Boolean).join('\n')
      const review: TaskDefinition = { id: groupReviewId(position), title: 'Review ' + label, lane: 'Verification', role: 'verifier', brief: reviewBrief,
        dependsOn: [...ids, ...previousReview] }
      tasks.push(review)
      reviews.push(review)
      onProgress('rosters', reviews.length)
    }
  }
  const nested = topology !== 'pipeline' && reviews.length > swarmTeamLimits.directGroupReviews ? sectionReviews(reviews) : []
  tasks.push(...nested)
  const dependsOn = topology === 'pipeline' ? [groupReviewId(groupCount - 1)] : (nested.length ? nested : reviews).map(review => review.id)
  const verifier: TaskDefinition = { id: 'verifier', agent: 'Verifier', title: 'Final review', lane: 'Verification', role: 'verifier',
    brief: plan.finalBrief, dependsOn }
  addDeliverable(tasks, verifier, plan.deliverable)
  tasks.push(verifier)
  return { definition: definitionSchema.parse({ version: 1, objective, name: plan.name, concurrency: concurrency ?? 4, tasks }),
    topology, briefing: plan.briefing }
}
