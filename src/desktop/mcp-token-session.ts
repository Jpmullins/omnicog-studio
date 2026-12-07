import { McpSignInRequired } from './mcp-oauth.js'

type Tokens = { access: string; refresh?: string; expiresAt?: number }

export class McpTokenSession<State extends Tokens> {
  private pending?: Promise<State>
  private changed?: (state: State) => Promise<void>

  constructor(private state: State, private readonly lifetime: AbortSignal, private readonly endpoints: ReadonlySet<string>,
    private readonly renew: (state: State, refresh: string, signal: AbortSignal) => Promise<State>) {}

  snapshot() { return this.state }
  remember(write: (state: State) => Promise<void>) { this.changed = write }

  private refresh() {
    const state = this.state
    if (!state.refresh) throw new McpSignInRequired()
    return this.pending ??= this.renew(state, state.refresh, this.lifetime)
      .then(async next => { this.state = next; await this.changed?.(next); return next })
      .finally(() => { this.pending = undefined })
  }

  fetch = async (input: string | URL, init?: RequestInit) => {
    if (!this.endpoints.has(new URL(input).href)) throw new Error('The credential cannot be sent to this MCP endpoint.')
    const signal = init?.signal ? AbortSignal.any([init.signal, this.lifetime]) : this.lifetime
    const send = (state: State) => {
      const headers = new Headers(init?.headers)
      headers.set('authorization', 'Bearer ' + state.access)
      return fetch(input, { ...init, headers, redirect: 'error', signal })
    }
    const original = this.state
    const current = original.expiresAt && original.expiresAt - Date.now() < 30_000 ? await this.refresh() : original
    const response = await send(current)
    if (response.status !== 401) return response
    await response.body?.cancel()
    if (current !== original) throw new McpSignInRequired()
    const retry = await send(current === this.state ? await this.refresh() : this.state)
    if (retry.status !== 401) return retry
    await retry.body?.cancel()
    throw new McpSignInRequired()
  }
}
