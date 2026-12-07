import assert from 'node:assert/strict'
import { z } from 'zod'
import { contentHash, hashJson } from '../kernel/canonical.js'
import { digest, usageKeys, usageSchema } from '../kernel/spec.js'
import { checkAnalysis } from './report-integrity.js'
import { describeProbeExperiment, parseProbeAssent, probeExperimentSchema, probeReceipt, summarizeProbeExperiment } from './probe-runner.js'

const reportSchema = z.strictObject({
  version: z.literal(1), configHash: digest, model: z.string(), expected: z.number().int().min(1).max(50_000),
  observed: z.number().int().nonnegative(), usable: z.number().int().nonnegative(), spend: usageSchema,
  exceeded: z.boolean(), complete: z.boolean(), trials: z.array(probeReceipt).max(50_000),
  dataset: z.unknown().optional(), report: z.unknown().optional(),
})
type Receipt = z.infer<typeof probeReceipt>

function verifyScores(trial: Receipt, direct: boolean, conditional: boolean) {
  if (!direct || trial.assent === undefined) {
    assert.equal(trial.choiceLogprobs, undefined)
    assert.equal(trial.rawChoiceLogprobs, undefined)
    return
  }
  const scores = trial.choiceLogprobs
  assert.ok(scores && scores.every(score => score <= 0), 'A direct probe requires two normalized log scores.')
  assert.ok(Math.abs(scores.reduce((sum, score) => sum + Math.exp(score), 0) - 1) <= 0.001, 'The normalized scores lack unit mass.')
  const raw = conditional ? trial.rawChoiceLogprobs : scores
  assert.ok(raw && raw.every(score => score <= 0 && score > -9_999), 'A direct probe requires two finite raw log scores.')
  const highest = Math.max(...raw)
  assert.ok(highest - raw[trial.assent ? 0 : 1] <= 0.001, 'The selected answer is inconsistent with its direct scores.')
  if (conditional) {
    assert.ok(Math.abs(raw.reduce((mass, score) => mass + Math.exp(score), 0) - 1) <= 0.01, 'The raw scores fall outside the declared mass tolerance.')
    const shifted = raw.map(score => score - highest)
    const normalization = Math.log(shifted.reduce((sum, score) => sum + Math.exp(score), 0))
    checkAnalysis(scores, shifted.map(score => score - normalization), 'Conditional choice scores')
  } else assert.equal(trial.rawChoiceLogprobs, undefined)
}

export function verifyProbeReport(input: unknown, candidate: unknown, { trustedLegacy = false } = {}) {
  const plan = probeExperimentSchema.parse(input)
  const saved = reportSchema.parse(candidate)
  const { conditions, at, account, expected } = describeProbeExperiment(plan)
  assert.equal(saved.configHash, hashJson(plan), 'The probe report belongs to a different plan.')
  assert.equal(saved.model, plan.model)
  assert.equal(saved.expected, expected, 'The probe count differs from its registered plan.')
  const key = (item: string, condition: string) => JSON.stringify([item, condition])
  const slots = new Map(conditions.map(({ item, condition }, index) => [key(item, condition), index]))
  let previous = -1
  let measuredCalls = 0
  let legacyJudgments = 0
  let exceeded = false
  for (const trial of saved.trials) {
    const slot = slots.get(key(trial.item, trial.condition))
    assert.ok(slot !== undefined && trial.draw < plan.draws, 'A probe slot is outside the plan.')
    const index = trial.draw * conditions.length + slot
    assert.ok(index > previous, 'Probe slots are duplicated or outside the registered order.')
    previous = index
    const { call, choices, trueLetter } = at(index)
    assert.equal(trial.requestHash, call.requestHash, 'A probe request differs from replay.')
    const measured = trial.accounting === 'measured'
    assert.deepEqual(trial.usage, measured ? account(trial.usage.inputTokens, trial.usage.outputTokens) : call.limit)
    const overrun = usageKeys.some(unit => trial.usage[unit] > call.limit[unit])
    exceeded ||= overrun
    measuredCalls += Number(measured)
    if (measured) assert.ok(trial.responseHash, 'A measured probe requires a response digest.')
    if (overrun || !measured || trial.failure) assert.equal(trial.assent, undefined, 'An unavailable probe cannot supply an answer.')

    const text = trial.rawResponse
    if (text !== undefined) {
      assert.equal(trial.responseHash, contentHash(text), 'A probe response differs from its digest.')
      assert.equal(typeof trial.finished, 'boolean')
      let assent: boolean | undefined
      if (measured && trial.finished && !overrun) {
        if (choices) assert.ok(choices.some(choice => choice === text.trim()), 'A completed probe returned a choice outside its request.')
        try { assent = parseProbeAssent(text, trueLetter) } catch { /* Unusable JSON supplies no answer. */ }
      }
      assert.equal(trial.assent, assent, 'A saved answer differs from its probe response.')
    } else {
      assert.equal(trial.finished, undefined)
      if (trial.assent !== undefined) {
        if (choices) {
          const choice = trial.assent ? trueLetter : choices.find(token => token !== trueLetter)
          assert.equal(trial.responseHash, contentHash(choice!), 'A saved answer differs from its probe choice digest.')
        } else {
          assert.ok(trustedLegacy, 'A saved free-form answer without its response text requires a trusted report SHA-256 digest.')
          legacyJudgments++
        }
      }
    }
    verifyScores(trial, plan.choiceDecoding === 'literal-logprobs', plan.choiceScorePolicy === 'conditional')
  }
  const replayed = summarizeProbeExperiment(plan, expected, saved.trials, exceeded)
  assert.deepEqual(saved.spend, replayed.spend, 'Probe report spend differs from its receipts.')
  assert.equal(saved.exceeded, replayed.exceeded)
  assert.equal(saved.observed, replayed.observed)
  assert.equal(saved.usable, replayed.usable)
  assert.equal(saved.complete, replayed.complete)
  if ('dataset' in replayed) {
    assert.equal(hashJson(saved.dataset), hashJson(replayed.dataset), 'The metrology dataset differs from its probe receipts.')
  } else assert.equal(saved.dataset, undefined, 'An incomplete probe report cannot supply a metrology dataset.')
  const report = 'report' in replayed ? replayed.report : undefined
  checkAnalysis(saved.report, report, 'Metrology metrics')
  return { kind: 'probe', configHash: saved.configHash, reportHash: hashJson(candidate), model: saved.model,
    expected, observed: replayed.observed, usable: replayed.usable, measuredCalls, legacyJudgments,
    spend: replayed.spend, exceeded, complete: replayed.complete, report }
}
