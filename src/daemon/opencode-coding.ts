import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { Provider } from '../shared/protocol.js'
import { runContainedCoding } from './coding-container.js'
import type { CodingModel } from './coding-container.js'
import type { RuntimeEvent, RuntimeResult } from './coding-process.js'

const packages = {
  compatible: '@opencode/ai/providers/openai-compatible',
  openai: '@opencode/ai/providers/openai-compatible/responses',
  'openai-plan': '@opencode/ai/providers/openai-compatible/responses',
  anthropic: '@opencode/ai/providers/anthropic-compatible',
  gemini: '@opencode/ai/providers/google',
} as const

export function openCodeConfig(kind: Provider['kind'], model: string, allowEdits: boolean) {
  const allow = ['read', 'grep', 'glob', 'list', 'shell', ...(allowEdits ? ['edit'] : [])]
  return {
    autoupdate: false,
    snapshot: false,
    formatter: false,
    model: 'merocosm/assigned',
    agents: { build: { steps: 20 } },
    providers: {
      merocosm: {
        name: 'Merocosm',
        env: ['MEROCOSM_RELAY_KEY'],
        package: packages[kind],
        settings: { baseURL: 'http://127.0.0.1:8765' + (kind === 'gemini' ? '/v1beta' : '/v1') },
        models: {
          assigned: {
            name: model, modelID: kind === 'gemini' ? model.replace(/^models\//, '') : model,
            capabilities: { toolCall: true },
            limit: { context: 32_768, output: 4096 },
          },
        },
      },
    },
    policies: [
      { action: 'provider.use', resource: '*', effect: 'deny' },
      { action: 'provider.use', resource: 'merocosm', effect: 'allow' },
      ...['plugin.use', 'mcp.use', 'skill.use', 'websearch.use', 'integration.connect'].map(action => ({ action, resource: '*', effect: 'deny' })),
      ...(!allowEdits ? [{ action: 'tool.use', resource: 'edit:*', effect: 'deny' }] : []),
    ],
    permissions: [
      { action: '*', resource: '*', effect: 'deny' },
      ...allow.map(action => ({ action, resource: '*', effect: 'allow' })),
    ],
  }
}

const openCodeEvent = z.object({
  type: z.string(),
  error: z.unknown().optional(),
  part: z.object({
    id: z.string().optional(), tool: z.string().optional(), reason: z.string().optional(), text: z.string().optional(),
    state: z.object({
      status: z.string().optional(),
      input: z.object({ command: z.string().optional() }).optional(),
      metadata: z.object({
        exit: z.number().int().optional(),
        metadata: z.object({ exit: z.number().int().optional() }).optional(),
      }).optional(),
    }).optional(),
  }).optional(),
})

export function openCodeEventReader(event: (entry: RuntimeEvent) => void) {
  const recorded = new Set<string>()
  return (value: unknown, result: RuntimeResult) => {
    const data = openCodeEvent.safeParse(value).data
    if (!data) return
    if (data.type === 'error') {
      const error = z.object({ message: z.string().optional(), data: z.object({ message: z.string().optional() }).optional() }).safeParse(data.error).data
      result.failure = (error?.data?.message ?? error?.message ?? 'OpenCode reported a session error.').slice(0, 1400)
      result.complete = false
      return
    }
    if (data.type === 'step_start') {
      result.answer = ''
      result.complete = false
      return
    }
    const part = data.part
    if (!part) return
    if (part.id) {
      if (recorded.has(part.id)) return
      recorded.add(part.id)
    }
    if (data.type === 'text' && part.text) result.answer = (result.answer + part.text).slice(0, 100_000)
    if (data.type === 'step_finish') {
      if (part.reason === 'stop') result.complete = true
      else if (part.reason && part.reason !== 'tool-calls') result.failure = 'OpenCode ended with ' + part.reason + '.'
    }
    const state = part.state
    if (data.type !== 'tool_use' || !state) return
    if (part.tool === 'shell' || part.tool === 'bash') {
      const exitCode = state.metadata?.metadata?.exit ?? state.metadata?.exit
      if (exitCode === 0 && state.status === 'completed') result.commands += 1
      event({ kind: 'command', text: (state.input?.command ?? 'Shell command').slice(0, 1400), exitCode })
    } else if (['edit', 'write', 'apply_patch', 'multiedit'].includes(part.tool ?? '') && state.status === 'completed') {
      event({ kind: 'change', text: 'OpenCode reported a file change.' })
    }
  }
}

export async function runOpenCode(binary: string, options: {
  checkout: string; directory: string; model: string; schema: object; prompt: string; allowEdits: boolean;
  endpoint: CodingModel; signal: AbortSignal; event: (event: RuntimeEvent) => void;
}) {
  const config = join(options.directory, 'opencode.json')
  await writeFile(config, JSON.stringify(openCodeConfig(options.endpoint.provider.kind, options.model, options.allowEdits)), { mode: 0o400 })
  return runContainedCoding('opencode', binary, {
    checkout: options.checkout, directory: options.directory, model: options.model, endpoint: options.endpoint,
    onModelEvent: options.event,
    signal: options.signal, openCodeConfig: config, prompt: [
      options.prompt,
      'Work in /workspace with the available checkout tools. Record the outcome of any checks you run.',
      options.allowEdits
        ? 'Check your own change once and finish the report. Other assignments are absent from this checkout. Report any incomplete checks honestly and leave combined-checkout testing to the verifier.'
        : 'When you run a check, invoke it directly so the recorded exit code belongs to that command.',
      'End with one JSON object matching this schema: ' + JSON.stringify(options.schema),
    ].join('\n'),
    environment: [
      'MEROCOSM_RELAY_KEY=merocosm-relay', 'OPENCODE_DISABLE_PROJECT_CONFIG=1', 'OPENCODE_CONFIG_PROJECT_DISABLE=1',
      'OPENCODE_DISABLE_MODELS_FETCH=1', 'OPENCODE_DISABLE_FREE_MODELS=1', 'OPENCODE_DISABLE_AUTOUPDATE=1',
      'OPENCODE_EXPERIMENTAL_DISABLE_LSP=1',
    ],
    args: ['run', '--standalone', '--format', 'json', '--archived', '--model', 'merocosm/assigned'],
    read: openCodeEventReader(options.event),
  })
}
