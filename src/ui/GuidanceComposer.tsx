import { useRef, useState } from 'react'
import { MessageSquare, Send } from 'lucide-react'

export type GuidanceAccess = {
  active: boolean
  canAddress: (recipient: string) => boolean
  submit: (recipient: string, message: string, submissionId: string) => Promise<void>
}
type Target = 'coordinator' | 'selected'
type Draft = { text: string; submissionId?: string }

export function GuidanceComposer({ title = 'Swarm guidance', recipient = 'coordinator', selected, replay, access }: {
  title?: string
  recipient?: Target
  selected?: { id: string; name: string }
  replay: boolean
  access?: GuidanceAccess
}) {
  const [mode, setMode] = useState(recipient)
  const [drafts, setDrafts] = useState(new Map<string, Draft>())
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>()
  const submitting = useRef(false)
  const target = mode === 'coordinator' ? { id: 'coordinator', name: 'Coordinator' } : selected
  const draft = target && drafts.get(target.id)
  const message = draft?.text.trim()
  const unavailable = !access ? 'Guidance is available in the desktop app for active Merocosm swarms.'
    : !access.active ? 'This swarm has ended.'
    : replay ? 'Return to live to send guidance.'
    : !target ? 'Select an agent on the map or roster.'
    : !access.canAddress(target.id) ? 'Choose a current worker or a verifier with a pending review.'
    : undefined

  function edit(text: string) {
    if (!target) return
    setDrafts(previous => new Map(previous).set(target.id, { text }))
    setFeedback(undefined)
  }

  async function send() {
    if (!access || unavailable || !target || !draft || !message || submitting.current) return
    submitting.current = true
    const submissionId = draft.submissionId ?? crypto.randomUUID()
    if (!draft.submissionId) setDrafts(previous => new Map(previous).set(target.id, { text: draft.text, submissionId }))
    setBusy(true)
    setFeedback(undefined)
    try {
      await access.submit(target.id, message, submissionId)
      setDrafts(previous => {
        const remaining = new Map(previous)
        remaining.delete(target.id)
        return remaining
      })
      setFeedback({ text: 'Posted to ' + target.name + '.' })
    } catch (cause) {
      const detail = (cause as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
      setFeedback({ text: detail, error: true })
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  return <section className="generated-panel generated-guidance" aria-label={title}>
    <header><MessageSquare size={16} /><h3>{title}</h3>
      {access?.active && <label>To
        <select aria-label="Guidance recipient" value={mode} disabled={replay || busy} onChange={event => {
          setMode(event.target.value === 'selected' ? 'selected' : 'coordinator')
          setFeedback(undefined)
        }}>
          <option value="coordinator">Coordinator</option>
          <option value="selected">{selected?.id !== 'coordinator' && selected?.name ? 'Selected · ' + selected.name : 'Selected agent'}</option>
        </select>
      </label>}
    </header>
    {access?.active && <form onSubmit={event => { event.preventDefault(); void send() }}>
      <textarea rows={2} maxLength={8000} aria-label={target ? 'Guidance for ' + target.name : 'Guidance message'}
        placeholder={target ? 'Message ' + target.name + '…' : 'Choose a recipient'} value={draft?.text ?? ''}
        disabled={Boolean(unavailable) || busy} onChange={event => edit(event.target.value)} />
      <button className="primary" type="submit" disabled={Boolean(unavailable) || busy || !message}>
        <Send size={14} />{busy ? 'Sending…' : 'Send'}
      </button>
    </form>}
    {unavailable && <p className="generated-empty">{unavailable}</p>}
    {feedback && <p className="generated-guidance-feedback" role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
  </section>
}
