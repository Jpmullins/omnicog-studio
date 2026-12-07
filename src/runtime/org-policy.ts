import { z } from 'zod'
import { mean } from '../bench/statistics.js'
import { hashJson } from '../kernel/canonical.js'
import { digest, identifier } from '../kernel/spec.js'

const episodeCount = z.number().int().min(3).max(512)
const distinct = <T>(values: T[]) => new Set(values).size === values.length
const candidates = z.array(digest).min(2).max(16).refine(distinct)
const contexts = <T extends z.ZodType>(schema: T) => z.array(schema).min(1).max(32)

export const charterPolicyTrainingSchema = z.strictObject({
  version: z.literal(1),
  featureProfile: digest,
  candidates,
  minimumEpisodes: episodeCount,
  shrinkage: z.number().int().min(1).max(128),
  episodes: z.array(z.strictObject({
    id: digest,
    workload: identifier,
    contexts: contexts(z.strictObject({
      context: identifier,
      losses: z.array(z.strictObject({ specHash: digest, lossMilli: z.number().int().nonnegative().max(1_000_000_000) })).min(2).max(16),
    })),
  })).min(3).max(512),
})

export const charterPolicySchema = z.strictObject({
  version: z.literal(1),
  featureProfile: digest,
  trainingHash: digest,
  trainingWorkloads: z.array(identifier).min(1).max(512).refine(distinct),
  candidates,
  profiles: z.array(z.strictObject({
    context: identifier,
    episodes: episodeCount,
    ranking: candidates,
  })).max(32),
}).superRefine((policy, ctx) => {
  const acceptable = new Set(policy.candidates)
  if (!distinct(policy.profiles.map(profile => profile.context)) || policy.profiles.some(profile =>
    profile.ranking.length !== acceptable.size || profile.ranking.some(hash => !acceptable.has(hash)))) {
    ctx.addIssue({ code: 'custom', message: 'Profile ranks must cover every candidate exactly once, with unique contexts.' })
  }
})
type CharterPolicy = z.infer<typeof charterPolicySchema>

/** Learn paired preferences using independent episodes as the unit of weighting. */
export function fitCharterPolicy(training: z.infer<typeof charterPolicyTrainingSchema>): CharterPolicy {
  if (training.episodes.length < training.minimumEpisodes || !distinct(training.episodes.map(episode => episode.id))) {
    throw new Error('Supply enough distinct training episodes.')
  }
  const sorted = [...training.candidates].sort()
  const known = new Set(sorted)
  const byContext = new Map<string, Map<string, number>[]>()
  const episodeMeans = training.episodes.map(episode => {
    if (!distinct(episode.contexts.map(row => row.context))) throw new Error('Supply one paired loss per context and episode.')
    const paired = episode.contexts.map(({ context, losses }) => {
      const row = new Map(losses.map(loss => [loss.specHash, loss.lossMilli]))
      if (losses.length !== known.size || row.size !== known.size || losses.some(loss => !known.has(loss.specHash))) {
        throw new Error('Every context row must measure all candidates exactly once.')
      }
      const observations = byContext.get(context) ?? []
      observations.push(row)
      byContext.set(context, observations)
      return row
    })
    return sorted.map(hash => mean(paired.map(row => row.get(hash)!)))
  })
  if (byContext.size > 32) throw new Error('Use at most 32 distinct training contexts.')
  const overall = sorted.map((_, index) => mean(episodeMeans.map(row => row[index])))
  const profiles = [...byContext.keys()].sort().flatMap(context => {
    const observations = byContext.get(context)!
    if (observations.length < training.minimumEpisodes) return []
    const scores = sorted.map((hash, index) => ({ hash, score: (observations.reduce((total, row) => total + row.get(hash)!, 0)
      + training.shrinkage * overall[index]) / (observations.length + training.shrinkage) }))
    scores.sort((a, b) => a.score - b.score || (a.hash < b.hash ? -1 : 1))
    return [{ context, episodes: observations.length, ranking: scores.map(score => score.hash) }]
  })
  return { version: 1, featureProfile: training.featureProfile, trainingHash: hashJson(training), candidates: sorted,
    trainingWorkloads: [...new Set(training.episodes.map(episode => episode.workload))].sort(), profiles }
}

export function chooseCharterPolicy(policy: CharterPolicy, context: string, qualified: ReadonlySet<string>) {
  return policy.profiles.find(profile => profile.context === context)?.ranking.find(hash => qualified.has(hash))
}
