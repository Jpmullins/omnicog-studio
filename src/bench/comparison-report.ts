import assert from 'node:assert/strict'
import { z } from 'zod'
import { hashJson } from '../kernel/canonical.js'
import { inferenceFailureSchema } from '../kernel/events.js'
import type { EvidenceReceipt } from '../kernel/events.js'
import { replayJournal } from '../kernel/journal.js'
import { peerView } from '../kernel/reducer.js'
import { digest, identifier, usageKeys, usageSchema, zeroUsage } from '../kernel/spec.js'
import type { Usage } from '../kernel/spec.js'
import { describeMeteredRoute, describeModelRouter } from '../runtime/org-models.js'
import { comparisonContract, comparisonPlanSchema } from './comparison-runner.js'
import { adjustPValues } from './panel-statistics.js'
import { shadowPrompts } from './shadow-baseline.js'
import { compareVerification, verificationDataset, verificationTruth } from './verification.js'
import { verificationCallReceipt, verificationJudgment } from './verification-call.js'

const elapsed = z.number().int().nonnegative().max(100_000_000_000)
const verdict = verificationJudgment.shape.verdict
const arm = z.strictObject({ verdict, usage: usageSchema, head: digest, elapsedMs: elapsed })
const baseline = arm.extend({ measured: z.boolean(), explanation: verificationJudgment.shape.explanation.optional() })
const single = baseline.extend({ requestHash: digest, requestId: verificationCallReceipt.shape.providerRequestId,
  outputHash: digest.optional(), failure: inferenceFailureSchema.optional() })
const sample = verificationCallReceipt.extend({ requestHash: digest.optional() })
const shadow = baseline.extend({ candidates: z.array(sample).min(2).max(9), selection: verificationCallReceipt.optional(), breached: z.literal(false) })
const trial = z.strictObject({ id: identifier, artifactHash: digest, truth: verificationTruth, baselineFirst: z.boolean(),
  baseline: z.union([shadow, single]), institution: arm.extend({ status: z.literal('complete'), records: z.array(z.unknown()).min(1) }),
})
const summary = z.strictObject({
  version: z.literal(1), configHash: digest, complete: z.literal(true), breached: z.literal(false), used: usageSchema,
  reports: z.array(z.strictObject({
    id: identifier, reviewers: z.number().int().min(1).max(9), sharedVerification: z.boolean(), complete: z.literal(true),
    trials: z.array(trial).min(2).max(1000), partial: z.tuple([]), dataset: verificationDataset, report: z.unknown(),
  })).min(1).max(12),
  multiplicity: z.strictObject({ rawPValues: z.array(z.number()), holm: z.array(z.number()), benjaminiHochberg: z.array(z.number()) }).optional(),
})

const comparisonEvents = new Set(['run.opened', 'input.checked', 'budget.reserved', 'inference.completed',
  'budget.settled', 'role.failed', 'phase.closed', 'run.paused', 'run.resumed'])
type Contract = ReturnType<typeof comparisonContract>
type Item = Contract['cases'][number]
type Scenario = Contract['scenarios'][number]
type Trial = z.infer<typeof trial>
type Route = ReturnType<typeof describeMeteredRoute>
type Request = ReturnType<Route['describe']>

function add(total: Usage, used: Usage) {
  for (const unit of usageKeys) total[unit] += used[unit]
}

function checkAccounting(usage: Usage, measured: boolean, limit: Usage, route: Route) {
  assert.deepEqual(usage, measured ? route.account(usage.inputTokens, usage.outputTokens) : limit)
  for (const unit of usageKeys) assert.ok(usage[unit] <= limit[unit], 'Inference usage exceeds the reserved allowance.')
}

function checkHash(actual: unknown, expected: unknown, label: string) {
  assert.equal(hashJson(actual), hashJson(expected), label)
}

function verifyBaseline(row: Trial['baseline'], item: Item, evidence: EvidenceReceipt[], contract: Contract,
  scenario: Scenario, model: string, verifyRequests: boolean) {
  const { head, ...record } = row
  assert.equal(head, hashJson(record), 'The baseline head differs from its recorded receipts.')
  const route = describeMeteredRoute(scenario.baselineRoute, model)
  const input = { objective: item.objective, artifactText: item.artifactText, evidence }
  const allowance = route.describe(contract.instructions, '{}').limit
  const request = (instructions: string, data: unknown) => route.describe(instructions, JSON.stringify(data), contract.format)
  let measured = 0
  let usable = 0
  const usage = { ...zeroUsage, toolCalls: evidence.length }
  const inspectCall = (receipt: z.infer<typeof sample>, expected: Request) => {
    assert.equal(receipt.requestHash, expected.requestHash, 'The baseline request differs from its registered prompt.')
    checkAccounting(receipt.usage, receipt.measured, expected.limit, route)
    if (receipt.measured) digest.parse(receipt.responseHash)
    if (receipt.judgment) assert.equal(receipt.measured, true, 'A usable judgment must have measured usage.')
    measured += Number(receipt.measured)
    usable += Number(Boolean(receipt.judgment))
    add(usage, receipt.usage)
  }
  if ('candidates' in row) {
    assert.equal(row.candidates.length, scenario.bestOf)
    const prompts = shadowPrompts(!contract.onlyCsv)
    for (const call of row.candidates) {
      let expected: Request
      try { expected = request(prompts.sample, input) }
      catch (error) {
        if (call.requestHash !== undefined) throw error
        assert.deepEqual(call.usage, zeroUsage)
        assert.equal(call.measured, false)
        assert.equal(call.judgment, undefined)
        assert.equal(call.responseHash, undefined)
        continue
      }
      inspectCall(call, expected)
    }
    const candidates = row.candidates.flatMap(call => call.judgment
      ? [{ ...call.judgment, explanation: call.judgment.explanation.slice(0, 384) }] : [])
    assert.equal(Boolean(row.selection), candidates.length > 0, 'The selector must follow the usable candidate reports.')
    if (row.selection) inspectCall(row.selection, request(prompts.selection, { ...input, candidates }))
    assert.equal(row.measured, row.candidates.every(call => call.measured) && (row.selection?.measured ?? true))
    assert.equal(row.verdict, row.selection?.judgment?.verdict ?? 'inconclusive')
    assert.equal(row.explanation, row.selection?.judgment?.explanation)
    assert.deepEqual(row.usage, usage)
    return { measured, usable, complete: usable === scenario.bestOf! + 1 }
  }
  assert.equal(scenario.bestOf, undefined)
  if (verifyRequests) assert.equal(row.requestHash, request(contract.instructions, input).requestHash,
    'The single-agent request differs from its registered prompt.')
  assert.equal(row.usage.toolCalls, evidence.length)
  checkAccounting({ ...row.usage, toolCalls: 0 }, row.measured, allowance, route)
  if (row.measured) digest.parse(row.outputHash)
  if (row.explanation !== undefined) assert.equal(row.measured, true, 'A usable judgment must have measured usage.')
  else assert.equal(row.verdict, 'inconclusive')
  return { measured: Number(row.measured), usable: Number(row.explanation !== undefined), complete: row.explanation !== undefined }
}

function verifyInstitution(row: Trial['institution'], item: Item, evidence: EvidenceReceipt[], scenario: Scenario, model: string,
  run: string, planHash: string, verifyRequests: boolean) {
  const route = describeMeteredRoute(scenario.splitRoute, model)
  const describe = describeModelRouter([scenario.splitRoute], scenario.spec.roles, 'v1')
  const requests = new Map<string, Request>()
  let measured = 0
  let usable = 0
  const { state, head } = replayJournal(row.records, row.head, (previous, current) => {
    const { event } = current.head
    assert.ok(comparisonEvents.has(event.type), 'The comparison journal contains an unregistered intervention.')
    if (event.type === 'run.opened') {
      assert.deepEqual(event.artifact, item.artifact)
      assert.equal(event.objective, item.objective)
      checkHash(event.spec, scenario.spec, 'The institutional charter differs from the comparison plan.')
      if (event.configurationHash !== undefined) assert.equal(event.configurationHash, planHash)
      assert.equal(event.compilation, undefined)
      assert.equal(event.reorganization, undefined)
      assert.equal(event.forkedFrom, undefined)
      assert.deepEqual(event.memory ?? [], [])
    }
    if (event.type === 'input.checked') assert.deepEqual(event.receipt, evidence.find(receipt => receipt.id === event.receipt.id))
    if (event.type === 'budget.settled') {
      assert.notEqual(event.accounting, 'measured', 'Measured usage requires an inference receipt.')
      assert.deepEqual(event.usage, event.accounting === 'conservative' ? previous!.state.reservations.get(event.id)!.limit : zeroUsage)
    }
    if (event.type === 'budget.reserved' && verifyRequests) {
      const role = scenario.spec.roles.find(role => role.id === event.role)!
      const expected = describe(role, { ...peerView(previous!.state, role.id), artifactText: item.artifactText })
      assert.deepEqual(event.limit, expected.limit)
      if (event.requestHash !== undefined) assert.equal(event.requestHash, expected.requestHash)
      requests.set(event.id, expected)
    }
    if (event.type === 'inference.completed') {
      const reservation = previous!.state.reservations.get(event.id)!
      const { receipt, accounting } = event
      assert.equal(receipt.model, model)
      assert.equal(receipt.provider, scenario.splitRoute.id)
      if (verifyRequests) assert.equal(receipt.requestHash, requests.get(event.id)?.requestHash, 'The institutional request differs from its registered prompt.')
      if (accounting === 'unstarted') assert.deepEqual(event.usage, zeroUsage)
      else checkAccounting(event.usage, accounting === 'measured', reservation.limit, route)
      if (accounting === 'measured') {
        digest.parse(receipt.responseHash)
        measured++
      }
      if (event.result.kind === 'report') {
        assert.equal(accounting, 'measured')
        usable++
      }
    }
  })
  assert.equal(head.run, run)
  assert.equal(state.status, row.status)
  assert.equal(state.decision?.verdict ?? 'inconclusive', row.verdict)
  assert.deepEqual(state.spent, row.usage)
  assert.equal(state.evidence.size, evidence.length)
  assert.ok([...state.evidence.values()].every(record => record.checked))
  return { measured, usable, complete: usable === scenario.reviewers + 1 }
}

export function verifyComparisonReport(input: unknown, candidate: unknown, { trustedLegacy = false } = {}) {
  const plan = comparisonPlanSchema.parse(input)
  const saved = summary.parse(candidate)
  const configHash = hashJson(plan)
  assert.equal(saved.configHash, configHash, 'The report belongs to a different comparison plan.')
  const verifyRequests = saved.multiplicity !== undefined
  if (!verifyRequests && (!trustedLegacy || plan.scenarios.some(scenario => scenario.bestOf !== undefined))) {
    throw new Error('Supply a trusted SHA-256 to verify this historical single-agent report.')
  }
  const contract = comparisonContract(plan)
  assert.equal(saved.reports.length, contract.scenarios.length)
  const total = { ...zeroUsage }
  let measuredCalls = 0
  let usableCalls = 0
  const reports = saved.reports.map((result, scenarioIndex) => {
    const scenario = contract.scenarios[scenarioIndex]
    assert.equal(result.id, scenario.id)
    assert.equal(result.sharedVerification, scenario.sharedVerification)
    assert.equal(result.reviewers, scenario.reviewers)
    assert.equal(result.trials.length, contract.cases.length)
    const rows = result.trials.map((row, index) => {
      const item = contract.cases[index]
      assert.equal(row.id, item.id)
      assert.equal(row.artifactHash, item.artifact.sha256)
      assert.equal(row.truth, item.truth)
      assert.equal(row.baselineFirst, (plan.seed + scenarioIndex + index) % 2 === 0)
      const evidence = scenario.sharedVerification ? [item.verification] : []
      const institution = verifyInstitution(row.institution, item, evidence, scenario, plan.model, `comparison-${scenarioIndex}-${index}`, configHash, verifyRequests)
      const baseline = verifyBaseline(row.baseline, item, evidence, contract, scenario, plan.model, verifyRequests)
      measuredCalls += baseline.measured + institution.measured
      usableCalls += baseline.usable + institution.usable
      add(total, row.baseline.usage)
      add(total, row.institution.usage)
      return { id: item.id, truth: item.truth, artifactHash: item.artifact.sha256,
        baseline: { head: row.baseline.head, verdict: row.baseline.verdict, usage: row.baseline.usage,
          ...(contract.includesIncomplete && { usable: baseline.complete }) },
        institution: { head: row.institution.head, verdict: row.institution.verdict, usage: row.institution.usage,
          ...(contract.includesIncomplete && { usable: institution.complete }) } }
    })
    const toolProfileHash = hashJson({ sharedVerification: scenario.sharedVerification,
      ...(contract.onlyCsv ? { check: contract.profiles[0] } : { checks: contract.profiles }) })
    const dataset = verificationDataset.parse({ version: 1,
      baseline: scenario.bestOf ? 'Best of ' + scenario.bestOf + ' with verifier' : 'Extended single agent',
      institution: scenario.spec.name, budget: scenario.budget, toolProfileHash, rows })
    checkHash(result.dataset, dataset, 'The reported dataset differs from the replayed trials.')
    const report = compareVerification(dataset, { ...plan, maxFalseRejection: 0.05 })
    checkHash(result.report, report, 'The reported comparison differs from its recomputed statistics.')
    return { id: result.id, report }
  })
  assert.deepEqual(saved.used, total)
  for (const unit of usageKeys) assert.ok(total[unit] <= plan.totalBudget[unit], 'The comparison exceeded its registered budget.')
  const rawPValues = reports.flatMap(({ report }) => [report.falseApprovals.exactPairedP, report.falseRejections.exactPairedP,
    ...(report.incompleteEvidence ? [report.incompleteEvidence.unfoundedDecisions.exactPairedP] : [])])
  const multiplicity = { rawPValues, holm: adjustPValues(rawPValues, 'holm'), benjaminiHochberg: adjustPValues(rawPValues, 'benjamini-hochberg') }
  if (verifyRequests) assert.deepEqual(saved.multiplicity, multiplicity)
  return { version: 1, kind: 'compare', configHash, reportHash: hashJson(candidate), verifiedRequests: verifyRequests,
    used: total, measuredCalls, usableCalls, reports, multiplicity }
}
