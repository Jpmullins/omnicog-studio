import { randomUUID } from 'node:crypto'
import { swarmMcpMessage } from '../shared/swarm-mcp.js'
import type { SwarmMcpResult } from '../shared/swarm-mcp.js'
import type { McpApps } from './mcp-apps.js'

type Lease = ReturnType<McpApps['leaseTool']> & { run?: string; attempted: Set<string>; lifetime: AbortController }

export class DesktopSwarmMcp {
  private readonly leases = new Map<string, Lease>()
  private readonly requests = new Map<string, AbortController>()
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly apps: McpApps) {}

  grant(toolId: string) {
    const id = randomUUID()
    const tool = this.apps.leaseTool(toolId)
    this.leases.set(id, { ...tool, attempted: new Set(), lifetime: new AbortController() })
    return { id, tool: tool.descriptor }
  }

  release(id: string) {
    this.leases.get(id)?.lifetime.abort()
    this.leases.delete(id)
  }

  async receive(value: unknown, reply: (result: SwarmMcpResult) => void) {
    const parsed = swarmMcpMessage.safeParse(value)
    if (!parsed.success) return
    const message = parsed.data
    if (message.type === 'swarm-mcp-cancel') { this.requests.get(message.id)?.abort(); return }
    if (message.type === 'swarm-mcp-release') { this.release(message.id); return }
    const lease = this.leases.get(message.grant)
    if (!lease || (lease.run && lease.run !== message.run) || lease.attempted.has(message.task) || this.requests.has(message.id)) {
      reply({ type: 'swarm-mcp-result', id: message.id, outcome: { status: 'unavailable', detail: 'This assignment has no available tool request.' } })
      return
    }
    lease.run = message.run
    lease.attempted.add(message.task)
    const cancel = new AbortController()
    this.requests.set(message.id, cancel)
    const signal = AbortSignal.any([cancel.signal, lease.lifetime.signal])
    const work = this.queue.then(() => {
      signal.throwIfAborted()
      return lease.invoke(message, signal)
    })
    this.queue = work.catch(() => undefined)
    try {
      const outcome = await work
      reply({ type: 'swarm-mcp-result', id: message.id, outcome })
    } catch {
      reply({ type: 'swarm-mcp-result', id: message.id, outcome: {
        status: 'unavailable', detail: signal.aborted ? 'The tool request was interrupted.' : 'The connected tool could not return evidence.',
      } })
    } finally { this.requests.delete(message.id) }
  }

  close() {
    for (const id of this.leases.keys()) this.release(id)
    for (const cancel of this.requests.values()) cancel.abort()
  }
}
