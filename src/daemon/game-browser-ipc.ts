import { randomUUID } from 'node:crypto'
import { gameBrowserResult } from '../shared/world-work.js'
import type { GameChecks, GameVerifier } from '../shared/world-work.js'

export function desktopGameVerifier(): GameVerifier | undefined {
  if (!process.send) return undefined
  const pending = new Map<string, (checks?: GameChecks, error?: string) => void>()
  process.on('message', value => {
    const result = gameBrowserResult.safeParse(value)
    if (result.success) pending.get(result.data.id)?.(result.data.checks, result.data.error)
  })
  return (candidate, abort) => new Promise((resolve, reject) => {
    if (!process.connected) return reject(new Error('Open Merocosm Desktop to run the browser checks.'))
    const id = randomUUID()
    const signal = AbortSignal.any([abort, AbortSignal.timeout(22000)])
    const finish = (checks?: GameChecks, error?: string) => {
      if (!pending.delete(id)) return
      signal.removeEventListener('abort', stop)
      if (checks) resolve(checks)
      else reject(new Error(error ?? 'The browser did not return a verification result.'))
    }
    const stop = () => {
      if (process.connected) process.send?.({ type: 'world-game-cancel', id }, () => undefined)
      finish(undefined, abort.aborted ? 'The work was interrupted.' : 'The browser checks timed out.')
    }
    pending.set(id, finish)
    signal.addEventListener('abort', stop, { once: true })
    if (signal.aborted) return stop()
    process.send?.({ ...candidate, type: 'world-game-check', id }, error => {
      if (error) finish(undefined, 'The browser verifier is unavailable.')
    })
  })
}
