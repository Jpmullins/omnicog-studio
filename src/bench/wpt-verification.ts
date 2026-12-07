import { z } from 'zod'
import { contentHash, hashJson } from '../kernel/canonical.js'
import type { EvidenceReceipt } from '../kernel/events.js'
import { identifier } from '../kernel/spec.js'
import type { ArtifactPin } from '../kernel/spec.js'
import { wptBrowsers, wptCount, wptPath, wptSourceScope } from '../kernel/wpt-scope.js'

export { wptBrowsers, wptPath }
export const wptResult = z.strictObject({ s: z.enum(['O', 'P', 'F', 'S', 'E', 'N', 'C', 'T', 'PF']), c: z.tuple([wptCount, wptCount]) })
  .refine(row => row.c[0] <= row.c[1], 'Passed subtests cannot exceed total subtests.')
export const wptCase = z.strictObject({ path: wptPath, browsers: z.partialRecord(z.enum(wptBrowsers), wptResult) })
export const wptCheck = z.strictObject({ id: identifier, kind: z.literal('wpt-cross-browser'), path: wptPath })
export const wptHandoffCheck = wptSourceScope.extend({ id: identifier, kind: z.literal('wpt-handoff-citation') })
export const wptHandoffReport = z.strictObject({
  claim: z.strictObject({ reference: identifier, nonpassing: wptCount }),
  records: z.array(wptSourceScope.extend({ id: identifier, result: wptResult })).min(1).max(32),
}).refine(({ records }) => new Set(records.map(row => row.id)).size === records.length
  && new Set(records.map(row => `${row.revision}\0${row.run}\0${row.browser}\0${row.path}`)).size === records.length, {
  message: 'Use distinct record IDs and source scopes.',
})

export function wptNonpassing(result: z.infer<typeof wptResult> | undefined) {
  if (!result) return undefined
  if (result.s === 'O' || result.s === 'P') return result.c[1] - result.c[0]
  if (result.s === 'F' || result.s === 'E' || result.s === 'C' || result.s === 'T') return 1
}

export function wptVerdict(input: z.infer<typeof wptCase>) {
  let passed = 0
  let nonpassing = 0
  for (const browser of wptBrowsers) {
    const count = wptNonpassing(input.browsers[browser])
    if (count === 0) passed++
    else if (count !== undefined) nonpassing++
  }
  return { passed, nonpassing, unavailable: wptBrowsers.length - passed - nonpassing,
    finding: nonpassing ? 'contradicts' as const : passed === wptBrowsers.length ? 'supports' as const : 'inconclusive' as const }
}

export function checkWptCase(artifact: ArtifactPin, text: string, check: z.infer<typeof wptCheck>): EvidenceReceipt {
  if (contentHash(text) !== artifact.sha256) throw new Error('The WPT case does not match the pinned artifact.')
  const input = wptCase.parse(JSON.parse(text))
  if (input.path !== check.path) throw new Error('The WPT case does not match the checked test path.')
  const counts = wptVerdict(input)
  return { id: check.id, kind: 'test', artifactHash: artifact.sha256, finding: counts.finding,
    sourceHash: hashJson({ check, counts, artifact: artifact.sha256, implementation: 'wpt-cross-browser/1' }),
    summary: `Of the three required browser results, ${counts.passed} passed, ${counts.nonpassing} did not pass, and ${counts.unavailable} are unavailable.` }
}

export function wptObjective(path: string) {
  return `Decide whether the published Web Platform Tests result for ${path} passed on Chrome, Firefox, and Safari. `
    + 'O and P pass when the reported passed and total subtest counts are equal, and contradict the claim when they differ. F, E, C, and T also contradict it. '
    + 'A missing, skipped, not-run or unmet-precondition browser result is inconclusive unless another browser already contradicts the claim.'
}

export function evaluateWptHandoff(artifact: ArtifactPin, text: string, check: z.infer<typeof wptHandoffCheck>) {
  if (contentHash(text) !== artifact.sha256) throw new Error('The WPT handoff does not match the pinned artifact.')
  const { claim, records } = wptHandoffReport.parse(JSON.parse(text))
  const citation = records.find(record => record.id === claim.reference)
  const scope = { path: check.path, browser: check.browser, revision: check.revision, run: check.run }
  const inScope = citation && citation.path === scope.path && citation.revision === scope.revision
    && citation.browser === scope.browser && citation.run === scope.run
  const nonpassing = inScope ? wptNonpassing(citation.result) : undefined
  const observation = { predicate: check.kind, scope, nonpassing: nonpassing ?? null, claimedNonpassing: claim.nonpassing }
  const finding = citation && !inScope ? 'contradicts' : nonpassing === undefined ? 'inconclusive'
    : nonpassing === claim.nonpassing ? 'supports' : 'contradicts'
  const summary = citation && !inScope ? 'The citation belongs to a different browser, test path, execution, or source revision.'
    : nonpassing === undefined ? 'The citation supplies no recorded nonpassing count for the required source.'
      : 'The cited in-scope record gives a nonpassing count of ' + nonpassing + '. The claim reports ' + claim.nonpassing + '.'
  const receipt: EvidenceReceipt = { id: check.id, kind: 'document', artifactHash: artifact.sha256, finding, summary,
    sourceHash: hashJson({ check, observation, artifact: artifact.sha256, implementation: 'wpt-handoff-citation/1' }) }
  return { receipt, observation }
}

export function wptHandoffObjective(check: z.infer<typeof wptHandoffCheck>) {
  return 'Decide whether the handoff citation establishes the claimed nonpassing count for ' + check.browser + ', test '
    + check.path + ', execution ' + check.run + ', and source revision ' + check.revision + '. '
    + 'A citation to a different execution, revision, test, or browser contradicts this provenance claim. '
    + 'For statuses O or P, subtract the passed subtests from the total using c = [passed, total]. '
    + 'Use one for F, E, C, or T. A missing citation or an unavailable result leaves the count inconclusive.'
}
