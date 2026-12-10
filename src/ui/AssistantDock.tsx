import { useEffect, useId, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { GripVertical, X } from 'lucide-react'

export type PanelTab = { id: string; title: string }

const widthKey = 'merocosm-assistant-panel-width'
const defaultWidth = 46
const minPanel = 288
const minConversation = 460
const divider = 12

export function AssistantDock({ conversation, panel, open, tabs, selected, onTab, onCloseTab, onClose }: {
  conversation: ReactNode; panel: ReactNode; open: boolean; tabs: readonly PanelTab[]; selected?: string
  onTab: (id: string) => void; onCloseTab: (id: string) => void; onClose: () => void
}) {
  const [preferred, setPreferred] = useState(() => {
    try { return Number(localStorage.getItem(widthKey)) || defaultWidth } catch { return defaultWidth }
  })
  const [available, setAvailable] = useState(0)
  const dock = useRef<HTMLDivElement>(null)
  const tablist = useRef<HTMLDivElement>(null)
  const uid = useId()
  const tabId = (index: number) => uid + '-tab-' + index
  const selectedIndex = tabs.findIndex(tab => tab.id === selected)
  const stacked = available > 0 && available < 761
  const minimum = available >= 761 ? Math.ceil(minPanel / available * 100) : 30
  const maximum = available >= 761 ? Math.floor((available - minConversation - divider) / available * 100) : 65
  const size = Math.max(minimum, Math.min(maximum, preferred))

  useEffect(() => {
    const element = dock.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => setAvailable(entry.contentRect.width))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (open) tablist.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [selected, open])

  function resize(next: number) {
    const value = Math.max(minimum, Math.min(maximum, Math.round(next)))
    setPreferred(value)
    try { localStorage.setItem(widthKey, String(value)) } catch { /* Resizing still works for this window. */ }
  }

  function focusTab(index: number) {
    tablist.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[index]?.focus()
  }

  function closeTab(index: number) {
    onCloseTab(tabs[index].id)
    if (tabs.length > 1) {
      const next = index === selectedIndex ? Math.min(index, tabs.length - 2) : selectedIndex - Number(index < selectedIndex)
      requestAnimationFrame(() => focusTab(next))
    }
  }

  return <div ref={dock} className={'assistant-dock' + (open ? ' has-panel' : '') + (stacked ? ' is-stacked' : '')}
    style={open && !stacked ? { gridTemplateColumns: `minmax(0, 1fr) ${divider}px minmax(0, ${size}%)` } : undefined}>
    <div className="assistant-dock-conversation">{conversation}</div>
    <div className="assistant-panel-divider" hidden={!open || stacked} role="separator" aria-label="Resize side panel" aria-orientation="vertical"
      aria-controls={uid + '-panel'} tabIndex={open && !stacked ? 0 : -1} aria-valuemin={minimum} aria-valuemax={maximum} aria-valuenow={size}
      aria-valuetext={size + ' percent panel width'} onKeyDown={event => {
        const next = { ArrowLeft: size + 3, ArrowRight: size - 3, Home: minimum, End: maximum }[event.key]
        if (next === undefined) return
        event.preventDefault()
        resize(next)
      }} onPointerDown={event => {
        if (event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
      }} onPointerMove={event => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId) || !dock.current) return
        const bounds = dock.current.getBoundingClientRect()
        resize((bounds.right - event.clientX) / bounds.width * 100)
      }}><GripVertical size={16} aria-hidden="true" /></div>
    <aside className="assistant-side-panel" aria-label="Assistant side panel" hidden={!open}>
      <header>
        <div className="assistant-panel-tabs" role="tablist" aria-label="Open panel tabs" ref={tablist}>
          {tabs.map((item, index) => {
            const active = index === selectedIndex
            return <div className="assistant-panel-tab" key={item.id} data-active={active} role="presentation">
              <button type="button" role="tab" id={tabId(index)} tabIndex={active ? 0 : -1} aria-selected={active}
                aria-controls={active ? uid + '-panel' : undefined} title={item.title} onClick={() => onTab(item.id)}
                onKeyDown={event => {
                  if (event.key === 'Delete') {
                    event.preventDefault()
                    closeTab(index)
                    return
                  }
                  const count = tabs.length
                  const next = { ArrowLeft: (index + count - 1) % count, ArrowRight: (index + 1) % count, Home: 0, End: count - 1 }[event.key]
                  if (next === undefined) return
                  event.preventDefault()
                  onTab(tabs[next].id)
                  focusTab(next)
                }}>{item.title}</button>
              <button className="assistant-panel-tab-close" type="button" tabIndex={active ? 0 : -1} aria-label={'Close ' + item.title + ' tab'}
                onClick={() => closeTab(index)}><X size={13} /></button>
            </div>
          })}
        </div>
        <button type="button" className="icon-button assistant-panel-close" aria-label="Close side panel" onClick={onClose}><X size={17} /></button>
      </header>
      <div className="assistant-panel-content" id={uid + '-panel'} role="tabpanel" aria-labelledby={selectedIndex >= 0 ? tabId(selectedIndex) : undefined}>{panel}</div>
    </aside>
  </div>
}
