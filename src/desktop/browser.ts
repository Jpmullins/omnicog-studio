import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { dialog, session, WebContentsView } from 'electron'
import type { BrowserWindow, Rectangle } from 'electron'
import type { BrowserCommand, BrowserState, BrowserTab } from '../shared/protocol.js'
import { ResearchSessionEnded, signedInResearchOrigin } from "@omnicog/core/shared/research"
import { captureBrowserImage } from './browser-screenshot.js'
import { cookieMatchesOrigin, researchCookieHeader } from './research-session.js'
import type { ResearchSession } from './research-session.js'

type Tab = { model: BrowserTab; view: WebContentsView; access?: { origin: string; controller: AbortController } }

const atOrigin = (address: string, origin: string) => URL.canParse(address) && new URL(address).origin === origin

function webUrl(value: string): string {
  const input = value.trim()
  const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(input) ? input : 'https://' + input)
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Enter a valid HTTP or HTTPS address.')
  }
  return url.href
}

export class EmbeddedBrowser {
  private readonly tabs = new Map<string, Tab>()
  private selected?: string
  private attached?: WebContentsView
  private bounds: Rectangle | null = null
  private savingScreenshot = false

  constructor(private window: BrowserWindow) {}

  setWindow(window: BrowserWindow) {
    this.bounds = null
    this.layout()
    this.window = window
  }

  state(): BrowserState {
    return { selected: this.selected, tabs: [...this.tabs.values()].map(tab => tab.model) }
  }

  private changed() {
    if (!this.window.isDestroyed()) this.window.webContents.send('omnicog:browser-update', this.state())
  }

  private layout() {
    const next = this.bounds && this.selected ? this.tabs.get(this.selected)?.view : undefined
    if (this.attached && this.attached !== next) this.window.contentView.removeChildView(this.attached)
    if (next && next !== this.attached) this.window.contentView.addChildView(next)
    this.attached = next
    if (next && this.bounds) {
      const [width, height] = this.window.getContentSize()
      const { x, y } = this.bounds
      next.setBounds({
        x: Math.min(width, Math.max(0, Math.round(x))),
        y: Math.min(height, Math.max(0, Math.round(y))),
        width: Math.max(0, Math.min(width - x, Math.round(this.bounds.width))),
        height: Math.max(0, Math.min(height - y, Math.round(this.bounds.height))),
      })
    }
  }

  private open(target: string) {
    if (this.tabs.size === 12) throw new Error('Close a browser tab before opening another.')
    const url = webUrl(target)
    const id = randomUUID()
    const isolated = session.fromPartition('omnicog-tab-' + id)
    isolated.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
    isolated.setPermissionCheckHandler(() => false)
    isolated.on('will-download', event => event.preventDefault())
    const view = new WebContentsView({
      webPreferences: { session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false },
    })
    const model: BrowserTab = { id, url, title: new URL(url).hostname, loading: true }
    const contents = view.webContents
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    const safeNavigation = (event: Electron.Event, address: string) => {
      try { webUrl(address) } catch { event.preventDefault() }
    }
    contents.on('will-navigate', safeNavigation)
    contents.on('will-redirect', safeNavigation)
    contents.on('did-start-loading', () => {
      model.loading = true
      this.changed()
    })
    contents.on('did-stop-loading', () => {
      model.loading = false
      this.changed()
    })
    contents.on('page-title-updated', (_event, title) => {
      model.title = title
      this.changed()
    })
    const updateUrl = (_event: Electron.Event, address: string) => {
      model.url = address
      model.error = undefined
      this.changed()
    }
    contents.on('did-navigate', updateUrl)
    contents.on('did-navigate-in-page', updateUrl)
    const tab: Tab = { model, view }
    const checkResearchOrigin = (address: string) => {
      if (tab.access && !atOrigin(address, tab.access.origin)) this.releaseTabAccess(tab)
    }
    contents.on('did-start-navigation', details => {
      if (details.isMainFrame) checkResearchOrigin(details.url)
    })
    contents.on('will-redirect', details => {
      if (details.isMainFrame) checkResearchOrigin(details.url)
    })
    contents.on('did-navigate', (_event, address) => checkResearchOrigin(address))
    contents.once('destroyed', () => this.releaseTabAccess(tab))
    this.tabs.set(id, tab)
    this.selected = id
    this.layout()
    this.load(id, url)
  }

  private load(id: string, url: string) {
    const tab = this.tabs.get(id)
    if (!tab) return
    tab.model.url = url
    tab.model.error = undefined
    void tab.view.webContents.loadURL(url).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ERR_ABORTED' || tab.model.url !== url) return
      tab.model.error = 'This page could not be loaded.'
      this.changed()
    })
  }

  private releaseTabAccess(tab: Tab) {
    tab.access?.controller.abort(new ResearchSessionEnded())
    tab.access = undefined
  }

  async researchSession(tabId: string, seed: string): Promise<ResearchSession> {
    const tab = this.tabs.get(tabId)
    const origin = signedInResearchOrigin(seed)
    const contents = tab?.view.webContents
    if (!tab || !contents || contents.isDestroyed() || tab.model.loading || tab.model.error || !atOrigin(contents.getURL(), origin)) {
      throw new Error('Open the signed-in page in Browser before starting this swarm.')
    }
    if (tab.access?.origin !== origin) this.releaseTabAccess(tab)
    const controller = tab.access?.controller ?? new AbortController()
    tab.access = { origin, controller }
    const cookies = contents.session.cookies
    const current = await cookies.get({})
    controller.signal.throwIfAborted()
    if (!current.some(cookie => cookieMatchesOrigin(cookie, new URL(seed)))) {
      throw new Error('This tab has no cookies for the selected site. Sign in within the tab and try again.')
    }
    return {
      origin,
      signal: controller.signal,
      cookies: async (url, request) => {
        if (url.origin !== origin) throw new Error('This page is outside the signed-in browser origin.')
        const signal = AbortSignal.any([controller.signal, request])
        const assertOpen = () => {
          signal.throwIfAborted()
          if (contents.isDestroyed() || !atOrigin(contents.getURL(), origin)) {
            controller.abort(new ResearchSessionEnded())
            signal.throwIfAborted()
          }
        }
        assertOpen()
        const matching = await cookies.get({ url: url.href })
        assertOpen()
        return researchCookieHeader(matching, url)
      },
    }
  }

  async command(command?: BrowserCommand): Promise<BrowserState> {
    const current = this.selected && this.tabs.get(this.selected)
    switch (command?.type) {
      case 'open': this.open(command.url); break
      case 'navigate':
        if (current) this.load(current.model.id, webUrl(command.url))
        else this.open(command.url)
        break
      case 'bounds': this.bounds = command.bounds; this.layout(); break
      case 'select':
        if (this.tabs.has(command.id)) this.selected = command.id
        this.layout()
        break
      case 'close': {
        const tab = this.tabs.get(command.id)
        this.tabs.delete(command.id)
        if (command.id === this.selected) this.selected = [...this.tabs.keys()].at(-1)
        this.layout()
        if (tab) this.releaseTabAccess(tab)
        tab?.view.webContents.close()
        break
      }
      case 'back':
        if (current && current.view.webContents.navigationHistory.canGoBack()) current.view.webContents.navigationHistory.goBack()
        break
      case 'forward':
        if (current && current.view.webContents.navigationHistory.canGoForward()) current.view.webContents.navigationHistory.goForward()
        break
      case 'reload': if (current) current.view.webContents.reload(); break
      case 'stop': if (current) current.view.webContents.stop(); break
      case 'capture':
        if (current) {
          if (this.savingScreenshot) throw new Error('A screenshot is already being saved.')
          this.savingScreenshot = true
          const window = this.window
          try {
            const image = await captureBrowserImage(window, current.view)
            if (image.isEmpty()) throw new Error('Could not capture the browser tab.')
            if (window.isDestroyed() || window !== this.window || current.model.id !== this.selected) {
              throw new Error('The selected browser tab changed during capture.')
            }
            const file = await dialog.showSaveDialog(window, {
              defaultPath: 'omnicog-browser.png', filters: [{ name: 'PNG image', extensions: ['png'] }],
            })
            if (!file.canceled && file.filePath) await writeFile(file.filePath, image.toPNG())
          } finally { this.savingScreenshot = false }
        }
        break
    }
    if (command?.type !== 'bounds') this.changed()
    return this.state()
  }

  close() {
    for (const tab of this.tabs.values()) {
      this.releaseTabAccess(tab)
      if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close()
    }
    this.tabs.clear()
  }
}
