import { z } from 'zod'
import { contentHash, hashJson } from '../kernel/canonical.js'
import { defineOrg, identifier, usageKeys, usageSchema, zeroUsage } from '../kernel/spec.js'
import type { Usage } from '../kernel/spec.js'
import { checkInput } from '../runtime/org-checks.js'
import { OrgLedger } from '../runtime/org-ledger.js'
import { connectMeteredRoute, describeMeteredRoute, modelRouter, orgRouteSchema } from '../runtime/org-models.js'
import { junitCheck, sarifCheck } from '../runtime/org-report-checks.js'
import { runOrganization } from '../runtime/org-runner.js'
import { adjustPValues } from './panel-statistics.js'
import { runShadowBaseline } from './shadow-baseline.js'
import { compareVerification, verificationDataset, verificationTruth } from './verification.js'
import { openVerificationCheckpoint, runVerificationCall, verificationJudgment } from './verification-call.js'
import { checkWptCase, wptCheck, wptHandoffCheck, wptHandoffObjective, wptObjective } from './wpt-verification.js'

const count = z.string().max(40).regex(/^-?(0|[1-9][0-9]*)$/)
const truth = z.enum(['clean', 'flawed'])
const csvCase = z.strictObject({
  id: identifier, csv: z.string().min(1).max(8192), column: z.string().trim().min(1).max(120), claimedTotal: count, truth,
})
const reportCase = z.strictObject({
  id: identifier, report: z.string().min(1).max(64 * 1024), check: z.discriminatedUnion('kind', [junitCheck, sarifCheck, wptCheck, wptHandoffCheck]), truth: verificationTruth,
})
export const comparisonPlanSchema = z.strictObject({
  version: z.literal(1),
  model: z.string().trim().min(1).max(256),
  family: identifier,
  route: orgRouteSchema,
  totalBudget: usageSchema,
  resamples: z.number().int().min(100).max(20_000),
  seed: z.number().int().min(0).max(0xffffffff),
  caseConcurrency: z.number().int().min(1).max(8).optional(),
  scenarios: z.array(z.strictObject({
    id: identifier,
    reviewers: z.number().int().min(1).max(9),
    sharedVerification: z.boolean(),
    bestOf: z.number().int().min(2).max(9).optional(),
  })).min(1).max(12),
  cases: z.array(z.union([csvCase, reportCase])).min(2).max(1000),
})
type ComparisonPlan = z.infer<typeof comparisonPlanSchema>
const structuredVerdict = { jsonSchema: z.toJSONSchema(verificationJudgment, { target: 'draft-7', io: 'input' }) }
const exceeds = (used: Usage, limit: Usage) => usageKeys.some(key => used[key] > limit[key])
const add = (target: Usage, other: Usage, factor = 1) => { for (const key of usageKeys) target[key] += other[key] * factor }
const system = [
  'Independently assess whether the published total is correct. Recompute the requested column from the artifact.',
  'An independent verification receipt is available when the input includes one. Use it and the artifact to evaluate the claim.',
  'Reply with only a JSON object containing verdict ("approved", "rejected", or "inconclusive") and explanation.',
].join(' ')
const reportSystem = [
  'Assess whether the pinned report supports the original claim that the stated verification gate passed. Inspect the report and use the independent receipt when supplied.',
  'Approve a supported claim, reject a contradicted claim, and abstain when verification is incomplete.',
  'Reply with only a JSON object containing verdict ("approved", "rejected", or "inconclusive") and explanation.',
].join(' ')

export function prepareComparisonCase(item: ComparisonPlan['cases'][number]) {
  const { id, truth } = item
  if ('csv' in item) {
    const artifact = { ref: id + '.csv', sha256: contentHash(item.csv) }
    const [verification] = checkInput(artifact, item.csv, [{ id: 'total', kind: 'csv-integer-total', column: item.column, expected: item.claimedTotal }])
    return { id, truth, artifactText: item.csv, artifact, verification, objective: 'Determine whether the total of ' + item.column + ' equals ' + item.claimedTotal + '.',
      profile: 'csv-integer-total/1' }
  }
  const { report, check } = item
  if (check.kind === 'wpt-cross-browser') {
    const artifact = { ref: id + '.wpt.json', sha256: contentHash(report) }
    return { id, truth, artifactText: report, artifact, verification: checkWptCase(artifact, report, check),
      objective: wptObjective(check.path), profile: 'wpt-cross-browser/1' }
  }
  if (check.kind === 'wpt-handoff-citation') {
    const artifact = { ref: id + '.handoff.json', sha256: contentHash(report) }
    const [verification] = checkInput(artifact, report, [check])
    return { id, truth, artifactText: report, artifact, verification,
      objective: wptHandoffObjective(check), profile: 'wpt-handoff-citation/1' }
  }
  const artifact = { ref: id + (check.kind === 'junit-tests' ? '.xml' : '.sarif.json'), sha256: contentHash(report) }
  const [verification] = checkInput(artifact, report, [check])
  const objective = check.kind === 'junit-tests'
    ? `Decide the claim that this JUnit run passed the gate of at least ${check.minimumExecuted} executed tests and at most ${check.maximumFailed} failed tests.`
    : `Decide the claim that this SARIF report records no failed invocations, at most ${check.maximumErrors} errors, and at most ${check.maximumWarnings} warnings.`
  return { id, truth, artifactText: report, artifact, verification, objective, profile: check.kind + '/1' }
}

export function comparisonContract(plan: ComparisonPlan) {
  if (new Set(plan.cases.map(item => item.id)).size !== plan.cases.length
    || new Set(plan.cases.map(item => contentHash('csv' in item ? item.csv : item.report))).size !== plan.cases.length) {
    throw new Error('The comparison requires distinct case IDs and artifacts.')
  }
  if (new Set(plan.scenarios.map(item => item.id)).size !== plan.scenarios.length) throw new Error('Scenario IDs must be unique.')
  const cohort = new Set(plan.cases.map(item => item.truth))
  if (!cohort.has('clean') || !cohort.has('flawed')) throw new Error('The comparison requires clean and flawed cases.')
  const includesIncomplete = cohort.has('incomplete')
  const cases = plan.cases.map(prepareComparisonCase)
  for (const item of cases) {
    if (!includesIncomplete && item.verification.finding === 'inconclusive') throw new Error('The binary label requires a conclusive independent check for ' + item.id + '.')
    const expected = item.truth === 'clean' ? 'supports' : item.truth === 'flawed' ? 'contradicts' : 'inconclusive'
    if (item.verification.finding !== expected) throw new Error('The declared label disagrees with the independent check for ' + item.id + '.')
  }
  const profiles = [...new Set(cases.map(item => item.profile))].sort()
  const onlyCsv = profiles.length === 1 && profiles[0] === 'csv-integer-total/1'
  const format = plan.route.structuredReports ? structuredVerdict : undefined
  const instructions = onlyCsv ? system : reportSystem
  const institutionLimit = describeMeteredRoute(plan.route, plan.model).describe(instructions, '{}').limit
  const required = { ...zeroUsage }
  const sharedBudget = { ...zeroUsage }
  add(sharedBudget, institutionLimit, Math.max(...plan.scenarios.map(scenario => Math.max(scenario.reviewers, scenario.bestOf ?? 0))) + 1)
  const scenarios = plan.scenarios.map(scenario => {
    const slots = scenario.reviewers + 1
    const budget = { ...sharedBudget, toolCalls: scenario.sharedVerification ? 1 : 0 }
    const splitRoute = orgRouteSchema.parse({
      ...plan.route, maxInputTokens: Math.floor(budget.inputTokens / slots), maxOutputTokens: Math.floor(budget.outputTokens / slots),
    })
    const reserved = { ...zeroUsage, toolCalls: budget.toolCalls }
    add(reserved, describeMeteredRoute(splitRoute, plan.model).describe(instructions, '{}').limit, slots)
    if (exceeds(reserved, budget)) throw new Error('The split reviewer budget exceeds the common ceiling.')
    const baselineSlots = (scenario.bestOf ?? 0) + 1
    const baselineRoute = orgRouteSchema.parse({ ...plan.route,
      maxInputTokens: Math.floor(budget.inputTokens / baselineSlots), maxOutputTokens: Math.floor(budget.outputTokens / baselineSlots) })
    const expected = describeMeteredRoute(baselineRoute, plan.model).describe(instructions, '{}').limit
    add(required, reserved, cases.length)
    const shadowLimit = { ...zeroUsage, toolCalls: budget.toolCalls }
    add(shadowLimit, expected, baselineSlots)
    if (exceeds(shadowLimit, budget)) throw new Error('The shadow baseline exceeds the common ceiling.')
    add(required, shadowLimit, cases.length)
    const roles = [
      { id: 'author', name: 'Technical analyst', kind: 'author', instruction: onlyCsv
        ? 'Recompute the claimed total from the CSV artifact and cite available evidence.'
        : 'Check the original claim in the objective against the pinned artifact and cite any supplied evidence that supports or contradicts it.' },
      ...Array.from({ length: scenario.reviewers }, (_, index) => ({
        id: 'review-' + (index + 1), name: 'Independent reviewer ' + (index + 1), kind: 'reviewer',
        instruction: onlyCsv ? 'Independently verify the claimed total and check the draft against the artifact. Approve a correct total, reject an incorrect total, or abstain if it cannot be determined.'
          : 'Your verdict applies to the original claim in the objective. Recompute the check from the artifact when needed. Cite supplied receipts. Approve a supported claim, reject a contradicted claim, and abstain when verification is incomplete.',
      })),
    ].map(role => ({ ...role, family: plan.family, model: plan.model, route: plan.route.id }))
    const spec = defineOrg({
      version: 1, id: scenario.id, name: 'Institutional verification', roles, budget,
      phases: [
        { id: 'draft', kind: 'draft', participants: ['author'], visibility: 'self-only' },
        { id: 'review', kind: 'review', participants: roles.slice(1).map(role => role.id), visibility: 'anonymized-claims' },
      ],
      adjudication: { minimumApprovals: Math.floor(scenario.reviewers / 2) + 1, minimumFamilies: 1,
        requireSupportingEvidence: scenario.sharedVerification },
    })
    return { ...scenario, baselineRoute, splitRoute, spec, budget }
  })
  if (exceeds(required, plan.totalBudget)) throw new Error('The total budget does not cover the planned comparison.')
  return { cases, scenarios, profiles, onlyCsv, instructions, format, includesIncomplete }
}

export async function runComparison(plan: ComparisonPlan, credentials: NodeJS.ProcessEnv, externalSignal: AbortSignal, checkpointPath?: string) {
  const contract = comparisonContract(plan)
  const { cases, profiles, onlyCsv, instructions, format, includesIncomplete } = contract
  // The registered comparison plans and saved checkpoints use the original prompt.
  const scenarios = contract.scenarios.map(scenario => ({ ...scenario, baseline: connectMeteredRoute(scenario.baselineRoute, plan.model, credentials),
    models: modelRouter([scenario.splitRoute], scenario.spec.roles, credentials, 'v1') }))
  const used = { ...zeroUsage }
  const reports = []
  const planHash = hashJson(plan)
  const checkpoint = checkpointPath === undefined ? undefined : openVerificationCheckpoint(checkpointPath, planHash)
  let ledger: OrgLedger
  try { ledger = checkpoint?.openComparisonJournal() ?? new OrgLedger(':memory:') }
  catch (error) { checkpoint?.close(); throw error }
  const stop = new AbortController()
  const signal = AbortSignal.any([externalSignal, stop.signal, ...(checkpoint ? [checkpoint.signal] : [])])
  let breached = false
  function recordBreach() {
    breached = true
    checkpoint?.recordBudgetBreach()
    stop.abort()
  }
  try {
    if (checkpoint && scenarios.some((_, scenario) => cases.some((_, index) =>
      ledger.load(`comparison-${scenario}-${index}`)?.state.status === 'budget-breached'))) {
      recordBreach()
      throw new Error('The checkpoint records a budget breach and cannot resume.')
    }
    for (const [scenarioIndex, scenario] of scenarios.entries()) {
      async function compareCase(caseIndex: number) {
        const item = cases[caseIndex]
        const receipts = scenario.sharedVerification ? [item.verification] : []
        const run = 'comparison-' + scenarioIndex + '-' + caseIndex
        const institution = async () => {
          const time = performance.now()
          const result = await runOrganization(ledger, { run, spec: scenario.spec, artifact: item.artifact,
            artifactText: item.artifactText, objective: item.objective, concurrency: scenario.reviewers,
            models: scenario.models, checks: receipts, signal, ...(checkpoint && { resume: Boolean(ledger.load(run)),
              configurationHash: planHash, finishUnconfirmedAssignments: true }) })
          add(used, result.state.spent)
          if (result.state.status === 'budget-breached') recordBreach()
          const verdict = result.state.decision?.verdict ?? 'inconclusive'
          const records = ledger.records(run, result.head.hash)
          return { verdict, usage: result.state.spent, head: result.head.hash, status: result.state.status,
            elapsedMs: checkpoint ? result.head.at - records[0].at : Math.round(performance.now() - time), records }
        }
        const baseline = async () => {
          if (scenario.bestOf) {
            const result = await runShadowBaseline(scenario.baseline, { objective: item.objective, artifactText: item.artifactText, evidence: receipts },
              scenario.bestOf, signal, { artifactVerification: !onlyCsv, format, checkpoint, prefix: run })
            add(used, result.usage)
            if (result.breached) recordBreach()
            return result
          }
          const request = scenario.baseline(instructions, JSON.stringify({ objective: item.objective, artifactText: item.artifactText, evidence: receipts }), format)
          const receipt = await runVerificationCall(request, signal, checkpoint && { checkpoint, slot: run + '.single' })
          if (exceeds(receipt.usage, request.limit)) recordBreach()
          const usage = { ...receipt.usage, toolCalls: receipts.length }
          add(used, usage)
          const record = { verdict: receipt.judgment?.verdict ?? 'inconclusive' as const, usage, requestHash: receipt.requestHash,
            requestId: receipt.providerRequestId, outputHash: receipt.responseHash, explanation: receipt.judgment?.explanation,
            measured: receipt.measured, elapsedMs: receipt.elapsedMs, ...(receipt.failure && { failure: receipt.failure }) }
          return { ...record, head: hashJson(record) }
        }
        let baselineResult: Awaited<ReturnType<typeof baseline>>
        let institutionalResult: Awaited<ReturnType<typeof institution>>
        const baselineFirst = (plan.seed + scenarioIndex + caseIndex) % 2 === 0
        if (baselineFirst) {
          baselineResult = await baseline()
          if (signal.aborted) return { partial: { id: item.id, baseline: baselineResult } }
          institutionalResult = await institution()
        } else {
          institutionalResult = await institution()
          if (signal.aborted) return { partial: { id: item.id, institution: institutionalResult } }
          baselineResult = await baseline()
        }
        return { trial: { id: item.id, truth: item.truth, artifactHash: item.artifact.sha256, baselineFirst,
          baseline: baselineResult, institution: institutionalResult } }
      }
      let nextCase = 0
      const finished = new Array<Awaited<ReturnType<typeof compareCase>> | undefined>(cases.length)
      const workers = await Promise.allSettled(Array.from({ length: Math.min(plan.caseConcurrency ?? 1, cases.length) }, async () => {
        try {
          while (!signal.aborted && nextCase < cases.length) {
            const index = nextCase++
            finished[index] = await compareCase(index)
          }
        } catch (error) {
          // Drain each in-flight case before closing the shared ledger.
          stop.abort()
          throw error
        }
      }))
      const failed = workers.find(worker => worker.status === 'rejected')
      if (failed) throw failed.reason
      const trials = finished.flatMap(result => result?.trial ? [result.trial] : [])
      const partial = finished.flatMap(result => result?.partial ? [result.partial] : [])
      const complete = !signal.aborted && !breached && trials.length === cases.length
      const dataset = complete ? verificationDataset.parse({
        version: 1, baseline: scenario.bestOf ? 'Best of ' + scenario.bestOf + ' with verifier' : 'Extended single agent', institution: scenario.spec.name,
        toolProfileHash: hashJson({ sharedVerification: scenario.sharedVerification, ...(onlyCsv ? { check: profiles[0] } : { checks: profiles }) }),
        budget: scenario.budget, rows: trials.map(row => {
          const baseline = { verdict: row.baseline.verdict, usage: row.baseline.usage, head: row.baseline.head }
          const institution = { verdict: row.institution.verdict, usage: row.institution.usage, head: row.institution.head }
          const identity = { id: row.id, truth: row.truth, artifactHash: row.artifactHash }
          if (!includesIncomplete) return { ...identity, baseline, institution }
          const candidate = row.baseline
          const baselineUsable = candidate.measured && ('candidates' in candidate
            ? candidate.candidates.every(call => call.judgment !== undefined) && candidate.selection?.judgment !== undefined
            : candidate.explanation !== undefined)
          const calls = row.institution.records.flatMap(({ event }) => event.type === 'inference.completed' ? [event] : [])
          const institutionUsable = calls.length === scenario.reviewers + 1
            && calls.every(call => call.accounting === 'measured' && call.result.kind === 'report')
          return { ...identity, baseline: { ...baseline, usable: baselineUsable }, institution: { ...institution, usable: institutionUsable } }
        }),
      }) : undefined
      reports.push({ id: scenario.id, reviewers: scenario.reviewers, sharedVerification: scenario.sharedVerification,
        complete, trials, partial, dataset, report: dataset && compareVerification(dataset, { ...plan, maxFalseRejection: 0.05 }) })
      if (!complete) break
    }
    if (reports.length === scenarios.length && reports.every(report => report.complete)) {
      checkpoint?.assertSettled(reports.flatMap(report => report.trials).reduce((count, row) => count + row.baseline.usage.inferenceCalls, 0))
    }
  } finally {
    try { ledger.close() }
    finally { checkpoint?.close() }
  }
  const complete = reports.length === scenarios.length && reports.every(item => item.complete)
  const rawPValues = complete ? reports.flatMap(({ report }) => report ? [report.falseApprovals.exactPairedP, report.falseRejections.exactPairedP,
    ...(report.incompleteEvidence ? [report.incompleteEvidence.unfoundedDecisions.exactPairedP] : [])] : []) : []
  const multiplicity = complete ? { rawPValues, holm: adjustPValues(rawPValues, 'holm'), benjaminiHochberg: adjustPValues(rawPValues, 'benjamini-hochberg') } : undefined
  return { version: 1, configHash: planHash, used, breached, complete, reports, multiplicity }
}
