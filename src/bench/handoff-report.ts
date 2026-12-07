import assert from 'node:assert/strict'
import { z } from 'zod'
import { contentHash, hashJson } from '../kernel/canonical.js'
import { digest, identifier, usageKeys, usageSchema, zeroUsage } from '../kernel/spec.js'
import { checkedHandoff, handoffDisposition, handoffPacketSchema, scoreHandoff, verifiedHandoff } from './handoff-corpus.js'
import type { HandoffDossier, HandoffPacket } from './handoff-corpus.js'
import { handoffReceipt, handoffRequest, handoffStudySchema, interpretHandoff, prepareHandoffStudy, summarizeHandoffTrials } from './handoff-study.js'
import { checkAnalysis } from './report-integrity.js'

const decision = z.strictObject({ receipt: handoffReceipt, choice: handoffDisposition.nullable() })
const trial = z.strictObject({
  id: identifier, family: z.string(), coverage: z.enum(['complete', 'partial']), expected: handoffDisposition,
  extraction: handoffReceipt, checked: handoffPacketSchema,
  answer: z.unknown(), scores: z.unknown(), augmentation: z.unknown().optional(),
  decisions: z.strictObject({ raw: decision, checked: decision, learned: decision, verified: decision.optional() }),
})
const studyReport = z.strictObject({
  version: z.literal(1), complete: z.literal(true), exceeded: z.literal(false), promptAllowanceFailures: z.literal(0),
  planHash: digest, corpusHash: digest, spent: usageSchema, trials: z.array(trial).min(1).max(1000),
  calibration: z.unknown(), holdout: z.unknown(), byCoverage: z.strictObject({ complete: z.unknown(), partial: z.unknown() }),
})

export function verifyHandoffReport(input: unknown, candidate: unknown) {
  const plan = handoffStudySchema.parse(input)
  const report = studyReport.parse(candidate)
  const { corpus, dossiers, reviewArms, route, expectedCalls } = prepareHandoffStudy(plan)
  assert.equal(report.planHash, hashJson(plan), 'The handoff report belongs to a different plan.')
  assert.equal(report.corpusHash, corpus.corpusHash, 'The handoff report belongs to a different corpus.')
  assert.deepEqual(report.trials.map(trial => trial.id), dossiers.map(dossier => dossier.id), 'Handoff trials differ from the registered corpus order.')
  const spent = { ...zeroUsage }
  let measuredCalls = 0
  let usableDecisions = 0

  function verifyReceipt(receipt: z.infer<typeof handoffReceipt>, dossier: HandoffDossier, arm: Parameters<typeof handoffRequest>[1],
    packet?: HandoffPacket) {
    const request = handoffRequest(dossier, arm, packet)
    const expected = route.describe(request.system, JSON.stringify(request.input), request.format)
    assert.equal(receipt.requestHash, expected.requestHash, 'A handoff request differs from replay.')
    if (receipt.content === undefined) {
      assert.equal(receipt.responseHash, undefined)
      assert.equal(receipt.finished, undefined)
      assert.equal(receipt.providerRequestId, undefined)
      assert.equal(receipt.measured, false, 'A measured handoff receipt requires its response text.')
    } else {
      assert.equal(typeof receipt.finished, 'boolean')
      assert.equal(receipt.responseHash, contentHash(receipt.content), 'A handoff response differs from its digest.')
    }
    assert.deepEqual(receipt.usage, receipt.measured
      ? route.account(receipt.usage.inputTokens, receipt.usage.outputTokens) : expected.limit)
    assert.ok(usageKeys.every(unit => receipt.usage[unit] <= expected.limit[unit]), 'A handoff call exceeded its reservation.')
    for (const unit of usageKeys) spent[unit] += receipt.usage[unit]
    measuredCalls += Number(receipt.measured)
  }

  const trials = report.trials.map((item, index) => {
    const dossier = dossiers[index]
    assert.equal(item.family, dossier.family)
    assert.equal(item.coverage, dossier.coverage)
    assert.equal(item.expected, dossier.expected, 'A handoff outcome label differs from its source evidence.')
    const checked = checkedHandoff(dossier)
    assert.deepEqual(item.checked, checked, 'A checked handoff differs from its source evidence.')
    verifyReceipt(item.extraction, dossier, 'extract')
    const answer = interpretHandoff(item.extraction.content ?? '', dossier, item.extraction.measured && !!item.extraction.finished)
    assert.deepEqual(item.answer, answer, 'The saved handoff packet differs from its extraction response.')
    const scores = { checked: scoreHandoff(dossier, checked), learned: scoreHandoff(dossier, answer.packet) }
    assert.deepEqual(item.scores, scores)
    const augmentation = plan.corpus.version === 2 ? verifiedHandoff(dossier, answer.packet) : undefined
    assert.deepEqual(item.augmentation, augmentation, 'The saved augmented handoff differs from its verified source claims.')
    assert.equal(Boolean(item.decisions.verified), Boolean(augmentation))
    for (const arm of reviewArms) {
      const { receipt, choice } = item.decisions[arm]!
      const packet = arm === 'checked' ? checked : arm === 'verified' ? augmentation!.packet : answer.packet
      verifyReceipt(receipt, dossier, arm, packet)
      const selected = receipt.measured && receipt.finished ? handoffDisposition.safeParse(receipt.content?.trim()).data ?? null : null
      assert.equal(choice, selected, 'A handoff decision differs from its response.')
      usableDecisions += Number(selected !== null)
    }
    return { ...item, checked, answer, scores, augmentation }
  })
  assert.deepEqual(report.spent, spent, 'Handoff report spend differs from its receipts.')
  assert.equal(spent.inferenceCalls, expectedCalls)
  assert.ok(usageKeys.every(unit => spent[unit] <= plan.budget[unit]), 'Handoff spend exceeds the study budget.')
  const calibration = summarizeHandoffTrials(trials.slice(0, corpus.calibration.length), plan)
  const holdoutTrials = trials.slice(corpus.calibration.length)
  const holdout = summarizeHandoffTrials(holdoutTrials, plan)
  const byCoverage = {
    complete: summarizeHandoffTrials(holdoutTrials.filter(x => x.coverage === 'complete'), plan),
    partial: summarizeHandoffTrials(holdoutTrials.filter(x => x.coverage === 'partial'), plan),
  }
  checkAnalysis(report.calibration, calibration, 'Handoff calibration metrics')
  checkAnalysis(report.holdout, holdout, 'Handoff holdout metrics')
  checkAnalysis(report.byCoverage, byCoverage, 'Handoff coverage metrics')
  return { kind: 'handoff-study', planHash: report.planHash, corpusHash: report.corpusHash, reportHash: hashJson(candidate),
    measuredCalls, usableDecisions, spent, calibration, holdout, byCoverage }
}
