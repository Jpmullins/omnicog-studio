import { createHash, randomUUID } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { getToolUiResourceUri, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/app-bridge'
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js'
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js'
import type { Tool as ModernTool } from '@modelcontextprotocol/client'
import type { AppArguments, AppCommand, AppResult, AppServer, AppTool } from "@omnicog/core/shared/mcp-apps"
import { googleWorkspaceClient, googleWorkspaceEndpoints, linearMcpEndpoint, slackClientId, slackMcpEndpoint } from "@omnicog/core/shared/mcp-apps"
import type { GoogleWorkspaceService } from "@omnicog/core/shared/mcp-apps"
import type { SwarmMcpOutcome, SwarmMcpRequest } from '../shared/swarm-mcp.js'
import { McpOAuth, McpSignInRequired } from './mcp-oauth.js'
import type { McpConnectionStore, McpCredential, McpProfile } from './mcp-connections.js'
import { captureMcpResult } from './mcp-evidence.js'
import { SlackMcpOAuth } from './slack-mcp-oauth.js'
import { GoogleWorkspaceOAuth } from './google-workspace-oauth.js'
import type { GoogleWorkspaceClient } from './google-workspace-oauth.js'
import { openGoogleWorkspaceService } from './google-workspace-mcp.js'
import type { GoogleWorkspaceConnection, ReviewWorkspace } from './google-workspace-mcp.js'

export const appScheme = 'omnicog-app'
const appUrl = (id: string) => appScheme + '://' + id + '.sandbox/proxy'
const timeout = { timeout: 25_000 }
const MAX_HTML = 4_000_000
const linearServerId = createHash('sha256').update(linearMcpEndpoint).digest('hex')
const slackServerId = createHash('sha256').update(slackMcpEndpoint).digest('hex')
const googleServerId = createHash('sha256').update('Omnicog Google Workspace').digest('hex')
const googleServices = Object.keys(googleWorkspaceEndpoints) as GoogleWorkspaceService[]

// This document is served from its own origin. It relays messages only between its
// embedding document and the corresponding opaque-origin view, never a sibling.
const proxy = `<!doctype html><meta charset="utf-8"><style>
html,body,iframe{border:0;margin:0;width:100%;height:100%;display:block}
</style><body><script>
const view = document.createElement('iframe');
view.setAttribute('sandbox', 'allow-scripts');
view.setAttribute('referrerpolicy', 'no-referrer');
view.title = 'MCP App';
document.body.append(view);
let loaded = false;
window.addEventListener('message', event => {
  if (event.source === parent) {
    if (event.data?.method === 'ui/notifications/sandbox-resource-ready') {
      if (!loaded && typeof event.data.params?.html === 'string') {
        loaded = true;
        view.srcdoc = event.data.params.html;
      }
    } else if (loaded) view.contentWindow.postMessage(event.data, '*');
  } else if (loaded && event.source === view.contentWindow && event.origin === 'null') {
    parent.postMessage(event.data, '*');
  }
});
parent.postMessage({jsonrpc:'2.0',method:'ui/notifications/sandbox-proxy-ready',params:{}}, '*');
</script>`

type HttpMcp = { kind: 'http'; client: Client; transport: StreamableHTTPClientTransport; tools: Map<string, Tool> }
type WorkspaceMcp = { kind: 'workspace'; services: GoogleWorkspaceConnection[]; authorization: GoogleWorkspaceOAuth;
  tools: Map<string, { service: GoogleWorkspaceConnection; definition: ModernTool }> }
type Connection = (HttpMcp | WorkspaceMcp) & { info: AppServer; cancel: AbortController; confirming?: true }
type Attempt = { id: string; cancel: AbortController }
type ConnectInput = { url?: string; token?: string; attempt?: string; serverId?: string; remember?: boolean; silent?: boolean;
  slackSetup?: { clientId?: string } }
type View = { connection: Connection & HttpMcp; tool: AppTool; cancel: AbortController; started?: Promise<AppResult>; confirming?: true }

function visibility(tool: Tool) {
  const meta = tool._meta?.ui as { visibility?: unknown } | undefined
  return Array.isArray(meta?.visibility) ? meta.visibility : ['model', 'app']
}

function describeTool(serverId: string, tool: { name: string; title?: string; description?: string; inputSchema: AppTool['input'] }): AppTool {
  return {
    id: serverId + '/' + tool.name, name: tool.name, title: (tool.title || tool.name).slice(0, 120),
    description: tool.description?.slice(0, 600), input: { properties: tool.inputSchema.properties, required: tool.inputSchema.required },
  }
}

function endpoint(value: string) {
  const url = new URL(value)
  if (url.username || url.password || url.hash) throw new Error('Enter an MCP endpoint without embedded credentials or a fragment.')
  if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error('Use HTTPS for remote MCP servers.')
  }
  return url
}

const displayEndpoint = (url: URL) => url.origin + url.pathname
function needsSignIn(cause: unknown): boolean {
  for (let depth = 0; cause instanceof Error && depth < 5; depth++, cause = cause.cause) {
    if (cause instanceof McpSignInRequired || 'errorCode' in cause && ['invalid_grant', 'invalid_client', 'invalid_token'].includes(String(cause.errorCode))) return true
  }
  return false
}

export class McpApps {
  private readonly connections = new Map<string, Connection>()
  private readonly views = new Map<string, View>()
  private readonly connecting = new Map<string, Attempt>()
  private readonly profiles = new Map<string, McpProfile>()
  private readonly credentialNeeds = new Map<string, AppServer['needs']>()
  private readonly notices = new Map<string, string>()
  private readonly defaultSlackClient = slackClientId.safeParse(process.env.OMNICOG_SLACK_CLIENT_ID).data
  private readonly defaultGoogleClient = googleWorkspaceClient.safeParse({ id: process.env.OMNICOG_GOOGLE_WORKSPACE_CLIENT_ID,
    secret: process.env.OMNICOG_GOOGLE_WORKSPACE_CLIENT_SECRET }).data
  private loaded?: Promise<void>
  private restoring?: AbortController
  private profilesReadable = true
  private viewGeneration = 0

  constructor(private readonly approve: (info: { server: string; url: string; name: string; args: AppArguments; app?: true;
    swarm?: { title: string; agent: string }; signal?: AbortSignal }) => Promise<boolean>,
    private readonly openBrowser?: (url: string) => Promise<void>,
    private readonly persistence?: { store: McpConnectionStore; changed: (servers: AppServer[]) => void },
    private readonly reviewWorkspace: ReviewWorkspace = async () => undefined) {}

  leaseTool(id: string) {
    const connection = this.connections.get(id.split('/')[0])
    const tool = connection?.info.tools?.find(item => item.id === id)
    const definition = tool && (connection!.kind === 'workspace' ? connection!.tools.get(tool.name)?.definition : connection!.tools.get(tool.name))
    if (!connection || !tool || !definition) throw new Error('Reconnect the selected MCP tool before starting the swarm.')
    const inputSchema = JSON.stringify(definition.inputSchema)
    if (inputSchema.length > 16000) throw new Error('This MCP tool schema is too large for a swarm assignment.')
    const { name: server } = connection.info
    const url = this.toolEndpoint(connection, tool)
    const descriptor = { id, server, name: tool.name, title: tool.title, description: tool.description, inputSchema }
    const invoke = async (request: SwarmMcpRequest, abort: AbortSignal): Promise<SwarmMcpOutcome> => {
      const signal = AbortSignal.any([abort, connection.cancel.signal])
      signal.throwIfAborted()
      if (this.connections.get(connection.info.id) !== connection) throw new Error('The selected MCP connection changed.')
      if (!await this.approve({ server, url, name: tool.name, args: request.args,
        swarm: { title: request.title, agent: request.agent }, signal })) {
        return { status: 'declined', detail: 'The operator declined the tool request.' }
      }
      signal.throwIfAborted()
      if (this.connections.get(connection.info.id) !== connection) throw new Error('The selected MCP connection changed.')
      const { capture } = await this.call(connection, tool, request.args, signal)
      return capture && 'source' in capture ? { status: 'captured', source: capture.source }
        : { status: 'unavailable', detail: capture?.problem ?? 'The tool returned no usable evidence.' }
    }
    return { descriptor, invoke }
  }

  handleProxy(request: Request): Response {
    const id = new URL(request.url).hostname.replace(/\.sandbox$/, '')
    if (request.method !== 'GET' || request.url !== appUrl(id) || !this.views.has(id)) return new Response(null, { status: 404 })
    return new Response(proxy, {
      headers: {
        'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
        'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; frame-src 'none'; base-uri 'none'; form-action 'none'",
        'permissions-policy': 'camera=(), microphone=(), geolocation=(), clipboard-read=(), clipboard-write=(), payment=(), usb=()',
        'referrer-policy': 'no-referrer',
      },
    })
  }

  async command(command: AppCommand): Promise<AppResult> {
    await this.loadProfiles()
    switch (command.type) {
      case 'list': return this.list()
      case 'connect': return this.connect(command)
      case 'connectLinear': {
        if (this.connections.has(linearServerId) || this.connecting.has(linearServerId)) return this.list()
        const entry = this.profiles.get(linearServerId)
        return this.connect(entry ? { serverId: entry.id, attempt: command.attempt }
          : { url: linearMcpEndpoint, remember: true, attempt: command.attempt })
      }
      case 'connectSlack': {
        if (this.connections.has(slackServerId) || this.connecting.has(slackServerId)) return this.list()
        const entry = this.profiles.get(slackServerId)
        return this.connect({ ...(entry ? { serverId: entry.id } : { url: slackMcpEndpoint }), remember: true,
          attempt: command.attempt, slackSetup: { clientId: command.clientId } })
      }
      case 'connectGoogleWorkspace': return this.connectGoogleWorkspace(command.client, command.attempt)
      case 'reconnect': return command.serverId === googleServerId
        ? this.connectGoogleWorkspace(undefined, command.attempt) : this.connect(command)
      case 'cancelConnect':
        for (const attempt of this.connecting.values()) if (attempt.id === command.attempt) attempt.cancel.abort()
        return this.list()
      case 'disconnect':
        this.connecting.get(command.serverId)?.cancel.abort()
        try { await this.setEnabled(command.serverId, false) }
        finally {
          await this.disconnect(command.serverId)
          this.notify()
        }
        return this.list()
      case 'forget':
        await this.forget(command.serverId)
        return this.list()
      case 'load': return this.load(command.appId)
      case 'close':
        this.views.get(command.instance)?.cancel.abort()
        this.views.delete(command.instance)
        return {}
      case 'start': {
        const view = this.requireView(command.instance)
        view.started ??= this.call(view.connection, view.tool, command.args, view.cancel.signal)
        return view.started
      }
      case 'tool': {
        const view = this.requireView(command.instance)
        const tool = view.connection.tools.get(command.name)
        if (!view.started || !tool || !visibility(tool).includes('app')) throw new Error('This tool is not available to the app.')
        if (view.confirming) throw new Error('Respond to the pending app request first.')
        view.confirming = true
        try {
          const { name: server, endpoint: url } = view.connection.info
          if (!await this.approve({ server, url, name: command.name, args: command.args, app: true })) throw new Error('Tool request declined.')
          if (this.requireView(command.instance) !== view) throw new Error('This app session has closed.')
          return this.call(view.connection, describeTool(view.connection.info.id, tool), command.args, view.cancel.signal, visibility(tool).includes('model'))
        } finally { view.confirming = undefined }
      }
      case 'runTool': {
        const connection = this.connections.get(command.serverId)
        const tool = connection?.info.tools?.find(item => item.name === command.name)
        if (!connection || !tool) throw new Error('This tool is not available from the connected MCP server.')
        if (connection.confirming) throw new Error('Respond to the pending tool request first.')
        connection.confirming = true
        try {
          const { name: server } = connection.info
          if (!await this.approve({ server, url: this.toolEndpoint(connection, tool), name: tool.name, args: command.args,
            signal: connection.cancel.signal })) throw new Error('Tool request declined.')
          if (this.connections.get(command.serverId) !== connection) throw new Error('This MCP connection has closed.')
          const { capture } = await this.call(connection, tool, command.args, connection.cancel.signal)
          return { capture }
        } finally { connection.confirming = undefined }
      }
    }
  }

  private loadProfiles() {
    return this.loaded ??= this.persistence?.store.read().then(entries => {
      for (const entry of entries) this.profiles.set(entry.id, entry)
    }).catch(() => { this.profilesReadable = false }) ?? Promise.resolve()
  }

  private list(): AppResult {
    const servers = [...this.connections.values()].map(({ info }) => ({
      ...info, status: 'connected' as const, saved: this.profiles.has(info.id), notice: this.notices.get(info.id),
    }))
    return { slackConfigured: Boolean(this.defaultSlackClient), googleWorkspaceConfigured: Boolean(this.defaultGoogleClient),
      servers: [...servers, ...[...this.profiles.values()].filter(profile => !this.connections.has(profile.id)).map(profile => ({
      id: profile.id, name: profile.name, endpoint: profile.endpoint, apps: [],
      status: this.connecting.has(profile.id) ? 'connecting' as const : 'disconnected' as const,
      saved: true, connector: profile.auth === 'slack' ? 'slack' as const : profile.auth === 'google' ? 'google' as const : undefined,
      needs: this.credentialNeeds.get(profile.id), notice: this.notices.get(profile.id),
    }))] }
  }

  private notify() { this.persistence?.changed(this.list().servers ?? []) }
  private saveProfiles() {
    if (!this.profilesReadable) throw new Error('Omnicog could not read the saved MCP servers.')
    return this.persistence?.store.save([...this.profiles.values()])
  }

  private async setEnabled(id: string, enabled: boolean) {
    const entry = this.profiles.get(id)
    if (!entry || entry.enabled === enabled) return
    this.profiles.set(id, { ...entry, enabled })
    await this.saveProfiles()
  }

  private async forget(id: string) {
    this.connecting.get(id)?.cancel.abort()
    await this.disconnect(id)
    await this.persistence?.store.writeCredential(id, undefined)
    this.profiles.delete(id)
    this.notices.delete(id)
    this.credentialNeeds.delete(id)
    await this.saveProfiles()
    this.notify()
  }

  async restore() {
    if (!this.persistence || this.restoring) return
    const restore = new AbortController()
    this.restoring = restore
    try {
      await this.loadProfiles()
      const enabled = [...this.profiles.values()].filter(profile => profile.enabled)
      const pending = enabled.values()
      this.notify()
      await Promise.all(Array.from({ length: Math.min(4, enabled.length) }, async () => {
        for (const profile of pending) {
          if (restore.signal.aborted) return
          if (!this.connections.has(profile.id) && this.profiles.get(profile.id)?.enabled) {
            const connected = profile.auth === 'google' ? this.connectGoogleWorkspace(undefined, undefined, true)
              : this.connect({ serverId: profile.id, silent: true })
            await connected.catch(() => undefined)
          }
        }
      }))
    } finally { if (this.restoring === restore) this.restoring = undefined }
  }

  private async connect({ url: value, token, attempt = randomUUID(), serverId, remember, silent, slackSetup }: ConnectInput): Promise<AppResult> {
    if (serverId === googleServerId) throw new Error('Reconnect this account through Google Workspace.')
    const profile = serverId ? this.profiles.get(serverId) : undefined
    if (serverId && !profile) throw new Error('Choose a saved MCP server.')
    const entered = endpoint(value ?? profile!.endpoint)
    if (profile && displayEndpoint(entered) !== profile.endpoint) throw new Error('Enter the saved server endpoint to reconnect.')
    const id = profile?.id ?? createHash('sha256').update(entered.href).digest('hex')
    const stored = profile ?? this.profiles.get(id)
    if (this.connecting.has(id)) throw new Error('This MCP server is already connecting.')
    if ([...this.connecting.values()].some(pending => pending.id === attempt)) throw new Error('This MCP connection attempt already exists.')
    const cancel = new AbortController()
    const { signal } = cancel
    this.connecting.set(id, { id: attempt, cancel })
    this.credentialNeeds.delete(id)
    this.notices.delete(id)
    this.notify()
    let oauth: McpOAuth | undefined
    let slack: SlackMcpOAuth | undefined
    let credential: McpCredential | undefined
    let client: Client | undefined
    let transport: StreamableHTTPClientTransport | undefined
    let url = entered
    let bearer = token
    let reuseOAuth = false
    const useSlack = Boolean(slackSetup || profile?.auth === 'slack' && !value)
    const discover = async () => {
      transport = new StreamableHTTPClientTransport(url, {
        authProvider: oauth, fetch: slack?.fetch ?? oauth?.fetch, requestInit: {
          headers: bearer ? { authorization: 'Bearer ' + bearer } : {}, redirect: 'error', signal,
        },
      })
      client = new Client({ name: 'Omnicog', version: '0.1.0' }, {
        capabilities: { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: [RESOURCE_MIME_TYPE] } } },
      })
      await client.connect(transport, { ...timeout, signal })
      return this.discoverTools(id, client, signal)
    }
    const discoverInteractive = async () => {
      if (useSlack) {
        if (silent || !this.openBrowser) throw new McpSignInRequired()
        const clientId = slackSetup?.clientId ?? credential?.slack?.clientId ?? this.defaultSlackClient
        if (!clientId) throw new Error('A registered Slack app Client ID is required.')
        slack = await SlackMcpOAuth.authorize(clientId, signal, this.openBrowser)
      } else if (!silent && !bearer && this.openBrowser) {
        oauth = await McpOAuth.begin(url, signal, this.openBrowser)
        if (url.href === linearMcpEndpoint) await oauth.authorizeLinear()
      }
      return discover().catch(async cause => {
        if (!oauth || !(cause instanceof UnauthorizedError) || !transport) throw cause
        await transport.finishAuth(await oauth.waitForCode())
        await client?.close().catch(() => undefined)
        return discover()
      })
    }
    const keepCredential = async (updated: Pick<McpCredential, 'oauth' | 'slack'>) => {
      if (signal.aborted || (!this.profiles.has(id)) ||
          (this.connections.get(id)?.cancel !== cancel && this.connecting.get(id)?.cancel !== cancel)) return
      try {
        const saved = await this.persistence?.store.writeCredential(id, { url: url.href, ...updated })
        if (!saved) throw new Error()
      } catch {
        this.notices.set(id, 'Omnicog could not save the refreshed credentials.')
        this.notify()
      }
    }
    try {
      if (profile && !value) {
        credential = await this.persistence?.store.credential(id).catch(() => undefined)
        if (credential && displayEndpoint(endpoint(credential.url)) !== profile.endpoint) credential = undefined
        if (credential?.url === linearMcpEndpoint && credential.oauth?.tokens.scope !== 'read' && !credential.bearer) credential = undefined
        if (!credential && profile.privateEndpoint && !useSlack) {
          this.credentialNeeds.set(id, 'endpoint')
          throw new Error('Enter the complete server URL again.')
        }
        if (!credential?.bearer && profile.auth === 'bearer' && !useSlack) {
          this.credentialNeeds.set(id, 'token')
          throw new Error('Enter the bearer token to reconnect.')
        }
        if (!credential?.oauth && profile.auth === 'oauth' && silent) throw new McpSignInRequired()
        if (!credential?.slack && profile.auth === 'slack' && silent) throw new McpSignInRequired()
        if (credential) url = endpoint(credential.url)
        if (!useSlack) bearer = credential?.bearer
      }
      signal.throwIfAborted()
      if (useSlack && credential?.slack && !slackSetup?.clientId) {
        slack = new SlackMcpOAuth(credential.slack, signal)
        reuseOAuth = true
        slack.remember(state => keepCredential({ slack: state }))
      } else if (!useSlack && credential?.oauth && !bearer) {
        oauth = McpOAuth.restore(url, signal, credential.oauth)
        reuseOAuth = true
        oauth.remember(state => keepCredential({ oauth: state }))
      }
      const { tools, apps, directTools } = oauth || slack ? await discover().catch(async cause => {
        if (silent || !needsSignIn(cause)) throw cause
        await client?.close().catch(() => undefined)
        oauth = undefined
        slack = undefined
        reuseOAuth = false
        return discoverInteractive()
      }) : await discoverInteractive()
      signal.throwIfAborted()
      if (!client || !transport) throw new Error('The MCP server did not finish connecting.')
      const previous = this.connections.get(id)
      const name = url.href === linearMcpEndpoint ? 'Linear' : url.href === slackMcpEndpoint ? 'Slack'
        : (client.getServerVersion()?.name || url.hostname).slice(0, 120)
      this.connections.set(id, { kind: 'http', client, transport, info: { id, name, endpoint: displayEndpoint(url), apps, tools: directTools,
        connector: slack ? 'slack' : undefined }, tools, cancel })
      if (previous) void this.closeConnection(previous)
      if ((remember || stored) && this.persistence) {
        const authorization = oauth?.snapshot()
        const auth = slack ? 'slack' : bearer ? 'bearer' : oauth?.tokens() ? 'oauth' : 'none'
        try {
          const protectedEndpoint = Boolean(url.search)
          if (!this.profilesReadable) throw new Error('Omnicog could not read the saved MCP servers.')
          this.profiles.set(id, { id, name, endpoint: displayEndpoint(url), privateEndpoint: protectedEndpoint, auth, enabled: true })
          await this.saveProfiles()
          if ((auth !== 'none' || protectedEndpoint) && (auth !== 'oauth' || authorization)) {
            if (!await this.persistence.store.writeCredential(id, { url: url.href, bearer, oauth: authorization, slack: slack?.snapshot() })) {
              if (stored && !reuseOAuth && !credential?.bearer) await this.persistence.store.writeCredential(id, undefined)
              this.notices.set(id, 'The server is saved. A system keyring is needed to keep its credentials.')
            }
          } else if (stored) await this.persistence.store.writeCredential(id, undefined)
          oauth?.remember(state => keepCredential({ oauth: state }))
          slack?.remember(state => keepCredential({ slack: state }))
        } catch {
          this.notices.set(id, 'Connected, but Omnicog could not save this server.')
        }
      }
      return this.list()
    } catch (cause) {
      await client?.close().catch(() => undefined)
      if (signal.aborted) throw new Error('MCP connection canceled.')
      if (stored) this.notices.set(id, this.credentialNeeds.has(id) && cause instanceof Error ? cause.message :
        needsSignIn(cause) ? 'Sign in to reconnect this server.' : 'Could not reach the saved server.')
      throw cause
    } finally {
      oauth?.finish()
      this.connecting.delete(id)
      this.notify()
    }
  }

  private async connectGoogleWorkspace(client?: GoogleWorkspaceClient, attempt: string = randomUUID(), silent = false): Promise<AppResult> {
    const id = googleServerId
    const prior = this.connections.get(id)
    if (prior?.kind === 'workspace' && prior.services.length === googleServices.length && !client) return this.list()
    if (this.connecting.has(id)) throw new Error('Google Workspace is already connecting.')
    if ([...this.connecting.values()].some(pending => pending.id === attempt)) throw new Error('This MCP connection attempt already exists.')
    const cancel = new AbortController()
    const { signal } = cancel
    this.connecting.set(id, { id: attempt, cancel })
    this.notices.delete(id)
    this.notify()
    let services: GoogleWorkspaceConnection[] = []
    const entry = this.profiles.get(id)
    const grant = (prior?.kind === 'workspace' ? prior.authorization.snapshot() : undefined)
      ?? (entry ? (await this.persistence?.store.credential(id).catch(() => undefined))?.google : undefined)
    const keepCredential: Parameters<GoogleWorkspaceOAuth['remember']>[0] = async state => {
      if (!this.persistence || signal.aborted || !this.profiles.has(id) ||
          this.connecting.get(id)?.cancel !== cancel && this.connections.get(id)?.cancel !== cancel) return
      if (!await this.persistence.store.writeCredential(id, { url: googleWorkspaceEndpoints.Drive, google: state }).catch(() => false)) {
        this.notices.set(id, 'Omnicog could not save the Google Workspace credentials in the system keyring.')
        this.notify()
      }
    }
    const signIn = () => {
      if (silent || !this.openBrowser) throw new McpSignInRequired()
      const selected = client ?? grant?.client ?? this.defaultGoogleClient
      if (!selected) throw new Error('An agent-enabled Google desktop OAuth Client ID is required.')
      return GoogleWorkspaceOAuth.authorize(selected, signal, this.openBrowser)
    }
    const discover = async (authorization: GoogleWorkspaceOAuth) => {
      const found = await Promise.allSettled(googleServices.map(service => openGoogleWorkspaceService(service, authorization, this.reviewWorkspace, signal)))
      services = found.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
      signal.throwIfAborted()
      if (services.length) return
      const rejected = found.filter(result => result.status === 'rejected')
      if (rejected.some(result => needsSignIn(result.reason))) throw new McpSignInRequired()
      throw new Error('Google Drive, Docs, and Sheets are unavailable. Check the enabled MCP services and your Google Workspace access.',
        { cause: rejected[0]?.reason })
    }
    try {
      signal.throwIfAborted()
      let authorization = grant && !client ? new GoogleWorkspaceOAuth(grant, signal) : await signIn()
      if (entry && grant && !client) authorization.remember(keepCredential)
      await discover(authorization).catch(async cause => {
        if (silent || !grant || client || !needsSignIn(cause)) throw cause
        authorization = await signIn()
        await discover(authorization)
      })
      const name = 'Google Workspace'
      const endpoint = googleWorkspaceEndpoints.Drive
      const tools = new Map<string, { service: GoogleWorkspaceConnection; definition: ModernTool }>()
      const directTools = services.flatMap(service => service.tools.flatMap(definition => {
        const name = service.service.toLowerCase() + '.' + definition.name
        if (tools.has(name)) return []
        tools.set(name, { service, definition })
        return [describeTool(id, { ...definition, name, title: service.service + ' · ' + (definition.title ?? definition.name.replaceAll('_', ' ')) })]
      }))
      const available = services.map(item => item.service)
      const missing = googleServices.filter(item => !available.includes(item))
      if (missing.length) this.notices.set(id, 'Unavailable: ' + missing.join(', ') + '. Check the project’s enabled MCP services and retry.')
      this.connections.set(id, { kind: 'workspace', authorization, services, tools, cancel,
        info: { id, name, endpoint, connector: 'google', services: available, apps: [], tools: directTools } })
      if (prior) void this.closeConnection(prior)
      if (this.persistence) {
        try {
          if (!this.profilesReadable) throw new Error('Omnicog could not read the saved MCP servers.')
          this.profiles.set(id, { id, name, endpoint, privateEndpoint: false, auth: 'google', enabled: true })
          await this.saveProfiles()
          await keepCredential(authorization.snapshot())
          authorization.remember(keepCredential)
        } catch {
          this.notices.set(id, 'Connected, but Omnicog could not save this server.')
        }
      }
      return this.list()
    } catch (cause) {
      await Promise.allSettled(services.map(service => service.close()))
      if (signal.aborted) throw new Error('MCP connection canceled.')
      if (entry) this.notices.set(id, needsSignIn(cause) ? 'Sign in to reconnect Google Workspace.' : 'Could not reach Google Workspace.')
      throw cause
    } finally {
      this.connecting.delete(id)
      this.notify()
    }
  }

  private async discoverTools(id: string, client: Client, signal: AbortSignal) {
    const tools = new Map<string, Tool>()
    const apps: AppTool[] = []
    const directTools: AppTool[] = []
    let cursor: string | undefined
    const cursors = new Set<string>()
    do {
      const page = await client.listTools({ cursor }, { ...timeout, signal })
      for (const tool of page.tools) {
        if (tools.has(tool.name) || !tool.name || tool.name.length > 128) continue
        tools.set(tool.name, tool)
        if (!visibility(tool).includes('model')) continue
        const exposed = describeTool(id, tool)
        if (getToolUiResourceUri(tool)?.startsWith('ui://')) apps.push(exposed)
        else directTools.push(exposed)
      }
      cursor = page.nextCursor
      if (cursor && cursors.has(cursor)) throw new Error('The MCP server returned a repeated tools cursor.')
      if (cursor) cursors.add(cursor)
    } while (cursor && cursors.size < 20)
    if (cursor) throw new Error('The MCP server exceeded the discovery limit.')
    return { tools, apps, directTools }
  }

  private async load(id: string): Promise<AppResult> {
    const generation = this.viewGeneration
    const connection = this.connections.get(id.slice(0, id.indexOf('/')))
    const tool = connection?.info.apps.find(item => item.id === id)
    if (!connection || connection.kind !== 'http' || !tool) throw new Error('Reconnect the MCP server for this panel.')
    const uri = getToolUiResourceUri(connection.tools.get(tool.name)!)!
    const resource = await connection.client.readResource({ uri }, timeout)
    const part = resource.contents.find(item => item.uri === uri && item.mimeType?.toLowerCase().replace(/\s+/g, '') === RESOURCE_MIME_TYPE)
    const html = part && ('text' in part ? part.text : part.blob.length <= MAX_HTML * 2 ? Buffer.from(part.blob, 'base64').toString('utf-8') : undefined)
    if (!html || Buffer.byteLength(html) > MAX_HTML) throw new Error('The server did not return a supported MCP App HTML resource within 4 MB.')
    if (generation !== this.viewGeneration || this.connections.get(connection.info.id) !== connection) {
      throw new Error('The MCP app session changed while loading.')
    }
    const instance = randomUUID()
    this.views.set(instance, { connection, tool, cancel: new AbortController() })
    return { view: { instance, proxyUrl: appUrl(instance), html } }
  }

  private async call(connection: Connection, descriptor: AppTool, args: AppArguments, signal: AbortSignal, capturable = true): Promise<AppResult> {
    if (connection.kind === 'workspace') {
      const route = connection.tools.get(descriptor.name)
      if (!route) throw new Error('This Google Workspace tool is unavailable.')
      const result = await route.service.call(route.definition, args, signal)
      const tool = CallToolResultSchema.parse(result)
      if (tool.isError) {
        const detail = tool.content.find(part => part.type === 'text')?.text?.slice(0, 500)
        return { tool, capture: { problem: detail || 'Google Workspace declined this tool request.' } }
      }
      return { tool, capture: captureMcpResult(tool, connection.info, descriptor) }
    }
    const tool = await connection.client.callTool({ name: descriptor.name, arguments: args }, undefined, { ...timeout, signal }) as CallToolResult
    return { tool, capture: capturable ? captureMcpResult(tool, connection.info, descriptor) : undefined }
  }

  private toolEndpoint(connection: Connection, tool: AppTool) {
    const route = connection.kind === 'workspace' && connection.tools.get(tool.name)
    return route ? googleWorkspaceEndpoints[route.service.service] : connection.info.endpoint
  }

  private requireView(id: string) {
    const view = this.views.get(id)
    if (!view) throw new Error('This app session has closed.')
    return view
  }

  private async disconnect(serverId: string) {
    const connection = this.connections.get(serverId)
    if (!connection) return
    this.connections.delete(serverId)
    await this.closeConnection(connection)
  }

  private async closeConnection(connection: Connection) {
    if (connection.kind === 'workspace') {
      connection.cancel.abort()
      await Promise.allSettled(connection.services.map(service => service.close()))
      return
    }
    for (const [id, view] of this.views) if (view.connection === connection) {
      view.cancel.abort()
      this.views.delete(id)
    }
    await connection.transport.terminateSession().catch(() => undefined)
    connection.cancel.abort()
    await connection.client.close().catch(() => undefined)
  }

  resetViewSessions() {
    this.viewGeneration++
    for (const view of this.views.values()) view.cancel.abort()
    this.views.clear()
  }

  async close() {
    this.resetViewSessions()
    this.restoring?.abort()
    this.restoring = undefined
    for (const attempt of this.connecting.values()) attempt.cancel.abort()
    await Promise.all([...this.connections.keys()].map(id => this.disconnect(id)))
  }
}
