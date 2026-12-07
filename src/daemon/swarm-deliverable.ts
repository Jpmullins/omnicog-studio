import { z } from 'zod'
import type { TaskDefinition } from '../shared/protocol.js'

export const deliverablePlan = z.object({
  title: z.string().trim().min(1).max(120),
  brief: z.string().trim().min(1).max(6000),
  wordLimit: z.number().int().min(1).max(10_000).nullish(),
}).nullish()

export const deliverablePlanningInstruction = 'Include deliverable as {title, brief, wordLimit} when the objective needs one finished text artifact assembled from multiple findings, such as a checklist, memo, comparison, or report. Put the requested format and constraints in the brief. For a natural-language artifact with a stated maximum, set wordLimit to that maximum. If the user asks for something short without a number, choose a word limit that covers the essential topics; a short checklist usually needs 100 to 180 words. Use null for wordLimit when brevity is not requested. The assembly assignment uses earlier reports as evidence. The final verifier reviews the assembled artifact afterward. The assembly assignment is separate from the worker count. Use null for deliverable when the user wants separate reports or findings reviewed as a set.'

const words = new Intl.Segmenter(undefined, { granularity: 'word' })
export function deliverableWordCount(text: string) {
  let count = 0
  for (const { isWordLike } of words.segment(text)) if (isWordLike) count += 1
  return count
}

export function addDeliverable(tasks: TaskDefinition[], verifier: TaskDefinition, plan: z.infer<typeof deliverablePlan>) {
  if (!plan) return
  const id = 'swarm-deliverable'
  tasks.push({
    id, role: 'worker', purpose: 'deliverable', title: plan.title, agent: 'Editor', lane: 'Delivery',
    brief: plan.brief, wordLimit: plan.wordLimit ?? undefined, dependsOn: [...verifier.dependsOn],
  })
  verifier.dependsOn.push(id)
  verifier.brief += '\nThe assembly assignment produced the candidate deliverable. Review that exact draft against the user objective and the underlying evidence. Check coverage, requested format, and unsupported claims. Report the review decision without rewriting the draft.'
}
