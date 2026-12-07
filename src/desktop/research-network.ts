import { researchUrl, signedInResearchOrigin } from "@omnicog/core/shared/research"
import type { ResearchConfig, ResearchSubmission } from "@omnicog/core/shared/research"
import { readResearchResource, requestResearchResource, researchContentType } from './research-fetch.js'
import { assertResearchSession } from './research-session.js'
import type { ResearchSession } from './research-session.js'

function parseAllowed(value: string, origins: Set<string>) {
  try {
    const url = researchUrl(value, true)
    if (origins.has(url.origin)) return url
  } catch { /* An approved page is always an HTTP(S) address. */ }
}

export type FormReview = (request: { url: string; fields: string[]; signedIn: boolean }, signal: AbortSignal) => Promise<boolean>
type FormResult = { receipt: ResearchSubmission } | { error: string }
type FormRequest = {
  url: string; origin: string; signal: AbortSignal; body?: Buffer; taken: boolean;
  capture: (captured: boolean) => void; finish: (result: FormResult) => void;
}

const formLimit = 8192
function reviewFields(body: Buffer) {
  const fields = [...new URLSearchParams(body.toString('utf8'))].map(([name, value]) => {
    const safe = (value: string) => JSON.stringify(value).replace(/[\p{Cf}\u2028\u2029]/gu, char => '\\u{' + char.codePointAt(0)!.toString(16) + '}')
    return safe(name) + ' = ' + (/csrf|xsrf|token|password|passcode|secret|authenticity/i.test(name) ? '[protected field]' : safe(value))
  })
  if (fields.length > 22 || fields.join('\n').length > 2000 || fields.some(field => field.length > 240)) {
    throw new Error('The form has too much data to review in one request.')
  }
  return fields
}

export function interactiveResearchNetwork(scope: ResearchConfig, lifetime: AbortSignal, access?: ResearchSession, review?: FormReview) {
  assertResearchSession(scope, access)
  const origins = new Set(scope.seeds.map(seed => researchUrl(seed).origin))
  const sites = Array.from(origins).join(' ')
  const canReview = Boolean(scope.interactive && scope.submitForms && review)
  const csp = `default-src 'none'; script-src 'unsafe-inline' ${sites}; style-src 'unsafe-inline' ${sites}; img-src data: ${sites}; font-src ${sites}; connect-src ${sites}; form-action ${canReview ? "'self'" : "'none'"}; base-uri 'none'; frame-ancestors 'none'`
  const allowed = (url: string) => parseAllowed(url, origins)
  let armed: FormRequest | undefined
  let requests = 0
  let totalBytes = 0
  let pending = 0

  function armForm(destination: string, document: string, signal: AbortSignal) {
    const url = allowed(destination)
    const source = allowed(document)
    if (!canReview || armed || !url || !source || url.origin !== source.origin || url.href.length > 420) {
      throw new Error('This form cannot be submitted from the current research page.')
    }
    signedInResearchOrigin(url.href)
    const canceled = new AbortController()
    const stopping = AbortSignal.any([signal, lifetime, canceled.signal, ...(access ? [access.signal] : [])])
    let capture!: FormRequest['capture']
    let finish!: FormRequest['finish']
    const started = new Promise<boolean>(resolve => { capture = resolve })
    const result = new Promise<FormResult>(resolve => { finish = resolve })
    const intent: FormRequest = {
      url: researchUrl(url.href).href, origin: url.origin, signal: stopping, taken: false,
      capture, finish,
    }
    armed = intent
    const cancel = () => {
      stopping.removeEventListener('abort', cancel)
      if (armed === intent) armed = undefined
      canceled.abort()
      intent.capture(false)
      intent.finish({ error: 'Form review was canceled.' })
    }
    stopping.addEventListener('abort', cancel, { once: true })
    if (stopping.aborted) cancel()
    return { started, result, cancel }
  }

  function captureForm(address: string, upload: readonly { bytes?: Buffer; file?: string }[]) {
    if (!armed || armed.signal.aborted || armed.body || !allowed(address) || researchUrl(address).href !== armed.url) return false
    const chunks: Buffer[] = []
    let size = 0
    for (const entry of upload) {
      if (!entry.bytes || entry.file || (size += entry.bytes.length) > formLimit) {
        armed.capture(true)
        armed.finish({ error: 'This form contains a file or exceeds the review limit.' })
        return false
      }
      chunks.push(entry.bytes)
    }
    armed.body = Buffer.concat(chunks, size)
    return true
  }

  async function respond(request: Request) {
    const url = allowed(request.url)
    if (!url) return new Response(null, { status: 403 })
    const form = request.method === 'POST' && armed?.body && !armed.taken && researchUrl(url.href).href === armed.url ? armed : undefined
    if (!form && request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 403 })
    const transport = AbortSignal.any([request.signal, lifetime, ...(access ? [access.signal] : []), ...(form ? [form.signal] : [])])
    let receipt: ResearchSubmission | undefined
    let error = 'The form could not be reviewed.'
    let sending = false
    if (form) {
      form.taken = true
      form.capture(true)
    }
    pending += 1
    try {
      if (++requests > 180 || totalBytes >= 28_000_000) {
        error = 'This browser session reached its request limit.'
        return new Response(null, { status: 429 })
      }
      let cookie: string | undefined
      if (form) {
        if (request.headers.get('content-type')?.toLowerCase().split(';')[0].trim() !== 'application/x-www-form-urlencoded') {
          error = 'This form uses an unsupported encoding.'
          return new Response(null, { status: 204 })
        }
        const approval = AbortSignal.any([transport, AbortSignal.timeout(75000)])
        const fields = reviewFields(form.body!)
        cookie = access && await access.cookies(url, approval)
        approval.throwIfAborted()
        if (!(await review?.({ url: form.url, fields, signedIn: Boolean(access) }, approval)) || approval.aborted) {
          error = 'The form request was canceled during review.'
          return new Response(null, { status: 204 })
        }
        if (access && cookie !== await access.cookies(url, approval)) {
          error = 'The signed-in session changed during form review.'
          return new Response(null, { status: 204 })
        }
        approval.throwIfAborted()
      }
      const signal = AbortSignal.any([transport, AbortSignal.timeout(10000)])
      sending = Boolean(form)
      const response = await requestResearchResource(url, signal, {
        method: request.method === 'HEAD' ? 'HEAD' : 'GET', accept: request.headers.get('accept')?.slice(0, 400) || '*/*',
        userAgent: request.headers.get('user-agent')?.slice(0, 400) || undefined,
        cookie: form ? cookie : access && await access.cookies(url, signal),
        form: form && { body: form.body!, origin: form.origin },
      })
      const status = response.statusCode ?? 502
      if (form) receipt = { destination: url.origin + url.pathname, status }
      if ([301, 302, 303, 307, 308].includes(status)) {
        const next = response.headers.location && allowed(new URL(response.headers.location, url).href)
        response.destroy()
        if (receipt && (!next || next.origin !== url.origin || status === 307 || status === 308)) {
          receipt.note = 'The browser stopped at the redirect.'
          return new Response(null, { status: 204 })
        }
        return next ? Response.redirect(next.href, status) : new Response(null, { status: 403 })
      }
      const encoding = response.headers['content-encoding']
      if (encoding && encoding !== 'identity') {
        response.destroy()
        if (receipt) receipt.note = 'The response uses an unsupported encoding.'
        return new Response(null, { status: 415 })
      }
      const headers = new Headers({
        'Content-Type': response.headers['content-type'] ?? 'application/octet-stream',
        'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-DNS-Prefetch-Control': 'off',
        'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': csp,
      })
      const original = response.headers['content-security-policy']
      if (original) headers.append('Content-Security-Policy', Array.isArray(original) ? original.join(', ') : original)
      const disposition = response.headers['content-disposition']
      if (disposition) headers.set('Content-Disposition', disposition)
      if (request.method === 'HEAD' || [204, 205, 304].includes(status)) {
        response.resume()
        return new Response(null, { status, headers })
      }
      const html = ['text/html', 'application/xhtml+xml'].includes(researchContentType(response.headers))
      const body = await readResearchResource(response, html ? 2_000_000 : 4_000_000, 'The resource exceeded the browser limit.')
      totalBytes += body.length
      if (totalBytes > 28_000_000) return new Response(null, { status: 429 })
      return new Response(Uint8Array.from(body), { status, headers })
    } catch (cause) {
      if (receipt) receipt.note = 'The response page could not be read.'
      else if (sending) error = 'The browser received no response after attempting the request. Check the site before trying again.'
      else if (form && !transport.aborted && cause instanceof Error && cause.message.startsWith('The form')) error = cause.message
      return new Response(null, { status: form ? 204 : 502 })
    } finally {
      pending -= 1
      form?.finish(receipt ? { receipt } : { error })
    }
  }
  return { allowed, armForm, captureForm, respond, get pending() { return pending } }
}
