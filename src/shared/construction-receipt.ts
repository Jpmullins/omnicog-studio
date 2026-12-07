import { z } from 'zod'
import { identifier } from "@omnicog/core/kernel/spec"
import type { SocietyBuild } from './society.js'

export const constructionReceipt = z.strictObject({
  id: identifier, state: z.enum(['running', 'complete', 'stopped', 'failed', 'interrupted', 'needs-model']),
  batches: z.number().int().nonnegative(), definitionUpdates: z.number().int().nonnegative(), relationshipUpdates: z.number().int().nonnegative(),
  initialRevision: z.number().int().nonnegative().optional(), revision: z.number().int().nonnegative().optional(), finishedAt: z.string().max(100).optional(), summary: z.string().max(1000).optional(), error: z.string().max(2000).optional(),
})
export type ConstructionReceipt = z.infer<typeof constructionReceipt>
export function summarizeConstruction(build: SocietyBuild): ConstructionReceipt {
  return constructionReceipt.parse({ id: build.id, state: build.state, batches: build.batches,
    definitionUpdates: build.changes.reduce((sum, change) => sum + (change.nodeCount ?? change.nodeIds.length), 0),
    relationshipUpdates: build.changes.reduce((sum, change) => sum + (change.relationshipCount ?? 0), 0),
    initialRevision: build.initialRevision, revision: build.changes.at(-1)?.revision, finishedAt: build.finishedAt, summary: build.message?.slice(0, 1000), error: build.error?.slice(0, 2000) })
}
export function constructionMessage(receipt: ConstructionReceipt) {
  const outcome = { running: 'Construction is in progress.', complete: 'Construction finished.', stopped: 'Construction stopped. Saved changes are preserved.',
    failed: 'Construction stopped after an error. Saved changes are preserved.', interrupted: 'Construction was interrupted by an app restart. Saved changes are preserved.',
    'needs-model': 'Construction needs an eligible agent model. Connect a local model or API, then continue the saved request.' }[receipt.state]
  return outcome + ` Saved ${receipt.batches} ${receipt.batches === 1 ? 'batch' : 'batches'}: ${receipt.definitionUpdates} ${receipt.definitionUpdates === 1 ? 'place or agent change' : 'place or agent changes'} and ${receipt.relationshipUpdates} ${receipt.relationshipUpdates === 1 ? 'relationship change' : 'relationship changes'}.`
    + (receipt.revision !== undefined ? ` Last saved revision: ${receipt.revision}.` : '')
}
