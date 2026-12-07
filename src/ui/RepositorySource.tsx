import { useState } from 'react'
import { FileText } from 'lucide-react'
import type { SwarmSource } from '../shared/protocol.js'

export function RepositorySource({ source }: { source: SwarmSource }) {
  const [open, setOpen] = useState(false)
  if (source.provenance?.kind !== 'repository') return <small><FileText size={13} /> {source.name}</small>
  return <details className="assistant-repository-source" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{source.name} · {source.provenance.paths.length} {source.provenance.paths.length === 1 ? 'file' : 'files'}</summary>
    <small>Committed snapshot · {source.provenance.revision.slice(0, 12)} · working-copy changes excluded</small>
    {open && <pre>{source.text}</pre>}
  </details>
}
