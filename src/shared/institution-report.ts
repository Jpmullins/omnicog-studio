import { z } from 'zod'
import { hashJson } from "@omnicog/core/kernel/canonical"
import { digest, identifier } from "@omnicog/core/kernel/spec"
import { analyzeGame, analyzeKnowledge } from "@omnicog/core/shared/institution-analysis"
import { analyzeSafety } from "@omnicog/core/shared/safety-game"
import type { Society } from './society.js'

export const institutionAnalysisReport = z.strictObject({ nodeId: identifier, revision: z.number().int().nonnegative(), modelHash: digest,
  summary: z.string().max(2000), details: z.string().max(1000000) })
export type InstitutionAnalysisReport = z.infer<typeof institutionAnalysisReport>
export function analyzeInstitution(society: Society, id: string): InstitutionAnalysisReport {
  const node = society.nodes.find(node => node.id === id)
  if (!node) throw new Error('Choose an existing institutional component to analyze.')
  const results = { ...(node.analysis?.game && { game: analyzeGame(node.analysis.game) }), ...(node.analysis?.knowledge && { knowledge: analyzeKnowledge(node.analysis.knowledge) }),
    ...(node.analysis?.safety && { safety: analyzeSafety(node.analysis.safety) }) }
  const sentences = [`Analyzed the saved models on ${node.name} at revision ${society.revision}.`]
  if (results.safety) sentences.push(results.safety.winning ? 'A verified winning safety strategy exists from the configured starting state.' : 'No winning safety strategy exists from the configured starting state; a verified environment counterstrategy reaches an unsafe state.')
  if (results.game) sentences.push(`The supplied payoff matrix has ${results.game.pureNashEquilibria.length} pure Nash equilibrium pair(s).`)
  if (results.knowledge) sentences.push(`The configured knowledge query is ${results.knowledge.holds ? 'true' : 'false'} in its actual world.`)
  if (!Object.keys(results).length) sentences.push('No game, knowledge or safety model is configured here.')
  sentences.push('These results concern the supplied models and assumptions; they do not certify actual agent motives or beliefs.')
  return institutionAnalysisReport.parse({ nodeId: id, revision: society.revision, modelHash: hashJson(node.analysis ?? {}), summary: sentences.join(' '), details: JSON.stringify(results, null, 2) })
}
