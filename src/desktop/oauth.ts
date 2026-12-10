import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
export type AuthorizationUrl = (input: { redirectUri: string; state: string; challenge: string; nonce: string }) => URL

const secret = () => randomBytes(32).toString('base64url')

type LoopbackOptions = { host: 'localhost' | '127.0.0.1'; port: number }

export async function oauthCallback(signal: AbortSignal, options?: LoopbackOptions) {
  const state = secret()
  const lifetime = AbortSignal.any([signal, AbortSignal.timeout(180_000)])
  lifetime.throwIfAborted()
  let success!: (url: URL) => void
  let failure!: (cause: unknown) => void
  const callback = new Promise<URL>((resolve, reject) => { success = resolve; failure = reject })
  void callback.catch(() => undefined)
  let redirectUri = ''
  const listener = createServer({ headersTimeout: 10_000, requestTimeout: 10_000 }, (request, response) => {
    let url: URL | undefined
    try { url = new URL(request.url ?? '/', redirectUri) } catch { /* Invalid callback. */ }
    const match = url && url.origin === new URL(redirectUri).origin && url.pathname === '/auth/callback' &&
      request.headers.host === url.host && url.searchParams.getAll('state').length === 1 &&
      url.searchParams.get('state') === state && request.method === 'GET'
    if (!match || !url) {
      response.writeHead(404, { 'content-type': 'text/plain' }).end('No pending Merocosm callback.')
      return
    }
    response.writeHead(200, {
      'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'",
    }).end('You may return to Merocosm and close this tab.')
    success(url)
  })
  const abort = () => failure(new Error(signal.aborted ? 'Sign-in canceled.' : 'Sign-in timed out.'))
  const close = () => {
    lifetime.removeEventListener('abort', abort)
    listener.close()
    listener.closeAllConnections()
  }
  lifetime.addEventListener('abort', abort, { once: true })
  try {
    await new Promise<void>((resolve, reject) => {
      listener.once('error', reject)
      listener.listen(options?.port ?? 0, '127.0.0.1', resolve)
    })
    const address = listener.address()
    if (!address || typeof address === 'string') throw new Error('The sign-in callback could not start.')
    redirectUri = 'http://' + (options?.host ?? '127.0.0.1') + ':' + address.port + '/auth/callback'
    lifetime.throwIfAborted()
    return { redirectUri, state, callback, close, signal: lifetime }
  } catch (cause) {
    close()
    throw cause
  }
}

export async function authorize(build: AuthorizationUrl, signal: AbortSignal, open: (url: string) => Promise<void>, options?: LoopbackOptions) {
  const verifier = secret()
  const nonce = secret()
  const loopback = await oauthCallback(signal, options)
  try {
    const { redirectUri, state } = loopback
    const url = build({ redirectUri, state, nonce, challenge: createHash('sha256').update(verifier).digest('base64url') })
    if (url.protocol !== 'https:') throw new Error('Sign-in requires an HTTPS authorization service.')
    loopback.signal.throwIfAborted()
    try { await open(url.href) }
    catch { throw new Error('Merocosm could not open the system browser for sign-in.') }
    return { url: await loopback.callback, nonce, verifier, redirectUri }
  } finally {
    loopback.close()
  }
}
