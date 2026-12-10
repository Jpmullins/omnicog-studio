import { z } from 'zod'
import type { Provider } from './protocol.js'

const runtimeSchema = z.enum(['codex', 'claude-code', 'codex-container', 'opencode'])
export const codingIntentSchema = z.enum(['edit', 'inspect'])
export const codingRuntimeNames = { codex: 'Codex', 'claude-code': 'Claude Code', 'codex-container': 'Codex in Docker', opencode: 'OpenCode' } as const

export const repositorySchema = z.strictObject({
  directory: z.string().min(1).max(4096).refine(path => !path.includes('\0')),
  revision: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
  model: z.string().trim().min(1).max(120).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/).optional(),
  runtime: runtimeSchema.optional(),
  providerId: z.string().min(1).max(100).optional(),
  verificationCommand: z.string().trim().min(1).max(500).refine(value => !/[\0\r\n]/.test(value)).optional(),
}).refine(repository => !repository.verificationCommand || (repository.runtime && repository.runtime !== 'codex'), {
  path: ['verificationCommand'], message: 'Direct verification requires a Docker coding assistant.',
})

export type CodingRepository = z.infer<typeof repositorySchema>
export type CodingRuntimeChoice = { kind: z.infer<typeof runtimeSchema>; version: string }
export type SelectedRepository = { repository: CodingRepository; name: string; dirty: boolean; runtimeVersion: string; runtimes?: CodingRuntimeChoice[] }

export function supportsCodingProvider(runtime: CodingRuntimeChoice['kind'], provider: Provider) {
  if (runtime === 'claude-code') return provider.kind === 'anthropic' || provider.kind === 'compatible'
  if (runtime === 'codex-container') return ['openai', 'openai-plan', 'compatible'].includes(provider.kind)
  if (runtime === 'opencode') return true
  return false
}
export type CodingCheckOutput = { stdout: string; stderr: string; truncated?: true }
export type CodingInference = {
  model: string
  requestHash: string
  responseHash: string
  providerRequestId?: string
  elapsedMs: number
  streamComplete: boolean
  usage?: { inputTokens: number; outputTokens: number; cachedTokens?: number; reasoningTokens?: number }
}
export type CodingEvent = {
  at: string
  attempt: number
  kind: 'checkout' | 'command' | 'change' | 'check' | 'inference'
  text: string
  exitCode?: number
  executor?: 'merocosm'
  output?: CodingCheckOutput
  inference?: CodingInference
}
export type CodingPatch = { attempt: number; files: number; bytes: number }
export type VerifiedCodingPatch = { directory: string; revision: string; files: number; patch: string }
export type CodingActivity = { events: CodingEvent[]; patch?: CodingPatch;
  usage?: { calls: number; meteredCalls: number; inputTokens: number; outputTokens: number } }
