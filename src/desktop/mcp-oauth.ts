import { isIP } from 'node:net'
import { auth } from '@modelcontextprotocol/sdk/client/auth.js'
import type { OAuthClientProvider, OAuthDiscoveryState } from '@modelcontextprotocol/sdk/client/auth.js'
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import { z } from 'zod'
import { linearMcpEndpoint } from "@omnicog/core/shared/mcp-apps"
import { oauthCallback } from './oauth.js'

const loopback = (url: URL) => ['localhost', '[::1]'].includes(url.hostname) || /^127(?:\.\d{1,3}){3}$/.test(url.hostname)
type Callback = Awaited<ReturnType<typeof oauthCallback>>
type Refresh = { key: string; token: string; result: Promise<() => Response> }
const issuer = z.url({ protocol: /^https?$/ }).max(2048)
export const mcpOAuthState = z.strictObject({
  redirectUrl: z.url().regex(/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/),
  registration: z.object({ client_id: z.string().min(1).max(512), client_secret: z.string().max(8192).optional(), issuer }),
  tokens: z.object({
    access_token: z.string().min(1).max(24000), token_type: z.string().min(1).max(32), issuer,
    refresh_token: z.string().max(24000).optional(), expires_in: z.number().optional(), scope: z.string().max(8192).optional(),
  }),
})
type SavedAuthorization = z.infer<typeof mcpOAuthState>
type BrowserAttempt = { listener: Callback; open: (url: string) => Promise<void> }

export class McpSignInRequired extends Error {
  constructor() { super('Reconnect the server in MCP Apps to sign in.') }
}

export class McpOAuth implements OAuthClientProvider {
  private registration?: OAuthClientInformationMixed
  private credential?: OAuthTokens
  private discovery?: OAuthDiscoveryState
  private verifier?: string
  private readonly callbackIssuers = new Set<string>()
  private refresh?: Refresh
  private browserOpened = false
  private changed?: (state: SavedAuthorization) => Promise<void>

  private constructor(private readonly server: URL, private readonly lifetime: AbortSignal,
    readonly redirectUrl: string, private signIn?: BrowserAttempt) {}

  static async begin(server: URL, lifetime: AbortSignal, openBrowser: (url: string) => Promise<void>) {
    const listener = await oauthCallback(lifetime)
    return new McpOAuth(server, lifetime, listener.redirectUri, { listener, open: openBrowser })
  }

  static restore(server: URL, lifetime: AbortSignal, saved: SavedAuthorization) {
    const oauth = new McpOAuth(server, lifetime, saved.redirectUrl)
    oauth.registration = saved.registration
    oauth.credential = saved.tokens
    return oauth
  }

  snapshot() {
    const saved = mcpOAuthState.safeParse({ redirectUrl: this.redirectUrl, registration: this.registration, tokens: this.credential })
    return saved.success ? saved.data : undefined
  }

  remember(write: (state: SavedAuthorization) => Promise<void>) { this.changed = write }

  private get linearReadOnly() { return this.server.href === linearMcpEndpoint }

  async authorizeLinear() {
    if (!this.linearReadOnly) throw new Error('Choose the built-in Linear endpoint to authorize this connection.')
    // The official read-only resource advertises read in its metadata, but its challenge can advertise write as well.
    const options = {
      serverUrl: this.server, scope: 'read',
      resourceMetadataUrl: new URL('/.well-known/oauth-protected-resource/mcp/readonly', this.server),
      fetchFn: this.fetch,
    }
    const authorization = await auth(this, options)
    if (authorization === 'REDIRECT') await auth(this, { ...options, authorizationCode: await this.waitForCode() })
  }

  get clientMetadata() {
    return {
      client_name: 'Omnicog', application_type: 'native',
      redirect_uris: [this.redirectUrl], grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'], token_endpoint_auth_method: 'none',
      scope: this.linearReadOnly ? 'read' : undefined,
    }
  }
  state() {
    if (!this.signIn) throw new McpSignInRequired()
    return this.signIn.listener.state
  }
  clientInformation() { return this.registration }
  saveClientInformation(value: OAuthClientInformationMixed) { this.registration = value }
  tokens() { return this.credential }
  async saveTokens(value: OAuthTokens) {
    if (this.linearReadOnly && value.scope !== undefined && value.scope.trim() !== 'read') {
      throw new Error('Linear returned a token outside the requested read scope.')
    }
    if (this.linearReadOnly) value = { ...value, scope: 'read' }
    this.credential = value
    if (this.refresh?.token === value.refresh_token) this.refresh = undefined
    const saved = this.changed && this.snapshot()
    if (saved) await this.changed?.(saved)
  }
  discoveryState() { return this.discovery }
  saveCodeVerifier(value: string) { this.verifier = value }
  codeVerifier() {
    if (!this.verifier) throw new Error('MCP sign-in has no pending authorization request.')
    return this.verifier
  }

  invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery') {
    if (scope === 'all' || scope === 'client') this.registration = undefined
    if (scope === 'all' || scope === 'tokens') {
      this.credential = undefined
      this.refresh = undefined
    }
    if (scope === 'all' || scope === 'verifier') this.verifier = undefined
    if (scope === 'all' || scope === 'discovery') this.discovery = undefined
  }

  private address(input: string | URL) {
    const url = new URL(input)
    if (url.username || url.password || url.hash) throw new Error('MCP authorization URLs must omit credentials and fragments.')
    if (this.linearReadOnly && url.origin !== this.server.origin) throw new Error('The Linear connector requires Linear’s official authorization server.')
    if (loopback(url) && loopback(this.server) && ['http:', 'https:'].includes(url.protocol)) return url
    if (url.protocol !== 'https:' || loopback(url)) throw new Error('Remote MCP authorization requires HTTPS.')
    if (url.origin !== this.server.origin && (isIP(url.hostname.replace(/^\[|\]$/g, '')) || !url.hostname.includes('.'))) {
      throw new Error('A delegated MCP authorization service must use a public HTTPS hostname.')
    }
    return url
  }

  saveDiscoveryState(value: OAuthDiscoveryState) {
    if (!this.signIn && !this.credential) throw new McpSignInRequired()
    const issuer = this.address(value.authorizationServerUrl)
    if (!this.signIn && [this.registration?.issuer, this.credential?.issuer]
      .some(saved => saved && this.address(saved).href !== issuer.href)) throw new McpSignInRequired()
    const metadata = value.authorizationServerMetadata
    if (metadata) {
      if (this.address(metadata.issuer).href !== issuer.href) throw new Error('The MCP authorization server returned an unexpected issuer.')
      for (const endpoint of [metadata.authorization_endpoint, metadata.token_endpoint, metadata.registration_endpoint]) {
        if (endpoint) this.address(endpoint)
      }
    }
    this.discovery = value
  }

  fetch = async (input: string | URL, init?: RequestInit) => {
    const url = this.address(input)
    const signals = [this.signIn?.listener.signal ?? this.lifetime]
    if (init?.signal) signals.push(init.signal)
    if (url.href !== this.server.href) signals.push(AbortSignal.timeout(25_000))
    const request = () => fetch(url, { ...init, redirect: 'error', signal: AbortSignal.any(signals) })
    const body = init?.body
    if (body instanceof URLSearchParams && body.get('grant_type') === 'refresh_token') {
      const token = body.get('refresh_token')
      if (token) return this.refreshOnce(url.href + '?' + body.toString(), token, request)
    }
    const response = await request()
    // The SDK's metadata parser does not yet retain the RFC 9207 flag.
    if (response.ok && /\/\.well-known\/(oauth-authorization-server|openid-configuration)(?:\/|$)/.test(url.pathname)) {
      const metadata = await response.clone().json().catch(() => undefined)
      if (typeof metadata?.issuer === 'string') {
        this.callbackIssuers.delete(metadata.issuer)
        if (metadata.authorization_response_iss_parameter_supported === true) this.callbackIssuers.add(metadata.issuer)
      }
    }
    return response
  }

  private async refreshOnce(key: string, token: string, request: () => Promise<Response>) {
    if (this.refresh?.key === key) return (await this.refresh.result)()
    const result = request().then(async response => {
      const bytes = await response.arrayBuffer()
      return () => new Response(bytes.byteLength ? bytes.slice(0) : null, {
        status: response.status, statusText: response.statusText, headers: response.headers,
      })
    })
    this.refresh = { key, token, result }
    try {
      const response = (await result)()
      if (!response.ok && this.refresh?.result === result) this.refresh = undefined
      return response
    } catch (cause) {
      if (this.refresh?.result === result) this.refresh = undefined
      throw cause
    }
  }

  async redirectToAuthorization(url: URL) {
    if (!this.signIn) throw new McpSignInRequired()
    if (this.browserOpened) throw new Error('The MCP server requested another sign-in before connecting.')
    const address = this.address(url)
    if (this.linearReadOnly && address.searchParams.get('scope') !== 'read') throw new Error('The Linear connector requires read-only authorization.')
    this.signIn.listener.signal.throwIfAborted()
    this.browserOpened = true
    try { await this.signIn.open(address.href) }
    catch { throw new Error('Omnicog could not open the system browser for MCP sign-in.') }
  }

  async waitForCode() {
    if (!this.browserOpened || !this.signIn) throw new Error('The MCP server did not start browser sign-in.')
    const url = await this.signIn.listener.callback
    const issuers = url.searchParams.getAll('iss')
    const metadata = this.discovery?.authorizationServerMetadata
    const expected = metadata?.issuer ?? this.discovery?.authorizationServerUrl
    if (issuers.length > 1 || (issuers.length === 1 && issuers[0] !== expected) ||
        (expected && this.callbackIssuers.has(expected) && issuers.length !== 1)) {
      throw new Error('The MCP sign-in callback returned an unexpected issuer.')
    }
    if (url.searchParams.has('error')) throw new Error('MCP sign-in was declined or could not be completed.')
    const codes = url.searchParams.getAll('code')
    if (codes.length !== 1 || !codes[0]) throw new Error('The MCP sign-in callback did not include an authorization code.')
    return codes[0]
  }

  finish() {
    this.verifier = undefined
    this.signIn?.listener.close()
    this.signIn = undefined
  }
}
