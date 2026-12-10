import { useState } from 'react'
import type { DesktopBridge } from '../shared/protocol.js'
import { ProviderConnectionForm, providerOptions } from './Connections.js'
import { Modal } from './Editor.js'

export function AgentModelSetup({ desktop, close }: { desktop?: DesktopBridge; close: () => void }) {
  const [option, setOption] = useState<typeof providerOptions[number]>()
  if (option) return <ProviderConnectionForm option={option} onClose={() => setOption(undefined)} sshHosts={desktop?.sshHosts} onSshModels={desktop?.sshModelEndpoints} onLocalModels={desktop ? async () => (await desktop.command({ type: 'discover' })).discovered ?? [] : undefined} onModels={desktop?.providerModels} onConnect={async (provider, key) => {
    if (!desktop) throw new Error('Open Merocosm on your Mac to connect this model.')
    await desktop.connect(provider, key); close()
  }} />
  return <Modal title="Connect a model for institutional agents" close={close}><div className="provider-form"><p>Choose a local model or API connection for agent work. Your assistant keeps its current model.</p>{providerOptions.map(option => <button type="button" className="quiet" key={option.kind} disabled={!desktop} onClick={() => setOption(option)}>{option.kind === 'compatible' ? 'Local model or SSH tunnel' : option.label}</button>)}</div></Modal>
}
