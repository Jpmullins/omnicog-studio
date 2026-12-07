import type { Provider } from '../shared/protocol.js'

type Tunnel = { port: number; url: string; child: { exitCode: number | null; signalCode: string | null; once(event: 'exit', listener: () => void): unknown } }
type Entry = { provider: Provider; key: string; port?: number; child?: Tunnel['child']; failures: number; timer?: ReturnType<typeof setTimeout> }
type Driver = {
  open(ssh: NonNullable<Provider['ssh']>): Promise<Tunnel>
  close(port: number): void
  install(provider: Provider, key: string): Promise<unknown>
  unavailable(id: string): Promise<unknown>
}

/** Keep established model connections alive across transient SSH interruptions. */
export class ProviderTunnels {
  private readonly installations = new Map<string, Promise<void>>()
  private readonly entries = new Map<string, Entry>()
  constructor(private readonly driver: Driver, private readonly retryMs = 1000) {}

  async connect(provider: Provider, key: string, retryInitial = false) {
    if (!provider.ssh) throw new Error('Choose an SSH route.')
    const previous = this.entries.get(provider.id)
    const entry: Entry = { provider, key, failures: 0 }
    this.entries.set(provider.id, entry)
    clearTimeout(previous?.timer)
    try {
      await this.install(entry)
      if (previous?.port !== undefined) this.driver.close(previous.port)
    } catch (cause) {
      if (this.entries.get(provider.id) === entry) {
        if (previous) {
          this.entries.set(provider.id, previous)
          if (previous.child && (previous.child.exitCode !== null || previous.child.signalCode !== null)) previous.port = undefined
          if (previous.port === undefined) this.retry(previous)
        } else if (retryInitial) this.retry(entry)
        else this.entries.delete(provider.id)
      }
      throw cause
    }
  }
  private async install(entry: Entry) {
    const tunnel = await this.driver.open(entry.provider.ssh!)
    const current = () => this.entries.get(entry.provider.id) === entry
    try {
      if (!current()) throw new Error('This model connection was replaced.')
      const task = (this.installations.get(entry.provider.id) ?? Promise.resolve()).catch(() => undefined).then(async () => {
        if (!current()) throw new Error('This model connection was replaced.')
        await this.driver.install({ ...entry.provider, baseUrl: tunnel.url }, entry.key)
        if (!current()) throw new Error('This model connection was replaced.')
      })
      this.installations.set(entry.provider.id, task)
      try { await task }
      finally { if (this.installations.get(entry.provider.id) === task) this.installations.delete(entry.provider.id) }
    } catch (cause) { this.driver.close(tunnel.port); throw cause }
    entry.port = tunnel.port
    entry.child = tunnel.child
    entry.failures = 0
    const disconnected = () => {
      if (!current() || entry.port !== tunnel.port) return
      entry.port = undefined
      void this.driver.unavailable(entry.provider.id).catch(() => undefined).finally(() => this.retry(entry))
    }
    tunnel.child.once('exit', disconnected)
    if (tunnel.child.exitCode !== null || tunnel.child.signalCode !== null) disconnected()
  }
  private retry(entry: Entry) {
    if (this.entries.get(entry.provider.id) !== entry) return
    clearTimeout(entry.timer)
    const delay = Math.min(30_000, this.retryMs * 2 ** Math.min(entry.failures++, 5))
    entry.timer = setTimeout(() => {
      if (this.entries.get(entry.provider.id) !== entry) return
      void this.install(entry).catch(() => this.retry(entry))
    }, delay)
    entry.timer.unref()
  }
  async remove(id: string) {
    const entry = this.entries.get(id)
    this.entries.delete(id)
    clearTimeout(entry?.timer)
    if (entry?.port !== undefined) this.driver.close(entry.port)
    await this.installations.get(id)?.catch(() => undefined)
  }
  close() { return Promise.all([...this.entries.keys()].map(id => this.remove(id))) }
}
