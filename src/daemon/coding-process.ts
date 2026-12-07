import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import type { CodingEvent } from "@omnicog/core/shared/coding"

export type RuntimeEvent = Omit<CodingEvent, 'attempt' | 'at'>
export type RuntimeResult = { answer: string; commands: number; complete: boolean; failure?: string }

export class MissingCodingReport extends Error {
  constructor(assistant: string) { super(assistant + ' completed its turn without a report.') }
}

export function runCodingProcess(binary: string, args: string[], options: {
  name: string; cwd: string; env?: NodeJS.ProcessEnv; signal: AbortSignal; input: string;
  read: (value: unknown, result: RuntimeResult) => void;
}): Promise<RuntimeResult> {
  return new Promise((resolve, reject) => {
    options.signal.throwIfAborted()
    const detached = process.platform !== 'win32'
    const child = spawn(binary, args, { cwd: options.cwd, env: options.env, detached, windowsHide: true })
    const result: RuntimeResult = { answer: '', commands: 0, complete: false }
    let events = 0
    let killTimer: ReturnType<typeof setTimeout> | undefined
    function kill(signal: NodeJS.Signals) {
      if (!child.pid) return
      try { if (detached) process.kill(-child.pid, signal); else child.kill(signal) } catch { /* The process already exited. */ }
    }
    function stop() {
      if (killTimer) return
      kill('SIGTERM')
      killTimer = setTimeout(() => kill('SIGKILL'), 1600)
      killTimer.unref()
    }
    options.signal.addEventListener('abort', stop, { once: true })
    const lines = createInterface({ input: child.stdout })
    lines.on('line', line => {
      if (line.length > 2_000_000 || ++events > 20_000) {
        result.failure = options.name + ' exceeded the event stream limit.'
        stop()
        return
      }
      let value: unknown
      try { value = JSON.parse(line) } catch { return }
      try { options.read(value, result) }
      catch { result.failure = options.name + ' produced an event that Omnicog could not record.'; stop() }
    })
    let diagnostics = ''
    child.stderr.on('data', chunk => { diagnostics = (diagnostics + String(chunk)).slice(-1400) })
    child.stdin.on('error', () => undefined)
    child.stdin.end(options.input)
    child.once('error', reject)
    child.once('close', code => {
      if (killTimer && detached) kill('SIGKILL')
      clearTimeout(killTimer)
      options.signal.removeEventListener('abort', stop)
      lines.close()
      if (options.signal.aborted) reject(options.signal.reason)
      else if (code === 0 && result.complete && !result.answer.trim()) reject(new MissingCodingReport(options.name))
      else if (code !== 0 || !result.complete) {
        const reason = code !== 0 ? ` exited with code ${code ?? 'unknown'}.`
          : ' ended before the turn completed.'
        reject(new Error(result.failure || options.name + reason + (code !== 0 && diagnostics.trim() ? ' ' + diagnostics.trim() : '')))
      } else resolve(result)
    })
  })
}
