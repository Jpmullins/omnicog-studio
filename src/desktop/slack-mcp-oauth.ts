import { z } from 'zod'
import { slackCallbackPort, slackClientId, slackMcpEndpoint } from "@omnicog/core/shared/mcp-apps"
import { McpSignInRequired } from './mcp-oauth.js'
import { authorize } from './oauth.js'
import { McpTokenSession } from './mcp-token-session.js'

const redirect = { host: 'localhost', port: slackCallbackPort } as const
const authorizer = 'https://slack.com/oauth/v2_user/authorize'
const tokenEndpoint = 'https://slack.com/api/oauth.v2.user.access'
const endpoints = new Set([slackMcpEndpoint])
const readScopes = ['channels:history', 'channels:read', 'groups:history', 'groups:read', 'search:read.public', 'search:read.private'] as const
const token = z.string().regex(/^[\x21-\x7e]+$/).max(8192)
const validScopes = z.array(z.enum(readScopes)).min(1)
const response = z.object({
  ok: z.literal(true), access_token: token, token_type: z.enum(['user', 'bearer', 'Bearer']),
  refresh_token: token.optional(), expires_in: z.number().int().positive().max(365 * 24 * 60 * 60).optional(),
  scope: z.string().max(2048).optional(), authed_user: z.object({ scope: z.string().max(2048).optional() }).optional(),
})

export const slackOAuthState = z.strictObject({
  clientId: slackClientId, access: token, refresh: token.optional(), expiresAt: z.number().int().positive().optional(), scopes: validScopes,
})
type State = z.infer<typeof slackOAuthState>

async function exchange(clientId: string, payload: Record<string, string>, signal: AbortSignal, previous?: State): Promise<State> {
  const request = await fetch(tokenEndpoint, {
    method: 'POST', body: new URLSearchParams({ client_id: clientId, ...payload }), redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
  })
  const body = await request.json().catch(() => undefined)
  if (previous && ['invalid_grant', 'invalid_refresh_token', 'invalid_client_id', 'token_revoked', 'token_expired'].includes(body?.error)) {
    throw new McpSignInRequired()
  }
  const result = response.safeParse(body)
  if (!request.ok || !result.success) throw new Error('Slack could not authorize the app. Check its MCP, PKCE, and redirect settings.')
  const { access_token, refresh_token, expires_in, scope, authed_user } = result.data
  const granted = [scope, authed_user?.scope].filter((value): value is string => value !== undefined)
  const scopes = granted.length ? [...new Set(granted.flatMap(value => value.split(/[,\s]+/).filter(Boolean)))] : previous?.scopes
  if (!validScopes.safeParse(scopes).success) throw new Error('Slack returned permissions outside the requested read-only channel scopes.')
  return slackOAuthState.parse({ clientId, access: access_token, refresh: refresh_token ?? previous?.refresh,
    expiresAt: expires_in && Date.now() + expires_in * 1000, scopes })
}

export class SlackMcpOAuth extends McpTokenSession<State> {
  constructor(state: State, lifetime: AbortSignal) {
    super(state, lifetime, endpoints, (previous, refresh, signal) =>
      exchange(previous.clientId, { grant_type: 'refresh_token', refresh_token: refresh }, signal, previous))
  }

  static async authorize(clientId: string, lifetime: AbortSignal, open: (url: string) => Promise<void>) {
    const { url, verifier, redirectUri } = await authorize(({ redirectUri, state, challenge }) => {
      const url = new URL(authorizer)
      url.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code',
        state, scope: readScopes.join(','), code_challenge: challenge, code_challenge_method: 'S256',
      }).toString()
      return url
    }, lifetime, open, redirect).catch(cause => {
      if ((cause as NodeJS.ErrnoException).code === 'EADDRINUSE') throw new Error('Slack’s sign-in port (' + slackCallbackPort + ') is already in use.')
      throw cause
    })
    const codes = url.searchParams.getAll('code')
    if (url.searchParams.has('error') || codes.length !== 1 || !codes[0]) throw new Error('Slack sign-in was declined or could not be completed.')
    return new SlackMcpOAuth(await exchange(clientId, { grant_type: 'authorization_code', code: codes[0],
      redirect_uri: redirectUri, code_verifier: verifier }, lifetime), lifetime)
  }

}
