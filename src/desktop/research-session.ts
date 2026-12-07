import type { Cookie } from 'electron'
import { researchUrl, ResearchSessionEnded } from "@omnicog/core/shared/research"
import type { ResearchConfig } from "@omnicog/core/shared/research"

type ResearchCookie = Pick<Cookie, 'name' | 'value' | 'domain' | 'hostOnly' | 'path' | 'secure' | 'expirationDate'>

export type ResearchSession = {
  origin: string
  signal: AbortSignal
  cookies: (url: URL, signal: AbortSignal) => Promise<string | undefined>
}

export function assertResearchSession(scope: ResearchConfig, access?: ResearchSession) {
  if (!scope.signedIn && !access) return
  if (!scope.signedIn || !access || scope.seeds.some(seed => researchUrl(seed).origin !== access.origin)) throw new ResearchSessionEnded()
  access.signal.throwIfAborted()
}

export function cookieMatchesOrigin(cookie: ResearchCookie, url: URL, now = Date.now() / 1000) {
  const domain = cookie.domain?.toLowerCase().replace(/^\.|^\[|\]$/g, '')
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return Boolean(domain && (host === domain || (cookie.hostOnly === false && host.endsWith('.' + domain))) &&
    (!cookie.secure || url.protocol === 'https:') &&
    (cookie.expirationDate === undefined || cookie.expirationDate > now) &&
    cookie.name && !/[\s=;,\u0000-\u001f\u007f]/.test(cookie.name) && !/[;\u0000-\u001f\u007f-\uffff]/.test(cookie.value))
}

export function researchCookieHeader(cookies: ResearchCookie[], url: URL) {
  const matches = cookies.filter(cookie => {
    const path = cookie.path || '/'
    return cookieMatchesOrigin(cookie, url) && (url.pathname === path || url.pathname.startsWith(path.endsWith('/') ? path : path + '/'))
  })
  matches.sort((left, right) => (right.path?.length ?? 1) - (left.path?.length ?? 1))
  return matches.map(cookie => cookie.name + '=' + cookie.value).join('; ') || undefined
}
