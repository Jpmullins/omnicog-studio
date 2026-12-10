import { useState } from 'react'
import type { AssistantPreferences } from '../shared/assistant.js'
import type { DesktopBridge, Provider } from '../shared/protocol.js'
import { providerOptions, ProviderConnectionForm } from './Connections.js'
import { Modal } from './Editor.js'

export function AssistantSettings({ desktop, providers, preferences, save, close }: {
  desktop?: DesktopBridge; providers: Provider[]; preferences?: AssistantPreferences;
  save: (preferences: AssistantPreferences) => Promise<void>; close: () => void
}) {
  const [value, setValue] = useState<AssistantPreferences>(preferences ?? { name: 'Assistant', instructions: '', memoryEnabled: true })
  const [connection, setConnection] = useState<typeof providerOptions[number]>()
  const [models, setModels] = useState<{ id: string; name: string }[]>([])
  const [account, setAccount] = useState(''); const [model, setModel] = useState('')
  const [busy, setBusy] = useState(false); const [signing, setSigning] = useState(false)
  const [error, setError] = useState(''); const [notice, setNotice] = useState('')
  const reason = (cause: unknown) => (cause as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
  async function signIn() {
    if (!desktop || signing) return
    setSigning(true); setError('')
    try {
      const result = await desktop.chatgpt({ type: 'start' })
      const ready = result.accounts.find(item => item.status === 'ready') ?? result.accounts[0]
      if (!ready) throw new Error(result.message ?? 'Sign-in did not return an account. Try again.')
      const choices = await desktop.chatgpt({ type: 'models', id: ready.id })
      if (!choices.models?.length) throw new Error('This account has no available models. Review plan usage and reconnect.')
      setAccount(ready.id); setModels(choices.models); setModel(ready.model ?? choices.models[0].id); setValue(current => ({ ...current, providerId: ready.id }))
    } catch (cause) { setError(reason(cause)) }
    finally { setSigning(false) }
  }
  if (connection) return <ProviderConnectionForm option={connection} onClose={() => setConnection(undefined)} sshHosts={desktop?.sshHosts} onSshModels={desktop?.sshModelEndpoints} onLocalModels={desktop ? async () => (await desktop.command({ type: 'discover' })).discovered ?? [] : undefined} onModels={desktop?.providerModels}
    onConnect={async (provider, key) => {
      if (!desktop) throw new Error('Open the desktop app to connect your assistant.')
      await desktop.connect(provider, key)
      await save({ ...value, providerId: provider.id }); close()
    }} />
  return <Modal title={preferences?.providerId ? 'Your assistant' : 'Set up your assistant'} close={() => { if (!busy && !signing) close() }}>
    <form onSubmit={async event => {
      event.preventDefault(); if (!value.providerId || busy || !desktop) return
      setBusy(true); setError('')
      try {
        if (account && value.providerId === account && model) await desktop.chatgpt({ type: 'model', id: account, model })
        await save(value); close()
      } catch (cause) { setError(reason(cause)) } finally { setBusy(false) }
    }}>
      <div className="provider-form">
        <p>Choose the AI you want to talk to. You can start building right away and change these settings later.</p>
        <label>Assistant name<input value={value.name} maxLength={60} required onChange={event => setValue({ ...value, name: event.target.value })} /></label>
        {!!providers.length && <label>Default AI<select value={value.providerId ?? ''} onChange={event => setValue({ ...value, providerId: event.target.value })}><option value="" disabled>Choose a connected model</option>{providers.map(provider => <option key={provider.id} value={provider.id}>{provider.name} · {provider.model}{provider.available === false ? ' · reconnect needed' : ''}</option>)}</select></label>}
        {account && value.providerId === account && <label>ChatGPT model<select value={model} onChange={event => setModel(event.target.value)}>{models.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
        <div className="assistant-connection-choices"><button className="quiet" type="button" disabled={!desktop || busy || signing} onClick={() => void signIn()}>{signing ? 'Finish sign-in in your browser…' : 'Continue with ChatGPT'}</button>
          {providerOptions.map(option => <button type="button" key={option.kind} className="quiet" disabled={!desktop || busy || signing} onClick={() => setConnection(option)}>{option.kind === 'compatible' ? 'Local model or SSH tunnel' : option.label}</button>)}</div>
        {signing && <button className="quiet" type="button" onClick={() => void desktop?.chatgpt({ type: 'cancel' })}>Cancel sign-in</button>}
        <label><input type="checkbox" checked={value.startOnAssistant !== false} onChange={event => setValue({ ...value, startOnAssistant: event.target.checked })} /> Open my assistant when Merocosm starts</label>
        <details><summary>Personalize your assistant</summary><label>How should it work with you?<textarea value={value.instructions} rows={3} maxLength={2000} placeholder="For example: explain decisions plainly and ask before changing a governance rule." onChange={event => setValue({ ...value, instructions: event.target.value })} /></label>
          <label><input type="checkbox" checked={value.memoryEnabled} onChange={event => setValue({ ...value, memoryEnabled: event.target.checked })} /> Remember useful preferences and project facts</label><small>Memories stay on this Mac and go to your chosen AI when relevant. Turn this off to stop saving and using memories; you can still review or delete existing ones.</small>
        </details>
        {value.providerId && <button type="button" className="quiet" disabled={busy || signing} onClick={async () => {
          if (!desktop) return; setBusy(true); setError(''); setNotice('')
          try { const result = await desktop.command({ type: 'testProvider', id: value.providerId! }); setNotice(result.message ?? 'Your assistant is ready.') }
          catch (cause) { setError(reason(cause)) } finally { setBusy(false) }
        }}>Check connection</button>}
        {notice && <p role="status">{notice}</p>}{error && <p className="callout warning" role="alert">{error}</p>}
      </div>
      <footer className="modal-footer"><button className="quiet" type="button" disabled={busy || signing} onClick={close}>Cancel</button><button className="primary" disabled={!desktop || !value.providerId || busy || signing}>{busy ? 'Saving…' : 'Use this assistant'}</button></footer>
    </form>
  </Modal>
}
