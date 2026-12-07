import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Camera, Globe2, KeyRound, Plus, RotateCw, Square, X } from 'lucide-react'
import type { BrowserCommand, BrowserState, DesktopBridge } from '../shared/protocol.js'
import { signedInResearchOrigin } from "@omnicog/core/shared/research"

export function BrowserPane({ desktop, obscured, onClose, onResearch, attach }: {
  desktop?: DesktopBridge; obscured?: boolean; onClose: () => void;
  onResearch?: (url: string, researchTab?: string) => void; attach: boolean;
}) {
  const [state, setState] = useState<BrowserState>({ tabs: [] })
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  const area = useRef<HTMLDivElement>(null)
  const active = state.tabs.find(tab => tab.id === state.selected)
  const canResearch = active && !active.loading && !active.error
  const signedInSite = canResearch && (() => {
    try { return signedInResearchOrigin(active.url) } catch { return undefined }
  })()
  useEffect(() => { setUrl(active?.url ?? '') }, [active?.url, active?.id])
  useEffect(() => {
    if (!desktop || !area.current) return
    const element = area.current
    let active = true
    const clean = desktop.onBrowser(setState)
    void desktop.browser().then(value => { if (active) setState(value) }, error => { if (active) setError(error.message) })
    let last = ''
    const layout = () => {
      const { x, y, width, height } = element.getBoundingClientRect()
      const bounds = obscured || document.querySelector('dialog[open]') || !width || !height ? null : { x, y, width, height }
      const next = JSON.stringify(bounds)
      if (last === next) return
      last = next
      void desktop.browser({ type: 'bounds', bounds }).catch(() => undefined)
    }
    const observer = new ResizeObserver(layout)
    const dialogs = new MutationObserver(layout)
    observer.observe(element)
    dialogs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open'] })
    window.addEventListener('resize', layout)
    layout()
    return () => {
      active = false
      observer.disconnect()
      dialogs.disconnect()
      window.removeEventListener('resize', layout)
      clean()
      void desktop.browser({ type: 'bounds', bounds: null }).catch(() => undefined)
    }
  }, [desktop, obscured])
  async function act(input: BrowserCommand) {
    if (!desktop) return
    setError('')
    try { setState(await desktop.browser(input)) }
    catch (cause) { setError((cause as Error).message) }
  }
  return <aside className="browser-dock" aria-label="Browser panel">
    <header className="browser-dock-head"><Globe2 size={17} /><h2>Browser</h2><button className="icon-button" onClick={onClose} aria-label="Dismiss browser panel" title="Dismiss browser panel"><X size={17} /></button></header>
      <div className="browser-tabs">
        {state.tabs.map(tab => <div className={'browser-tab ' + (tab.id === active?.id ? 'active' : '')} key={tab.id}>
          <button className="quiet" onClick={() => void act({ type: 'select', id: tab.id })}><Globe2 size={14} /> {tab.title}</button>
          <button className="icon-button" aria-label={'Close ' + tab.title} onClick={() => void act({ type: 'close', id: tab.id })}><X size={14} /></button>
        </div>)}
        <button className="icon-button" aria-label="Open address in new tab" title="Open address in new tab" disabled={!desktop || !url.trim()} onClick={() => void act({ type: 'open', url })}><Plus size={17} /></button>
      </div>
      <form className="browser-tools" onSubmit={event => { event.preventDefault(); void act({ type: 'navigate', url }) }}>
        <button className="icon-button" type="button" aria-label="Back" disabled={!active} onClick={() => void act({ type: 'back' })}><ArrowLeft size={17} /></button>
        <button className="icon-button" type="button" aria-label="Forward" disabled={!active} onClick={() => void act({ type: 'forward' })}><ArrowRight size={17} /></button>
        <button className="icon-button" type="button" aria-label={active?.loading ? 'Stop' : 'Reload'} disabled={!active} onClick={() => void act({ type: active?.loading ? 'stop' : 'reload' })}>{active?.loading ? <Square size={16} /> : <RotateCw size={16} />}</button>
        <input aria-label="Browser address" placeholder="Enter an address" value={url} onChange={event => setUrl(event.target.value)} disabled={!desktop} />
        <button className="icon-button" type="button" aria-label="Save screenshot" disabled={!active} onClick={() => void act({ type: 'capture' })}><Camera size={17} /></button>
      </form>
      {active && canResearch && onResearch && <div className="browser-dock-actions">
        <button className="quiet" onClick={() => onResearch(active.url)}>{attach ? 'Use this page' : 'Use in a new swarm'}</button>
        {signedInSite && <button className="quiet" onClick={() => onResearch(active.url, active.id)}><KeyRound size={14} />{attach ? 'Share signed-in page' : 'Use signed-in page in a new swarm'}</button>}
      </div>}
      {(error || active?.error) && <p className="callout warning" role="alert">{error || active?.error}</p>}
      <div className="browser-area" ref={area}>{!active && <div><Globe2 size={38} /><p>{desktop ? 'Enter an address to open a tab.' : 'The embedded browser is available in the desktop app.'}</p></div>}</div>
  </aside>
}
