import { lookup } from 'node:dns/promises'
import { request as httpRequest } from 'node:http'
import type { IncomingHttpHeaders, IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { BlockList, isIP } from 'node:net'
import { researchUrl } from "@omnicog/core/shared/research"
import type { ResearchConfig } from "@omnicog/core/shared/research"
import { assertResearchSession } from './research-session.js'
import type { ResearchSession } from './research-session.js'

const restricted = new BlockList()
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) restricted.addSubnet(address, prefix, 'ipv4')

const globalV6 = new BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')
restricted.addSubnet('2001::', 32, 'ipv6')
restricted.addSubnet('2001:db8::', 32, 'ipv6')
restricted.addSubnet('2002::', 16, 'ipv6')

function loopback(address: string) {
  return address === '::1' || (isIP(address) === 4 && address.startsWith('127.'))
}

export function permittedResearchAddress(address: string, local: boolean) {
  const family = isIP(address)
  if (local) return loopback(address)
  if (family === 4) return !restricted.check(address, 'ipv4')
  return family === 6 && globalV6.check(address, 'ipv6') && !restricted.check(address, 'ipv6')
}

export async function requestResearchResource(url: URL, signal: AbortSignal, options: {
  method?: 'GET' | 'HEAD'; accept?: string; userAgent?: string; cookie?: string;
  form?: { body: Buffer; origin: string };
} = {}) {
  signal.throwIfAborted()
  const name = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  const local = name === 'localhost' || loopback(name)
  const candidates = await lookup(name, { all: true }).catch(() => { throw new Error('The page address could not be resolved.') })
  signal.throwIfAborted()
  const permitted = candidates.filter(candidate => permittedResearchAddress(candidate.address, local))
  if (!permitted.length) throw new Error('The page must use a public address or an explicitly selected loopback origin.')
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest
  for (const [index, selected] of permitted.entries()) {
    try {
      return await new Promise<IncomingMessage>((resolve, reject) => {
        const outgoing = request(url, {
          signal, agent: false, family: selected.family, method: options.form ? 'POST' : options.method,
          headers: {
            accept: options.accept ?? 'text/html,application/xhtml+xml,text/plain', 'accept-encoding': 'identity',
            'user-agent': options.userAgent ?? 'Omnicog/0.1',
            ...(options.cookie ? { cookie: options.cookie } : {}),
            ...(options.form && { 'content-type': 'application/x-www-form-urlencoded', 'content-length': options.form.body.length, origin: options.form.origin }),
          },
          // Pin the address checked above while preserving the HTTP host and TLS certificate name.
          lookup: (_hostname, options, complete) => {
            if (options.all) complete(null, [selected])
            else complete(null, selected.address, selected.family)
          },
        }, resolve)
        outgoing.once('error', reject)
        outgoing.end(options.form?.body)
      })
    } catch (cause) {
      const reason = (cause as NodeJS.ErrnoException).code
      if (options.form || index === permitted.length - 1 || !['ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH'].includes(reason ?? '')) throw cause
    }
  }
  throw new Error('The page could not be reached.')
}

export async function fetchResearchPage(value: string, scope: ResearchConfig, abort: AbortSignal, access?: ResearchSession) {
  assertResearchSession(scope, access)
  let url = researchUrl(value)
  const origins = new Set(scope.seeds.map(seed => researchUrl(seed).origin))
  const signal = AbortSignal.any([abort, AbortSignal.timeout(14000), ...(access ? [access.signal] : [])])
  for (let redirects = 0; redirects <= 4; redirects += 1) {
    if (!origins.has(url.origin)) throw new Error('This link is outside the selected research sites.')
    const cookie = access && await access.cookies(url, signal)
    const response = await requestResearchResource(url, signal, { cookie }).catch(cause => {
      signal.throwIfAborted()
      throw new Error((cause as Error).message.startsWith('The page') ? (cause as Error).message : 'The page could not be reached.')
    })
    const status = response.statusCode ?? 502
    if ([301, 302, 303, 307, 308].includes(status)) {
      const location = response.headers.location
      response.destroy()
      if (!location) throw new Error('The site returned a redirect without a destination.')
      url = researchUrl(new URL(location, url).href)
      continue
    }
    if (status !== 200) { response.destroy(); throw new Error('The site returned HTTP ' + status + '.') }
    const type = researchContentType(response.headers)
    const encoding = response.headers['content-encoding']
    if (!['text/html', 'application/xhtml+xml', 'text/plain'].includes(type) || (encoding && encoding !== 'identity')) {
      response.destroy()
      throw new Error('This source must return a readable HTML or text page.')
    }
    const body = await readResearchResource(response, 1_200_000, 'The page exceeded the 1.2 MB source limit.')
    const charset = /charset\s*=\s*["']?([^;\s"']+)/i.exec(response.headers['content-type'] ?? '')?.[1] ?? 'utf-8'
    let decoder: TextDecoder
    try { decoder = new TextDecoder(charset) } catch { decoder = new TextDecoder() }
    return { url: url.href, media: type, body: decoder.decode(body) }
  }
  throw new Error('The site redirected too many times.')
}

export async function readResearchResource(response: IncomingMessage, limit: number, error: string) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of response) {
    size += chunk.length
    if (size > limit) { response.destroy(); throw new Error(error) }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size)
}

export function researchContentType(headers: IncomingHttpHeaders) {
  return (headers['content-type'] ?? '').toLowerCase().split(';')[0].trim()
}
