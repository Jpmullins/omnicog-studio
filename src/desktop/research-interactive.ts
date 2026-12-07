import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { session, WebContentsView } from 'electron'
import { researchPageSchema } from "@omnicog/core/shared/research"
import type { ResearchConfig, ResearchControl, ResearchStep, ResearchSubmission } from "@omnicog/core/shared/research"
import { interactiveResearchNetwork } from './research-network.js'
import type { FormReview } from './research-network.js'
import type { ResearchSession } from './research-session.js'

type PageControl = { element: HTMLElement; description: ResearchControl }
type World = typeof globalThis & { omnicogControls?: Map<string, PageControl> }

// These functions run in an isolated Chromium world. The model receives labels and IDs, never selectors or a JavaScript entry point.
function visible(element: HTMLElement) {
  return element.isConnected && element.getClientRects().length > 0 &&
    !element.closest('[hidden],[inert],[aria-hidden="true"],[aria-disabled="true"]') &&
    getComputedStyle(element).visibility === 'visible'
}

function formTarget(element: HTMLElement) {
  if (!(element instanceof HTMLButtonElement || element instanceof HTMLInputElement) || element.type !== 'submit' || !element.form) return
  const form = element.form
  const method = element.hasAttribute('formmethod') ? element.formMethod : form.method
  const encoding = element.hasAttribute('formenctype') ? element.formEnctype : form.enctype
  const target = element.hasAttribute('formtarget') ? element.formTarget : form.target
  if (method !== 'post' || encoding !== 'application/x-www-form-urlencoded' || (target && target.toLowerCase() !== '_self')) return
  if (document.characterSet !== 'UTF-8' || (form.acceptCharset && form.acceptCharset.toLowerCase() !== 'utf-8')) return
  if (Array.from(form.elements).some(control => control instanceof HTMLInputElement && ['password', 'file'].includes(control.type))) return
  const action = element.hasAttribute('formaction') ? element.formAction : form.action
  if (!URL.canParse(action, location.href)) return
  const url = new URL(action, location.href)
  const loopback = url.hostname === 'localhost' || url.hostname === '[::1]' || /^127\./.test(url.hostname)
  if (url.origin !== location.origin || (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) || url.username || url.password) return
  url.hash = ''
  return { url: url.href, form, button: element }
}

function readDocument(allowSubmit: boolean) {
  const root = document.querySelector<HTMLElement>('main, [role="main"]') ?? document.querySelector<HTMLElement>('article') ?? document.body
  const tidy = (text: string) => text.replace(/\s+/g, ' ').trim()
  const labelText = (source: Element | null) => {
    if (!source) return ''
    const copy = source.cloneNode(true) as Element
    copy.querySelectorAll('input,select,textarea,script,style,svg,[hidden],[aria-hidden="true"]').forEach(item => item.remove())
    return copy.textContent ?? ''
  }
  const controls = new Map<string, PageControl>()
  for (const element of Array.from(document.querySelectorAll<HTMLElement>('button,summary,[role="tab"],[role="button"],select,input,textarea')).slice(0, 900)) {
    if (!visible(element) || element.matches(':disabled, [readonly]') || element.closest('a[href]')) continue
    const names = (element.getAttribute('aria-labelledby') ?? '').split(/\s+/).map(id => labelText(document.getElementById(id))).join(' ')
    const labels = 'labels' in element ? Array.from((element as HTMLInputElement).labels ?? [], labelText).join(' ') : ''
    const labelled = tidy(element.getAttribute('aria-label') || names.trim() || labels.trim())
    let label = labelled || tidy(element.innerText ?? '') || (element.getAttribute('title') ?? '')
    let kind: ResearchControl['kind']
    let value: string | undefined
    let options: string[] | undefined
    if (allowSubmit && formTarget(element)) {
      kind = 'submit'
      if (element instanceof HTMLInputElement) label ||= element.value || 'Submit form'
    } else if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
      if ((element instanceof HTMLInputElement && !['text', 'search'].includes(element.type)) || /password|secret|token|passcode|card number/i.test(labelled + ' ' + element.name + ' ' + element.autocomplete)) continue
      label ||= element.placeholder
      kind = 'fill'
      value = element.value.slice(0, 180)
    } else if (element instanceof HTMLSelectElement) {
      if (element.multiple) continue
      options = Array.from(element.options).filter(option => !option.disabled && !option.hidden && !option.closest('optgroup[disabled]'))
        .map(option => tidy(option.label)).filter(text => text && text.length <= 120).slice(0, 20)
      if (!options.length) continue
      kind = 'select'
      value = tidy(element.selectedOptions[0]?.label ?? '').slice(0, 180)
    } else {
      if (element instanceof HTMLButtonElement && element.form && element.type !== 'button') continue
      kind = 'click'
    }
    if (!label.trim()) continue
    const id = 'control-' + (controls.size + 1)
    controls.set(id, { element, description: { id, kind, label: tidy(label).slice(0, 140), value, options } })
    if (controls.size >= 32) break
  }
  const world = globalThis as World
  world.omnicogControls = controls
  const text = (root?.innerText ?? '').trim().replace(/\n{3,}/g, '\n\n').slice(0, 14000)
  return {
    url: location.href, title: document.title.trim().slice(0, 240),
    text, controls: Array.from(controls.values(), item => item.description),
    links: Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]')).filter(visible).slice(0, 400).map(anchor => ({
      target: anchor.href, title: tidy(anchor.innerText || anchor.getAttribute('aria-label') || '').slice(0, 180),
    })),
  }
}

function formFromControl(id: string, expected?: string) {
  const control = (globalThis as World).omnicogControls?.get(id)
  const element = control?.element
  const target = element && control.description.kind === 'submit' && visible(element) && !element.matches(':disabled') ? formTarget(element) : undefined
  if (!target || (expected && target.url !== expected)) return { issue: 'The available form changed. Inspect the page again.' }
  if (!HTMLFormElement.prototype.checkValidity.call(target.form)) return { issue: 'Fill the required form fields before submitting.' }
  if (expected) HTMLFormElement.prototype.requestSubmit.call(target.form, target.button)
  return { url: target.url }
}

function operate(step: Exclude<ResearchStep, { type: 'inspect' | 'submit' }>) {
  const control = (globalThis as World).omnicogControls?.get(step.target)
  if (!control || control.description.kind !== step.type) return 'That control is no longer available. Inspect the page again.'
  const { element } = control
  if (!visible(element) || element.matches(':disabled, [readonly]')) return 'That control is no longer available. Inspect the page again.'
  if (step.type === 'click') {
    if (element instanceof HTMLButtonElement && element.form && element.type !== 'button') return 'This control submits a form.'
    element.click()
  } else if (step.type === 'fill' && (element instanceof HTMLTextAreaElement || (element instanceof HTMLInputElement && ['text', 'search'].includes(element.type)))) {
    const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(element, step.value)
    element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: step.value }))
    element.dispatchEvent(new Event('change', { bubbles: true }))
  } else if (step.type === 'select' && element instanceof HTMLSelectElement && !element.multiple) {
    const option = Array.from(element.options).find(item =>
      !item.disabled && !item.hidden && !item.closest('optgroup[disabled]') && item.label.replace(/\s+/g, ' ').trim() === step.value)
    if (!control.description.options?.includes(step.value) || !option) return 'Choose one of the options from the most recent inspection.'
    element.selectedIndex = option.index
    element.dispatchEvent(new Event('input', { bubbles: true }))
    element.dispatchEvent(new Event('change', { bubbles: true }))
  } else return 'That control is no longer available. Inspect the page again.'
  return null
}

export class InteractiveResearch {
  private readonly lifetime = new AbortController()
  private readonly network: ReturnType<typeof interactiveResearchNetwork>
  private readonly view: WebContentsView
  private status = 0
  private navigations = 0

  constructor(private readonly scope: ResearchConfig, private readonly access?: ResearchSession, review?: FormReview) {
    this.network = interactiveResearchNetwork(scope, this.lifetime.signal, access, review)
    const network = this.network
    const isolated = session.fromPartition('omnicog-interactive-' + randomUUID(), { cache: false })
    isolated.setPermissionCheckHandler(() => false)
    isolated.setPermissionRequestHandler((_contents, _purpose, respond) => respond(false))
    const denyDownload = (event: Electron.Event) => event.preventDefault()
    isolated.on('will-download', denyDownload)
    isolated.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, respond) => {
      if (details.method === 'POST' && details.resourceType === 'mainFrame') {
        respond({ cancel: !network.captureForm(details.url, details.uploadData ?? []) })
        return
      }
      respond({ cancel: !network.allowed(details.url) || !['GET', 'HEAD'].includes(details.method) ||
        ['webSocket', 'subFrame', 'object', 'media', 'ping', 'cspReport'].includes(details.resourceType) })
    })
    isolated.protocol.handle('http', this.network.respond)
    isolated.protocol.handle('https', this.network.respond)
    this.view = new WebContentsView({
      webPreferences: { session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    })
    this.view.setBounds({ x: 0, y: 0, width: 1180, height: 820 })
    const contents = this.view.webContents
    contents.once('destroyed', () => {
      isolated.protocol.unhandle('http')
      isolated.protocol.unhandle('https')
      isolated.webRequest.onBeforeRequest(null)
      isolated.off('will-download', denyDownload)
      void isolated.clearStorageData().catch(() => undefined)
    })
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
    contents.on('will-frame-navigate', details => {
      if (!details.isMainFrame || !this.network.allowed(details.url)) details.preventDefault()
    })
    contents.on('will-redirect', details => { if (!this.network.allowed(details.url)) details.preventDefault() })
    contents.on('did-navigate', (_event, _url, code) => { this.status = code; this.navigations += 1 })
  }

  private async submit(address: string, target: string, signal: AbortSignal) {
    const contents = this.view.webContents
    const inspect = (expected?: string): Promise<{ url?: string; issue?: string }> => contents.executeJavaScriptInIsolatedWorld(1043, [
      { code: `(() => { ${visible}; ${formTarget}; return (${formFromControl})(${JSON.stringify(target)}, ${JSON.stringify(expected)}) })()` },
    ])
    const plan = await inspect()
    if (!plan.url) throw new Error(plan.issue)
    const intent = this.network.armForm(plan.url, address, signal)
    try {
      const submitted = inspect(plan.url).then(result => {
        if (result.issue) throw new Error(result.issue)
        return intent.started
      }, () => intent.started)
      // A navigation can replace the script context before requestSubmit returns.
      if (!(await Promise.race([submitted, delay(3500, false, { signal })]))) {
        throw new Error('The page did not make an eligible form request.')
      }
      const result = await intent.result
      if ('error' in result) throw new Error(result.error)
      return result.receipt
    } finally { intent.cancel() }
  }

  async read(address: string, step: ResearchStep | undefined, abort: AbortSignal) {
    const signal = AbortSignal.any([abort, this.lifetime.signal, ...(this.access ? [this.access.signal] : [])])
    signal.throwIfAborted()
    const contents = this.view.webContents
    const navigations = this.navigations
    let submission: ResearchSubmission | undefined
    if (!this.network.allowed(address)) throw new Error('This link is outside the selected research sites.')
    if (!step) {
      this.status = 0
      await contents.loadURL(address)
    } else if (step.type !== 'inspect') {
      if (this.network.allowed(contents.getURL())?.href !== address) {
        throw new Error('The browser changed pages. Inspect the current page before choosing a control.')
      }
      if (step.type === 'submit') submission = await this.submit(address, step.target, signal)
      else {
        const issue = await contents.executeJavaScriptInIsolatedWorld(1043, [
          { code: `(() => { ${visible}; return (${operate})(${JSON.stringify(step)}) })()` },
        ])
        if (issue) throw new Error(String(issue))
      }
    }
    for (let check = 0; check < (submission ? 70 : 10); check += 1) {
      await delay(check === 0 ? 250 : 150, undefined, { signal })
      if (!this.network.pending && !(submission && contents.isLoadingMainFrame())) break
    }
    const receiptOnly = () => researchPageSchema.parse({ url: address, title: 'Form response', text: '', links: [], submission })
    if (submission && (navigations === this.navigations || contents.isLoadingMainFrame() || submission.note)) return receiptOnly()
    if (!submission && this.status >= 400) throw new Error('The site returned HTTP ' + this.status + '.')
    let result: ReturnType<typeof readDocument>
    try {
      result = await contents.executeJavaScriptInIsolatedWorld(1043, [
        { code: `(() => { ${visible}; ${formTarget}; return (${readDocument})(${Boolean(this.scope.submitForms)}) })()` },
      ])
    } catch (cause) {
      signal.throwIfAborted()
      if (submission) return receiptOnly()
      throw cause
    }
    signal.throwIfAborted()
    const page = this.network.allowed(result.url)
    if (!page) {
      if (submission) return receiptOnly()
      throw new Error('The browser left the selected research sites.')
    }
    const links = new Map<string, { url: string; title: string }>()
    for (const item of result.links) {
      const target = this.network.allowed(item.target)
      if (target && target.href !== page.href && !links.has(target.href)) {
        links.set(target.href, { url: target.href, title: item.title || target.pathname.slice(0, 180) })
      }
      if (links.size >= 30) break
    }
    if (!submission && !result.text && !result.controls.length && !links.size) throw new Error('The page returned no readable text or controls.')
    return researchPageSchema.parse({
      url: page.href, title: result.title || page.hostname, text: result.text,
      links: [...links.values()], controls: result.controls, submission,
    })
  }

  close() {
    this.lifetime.abort()
    const contents = this.view.webContents
    if (!contents.isDestroyed()) contents.close()
  }
}
