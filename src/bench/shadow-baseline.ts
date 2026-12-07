import { hashJson } from '../kernel/canonical.js'
import type { EvidenceReceipt } from '../kernel/events.js'
import { usageKeys, zeroUsage } from '../kernel/spec.js'
import type { Usage } from '../kernel/spec.js'
import type { connectMeteredRoute } from '../runtime/org-models.js'
import { runVerificationCall } from './verification-call.js'
import type { VerificationCheckpoint } from './verification-call.js'
const sampleInstructions = 'Independently assess whether the published total is correct. Recompute it from the artifact. ' +
  'Use the supplied independent verification receipt when present. Reply only with a JSON object containing verdict ' +
  '("approved", "rejected", or "inconclusive") and explanation.'
const selectionInstructions = 'Select the supported result after checking each independent candidate against the original artifact and evidence. ' +
  'Judge the original objective and use "inconclusive" if verification is unresolved. Reply only with a JSON object containing verdict ' +
  '("approved", "rejected", or "inconclusive") and explanation.'
const artifactInstructions = 'Independently check the original verification claim in the objective against the pinned artifact and supplied evidence. ' +
  'Approve when supported, reject when contradicted, and abstain when verification is incomplete. ' +
  'Reply only with a JSON object containing verdict ("approved", "rejected", or "inconclusive") and explanation.'
export function shadowPrompts(verification?: boolean) {
  return { sample: verification ? artifactInstructions : sampleInstructions, selection: selectionInstructions }
}

/** A tool-matched best-of-N verifier, adapted from Antigravity’s shadow runner. */
export async function runShadowBaseline(connect: ReturnType<typeof connectMeteredRoute>, input: {
  objective: string; artifactText: string; evidence: readonly EvidenceReceipt[];
}, samples: number, signal: AbortSignal, options: { artifactVerification?: boolean; format?: { jsonSchema: object };
  checkpoint?: VerificationCheckpoint; prefix?: string } = {}) {
  const started = performance.now()
  let breached = false
  async function call(instruction: string, data: unknown, slot: string) {
    const start = performance.now()
    let request
    try {
      signal.throwIfAborted()
      request = connect(instruction, JSON.stringify(data), options.format)
    } catch (error) {
      if (options.checkpoint) throw error
      return { judgment: undefined, usage: { ...zeroUsage }, measured: false, elapsedMs: Math.round(performance.now() - start) }
    }
    const receipt = await runVerificationCall(request, signal, options.checkpoint && { checkpoint: options.checkpoint, slot: options.prefix + '.' + slot })
    if (usageKeys.some(key => receipt.usage[key] > request.limit[key])) breached = true
    return receipt
  }
  const prompts = shadowPrompts(options.artifactVerification)
  const settled = await Promise.allSettled(Array.from({ length: samples }, (_, index) => call(prompts.sample, input, 'sample-' + index)))
  const candidates = settled.map(candidate => {
    if (candidate.status === 'rejected') throw candidate.reason
    return candidate.value
  })
  let selection
  const usable = candidates.flatMap(candidate => candidate.judgment
    ? [{ ...candidate.judgment, explanation: candidate.judgment.explanation.slice(0, 384) }] : [])
  if (!signal.aborted && !breached && usable.length) {
    selection = await call(prompts.selection, { ...input, candidates: usable }, 'selection')
  }
  const calls = [...candidates, ...(selection ? [selection] : [])]
  const usage: Usage = { ...zeroUsage, toolCalls: input.evidence.length }
  for (const receipt of calls) for (const key of usageKeys) usage[key] += receipt.usage[key]
  const record = {
    verdict: selection?.judgment?.verdict ?? 'inconclusive' as const, usage, measured: calls.every(receipt => receipt.measured),
    elapsedMs: options.checkpoint ? Math.max(...candidates.map(receipt => receipt.elapsedMs)) + (selection?.elapsedMs ?? 0)
      : Math.round(performance.now() - started), explanation: selection?.judgment?.explanation, candidates, selection, breached,
  }
  return { ...record, head: hashJson(record) }
}
