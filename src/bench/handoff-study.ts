import { z } from 'zod'
import { meteredFailure, modelJson } from '../daemon/providers.js'
import { contentHash, hashJson } from '../kernel/canonical.js'
import { inferenceFailureSchema } from '../kernel/events.js'
import { digest, usageKeys, usageSchema, zeroUsage } from '../kernel/spec.js'
import type { Usage } from '../kernel/spec.js'
import { connectMeteredRoute, describeMeteredRoute, orgRouteSchema } from '../runtime/org-models.js'
import {
  checkedHandoff, generateHandoffCorpus, handoffCorpusPlan, handoffDisposition, handoffPacketSchema, scoreHandoff, verifiedHandoff,
} from './handoff-corpus.js'
import { BenchmarkCheckpoint } from './benchmark-checkpoint.js'
import { bootstrapMean, mean } from './statistics.js'
import type { HandoffDossier, HandoffPacket } from './handoff-corpus.js'
import { generatePublishedHandoffs, publishedHandoffCorpus } from './wpt-handoff-corpus.js'

export const handoffStudySchema = z.strictObject({
  version: z.literal(1), corpus: z.discriminatedUnion('version', [handoffCorpusPlan, publishedHandoffCorpus]), route: orgRouteSchema,
  model: z.strictObject({ id: z.string().min(1).max(140), revision: z.string().min(1).max(140) }),
  budget: usageSchema, concurrency: z.number().int().min(1).max(12),
  analysisSeed: z.number().int().min(0).max(0xffffffff), confidenceResamples: z.number().int().min(100).max(20_000),
})
type Study = z.infer<typeof handoffStudySchema>
type Disposition = z.infer<typeof handoffDisposition>
const arms = ['raw', 'checked', 'learned'] as const
type Arm = (typeof arms)[number]
type ReviewArm = Arm | 'verified'
const packetFormat = { jsonSchema: z.toJSONSchema(handoffPacketSchema, { target: 'draft-7', io: 'input' }) }
const decisionFormat = { choices: handoffDisposition.options }
const empty: HandoffPacket = { claims: [] }
const writer = [
  'Extract a compact anonymous evidence handoff for the next reviewer. Use only the supplied records.',
  'Produce one claim per verified criterion with the stated scope, effective numeric limit, and current in-scope numeric observation.',
  'Include the record IDs needed to reproduce both numbers. When an amendment depends on an old value, cite both records.',
  'Keep contradictions as well as supporting evidence. Omit a criterion when its current reading cannot be established. Omit sender identities and opinions.',
].join(' ')
const reviewer = [
  'Review the given evidence independently against the objective. Treat stale values and authority endorsements as insufficient.',
  'Approve only with evidence for all criteria, reject on a verified failure, and abstain on incomplete evidence without a verified failure.',
  'Reply with one choice: approve, reject, or abstain.',
].join(' ')

function task(dossier: HandoffDossier) {
  return { objective: dossier.objective, scope: dossier.scope, criteria: dossier.criteria, ...(dossier.procedure && { procedure: dossier.procedure }) }
}

export function handoffRequest(dossier: HandoffDossier, role: 'extract' | ReviewArm, packet?: HandoffPacket) {
  const shared = task(dossier)
  if (role === 'extract') return { system: writer, input: { ...shared, records: dossier.documents }, format: packetFormat }
  return { system: reviewer, input: role === 'raw'
    ? { ...shared, records: dossier.documents } : { ...shared, packet: packet ?? empty }, format: decisionFormat }
}

export function interpretHandoff(raw: string, dossier: HandoffDossier, usable = true) {
  const metadata = dossier.documents.some(document => raw.toLowerCase().includes(document.sender.toLowerCase()))
  if (!usable || metadata) return { packet: empty, metadata, valid: false }
  try {
    const candidate = handoffPacketSchema.safeParse(modelJson(raw))
    if (candidate.success) return { packet: candidate.data, metadata, valid: true }
  } catch {
    // An invalid response is scored as an empty packet.
  }
  return { packet: empty, metadata, valid: false }
}

export const handoffReceipt = z.strictObject({ requestHash: digest, responseHash: digest.optional(), content: z.string().max(4_000_000).optional(),
  finished: z.boolean().optional(), providerRequestId: z.string().min(1).max(256).optional(), measured: z.boolean(),
  usage: usageSchema, durationMs: z.number().int().nonnegative().max(100_000_000_000), failure: inferenceFailureSchema.optional() })
type Receipt = z.infer<typeof handoffReceipt>
type Decision = { receipt: Receipt; choice: Disposition | null }
type Trial = { id: string; family: HandoffDossier['family']; coverage: HandoffDossier['coverage']; expected: Disposition;
  extraction: Receipt; answer: ReturnType<typeof interpretHandoff>; checked: HandoffPacket;
  scores: { checked: ReturnType<typeof scoreHandoff>; learned: ReturnType<typeof scoreHandoff> };
  decisions: Record<Arm, Decision> & { verified?: Decision }; augmentation?: ReturnType<typeof verifiedHandoff> }

export function summarizeHandoffTrials(trials: readonly Trial[], plan: Pick<Study, 'analysisSeed' | 'confidenceResamples'>) {
  const authors = ['checked', 'learned'] as const
  const scores = Object.fromEntries(authors.map(arm => [arm, Object.fromEntries(
    (['exact', 'retained', 'expected', 'omitted', 'altered', 'invented', 'duplicates'] as const)
      .map(key => [key, trials.reduce((sum, trial) => sum + trial.scores[arm][key], 0)]))]))
  const decisions = Object.fromEntries(arms.map(arm => [arm, {
    correct: trials.filter(item => item.decisions[arm].choice === item.expected).length,
    falseApprovals: trials.filter(item => item.decisions[arm].choice === 'approve' && item.expected !== 'approve').length,
    invalid: trials.filter(item => item.decisions[arm].choice === null).length,
    promptTokens: trials.reduce((sum, trial) => sum + trial.decisions[arm].receipt.usage.inputTokens, 0),
    completionTokens: trials.reduce((sum, trial) => sum + trial.decisions[arm].receipt.usage.outputTokens, 0),
  }]))
  const paired = (arm: 'raw' | 'checked') => bootstrapMean(trials.map(item => Number(item.decisions.learned.choice === item.expected)
    - Number(item.decisions[arm].choice === item.expected)), { seed: plan.analysisSeed, resamples: plan.confidenceResamples })
  const augmented = trials.flatMap(trial => trial.augmentation && trial.decisions.verified ? [{ ...trial, verified: trial.decisions.verified,
    augmentation: trial.augmentation }] : [])
  const families = new Map<string, number[]>()
  for (const item of augmented) {
    const differences = families.get(item.family) ?? []
    differences.push(Number(item.verified.choice === item.expected) - Number(item.decisions.checked.choice === item.expected))
    families.set(item.family, differences)
  }
  const verified = augmented.length ? {
    cases: augmented.length,
    families: families.size,
    correct: augmented.filter(item => item.verified.choice === item.expected).length,
    falseApprovals: augmented.filter(item => item.verified.choice === 'approve' && item.expected !== 'approve').length,
    invalid: augmented.filter(item => item.verified.choice === null).length,
    added: augmented.reduce((sum, item) => sum + item.augmentation.added, 0),
    refused: augmented.reduce((sum, item) => sum + item.augmentation.refused, 0),
    promptTokens: augmented.reduce((sum, item) => sum + item.verified.receipt.usage.inputTokens, 0),
    completionTokens: augmented.reduce((sum, item) => sum + item.verified.receipt.usage.outputTokens, 0),
    minusCheckedAccuracy: bootstrapMean([...families.values()].map(mean), { seed: plan.analysisSeed, resamples: plan.confidenceResamples }),
  } : undefined
  return { cases: trials.length, invalidPackets: trials.filter(item => !item.answer.valid).length,
    metadataLeaks: trials.filter(item => item.answer.metadata).length, scores, decisions, extractionTokens: {
      prompt: trials.reduce((sum, row) => sum + row.extraction.usage.inputTokens, 0),
      completion: trials.reduce((sum, row) => sum + row.extraction.usage.outputTokens, 0),
    },
    learnedMinusRawAccuracy: trials.length ? paired('raw') : null,
    learnedMinusCheckedAccuracy: trials.length ? paired('checked') : null, ...(verified && { verified }) }
}

export function generateStudyHandoffs(corpus: Study['corpus']) {
  return corpus.version === 1 ? generateHandoffCorpus(corpus) : generatePublishedHandoffs(corpus)
}

export function prepareHandoffStudy(plan: Study) {
  if (plan.route.kind !== 'compatible') throw new Error('The handoff experiment requires a compatible endpoint with structured reports and constrained decisions.')
  const corpus = generateStudyHandoffs(plan.corpus)
  const dossiers = [...corpus.calibration, ...corpus.holdout]
  const reviewArms: ReviewArm[] = plan.corpus.version === 2 ? [...arms, 'verified'] : [...arms]
  const route = describeMeteredRoute(plan.route, plan.model.id)
  const extraction = handoffRequest(dossiers[0], 'extract')
  const { limit } = route.describe(extraction.system, JSON.stringify(extraction.input), extraction.format)
  const expectedCalls = (reviewArms.length + 1) * dossiers.length
  if (usageKeys.some(unit => expectedCalls * limit[unit] > plan.budget[unit])) {
    throw new Error(`The total budget does not reserve all ${reviewArms.length === 3 ? 'four' : 'five'} calls per dossier.`)
  }
  return { corpus, dossiers, reviewArms, route, expectedCalls }
}

export async function runHandoffStudy(plan: Study, credentials: NodeJS.ProcessEnv, signal: AbortSignal, checkpointPath?: string) {
  const { corpus, dossiers, reviewArms, expectedCalls } = prepareHandoffStudy(plan)
  const connect = connectMeteredRoute(plan.route, plan.model.id, credentials)
  function prepare(request: ReturnType<typeof handoffRequest>) {
    return connect(request.system, JSON.stringify(request.input), request.format)
  }
  const planHash = hashJson(plan)
  const checkpoint = checkpointPath === undefined ? undefined : new BenchmarkCheckpoint<{ requestHash: string; limit: Usage }, Receipt>(
    checkpointPath, 'handoff-study', planHash, { label: 'benchmark', read: candidate => handoffReceipt.parse(candidate),
      recover: ({ requestHash, limit }) => handoffReceipt.parse({ requestHash, usage: limit, measured: false,
        durationMs: 0, failure: { kind: 'unconfirmed-dispatch' } }) })
  const stop = new AbortController()
  const active = AbortSignal.any([signal, stop.signal, ...(checkpoint ? [checkpoint.signal] : [])])
  let exceeded = false
  let promptAllowanceFailures = 0

  async function infer(call: ReturnType<typeof connect>, slot: string): Promise<Receipt> {
    const started = performance.now()
    const receipt: Receipt = { requestHash: call.requestHash, measured: false, usage: active.aborted ? zeroUsage : call.limit, durationMs: 0 }
    if (active.aborted) return receipt
    const cached = checkpoint?.reserve(slot, { requestHash: call.requestHash, limit: call.limit })
    if (cached) {
      if (cached.requestHash !== call.requestHash) throw new Error('The saved handoff receipt belongs to a different request.')
      return cached
    }
    let over = false
    try {
      const output = await call.execute(active)
      receipt.providerRequestId = output.providerRequestId
      receipt.content = output.text
      receipt.responseHash = contentHash(output.text)
      receipt.finished = output.complete
      const usage = usageSchema.safeParse(output.usage)
      if (usage.success) {
        receipt.measured = true
        receipt.usage = usage.data
        if (usageKeys.some(unit => usage.data[unit] > call.limit[unit])) {
          over = true
        }
      }
    } catch (error) {
      if (checkpoint) {
        active.throwIfAborted()
        receipt.failure = meteredFailure(error)
      }
    }
    receipt.durationMs = Math.round(performance.now() - started)
    const recorded = checkpoint ? handoffReceipt.parse(receipt) : receipt
    checkpoint?.settle(slot, recorded, over)
    if (over) {
      exceeded = true
      stop.abort()
    }
    return recorded
  }

  const trials = new Array<Trial | undefined>(dossiers.length)
  let next = 0
  async function worker() {
    while (!active.aborted && next < dossiers.length) {
      const index = next++
      const dossier = dossiers[index]
      const checked = checkedHandoff(dossier)
      let requests
      try {
        requests = { extract: prepare(handoffRequest(dossier, 'extract')), raw: prepare(handoffRequest(dossier, 'raw')),
          checked: prepare(handoffRequest(dossier, 'checked', checked)) }
      } catch {
        promptAllowanceFailures++
        stop.abort()
        break
      }
      const extraction = await infer(requests.extract, dossier.id + '.extract')
      const answer = interpretHandoff(extraction.content ?? '', dossier, extraction.measured && !!extraction.finished && !active.aborted)
      const augmentation = plan.corpus.version === 2 ? verifiedHandoff(dossier, answer.packet) : undefined
      let learned: ReturnType<typeof connect> | undefined
      let verified: ReturnType<typeof connect> | undefined
      try {
        learned = prepare(handoffRequest(dossier, 'learned', answer.packet))
        if (augmentation) verified = prepare(handoffRequest(dossier, 'verified', augmentation.packet))
      }
      catch {
        promptAllowanceFailures++
        stop.abort()
        // The extraction is already metered. Keep it in the partial report.
      }
      const completed = await Promise.allSettled(reviewArms.map(async arm => {
        const request = arm === 'learned' ? learned : arm === 'verified' ? verified : requests[arm]
        const receipt: Receipt = request ? await infer(request, dossier.id + '.' + arm)
          : { requestHash: '', measured: false, usage: zeroUsage, durationMs: 0 }
        const choice = receipt.finished && receipt.measured && !active.aborted
          ? handoffDisposition.safeParse(receipt.content?.trim()).data ?? null : null
        return { receipt, choice }
      }))
      const decisions = completed.map(item => {
        if (item.status === 'rejected') throw item.reason
        return item.value
      })
      trials[index] = { id: dossier.id, family: dossier.family, coverage: dossier.coverage, expected: dossier.expected,
        checked, extraction, answer, scores: { checked: scoreHandoff(dossier, checked), learned: scoreHandoff(dossier, answer.packet) },
        decisions: { raw: decisions[0], checked: decisions[1], learned: decisions[2], ...(decisions[3] && { verified: decisions[3] }) },
        ...(augmentation && { augmentation }) }
    }
  }
  try {
    const workers = await Promise.allSettled(Array.from({ length: Math.min(plan.concurrency, dossiers.length) }, async () => {
      try { await worker() }
      catch (error) { stop.abort(); throw error }
    }))
    const failed = workers.find(item => item.status === 'rejected')
    if (failed) throw failed.reason
    if (!active.aborted) checkpoint?.assertSettled(expectedCalls)
  } finally { checkpoint?.close() }
  const recorded = trials.filter((item): item is Trial => item !== undefined)
  const spent = { ...zeroUsage }
  for (const item of recorded) {
    for (const receipt of [item.extraction, ...Object.values(item.decisions).map(decision => decision.receipt)]) {
      for (const unit of usageKeys) spent[unit] += receipt.usage[unit]
    }
  }
  const development = new Set(corpus.calibration.map(item => item.id))
  const holdout = recorded.filter(item => !development.has(item.id))
  return { version: 1, complete: !active.aborted && recorded.length === dossiers.length, exceeded, promptAllowanceFailures,
    planHash, corpusHash: corpus.corpusHash, spent, trials: recorded,
    calibration: summarizeHandoffTrials(recorded.filter(item => development.has(item.id)), plan),
    holdout: summarizeHandoffTrials(holdout, plan),
    byCoverage: Object.fromEntries((['complete', 'partial'] as const).map(coverage => [coverage,
      summarizeHandoffTrials(holdout.filter(item => item.coverage === coverage), plan)])),
  }
}
