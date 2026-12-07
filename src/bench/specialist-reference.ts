import { z } from 'zod'
import { contentHash, hashJson } from '../kernel/canonical.js'
import { usageKeys, usageSchema, zeroUsage } from '../kernel/spec.js'
import { connectMeteredRoute, orgRouteSchema } from '../runtime/org-models.js'
import { generateSpecialistCorpus, specialistChoices, specialistStudySchema } from './specialist-corpus.js'

export const specialistReferenceSchema = z.strictObject({
  plan: specialistStudySchema, model: z.strictObject({ id: z.string().min(1).max(140), revision: z.string().min(1).max(140) }),
  route: orgRouteSchema, budget: usageSchema, concurrency: z.number().int().min(1).max(12),
})

export async function runSpecialistReference(input: z.infer<typeof specialistReferenceSchema>, credentials: NodeJS.ProcessEnv, signal: AbortSignal) {
  const { plan, model, route, budget } = input
  const corpus = generateSpecialistCorpus(plan)
  const prepare = connectMeteredRoute(route, model.id, credentials)
  const calls = corpus.splits.holdout.map(example => ({ example, call: prepare(corpus.system, example.prompt) }))
  for (const unit of usageKeys) {
    if (calls.reduce((sum, { call }) => sum + call.limit[unit], 0) > budget[unit]) throw new Error('The reference reservation exceeds its registered budget.')
  }
  type Trial = { id: string; choice: z.infer<typeof answer> | null; usage: z.infer<typeof usageSchema>;
    accounting: 'measured' | 'conservative'; durationMs: number; requestHash: string; responseHash?: string; providerRequestId?: string }
  const answer = z.enum(specialistChoices)
  const trials = new Array<Trial | undefined>(calls.length)
  let next = 0
  const stop = new AbortController()
  const active = AbortSignal.any([signal, stop.signal])
  async function worker() {
    while (!active.aborted && next < calls.length) {
      const index = next++
      const { example, call } = calls[index]
      const started = performance.now()
      const trial: Trial = { id: example.id, choice: null, usage: call.limit, accounting: 'conservative', requestHash: call.requestHash, durationMs: 0 }
      try {
        const output = await call.execute(active)
        trial.providerRequestId = output.providerRequestId
        trial.responseHash = contentHash(output.text)
        const usage = usageSchema.safeParse(output.usage)
        if (usage.success) {
          trial.usage = usage.data
          trial.accounting = 'measured'
          if (usageKeys.some(unit => usage.data[unit] > call.limit[unit])) stop.abort()
          else if (output.complete && !active.aborted) trial.choice = answer.safeParse(output.text.trim()).data ?? null
        }
      } catch {
        // Keep the full reservation when the provider does not return a usable receipt.
      }
      trial.durationMs = Math.round(performance.now() - started)
      trials[index] = trial
    }
  }
  await Promise.all(Array.from({ length: Math.min(input.concurrency, calls.length) }, worker))
  const recorded = trials.filter((trial): trial is Trial => trial !== undefined)
  const spent = { ...zeroUsage }
  for (const trial of recorded) for (const unit of usageKeys) spent[unit] += trial.usage[unit]
  return { version: 1, complete: !active.aborted && recorded.length === calls.length, inputHash: hashJson(input), corpusHash: corpus.corpusHash,
    spent, trials: recorded, reference: { model, holdout: recorded.map(({ id, choice, usage, durationMs }) => ({
      id, choice, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, durationMs,
    })) } }
}
