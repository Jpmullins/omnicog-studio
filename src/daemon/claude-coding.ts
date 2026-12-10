import { z } from 'zod'
import { runContainedCoding } from './coding-container.js'
import type { CodingModel } from './coding-container.js'
import type { RuntimeEvent } from './coding-process.js'

const toolEvents = z.object({
  type: z.enum(['assistant', 'user']),
  message: z.object({ content: z.array(z.looseObject({ type: z.string() })) }),
})
const finalEvent = z.object({ type: z.literal('result'), subtype: z.string(), is_error: z.boolean().optional(), result: z.string().optional(), structured_output: z.unknown().optional(), errors: z.array(z.string()).optional() })

export async function runClaude(binary: string, options: {
  checkout: string; directory: string; model: string; schema: object; prompt: string; allowEdits: boolean;
  endpoint: CodingModel; signal: AbortSignal; event: (event: RuntimeEvent) => void;
}) {
  const tools = options.allowEdits ? 'Bash,Read,Edit,Write,Grep,Glob' : 'Bash,Read,Grep,Glob'
  const pending = new Map<string, { name: string; command?: string }>()
  return runContainedCoding('claude', binary, {
    checkout: options.checkout, directory: options.directory, model: options.model, prompt: options.prompt, signal: options.signal, endpoint: options.endpoint,
    onModelEvent: options.event,
    environment: [
      'CLAUDE_CONFIG_DIR=/tmp/claude', 'ANTHROPIC_BASE_URL=http://127.0.0.1:8765', 'ANTHROPIC_API_KEY=merocosm-relay',
      'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1', 'DISABLE_AUTOUPDATER=1',
    ],
    args: [
      '--bare', '--print', '--verbose', '--output-format', 'stream-json', '--no-session-persistence',
      '--model', options.model, '--max-turns', '24', '--permission-mode', 'acceptEdits', '--permission-prompts', 'none',
      '--tools', tools, '--allowedTools', tools, '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--json-schema', JSON.stringify(options.schema),
    ],
    read(value, result) {
      const final = finalEvent.safeParse(value)
      if (final.success) {
        const output = final.data
        result.complete = output.subtype === 'success' && output.is_error !== true
        result.answer = output.structured_output ? JSON.stringify(output.structured_output).slice(0, 100000) : output.result?.slice(0, 100000) ?? ''
        if (!result.complete) result.failure = (output.errors?.join(' ') || output.result || `Claude Code ended with ${output.subtype}.`).slice(0, 1600)
        return
      }
      const event = toolEvents.safeParse(value)
      if (!event.success) return
      for (const item of event.data.message.content) {
        if (event.data.type === 'assistant' && item.type === 'tool_use' && typeof item.id === 'string' && typeof item.name === 'string') {
          const input = z.object({ command: z.string().optional() }).safeParse(item.input)
          pending.set(item.id, { name: item.name, command: input.data?.command?.slice(0, 1400) })
        }
        if (event.data.type !== 'user' || item.type !== 'tool_result' || typeof item.tool_use_id !== 'string') continue
        const action = pending.get(item.tool_use_id)
        pending.delete(item.tool_use_id)
        if (action?.name === 'Bash') {
          const successful = item.is_error === false
          const detail = typeof item.content === 'string' ? /^Exit code (\d+)\b/.exec(item.content) : undefined
          if (successful) result.commands += 1
          options.event({ kind: 'command', text: action.command ?? 'Shell command', exitCode: successful ? 0 : detail ? Number(detail[1]) : undefined })
        }
        if (action && ['Edit', 'Write', 'MultiEdit'].includes(action.name) && item.is_error === false) {
          options.event({ kind: 'change', text: 'Claude Code reported a file change.' })
        }
      }
    },
  })
}
