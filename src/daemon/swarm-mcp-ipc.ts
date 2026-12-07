import { randomUUID } from 'node:crypto'
import { swarmMcpResult } from '../shared/swarm-mcp.js'
import type { SwarmMcpOutcome, SwarmMcpReader } from '../shared/swarm-mcp.js'

export function desktopSwarmMcp(): SwarmMcpReader | undefined {
  if (!process.send) return undefined
  const pending = new Map<string, (outcome: SwarmMcpOutcome) => void>()
  process.on('message', value => {
    const parsed = swarmMcpResult.safeParse(value)
    if (parsed.success) pending.get(parsed.data.id)?.(parsed.data.outcome)
  })
  return {
    call(request, abort) {
      return new Promise(resolve => {
        const id = randomUUID()
        const signal = AbortSignal.any([abort, AbortSignal.timeout(100000)])
        const finish = (outcome: SwarmMcpOutcome) => {
          if (!pending.delete(id)) return
          signal.removeEventListener('abort', stop)
          resolve(outcome)
        }
        const stop = () => {
          if (process.connected) process.send?.({ type: 'swarm-mcp-cancel', id }, () => undefined)
          finish({ status: 'unavailable', detail: abort.aborted ? 'The tool request was interrupted.' : 'The tool request timed out.' })
        }
        pending.set(id, finish)
        if (signal.aborted) { stop(); return }
        signal.addEventListener('abort', stop, { once: true })
        const disconnected = () => finish({ status: 'unavailable', detail: 'The desktop tool connection is unavailable.' })
        if (!process.connected) { disconnected(); return }
        process.send?.({ type: 'swarm-mcp-call', id, ...request }, error => { if (error) disconnected() })
      })
    },
    release(id) {
      if (process.connected) process.send?.({ type: 'swarm-mcp-release', id }, () => undefined)
    },
  }
}
