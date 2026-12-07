import { observationBounds } from "@omnicog/core/shared/observation"
import type { Observation } from "@omnicog/core/shared/observation"
import { workspaceNeedsAttention } from "@omnicog/core/shared/workspace"

type ActivityCounts = { posts: number; states: number; attention: number; evidence: number; deliverables: number }
export type ActivityBucket = ActivityCounts & { lastAt?: number }
export type ReplayActivity = { begin: number; end: number; buckets: ActivityBucket[]; stops: number[]; peak: number }

export function activityVolume(bucket: ActivityBucket) {
  return bucket.posts + bucket.states + bucket.evidence + bucket.deliverables
}

export function replayActivity(observation: Observation): ReplayActivity {
  const { begin, end } = observationBounds(observation)
  const span = end - begin
  const buckets = Array.from({ length: Math.min(96, Math.max(1, Math.ceil(span))) }, (): ActivityBucket => ({
    posts: 0, states: 0, attention: 0, evidence: 0, deliverables: 0,
  }))
  function record(at: number, kind: keyof ActivityCounts, attention = false) {
    if (!Number.isFinite(at)) return
    const index = span > 0 ? Math.min(buckets.length - 1, Math.floor((at - begin) / span * buckets.length)) : 0
    const bucket = buckets[index]
    bucket[kind] += 1
    if (attention) bucket.attention += 1
    bucket.lastAt = Math.max(bucket.lastAt ?? at, at)
  }
  for (const post of observation.messages) record(post.at, 'posts')
  for (const event of observation.states) record(event.at, 'states', workspaceNeedsAttention(event.state))
  for (const visit of observation.research?.visits ?? []) {
    if (visit.page) record(Date.parse(visit.finishedAt ?? visit.at), 'evidence')
  }
  for (const receipt of observation.mcpReceipts ?? []) {
    if (receipt.status === 'captured' && receipt.finishedAt !== undefined) record(receipt.finishedAt, 'evidence')
  }
  for (const receipt of observation.institution?.evidence ?? []) {
    record(receipt.at, 'evidence', receipt.finding === 'contradicts')
  }
  const decision = observation.institution?.decision
  if (decision && decision.verdict !== 'approved') record(decision.at, 'states', true)
  if (observation.deliverable) record(observation.deliverable.publishedAt, 'deliverables')
  const stops = buckets.flatMap(bucket => bucket.lastAt === undefined ? [] : [bucket.lastAt])
  return { begin, end, buckets, stops, peak: Math.max(0, ...buckets.map(activityVolume)) }
}
