import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { z } from 'zod'
import { mcpDraftScope, mcpShareScope } from "@omnicog/core/shared/mcp-swarm"
import type { McpShareCommand, McpShareConnection, McpShareGrant } from "@omnicog/core/shared/mcp-swarm"
import { swarmMcpServer } from './mcp.js'
import type { Store } from './store.js'

const endpoint = '/mcp'
const metadataPath = '/.well-known/oauth-protected-resource'
const issuerMetadata = z.object({ issuer: z.string(), jwks_uri: z.url({ protocol: /^https$/ }) })

async function oauthVerifier({ resource, issuer, subject }: NonNullable<McpShareGrant['oauth']>) {
  const url = new URL(issuer)
  const path = url.pathname.replace(/\/$/, '')
  const options = { headers: { accept: 'application/json' }, redirect: 'error' as const, signal: AbortSignal.timeout(8000) }
  let response = await fetch(url.origin + '/.well-known/oauth-authorization-server' + path, options)
  if (response.status === 404) {
    await response.body?.cancel()
    response = await fetch(url.origin + path + '/.well-known/openid-configuration', options)
  }
  if (!response.ok) { await response.body?.cancel(); throw new Error('The OAuth issuer did not publish discovery metadata.') }
  const metadata = issuerMetadata.safeParse(await response.json())
  if (!metadata.success || metadata.data.issuer !== issuer) throw new Error('The OAuth discovery issuer does not match the configured issuer.')
  const keyUrl = new URL(metadata.data.jwks_uri)
  if (keyUrl.username || keyUrl.password || keyUrl.hash) throw new Error('The OAuth issuer advertised an invalid signing key URL.')
  const keys = createRemoteJWKSet(keyUrl)
  return async (token: string) => {
    try {
      const { payload } = await jwtVerify(token, keys, {
        issuer, audience: resource, subject, typ: 'at+jwt', requiredClaims: ['exp'],
        algorithms: ['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'ES512', 'EdDSA'],
      })
      const scopes = new Set(typeof payload.scope === 'string' ? payload.scope.split(' ') : [])
      return scopes.has(mcpShareScope) ? scopes : undefined
    } catch { return undefined }
  }
}

type Session = {
  server: Server
  connection: McpShareConnection
  oauth?: McpShareGrant['oauth']
  draftScope: string
  verify: (token: string) => Set<string> | undefined | Promise<Set<string> | undefined>
}

function json(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(JSON.stringify(body))
}

export class McpShare {
  private session?: Session
  private starting?: Promise<McpShareConnection>

  constructor(private readonly store: Store, private readonly socketPath: string) {}

  async command(command: McpShareCommand): Promise<{ connection?: McpShareConnection }> {
    if (command.type === 'status') return { connection: this.session?.connection }
    if (command.type === 'stop') { await this.close(); return {} }
    if (this.session || this.starting) throw new Error('Stop the active MCP share before opening a new one.')
    this.starting = this.start(command.grant)
    try { return { connection: await this.starting } } finally { this.starting = undefined }
  }

  private async start({ runId, workspaceId, oauth, acceptDrafts }: McpShareGrant): Promise<McpShareConnection> {
    if (!this.store.getRun(runId)) throw new Error('Choose an available swarm to share.')
    if (workspaceId && !this.store.getWorkspace(workspaceId)) throw new Error('Choose an available saved view to share.')
    const token = oauth ? undefined : randomBytes(32).toString('base64url')
    const expected = Buffer.from(token ?? '')
    const verify = oauth ? await oauthVerifier(oauth) : (value: string) => {
      const provided = Buffer.from(value)
      return provided.length === expected.length && timingSafeEqual(provided, expected) ? new Set([mcpShareScope, mcpDraftScope]) : undefined
    }
    const connection = { url: '', runId, workspaceId, token, resource: oauth?.resource, acceptDrafts }
    const server = createServer({ requestTimeout: 15_000 }, (request, response) => {
      void this.request(session, request, response).catch(() => {
        if (!response.headersSent) json(response, 500, { error: 'Omnicog could not complete the MCP request.' })
        else response.destroy()
      })
    })
    const session = { server, connection, oauth, verify, draftScope: randomUUID() }
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(oauth?.port ?? 0, '127.0.0.1', resolve)
    })
    const address = server.address()
    if (!address || typeof address === 'string') { server.close(); throw new Error('Could not start the MCP listener.') }
    connection.url = 'http://127.0.0.1:' + address.port + endpoint
    this.session = session
    return connection
  }

  async close(): Promise<void> {
    await this.starting?.catch(() => undefined)
    const session = this.session
    this.session = undefined
    if (!session) return
    await new Promise<void>(resolve => {
      session.server.close(() => resolve())
      session.server.closeAllConnections()
    })
  }

  private async request(session: Session, request: IncomingMessage, response: ServerResponse) {
    const { connection, oauth } = session
    const local = new URL(connection.url)
    const publicResource = oauth && new URL(oauth.resource)
    const { host, origin, authorization } = request.headers
    response.setHeader('cache-control', 'no-store')
    if (!host || (host !== local.host && host !== 'localhost:' + local.port && host !== publicResource?.host)) {
      return json(response, 403, { error: 'Unrecognized MCP host.' })
    }
    if (origin && origin !== local.origin && origin !== 'http://localhost:' + local.port && origin !== publicResource?.origin) {
      return json(response, 403, { error: 'Unrecognized MCP origin.' })
    }
    const supportedScopes = connection.acceptDrafts ? [mcpShareScope, mcpDraftScope] : [mcpShareScope]
    if (oauth && request.method === 'GET' && [metadataPath, metadataPath + endpoint].includes(request.url ?? '')) {
      return json(response, 200, { resource: oauth.resource, authorization_servers: [oauth.issuer], scopes_supported: supportedScopes, bearer_methods_supported: ['header'] })
    }
    if (request.url !== endpoint) return json(response, 404, { error: 'Unknown MCP endpoint.' })
    const provided = authorization?.match(/^Bearer ([\x21-\x7e]+)$/i)?.[1]
    const granted = provided ? await session.verify(provided) : undefined
    if (!granted) {
      const challenge = publicResource ? `Bearer resource_metadata="${publicResource.origin + metadataPath + endpoint}", scope="${supportedScopes.join(' ')}"` : 'Bearer'
      response.setHeader('www-authenticate', challenge)
      return json(response, 401, { error: 'Authentication required for this MCP share.' })
    }
    if (request.method !== 'POST') {
      response.setHeader('allow', 'POST')
      return json(response, 405, { error: 'Use POST for this MCP share.' })
    }
    if (this.session !== session || response.destroyed) return
    const draftScope = session.draftScope
    const server = swarmMcpServer({ allowedRuns: new Set([connection.runId]), workspace: connection.workspaceId,
      socketPath: this.socketPath, scope: oauth && mcpShareScope, getRun: id => this.store.getRun(id),
      drafts: connection.acceptDrafts && granted.has(mcpDraftScope) ? {
        scope: oauth && mcpDraftScope,
        submit: draft => {
          if (this.session !== session) throw new Error('The MCP share has ended.')
          return this.store.submitMcpDraft(draftScope, 'http', draft)
        },
        status: id => this.store.mcpDraftStatus(draftScope, id),
        runs: () => this.store.mcpDraftRuns(draftScope),
      } : undefined })
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true, maxRequestBodySize: 64 * 1024 })
    response.once('close', () => { void server.close().catch(() => undefined) })
    await server.connect(transport)
    await transport.handleRequest(request, response)
  }
}
