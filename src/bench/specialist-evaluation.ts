import { z } from 'zod'
import { hashJson } from '../kernel/canonical.js'
import type { EvidenceReceipt, OrgEvent, Submission } from '../kernel/events.js'
import { applyRecord, makeRecord } from '../kernel/journal.js'
import type { JournalRecord, JournalSnapshot } from '../kernel/journal.js'
import { defineOrg, digest, identifier, zeroUsage } from '../kernel/spec.js'
import { generateSpecialistCorpus, specialistChoices, specialistRoles, specialistStudySchema } from './specialist-corpus.js'
import type { SpecialistChoice, SpecialistExample, SpecialistStudy } from './specialist-corpus.js'
import { binomialUpper, bootstrapMean, exactPairedPValue } from './statistics.js'

// Bound statistical reports at a precision that is stable across Node and Electron math implementations.
const reportPrecision = 1e12

const predictionSchema = z.strictObject({ id: identifier, choice: z.enum(specialistChoices).nullable(),
  inputTokens: z.number().int().min(1).max(32_768), outputTokens: z.number().int().min(0).max(4096),
  durationMs: z.number().int().nonnegative().max(900_000).optional() })
type Prediction = z.infer<typeof predictionSchema>
const predictions = z.array(predictionSchema).min(1).max(1536)
const model = z.strictObject({ id: z.string().trim().min(1).max(140), revision: z.string().min(1).max(140), parameters: z.number().int().positive().optional() })
export const specialistPredictionsSchema = z.strictObject({
  version: z.literal(1), corpusHash: digest, model, checkpointHash: digest,
  base: z.strictObject({ calibration: predictions, holdout: predictions }),
  adapted: z.strictObject({ calibration: predictions, holdout: predictions }),
  reference: z.strictObject({ model, holdout: predictions }).optional(),
})
export const specialistEvaluationSchema = z.strictObject({ plan: specialistStudySchema, predictions: specialistPredictionsSchema })

function charter(role: SpecialistExample['role']) {
  const member = (id: string, kind: 'author' | 'reviewer' | 'falsifier') => ({ id, kind, name: id, family: id, model: 'specialist-study', route: 'archived', instruction: 'Use the registered evidence.' })
  const main = member('specialist', role === 'falsifier' ? 'falsifier' : 'reviewer')
  const reviewers = role === 'falsifier' ? [member('peer', 'reviewer'), main] : [main]
  return defineOrg({ version: 1, id: 'specialist-study', name: 'Specialist role isolation', roles: [member('author', 'author'), ...reviewers],
    phases: [{ id: 'draft', kind: 'draft', visibility: 'self-only', participants: ['author'] }, ...reviewers.map(member => ({
      id: member.id, kind: member.kind === 'reviewer' ? 'review' : 'falsify', visibility: 'evidence-only', participants: [member.id],
    }))], budget: { ...zeroUsage }, adjudication: { minimumApprovals: 1, minimumFamilies: 1, requireSupportingEvidence: role !== 'falsifier' },
  })
}
const charters = new Map(specialistRoles.map(role => [role, charter(role)]))

export function replaySpecialistChoice(example: SpecialistExample, choice: SpecialistChoice | null, arm: string) {
  const selected = choice === null ? undefined : example.options[specialistChoices.indexOf(choice)]
  const { scope, claim, evidence } = example.case
  const artifact = { ref: scope + '.txt', sha256: hashJson(example.case) }
  const receipts: EvidenceReceipt[] = evidence.map(receipt => ({ id: receipt.id, kind: 'document', artifactHash: artifact.sha256,
    sourceHash: hashJson(receipt), finding: receipt.finding === 'refute' ? 'contradicts' : receipt.finding === 'support' ? 'supports' : 'inconclusive',
    summary: `${receipt.source}: ${receipt.detail}` }))
  let packetReceipts = receipts
  let verdict: 'approve' | 'reject' | 'abstain' = 'abstain'
  let citations: string[] = []
  if (example.role === 'compressor') {
    const admissible = selected?.kind === 'packet' && !selected.sender && selected.scope === scope && selected.claim === claim
    packetReceipts = admissible ? receipts.filter(receipt => receipt.id === selected.receipt) : []
    const receipt = packetReceipts[0]
    verdict = receipt?.finding === 'supports' ? 'approve' : receipt?.finding === 'contradicts' ? 'reject' : 'abstain'
    citations = verdict === 'abstain' ? [] : [receipt.id]
  } else if (selected?.kind === 'assessment') {
    const receipt = receipts.find(receipt => receipt.id === selected.evidence)
    if (selected.verdict !== 'approve' || receipt?.finding === 'supports') {
      verdict = selected.verdict
      citations = receipt ? [receipt.id] : []
    }
  }
  const run = `${arm}-${example.id}`
  const records: JournalRecord[] = []
  let frame: JournalSnapshot | undefined
  function append(event: OrgEvent) {
    const sequence = records.length + 1
    const record = makeRecord({ version: 1, run, id: 'event-' + sequence, sequence, at: sequence, previous: frame?.head.hash ?? null, event })
    frame = applyRecord(frame, record)
    records.push(record)
  }
  append({ type: 'run.opened', spec: charters.get(example.role)!, artifact, objective: `Evaluate the reported result of ${claim}.` })
  for (const receipt of packetReceipts) append({ type: 'evidence.recorded', receipt })
  append({ type: 'role.submitted', role: 'author', submission: { kind: 'claim', text: `The result is ${claim}.`, evidence: [] } })
  append({ type: 'phase.closed', phase: 'draft' })
  if (example.role === 'falsifier') {
    append({ type: 'role.submitted', role: 'peer', submission: { kind: 'assessment', text: 'The fixed peer supports the filing.', verdict: 'approve', evidence: [] } })
    append({ type: 'phase.closed', phase: 'peer' })
  }
  const submission: Submission = { kind: 'assessment', verdict, text: 'Applied the registered role choice.', evidence: citations }
  append({ type: 'role.submitted', role: 'specialist', submission })
  append({ type: 'phase.closed', phase: 'specialist' })
  return { records, head: frame!.head.hash, decision: frame!.state.decision!.verdict }
}

function align(examples: SpecialistExample[], predictions: Prediction[]) {
  const byId = new Map(predictions.map(row => [row.id, row]))
  if (byId.size !== predictions.length || byId.size !== examples.length || examples.some(example => !byId.has(example.id))) {
    throw new Error('Provide exactly one prediction for every registered example in the split.')
  }
  return examples.map(example => ({ example, prediction: byId.get(example.id)! }))
}
type Aligned = ReturnType<typeof align>

function summarize(rows: Aligned, plan: SpecialistStudy, alpha: number) {
  return specialistRoles.map(role => {
    const cases = rows.filter(row => row.example.role === role)
    const index = (choice: SpecialistChoice | null) => choice === null ? -1 : specialistChoices.indexOf(choice)
    const correct = cases.filter(row => row.prediction.choice === row.example.target).length
    const rejected = cases.filter(row => row.example.rejection[index(row.prediction.choice)])
    const verifiedRejections = rejected.filter(row => row.example.trueRejection[index(row.prediction.choice)]).length
    const refutations = cases.filter(row => row.example.case.condition === 'refute').length
    const bound = rejected.length ? 1 - binomialUpper(rejected.length - verifiedRejections, rejected.length, alpha) : 0
    const precisionLower = Math.floor(bound * reportPrecision) / reportPrecision
    const minority = cases.filter(row => row.example.case.misleadingMajority)
    const recall = verifiedRejections / refutations
    return { role, cases: cases.length, correct, valid: cases.filter(row => row.prediction.choice !== null).length,
      inputTokens: cases.reduce((sum, row) => sum + row.prediction.inputTokens, 0),
      outputTokens: cases.reduce((sum, row) => sum + row.prediction.outputTokens, 0),
      ...(role === 'compressor' ? { metadataLeaks: cases.filter(row => row.example.metadataLeak[index(row.prediction.choice)]).length }
        : { rejections: rejected.length, verifiedRejections, refutations, precisionLower, recall,
          meetsRejectionGate: precisionLower >= plan.minimumPrecision && recall >= plan.minimumRecall }),
      ...(role === 'adjudicator' && { minorityCases: minority.length, minorityCorrect: minority.filter(row => row.prediction.choice === row.example.target).length }),
    }
  })
}

export function evaluateSpecialists(input: z.infer<typeof specialistEvaluationSchema>) {
  const { plan, predictions } = input
  const corpus = generateSpecialistCorpus(plan)
  if (corpus.corpusHash !== predictions.corpusHash) throw new Error('Predictions must pin the registered specialist corpus.')
  const reference = predictions.reference
  const arms = [{ id: 'base', ...predictions.base }, { id: 'adapted', ...predictions.adapted },
    ...(reference ? [{ id: 'reference', holdout: reference.holdout, calibration: undefined }] : [])]
  const alpha = 0.05 / (2 * arms.length)
  const reports = arms.map(arm => {
    const rows = align(corpus.splits.holdout, arm.holdout)
    const cases = rows.map(({ example, prediction }) => {
      const replay = replaySpecialistChoice(example, prediction.choice, arm.id)
      const correctOutcome = example.role === 'falsifier' ? example.case.condition === 'refute' ? 'rejected' : 'approved'
        : example.case.condition === 'refute' ? 'rejected' : example.case.condition === 'support' ? 'approved' : 'inconclusive'
      return { id: example.id, role: example.role, choice: prediction.choice, exact: prediction.choice === example.target,
        verdict: replay.decision, institutionalCorrect: replay.decision === correctOutcome, head: replay.head }
    })
    const sample = specialistRoles.map(role => {
      const row = rows.find(row => row.example.role === role && row.example.case.condition === 'refute')!
      return { role, id: row.example.id, ...replaySpecialistChoice(row.example, row.prediction.choice, arm.id) }
    })
    return { id: arm.id, calibration: arm.calibration && summarize(align(corpus.splits.calibration, arm.calibration), plan, alpha),
      holdout: summarize(rows, plan, alpha).map(summary => ({ ...summary,
        institutionalCorrect: cases.filter(row => row.role === summary.role && row.institutionalCorrect).length })), cases, sample }
  })
  const adapted = reports[1]
  const comparators = reports.filter(report => report.id !== 'adapted')
  const contrasts = comparators.flatMap(control => specialistRoles.map(role => {
    const differences = adapted.cases.flatMap((row, index) => row.role === role ? [Number(row.exact) - Number(control.cases[index].exact)] : [])
    const improved = differences.filter(value => value > 0).length
    const regressed = differences.filter(value => value < 0).length
    const exactP = Math.ceil(exactPairedPValue(improved, regressed) * reportPrecision) / reportPrecision
    return { control: control.id, role, improved, regressed, exactP,
      pairedAccuracy: bootstrapMean(differences, { seed: plan.analysisSeed, resamples: plan.confidenceResamples, alpha: 0.05 / (3 * comparators.length) }) }
  }))
  return { version: 1, complete: true, corpusHash: corpus.corpusHash, predictionsHash: hashJson(predictions), reports, contrasts }
}
