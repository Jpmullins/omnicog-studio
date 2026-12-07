import { useEffect, useState } from 'react'
import type { DesktopBridge, Provider } from '../shared/protocol.js'
import { Modal } from './Editor.js'

export function ConnectionModelPicker({ provider, chatgpt, savedProvider, close, selected }: {
  provider: Provider; chatgpt?: DesktopBridge['chatgpt']; savedProvider?: DesktopBridge['savedProvider']; close: () => void; selected: (id: string) => void
}) {
  const [models, setModels] = useState<{ id: string; name: string }[]>([])
  const [model, setModel] = useState(provider.model)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let active = true
    setLoading(true); setError('')
    void (async () => {
      try {
        const choices = provider.kind === 'openai-plan'
          ? (await chatgpt?.({ type: 'models', id: provider.id }))?.models
          : (await savedProvider?.({ type: 'models', id: provider.id }))?.models?.map(item => ({ id: item.id, name: item.label ?? item.id }))
        if (!active) return
        setModels(choices ?? [])
        if (!choices?.length) setError('This connection did not offer any models. Reconnect it in Connections and try again.')
        else setModel(choices.some(item => item.id === provider.model) ? provider.model : choices[0].id)
      } catch (cause) { if (active) setError((cause as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')) }
      finally { if (active) setLoading(false) }
    })()
    return () => { active = false }
  }, [provider.id, chatgpt, savedProvider, attempt])

  return <Modal title={'Choose a model · ' + provider.name} close={() => { if (!saving) close() }}>
    <form onSubmit={async event => {
      event.preventDefault()
      if (!model || saving) return
      if (model === provider.model) { selected(provider.id); return }
      setSaving(true); setError('')
      try {
        if (provider.kind === 'openai-plan') {
          if (!chatgpt) throw new Error('ChatGPT model selection is unavailable.')
          await chatgpt({ type: 'model', id: provider.id, model })
          selected(provider.id)
        } else {
          if (!savedProvider) throw new Error('Model selection is unavailable.')
          const result = await savedProvider({ type: 'add', id: provider.id, model })
          if (!result.providerId) throw new Error('The new model connection could not be selected. Try again.')
          selected(result.providerId)
        }
      } catch (cause) { setError((cause as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')) }
      finally { setSaving(false) }
    }}>
      <div className="provider-form">
        <p>{provider.kind === 'openai-plan' ? 'These models are available through your ChatGPT subscription.' : 'These models are available on this connection. Your saved endpoint and key are reused.'}</p>
        {loading ? <p role="status">Finding available models…</p> : models.length > 0 && <label>Model<select value={model} onChange={event => setModel(event.target.value)} disabled={saving}>{models.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
        {error && <p className="callout warning" role="alert">{error}</p>}
        {error && <button type="button" className="quiet" disabled={saving || loading} onClick={() => setAttempt(value => value + 1)}>Refresh models</button>}
      </div><footer className="modal-footer"><button type="button" className="quiet" disabled={saving} onClick={close}>Cancel</button><button className="primary" disabled={loading || saving || !models.length}>{saving ? 'Selecting…' : 'Use this model'}</button></footer>
    </form>
  </Modal>
}
