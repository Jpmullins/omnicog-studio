import { z } from 'zod'
import { googleWorkspaceClient, googleWorkspaceEndpoints } from "@omnicog/core/shared/mcp-apps"
import { McpSignInRequired } from './mcp-oauth.js'
import { authorize } from './oauth.js'
import { McpTokenSession } from './mcp-token-session.js'

const scope = 'https://www.googleapis.com/auth/drive.readonly'
const googleIssuer = 'https://accounts.google.com'
const tokenUrl = 'https://oauth2.googleapis.com/token'
const endpoints = new Set<string>(Object.values(googleWorkspaceEndpoints))
const token = z.string().regex(/^[\x21-\x7e]+$/).max(8192)
const tokenResponse = z.object({
  access_token: token, token_type: z.enum(['Bearer', 'bearer']), refresh_token: token.optional(),
  expires_in: z.number().int().positive().max(24 * 60 * 60), scope: z.string().max(2048).optional(),
})
export const googleWorkspaceGrant = z.strictObject({
  client: googleWorkspaceClient, access: token, refresh: token.optional(), expiresAt: z.number().int().positive(),
})
type Grant = z.infer<typeof googleWorkspaceGrant>
export type GoogleWorkspaceClient = Grant['client']

async function exchange(client: GoogleWorkspaceClient, params: Record<string, string>, signal: AbortSignal, previous?: Grant): Promise<Grant> {
  const form = new URLSearchParams({ ...params, client_id: client.id })
  if (client.secret) form.set('client_secret', client.secret)
  const response = await fetch(tokenUrl, { method: 'POST', body: form, redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
  })
  const body = await response.json().catch(() => undefined)
  if (previous && ['invalid_client', 'invalid_grant'].includes(body?.error)) throw new McpSignInRequired()
  const result = tokenResponse.safeParse(body)
  if (!response.ok || !result.success) throw new Error('Google could not authorize this desktop app. Check the OAuth client and project settings.')
  const { access_token, refresh_token, expires_in, scope: granted } = result.data
  if (granted !== undefined && granted.trim() !== scope) throw new Error('Google returned permissions outside the requested Drive read-only scope.')
  return { client, access: access_token, refresh: refresh_token ?? previous?.refresh, expiresAt: Date.now() + expires_in * 1000 }
}

export class GoogleWorkspaceOAuth extends McpTokenSession<Grant> {
  constructor(state: Grant, lifetime: AbortSignal) {
    super(state, lifetime, endpoints, (previous, refresh, signal) =>
      exchange(previous.client, { grant_type: 'refresh_token', refresh_token: refresh }, signal, previous))
  }

  static async authorize(client: GoogleWorkspaceClient, lifetime: AbortSignal, open: (url: string) => Promise<void>) {
    const signIn = await authorize(({ redirectUri, state, challenge }) => {
      const url = new URL('/o/oauth2/v2/auth', googleIssuer)
      url.search = new URLSearchParams({ client_id: client.id, redirect_uri: redirectUri, response_type: 'code', state,
        scope, code_challenge: challenge, code_challenge_method: 'S256', access_type: 'offline', prompt: 'consent',
      }).toString()
      return url
    }, lifetime, open)
    const issuers = signIn.url.searchParams.getAll('iss')
    if (issuers.length > 1 || (issuers.length === 1 && issuers[0] !== googleIssuer)) throw new Error('Google Workspace sign-in returned an unexpected issuer.')
    const codes = signIn.url.searchParams.getAll('code')
    if (signIn.url.searchParams.has('error') || codes.length !== 1 || !codes[0]) throw new Error('Google Workspace sign-in was declined or could not be completed.')
    const state = await exchange(client, { grant_type: 'authorization_code', code: codes[0],
      redirect_uri: signIn.redirectUri, code_verifier: signIn.verifier }, lifetime)
    return new GoogleWorkspaceOAuth(state, lifetime)
  }

}
