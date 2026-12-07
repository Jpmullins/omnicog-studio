import { z } from 'zod'
import { meteredFailure, modelJson } from '../daemon/providers.js'
import { contentHash } from '../kernel/canonical.js'
import { inferenceFailureSchema } from '../kernel/events.js'
import { digest, usageKeys, usageSchema } from '../kernel/spec.js'
import type { Usage } from '../kernel/spec.js'
import type { ModelCall } from '../runtime/org-runner.js'
import { BenchmarkCheckpoint } from './benchmark-checkpoint.js'

export const verificationJudgment = z.strictObject({ verdict: z.enum(['approved', 'rejected', 'inconclusive']), explanation: z.string().max(16_384) })
export const verificationCallReceipt = z.strictObject({
  judgment: verificationJudgment.optional(), usage: usageSchema, measured: z.boolean(), requestHash: digest,
  providerRequestId: z.string().min(1).max(256).optional(), responseHash: digest.optional(),
  elapsedMs: z.number().int().nonnegative().max(100_000_000_000), failure: inferenceFailureSchema.optional(),
})
type CallReceipt = z.infer<typeof verificationCallReceipt>
type Reservation = { requestHash: string; limit: Usage }
export type VerificationCheckpoint = BenchmarkCheckpoint<Reservation, CallReceipt>

export function openVerificationCheckpoint(path: string, planHash: string): VerificationCheckpoint {
  return new BenchmarkCheckpoint(path, 'compare', planHash, {
    label: 'benchmark', read: candidate => verificationCallReceipt.parse(candidate),
    recover: ({ requestHash, limit }) => verificationCallReceipt.parse({ requestHash, usage: limit, measured: false,
      elapsedMs: 0, failure: { kind: 'unconfirmed-dispatch' } }),
  })
}

export async function runVerificationCall(request: ModelCall, signal: AbortSignal, saved?: { checkpoint: VerificationCheckpoint; slot: string }) {
  if (saved) {
    signal.throwIfAborted()
    const previous = saved.checkpoint.reserve(saved.slot, { requestHash: request.requestHash, limit: request.limit })
    if (previous) {
      if (previous.requestHash !== request.requestHash) throw new Error('The saved verifier response belongs to a different request.')
      return previous
    }
  }
  const started = performance.now()
  let usage = request.limit
  let measured = false
  let providerRequestId: string | undefined
  let responseHash: string | undefined
  let judgment: CallReceipt['judgment']
  let failure: CallReceipt['failure']
  try {
    const output = await request.execute(signal)
    providerRequestId = output.providerRequestId
    responseHash = contentHash(output.text)
    const units = usageSchema.safeParse(output.usage)
    if (units.success) {
      usage = units.data
      measured = true
      if (usageKeys.every(key => usage[key] <= request.limit[key]) && output.complete) judgment = verificationJudgment.parse(modelJson(output.text))
      else if (saved && !output.complete) failure = { kind: 'incomplete-model-output' }
    } else if (saved) failure = { kind: 'missing-metering' }
  } catch (error) {
    if (saved && !responseHash) signal.throwIfAborted()
    if (saved) failure = responseHash ? { kind: 'invalid-model-output' } : meteredFailure(error)
  }
  const receipt = { judgment, usage, measured, providerRequestId, responseHash, requestHash: request.requestHash,
    elapsedMs: Math.round(performance.now() - started), failure }
  if (!saved) return receipt
  const durable = verificationCallReceipt.parse(receipt)
  saved.checkpoint.settle(saved.slot, durable, usageKeys.some(key => usage[key] > request.limit[key]))
  return durable
}
