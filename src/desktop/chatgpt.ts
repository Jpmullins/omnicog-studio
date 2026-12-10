import { randomUUID } from 'node:crypto'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import type { JWTVerifyGetKey } from 'jose'
import { z } from 'zod'
import type { ChatgptAccount, ChatgptCommand, ChatgptResult } from '../shared/chatgpt-plan.js'
import type { Provider } from '../shared/protocol.js'
import type { authorize, AuthorizationUrl } from './oauth.js'

const issuer = 'https://auth.openai.com'
const resource = 'https://api.openai.com/v1'
const usageScope = 'chatgpt.tokens.use.direct'
const registrationEntry = 'dynamic_agent_client'
const expiresSoonMs = 75_000
const unusableRefresh = new Set([
  'invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused', 'invalid_client',
])
const clientIdSchema = z.string().min(1).max(256).regex(/^[a-zA-Z0-9._~-]+$/).refine(id => id !== registrationEntry)
const tokenSchema = z.object({
  id_token: z.string().min(1).max(28_000).optional(),
  access_token: z.string().min(1).max(24_000),
  refresh_token: z.string().min(1).max(24_000).optional(),
  expires_in: z.number().positive(),
  scope: z.string().optional(),
})
const privateProfile = z.object({
  clientId: clientIdSchema,
  subject: z.string().min(1).max(512),
  identity: z.string().max(28_000).optional(),
  label: z.string().max(140).optional(),
  access: z.string().max(24_000).optional(),
  refresh: z.string().max(24_000).optional(),
  scope: z.string(),
  expiresAt: z.number(),
})
const registrationsFile = z.array(z.object({ id: z.string().min(1).max(100), clientId: clientIdSchema }))
const modelsSchema = z.object({ models: z.array(z.object({
  slug: z.string().min(1).max(200), display_name: z.string().min(1).max(140).optional(), visibility: z.string(),
})) })
type Profile = z.infer<typeof privateProfile>
type Model = NonNullable<ChatgptResult['models']>[number]
type Credential = { key: string; expiresAt: number }
type Registration = { id: string; clientId: string; profile?: Profile; provider?: Provider; models?: Model[] }
type Dependencies = {
  vault: { get(id: string): Promise<string>; update(id: string, secret: string): Promise<boolean> };
  authorize(build: AuthorizationUrl, signal: AbortSignal): ReturnType<typeof authorize>;
  install(provider: Provider, credential: Credential): Promise<unknown>;
  updateCredential(id: string, credential: Credential | null): Promise<unknown>;
  request?: typeof fetch; verifyKey?: JWTVerifyGetKey;
}

class TokenError extends Error {
  constructor(readonly code: string) {
    super('ChatGPT declined the token request. Reconnect the selected account.')
  }
}

function hasPlan(scope: string) { return scope.split(/\s+/).includes(usageScope) }
function accountLabel(value: unknown) { return typeof value === 'string' ? value.trim().slice(0, 140) : undefined }

export class ChatgptPlan {
  private pending?: AbortController
  private authorizingId?: string
  private refreshPending?: Promise<void>
  private readonly accounts = new Map<string, Registration>()
  private readonly request: typeof fetch
  private readonly verifyKey: JWTVerifyGetKey

  constructor(private readonly directory: string, private readonly deps: Dependencies) {
    this.request = deps.request ?? fetch
    this.verifyKey = deps.verifyKey ?? createRemoteJWKSet(new URL(issuer + '/.well-known/jwks.json'))
  }

  private async hostId() {
    const path = join(this.directory, 'chatgpt-host-id')
    try {
      return (await readFile(path, 'utf8')).trim()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      const id = 'urn:uuid:' + randomUUID()
      await writeFile(path, id, { mode: 0o600, flag: 'wx' })
      return id
    }
  }

  private async saveRegistrations() {
    const path = join(this.directory, 'chatgpt-registrations.json')
    const registrations = Array.from(this.accounts.values(), ({ id, clientId }) => ({ id, clientId }))
    await writeFile(path + '.new', JSON.stringify(registrations), { mode: 0o600 })
    await rename(path + '.new', path)
  }

  private async token(parameters: Record<string, string>, cancel: AbortSignal) {
    const response = await this.request(issuer + '/api/accounts/oauth/token', {
      method: 'POST', redirect: 'error', signal: AbortSignal.any([cancel, AbortSignal.timeout(18_000)]),
      body: new URLSearchParams({ ...parameters, resource }),
    })
    const body = await response.json().catch(() => undefined)
    if (!response.ok) throw new TokenError(typeof body?.error === 'string' ? body.error : '')
    return tokenSchema.parse(body)
  }

  private usable(profile?: Profile): profile is Profile & { access: string } {
    return Boolean(profile?.access && hasPlan(profile.scope) && profile.expiresAt > Date.now())
  }

  private credential(profile: Profile & { access: string }): Credential {
    return { key: profile.access, expiresAt: profile.expiresAt }
  }

  private async models(profile: Profile & { access: string }, signal = AbortSignal.timeout(18_000)) {
    const response = await this.request(resource + '/models', {
      redirect: 'error', signal,
      headers: { authorization: 'Bearer ' + profile.access },
    })
    if (!response.ok) {
      await response.body?.cancel()
      if (response.status === 401) throw new Error('Reconnect this ChatGPT account to refresh its authorization.')
      throw new Error('The ChatGPT model list is unavailable (HTTP ' + response.status + ').')
    }
    const listing = modelsSchema.parse(await response.json())
    return listing.models.filter(model => model.visibility === 'list').map(model => ({
      id: model.slug, name: model.display_name ?? model.slug,
    }))
  }

  async restore(providers: Provider[]) {
    const planProviders = new Map(providers.filter(provider => provider.kind === 'openai-plan').map(provider => [provider.id, provider]))
    const path = join(this.directory, 'chatgpt-registrations.json')
    let known: z.infer<typeof registrationsFile> = []
    try { known = registrationsFile.parse(JSON.parse(await readFile(path, 'utf8'))) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('The saved ChatGPT registrations could not be read.')
    }
    const ids = new Map(known.map(account => [account.id, account.clientId]))
    for (const id of new Set([...ids.keys(), ...planProviders.keys()])) {
      const provider = planProviders.get(id)
      let profile: Profile | undefined
      try {
        const saved = await this.deps.vault.get(id)
        const candidate = saved ? privateProfile.safeParse(JSON.parse(saved)).data : undefined
        if (candidate && (!ids.has(id) || candidate.clientId === ids.get(id))) profile = candidate
      } catch { /* The account can be reauthorized if protected storage is unavailable. */ }
      const clientId = ids.get(id) ?? profile?.clientId
      if (!clientId) continue
      this.accounts.set(id, { id, clientId, provider, profile })
      if (provider && this.usable(profile)) await this.deps.updateCredential(id, this.credential(profile))
    }
    if (Array.from(this.accounts.keys()).some(id => !ids.has(id))) await this.saveRegistrations()
  }

  refresh(): Promise<void> {
    if (this.refreshPending) return this.refreshPending
    this.refreshPending = this.refreshOnce().finally(() => { this.refreshPending = undefined })
    return this.refreshPending
  }

  private async refreshOnce() {
    for (const account of this.accounts.values()) {
      if (account.id === this.authorizingId) continue
      const profile = account.profile
      if (!profile?.refresh || !hasPlan(profile.scope) || Date.now() + expiresSoonMs < profile.expiresAt) continue
      try {
        const update = await this.token({
          grant_type: 'refresh_token', client_id: account.clientId, refresh_token: profile.refresh,
        }, AbortSignal.timeout(18_000))
        if (account.profile !== profile) continue
        const scope = update.scope ?? profile.scope
        const next: Profile = {
          ...profile, access: hasPlan(scope) ? update.access_token : undefined,
          refresh: hasPlan(scope) ? update.refresh_token ?? profile.refresh : undefined,
          scope, expiresAt: Date.now() + update.expires_in * 1000,
        }
        await this.deps.vault.update(account.id, JSON.stringify(next))
        if (account.profile !== profile) continue
        account.profile = next
        if (account.provider) await this.deps.updateCredential(account.id, this.usable(next) ? this.credential(next) : null)
      } catch (error) {
        if (!(error instanceof TokenError) || !unusableRefresh.has(error.code) || account.profile !== profile) continue
        const disconnected = { ...profile, access: undefined, refresh: undefined, scope: '', expiresAt: 0 }
        account.profile = disconnected
        account.models = undefined
        if (account.provider) await this.deps.updateCredential(account.id, null)
        await this.deps.vault.update(account.id, JSON.stringify(disconnected))
      }
    }
  }

  private list(): ChatgptAccount[] {
    return Array.from(this.accounts.values(), ({ id, profile, provider }, index) => ({
      id, label: (profile?.label ? profile.label + ' · ' : '') + 'Account ' + (index + 1),
      model: provider?.model,
      canSignOut: Boolean(profile?.refresh || profile?.access || profile?.identity),
      status: this.usable(profile) ? 'ready' : profile?.identity && !hasPlan(profile.scope) && profile.expiresAt > 0 ? 'consent' : 'reconnect',
    }))
  }

  private account(id: string) {
    const account = this.accounts.get(id)
    if (!account) throw new Error('Choose a saved ChatGPT account.')
    return account
  }

  private async applyModel(account: Registration, model: string, profile: Profile & { access: string }) {
    const provider: Provider = {
      id: account.id, name: 'ChatGPT plan ' + (Array.from(this.accounts.keys()).indexOf(account.id) + 1),
      kind: 'openai-plan', baseUrl: resource, model,
    }
    await this.deps.install(provider, this.credential(profile))
    account.provider = provider
  }

  private async connect(id?: string) {
    if (this.pending) throw new Error('A ChatGPT sign-in is already in progress.')
    const controller = new AbortController()
    this.pending = controller
    this.authorizingId = id
    try {
      const account = id ? this.account(id) : undefined
      const host = await this.hostId()
      const callback = await this.deps.authorize(({ redirectUri, state, challenge, nonce }) => {
        const url = new URL(issuer + '/api/accounts/authorize')
        url.search = new URLSearchParams({
          client_id: account?.clientId ?? registrationEntry, ext_agent_host_id: host,
          response_type: 'code', redirect_uri: redirectUri,
          scope: 'openid profile email offline_access resource.invoke ' + usageScope,
          resource, state, nonce, code_challenge_method: 'S256', code_challenge: challenge,
        }).toString()
        if (!account) url.searchParams.set('agent_name_hint', 'Merocosm')
        else {
          if (account.profile?.identity) url.searchParams.set('id_token_hint', account.profile.identity)
          if (account.profile?.identity && !hasPlan(account.profile.scope) && account.profile.expiresAt > 0) url.searchParams.set('prompt', 'consent')
        }
        return url
      }, controller.signal)
      const clientIds = callback.url.searchParams.getAll('client_id')
      const issued = clientIds[0]
      const codes = callback.url.searchParams.getAll('code')
      if (clientIds.length > 1 || codes.length !== 1 || !codes[0] || callback.url.searchParams.has('error') ||
        (issued && account && issued !== account.clientId)) throw new Error('ChatGPT did not grant this connection.')
      const clientId = clientIdSchema.safeParse(issued ?? account?.clientId).data
      if (!clientId) throw new Error('ChatGPT did not return an issued client ID.')
      const registration: Registration = account ?? { id: randomUUID(), clientId }
      if (!account) {
        this.accounts.set(registration.id, registration)
        try { await this.saveRegistrations() } catch (error) { this.accounts.delete(registration.id); throw error }
      }
      await this.refreshPending
      controller.signal.throwIfAborted()
      const credentials = await this.token({
        grant_type: 'authorization_code', client_id: clientId, code: codes[0], code_verifier: callback.verifier,
        redirect_uri: callback.redirectUri,
      }, controller.signal)
      if (!credentials.id_token) throw new Error('ChatGPT did not return an identity token.')
      const { payload } = await jwtVerify(credentials.id_token, this.verifyKey, {
        issuer, audience: clientId, requiredClaims: ['sub', 'exp', 'nonce'], clockTolerance: 10,
      })
      if (!payload.sub || payload.nonce !== callback.nonce || (registration.profile && payload.sub !== registration.profile.subject)) {
        throw new Error('The ChatGPT identity did not match this sign-in.')
      }
      controller.signal.throwIfAborted()
      const scope = credentials.scope ?? ''
      const enabled = hasPlan(scope)
      const profile: Profile = {
        clientId, subject: payload.sub, identity: credentials.id_token,
        label: accountLabel(payload.email) ?? accountLabel(payload.name), scope,
        access: enabled ? credentials.access_token : undefined,
        refresh: enabled ? credentials.refresh_token : undefined,
        expiresAt: Date.now() + credentials.expires_in * 1000,
      }
      const persistent = await this.deps.vault.update(registration.id, JSON.stringify(profile))
      registration.profile = profile
      registration.models = undefined
      if (!this.usable(profile)) {
        if (registration.provider) await this.deps.updateCredential(registration.id, null)
        return 'ChatGPT account connected. Enable plan usage to run swarms with it.'
      }
      if (registration.provider) await this.deps.updateCredential(registration.id, this.credential(profile))
      const choices = await this.models(profile, AbortSignal.any([controller.signal, AbortSignal.timeout(18_000)]))
      registration.models = choices
      const selected = choices.find(model => model.id === registration.provider?.model) ?? choices[0]
      if (!selected) return 'This ChatGPT account has no eligible models.'
      await this.applyModel(registration, selected.id, profile)
      return persistent ? 'ChatGPT plan connected.' : 'ChatGPT plan connected for this session.'
    } finally {
      this.pending = undefined
      this.authorizingId = undefined
    }
  }

  private async revoke(refreshToken: string, clientId: string) {
    for (const backoff of [0, 500]) {
      if (backoff) await sleep(backoff)
      try {
        const signal = AbortSignal.timeout(6000)
        const discovery = await this.request(issuer + '/.well-known/openid-configuration', { redirect: 'error', signal })
        if (!discovery.ok) { await discovery.body?.cancel(); continue }
        const metadata = z.object({ revocation_endpoint: z.url() }).parse(await discovery.json())
        const endpoint = new URL(metadata.revocation_endpoint)
        if (endpoint.origin !== issuer || endpoint.username || endpoint.password) return false
        const response = await this.request(endpoint.href, {
          method: 'POST', redirect: 'error', signal,
          body: new URLSearchParams({ token: refreshToken, token_type_hint: 'refresh_token', client_id: clientId }),
        })
        await response.body?.cancel()
        if (response.status === 200) return true
        if (response.status < 500) return false
      } catch { /* A temporary network failure permits one retry. */ }
    }
    return false
  }

  async command(command: ChatgptCommand): Promise<ChatgptResult> {
    let message: string | undefined
    let models: Model[] | undefined
    if (command.type === 'start') message = await this.connect(command.id)
    if (command.type === 'cancel') this.cancel()
    if (command.type === 'models' || command.type === 'model') {
      const account = this.account(command.id)
      if (!this.usable(account.profile)) await this.refresh()
      const profile = account.profile
      if (!this.usable(profile)) throw new Error('Enable plan usage or reconnect this ChatGPT account.')
      models = command.type === 'models' || !account.models ? await this.models(profile) : account.models
      account.models = models
      if (command.type === 'model') {
        if (!models.some(model => model.id === command.model)) throw new Error('Choose a model listed for this ChatGPT account.')
        await this.applyModel(account, command.model, profile)
        message = 'ChatGPT model selected.'
      }
    }
    if (command.type === 'signOut') {
      if (this.pending) throw new Error('Finish the pending ChatGPT sign-in first.')
      await this.refreshPending
      const account = this.account(command.id)
      const profile = account.profile
      account.profile = undefined
      account.models = undefined
      if (account.provider) await this.deps.updateCredential(account.id, null)
      const remotelyRevoked = profile?.refresh ? await this.revoke(profile.refresh, account.clientId) : true
      const disconnected = profile ? { ...profile, access: undefined, refresh: undefined, identity: undefined, scope: '', expiresAt: 0 } : undefined
      account.profile = disconnected
      await this.deps.vault.update(account.id, disconnected ? JSON.stringify(disconnected) : '')
      message = remotelyRevoked ? 'Signed out of this ChatGPT account.' : 'Signed out locally. Remote revocation was not confirmed. You can disconnect Merocosm in ChatGPT settings.'
    }
    return { accounts: this.list(), message, models }
  }

  cancel() { this.pending?.abort() }
}
