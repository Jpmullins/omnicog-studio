import { randomUUID } from 'node:crypto'
import { session, WebContentsView } from 'electron'
import { researchPageSchema, researchRequestSchema, researchUrl, ResearchSessionEnded } from "@omnicog/core/shared/research"
import type { ResearchConfig, ResearchInteraction, ResearchPage } from "@omnicog/core/shared/research"
import { fetchResearchPage } from './research-fetch.js'
import { InteractiveResearch } from './research-interactive.js'
import type { FormReview } from './research-network.js'
import { assertResearchSession } from './research-session.js'
import type { ResearchSession } from './research-session.js'

function extractPage(body: string) {
  const document = new DOMParser().parseFromString(body, 'text/html')
  const root = document.querySelector('main, [role="main"]') ?? document.querySelector('article') ?? document.body
  root.querySelectorAll('script,style,template,noscript,iframe,object,embed,nav,footer,[hidden],[aria-hidden="true"]').forEach(element => element.remove())
  root.querySelectorAll('p,h1,h2,h3,h4,li,pre,div,blockquote,tr,br,section').forEach(element => element.after('\n'))
  return {
    title: document.title.trim().slice(0, 240),
    text: (root.textContent ?? '').replace(/[^\S\n]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 14000),
    links: Array.from(root.querySelectorAll('a[href]')).slice(0, 400).map(anchor => ({
      target: anchor.getAttribute('href') ?? '', title: (anchor.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 180),
    })),
  }
}

export class ResearchBrowser {
  private view?: WebContentsView
  private ready?: Promise<void>
  private readonly pending = new Map<string, { abort: AbortController; session?: string }>()
  private readonly interactive = new Map<string, { tab: InteractiveResearch; grant?: string }>()
  private readonly grants = new Map<string, { access: ResearchSession; revoke: AbortController }>()

  constructor(private readonly review: FormReview) {}

  grantSession(source: ResearchSession) {
    source.signal.throwIfAborted()
    const id = randomUUID()
    const revoke = new AbortController()
    const signal = AbortSignal.any([source.signal, revoke.signal])
    signal.addEventListener('abort', () => {
      this.grants.delete(id)
      for (const [sessionId, entry] of this.interactive) {
        if (entry.grant === id) this.closeSession(sessionId)
      }
    }, { once: true })
    this.grants.set(id, { access: { ...source, signal }, revoke })
    return id
  }

  releaseGrant(id: string) {
    this.grants.get(id)?.revoke.abort(new ResearchSessionEnded())
  }

  private async parser() {
    if (!this.view || this.view.webContents.isDestroyed()) {
      const isolated = session.fromPartition('omnicog-research-' + randomUUID())
      isolated.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
      isolated.setPermissionCheckHandler(() => false)
      isolated.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (_details, respond) => respond({ cancel: true }))
      isolated.on('will-download', event => event.preventDefault())
      const view = new WebContentsView({
        webPreferences: { session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false },
      })
      view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      view.webContents.on('will-navigate', event => event.preventDefault())
      this.view = view
      this.ready = view.webContents.loadURL('about:blank')
    }
    await this.ready
    return this.view.webContents
  }

  private async read(address: string, scope: ResearchConfig, signal: AbortSignal, access?: ResearchSession): Promise<ResearchPage> {
    const page = await fetchResearchPage(address, scope, signal, access)
    const host = new URL(page.url).hostname
    if (page.media === 'text/plain') {
      const text = page.body.trim().slice(0, 14000)
      if (!text) throw new Error('The page returned no readable text.')
      return researchPageSchema.parse({ url: page.url, title: host, text, links: [] })
    }
    const contents = await this.parser()
    signal.throwIfAborted()
    // The fetched HTML is parsed as an inert document in an offline Chromium session.
    const extracted: ReturnType<typeof extractPage> = await contents.executeJavaScriptInIsolatedWorld(1042, [
      { code: '(' + extractPage.toString() + ')(' + JSON.stringify(page.body) + ')' },
    ])
    signal.throwIfAborted()
    if (!extracted.text) throw new Error('The page returned no readable text.')
    const origins = new Set(scope.seeds.map(seed => researchUrl(seed).origin))
    const links = new Map<string, { url: string; title: string }>()
    for (const { target, title } of extracted.links) {
      if (!target || target.startsWith('#')) continue
      try {
        const url = researchUrl(new URL(target, page.url).href)
        if (origins.has(url.origin) && url.href !== page.url && url.href.length <= 2048) {
          if (!links.has(url.href)) links.set(url.href, { url: url.href, title: title || url.pathname.slice(0, 180) })
        }
      } catch { /* This link does not point to one of the approved pages. */ }
      if (links.size >= 30) break
    }
    return researchPageSchema.parse({ url: page.url, title: extracted.title || host, text: extracted.text, links: [...links.values()] })
  }

  private openInteractive(address: string, scope: ResearchConfig, action: ResearchInteraction, signal: AbortSignal, grant?: string, access?: ResearchSession) {
    let entry = this.interactive.get(action.id)
    if (!entry) {
      if (!scope.interactive || action.step) throw new Error('Open an approved research page before interacting with it.')
      if (this.interactive.size >= 36) throw new Error('All research browser slots are in use.')
      entry = { tab: new InteractiveResearch(scope, access, this.review), grant }
      this.interactive.set(action.id, entry)
    }
    if (entry.grant !== grant) throw new ResearchSessionEnded()
    return entry.tab.read(address, action.step, signal)
  }

  private closeSession(id: string) {
    this.interactive.get(id)?.tab.close()
    this.interactive.delete(id)
  }

  async receive(value: unknown, reply: (message: object) => void) {
    const parsed = researchRequestSchema.safeParse(value)
    if (!parsed.success) return
    const message = parsed.data
    if (message.type === 'research-close') { this.closeSession(message.id); return }
    if (message.type === 'research-release-grant') { this.releaseGrant(message.id); return }
    if (message.type === 'research-cancel') {
      const pending = this.pending.get(message.id)
      pending?.abort.abort()
      if (pending?.session) this.closeSession(pending.session)
      return
    }
    if (this.pending.has(message.id)) return
    const controller = new AbortController()
    this.pending.set(message.id, { abort: controller, session: message.interaction?.id })
    const result = { type: 'research-result', id: message.id }
    const access = message.grant ? this.grants.get(message.grant)?.access : undefined
    try {
      assertResearchSession(message.scope, access)
      const signal = access ? AbortSignal.any([controller.signal, access.signal]) : controller.signal
      const page = message.interaction && message.scope.interactive
        ? await this.openInteractive(message.address, message.scope, message.interaction, signal, message.grant, access)
        : await this.read(message.address, message.scope, signal, access)
      signal.throwIfAborted()
      reply({ ...result, page })
    }
    catch (cause) {
      if (cause instanceof ResearchSessionEnded || access?.signal.aborted) reply({ ...result, sessionEnded: true })
      else reply({ ...result, error: (cause instanceof Error ? cause.message : 'The page could not be read.').slice(0, 400) })
    }
    finally { this.pending.delete(message.id) }
  }

  close() {
    for (const pending of this.pending.values()) pending.abort.abort()
    for (const id of this.grants.keys()) this.releaseGrant(id)
    for (const id of this.interactive.keys()) this.closeSession(id)
    if (this.view && !this.view.webContents.isDestroyed()) this.view.webContents.close()
    this.view = undefined
    this.ready = undefined
  }
}
