import { listProviderModels } from "@omnicog/core/daemon/providers"
import { tunnelSchema } from './tunnels.js'
import type { TunnelOptions } from './tunnels.js'
import type { SshModelEndpoint, ProviderModel } from '../shared/protocol.js'

const candidates = [
  { name: 'Ollama', destinationPort: 11434 }, { name: 'Model gateway', destinationPort: 4000 },
  { name: 'vLLM', destinationPort: 8000 }, { name: 'LM Studio', destinationPort: 1234 },
  { name: 'Compatible model server', destinationPort: 8080 },
] as const
type Forwarding = { open(options: TunnelOptions): Promise<{ port: number; url: string }>; close(port: number): void }
/** Bounded, credential-free catalog probes. Temporary forwards are never saved as connections. */
export class SshModelDiscovery {
  private closed = false
  close() { this.closed = true }
  private active?: { host: string; result: Promise<SshModelEndpoint[]> }
  constructor(private tunnels: Forwarding, private catalog = (url: string) => listProviderModels({ kind: 'compatible', baseUrl: url }, '', AbortSignal.timeout(2200))) {}
  find(input: string) {
    if (this.closed) return Promise.reject(new Error('Model-server search is closed.'))
    const host = tunnelSchema.shape.host.parse(input.trim())
    if (this.active) {
      if (this.active.host === host) return this.active.result
      return Promise.reject(new Error('A model-server search is already running. Wait for it to finish, then search this computer.'))
    }
    const result = this.search(host).finally(() => { if (this.active?.result === result) this.active = undefined })
    this.active = { host, result };return result
  }
  private async search(host: string) {
    const found: SshModelEndpoint[] = []
    for (const candidate of candidates) {
      if (this.closed) throw new Error('Model-server search was canceled.')
      const ssh = { host, destinationPort: candidate.destinationPort, path: '/v1' }
      // A failed SSH handshake is a host problem, not a reason to try more model ports.
      const tunnel = await this.tunnels.open(ssh)
      try {
        if (this.closed) throw new Error('Model-server search was canceled.')
        let models: ProviderModel[]
        try { models = await this.catalog(tunnel.url) }
        catch (cause) {
          if (cause instanceof Error && /HTTP (401|403)\b/.test(cause.message)) found.push({ ...candidate, name: 'Protected endpoint', ssh, models: [], requiresKey: true })
          continue
        }
        if (this.closed) throw new Error('Model-server search was canceled.')
        found.push({ ...candidate, ssh, models, requiresKey: false })
      } finally { this.tunnels.close(tunnel.port) }
    }
    return found
  }
}
