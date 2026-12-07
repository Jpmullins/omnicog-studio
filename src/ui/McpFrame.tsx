import { useEffect, useRef, useState } from 'react'
import { AppBridge, PostMessageTransport } from '@modelcontextprotocol/ext-apps/app-bridge'
import { appCommandSchema } from "@omnicog/core/shared/mcp-apps"
import type { AppArguments, AppCommand, AppResult, AppView, McpCapture } from "@omnicog/core/shared/mcp-apps"

export default function McpFrame({ view, args, send, title, onCapture }: {
  view: AppView; args: AppArguments; send: (command: AppCommand) => Promise<AppResult>; title: string; onCapture: (capture: McpCapture) => void
}) {
  const iframe = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(360)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const frame = iframe.current
    const target = frame?.contentWindow
    if (!frame || !target) return
    let stopped = false
    let initialized = false
    const report = (cause: unknown) => {
      if (!stopped) setError((cause as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    }
    const timer = setTimeout(() => report(new Error('The app did not initialize. Check that the server provides a bundled MCP App.')), 15_000)
    const bridge = new AppBridge(null, { name: 'Omnicog', version: '0.1.0' }, { serverTools: {} })
    bridge.onsandboxready = () => { void bridge.sendSandboxResourceReady({ html: view.html }).catch(report) }
    bridge.oninitialized = () => {
      if (stopped || initialized) return
      initialized = true
      clearTimeout(timer)
      setReady(true)
      void (async () => {
        await bridge.sendToolInput({ arguments: args })
        if (stopped) return
        const result = await send({ type: 'start', instance: view.instance, args })
        if (result.capture && !stopped) onCapture(result.capture)
        if (result.tool && !stopped) await bridge.sendToolResult(result.tool)
      })().catch(report)
    }
    bridge.onsizechange = ({ height }) => {
      if (typeof height === 'number' && Number.isFinite(height)) setHeight(Math.min(840, Math.max(170, Math.ceil(height))))
    }
    bridge.oncalltool = async request => {
      if (stopped || !initialized) throw new Error('The app is not active.')
      const command = appCommandSchema.parse({ type: 'tool', instance: view.instance, name: request.name, args: request.arguments ?? {} })
      const result = await send(command)
      if (!result.tool) throw new Error('The server returned no tool result.')
      if (result.capture && !stopped) onCapture(result.capture)
      return result.tool
    }
    void bridge.connect(new PostMessageTransport(target, target)).then(() => {
      if (!stopped) frame.src = view.proxyUrl
    }).catch(report)
    return () => {
      stopped = true
      clearTimeout(timer)
      void bridge.close().catch(() => undefined)
    }
  }, [view, args, send, onCapture])
  return <div className="mcp-frame-shell">
    {error && <p className="callout warning" role="alert">{error}</p>}
    {!ready && !error && <p className="muted mcp-panel-description" role="status">Opening panel…</p>}
    <iframe ref={iframe} title={title} sandbox="allow-scripts" referrerPolicy="no-referrer" style={{ height: ready ? height : 0 }} />
  </div>
}
