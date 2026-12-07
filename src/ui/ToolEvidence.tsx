import { useState } from 'react'
import { Wrench } from 'lucide-react'
import type { ObservedAgent } from "@omnicog/core/shared/observation"
import type { McpReceipt } from '../shared/protocol.js'

const statusName: Record<McpReceipt['status'], string> = {
  pending: 'Request pending', captured: 'Captured', declined: 'Declined', unavailable: 'Unavailable',
}
const time = new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' })

export function ToolEvidence({ receipts = [], agents, focus, compact, title = 'MCP tool activity' }: {
  receipts?: McpReceipt[]; agents: ObservedAgent[]; focus?: string; compact?: boolean; title?: string
}) {
  const [limit, setLimit] = useState(24)
  const names = new Map(agents.map(agent => [agent.id, agent.name]))
  const matches = focus ? receipts.filter(receipt => receipt.task === focus) : receipts
  return <section className={compact ? 'generated-panel tool-evidence' : 'panel tool-evidence'} aria-label={title}>
    <div className="panel-title"><span><Wrench size={16} /> {title}</span></div>
    <div className="inspector">
      {!matches.length && <p className="empty">No tool requests at this point.</p>}
      {matches.slice(-limit).reverse().map(receipt => <details key={receipt.id}>
        <summary>{receipt.title} <span className="muted">· {names.get(receipt.task) ?? receipt.task} · {statusName[receipt.status]}</span></summary>
        <p className="muted">{receipt.server} · {time.format(receipt.requestedAt)}</p>
        {receipt.detail && <p>{receipt.detail}</p>}
        {receipt.source && <pre>{receipt.source.text}</pre>}
      </details>)}
      {matches.length > limit && <button className="plain-link" onClick={() => setLimit(count => count + 24)}>Show earlier requests</button>}
    </div>
  </section>
}
