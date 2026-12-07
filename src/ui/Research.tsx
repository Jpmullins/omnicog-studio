import { useState } from 'react'
import type { FormEvent } from 'react'
import { BookOpen, ChevronRight, Globe2 } from 'lucide-react'
import { researchActionLabel, researchConfigSchema, researchUrl } from "@omnicog/core/shared/research"
import type { ResearchConfig, ResearchRun } from "@omnicog/core/shared/research"
import { Modal } from './Editor.js'

export function researchLinks(text: string): ResearchConfig | undefined {
  const seeds = new Set<string>()
  for (const match of text.matchAll(/https?:\/\/[^\s<>"'`]+/gi)) {
    try { seeds.add(researchUrl(match[0].replace(/[.,;!?)]+$/, ''), true).href) } catch { /* Ignore invalid addresses. */ }
    if (seeds.size >= 8) break
  }
  return seeds.size ? { seeds: [...seeds] } : undefined
}

export function ResearchSettings({ research, close, save }: {
  research?: ResearchConfig; close: () => void; save: (value: ResearchConfig | null) => void;
}) {
  const [text, setText] = useState(research?.seeds.join('\n') ?? '')
  const [interactive, setInteractive] = useState(Boolean(research?.interactive))
  const [signedIn, setSignedIn] = useState(Boolean(research?.signedIn))
  const [submitForms, setSubmitForms] = useState(Boolean(research?.submitForms))
  const [error, setError] = useState('')
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const seeds = [...new Set(text.split('\n').map(value => value.trim()).filter(Boolean))]
    const result = researchConfigSchema.safeParse({ seeds, interactive: interactive || undefined, signedIn: signedIn || undefined, submitForms: (interactive && submitForms) || undefined })
    if (!result.success) {
      setError(seeds.length > 8 ? 'Add up to eight starting pages.' : result.error.issues[0]?.message ?? 'Enter one HTTP or HTTPS address per line.')
      return
    }
    save(result.data)
  }

  return <Modal title="Research sites" close={close}>
    <form onSubmit={submit}>
      <div className="provider-form">
        <label>Starting pages<textarea rows={4} maxLength={16384} placeholder="https://example.org/docs" value={text} onChange={event => setText(event.target.value)} /></label>
        <fieldset className="research-modes">
          <legend>Browser access</legend>
          <label><input type="radio" name="research-mode" checked={!interactive} onChange={() => setInteractive(false)} /> Read pages</label>
          <label><input type="radio" name="research-mode" checked={interactive} onChange={() => setInteractive(true)} /> Use page controls</label>
          <p>{interactive
            ? 'Agents can use visible buttons, text fields, and filters in their own browser sessions.'
            : 'Agents can read these pages and follow links on the same sites.'}</p>
        </fieldset>
        {interactive && <label className="research-session"><input type="checkbox" checked={submitForms} onChange={event => setSubmitForms(event.target.checked)} /> Review form submissions before sending</label>}
        {research?.signedIn && <label className="research-session"><input type="checkbox" checked={signedIn} onChange={event => setSignedIn(event.target.checked)} /> Use the signed-in Browser tab</label>}
        {error && <p className="callout warning" role="alert">{error}</p>}
      </div>
      <footer className="modal-footer"><button className="quiet" type="button" onClick={() => save(null)}>Disable browsing</button><button className="primary">Use these sites</button></footer>
    </form>
  </Modal>
}

export function ResearchSources({ research, agents, open, title = 'Browser activity', focus, compact }: {
  research?: ResearchRun; agents: { id: string; name: string }[]; open?: (url: string) => Promise<void>; title?: string; focus?: string; compact?: boolean;
}) {
  const [selected, setSelected] = useState<string>()
  const [error, setError] = useState('')
  const visits = (research?.visits ?? []).filter(visit => !focus || visit.agent === focus).reverse()
  const current = visits.find(visit => visit.id === selected) ?? visits[0]
  const name = (agent: string) => agents.find(item => item.id === agent)?.name ?? agent
  const sites = [...new Set(research?.seeds.map(url => new URL(url).origin))]
  return <div className={'research-grid' + (compact ? ' compact' : '')}>
    <section className="panel research-log">
      <div className="panel-title"><div className="research-title"><Globe2 size={16} /> <h3>{title}</h3></div></div>
      {sites.length > 0 && <p className="research-scope">{research?.signedIn && 'Signed-in tab · '}{sites.join(' · ')}</p>}
      {visits.map(visit => <button className={'artifact-row research-row' + (visit.id === current?.id ? ' active' : '')} key={visit.id}
        aria-pressed={visit.id === current?.id} onClick={() => { setSelected(visit.id); setError('') }}>
        <BookOpen size={15} /><span><strong>{visit.page?.title ?? new URL(visit.address).hostname}</strong>
          <small>{name(visit.agent)} · {visit.action ? researchActionLabel(visit.action) + (visit.error ? ' · Failed' : visit.page ? '' : ' · In progress')
            : visit.page ? 'Read' : visit.error ? 'Failed' : 'Reading'}</small></span><ChevronRight size={15} />
      </button>)}
      {!visits.length && <p className="empty">{focus ? 'This agent has no recorded page reads.' : 'Pages appear here as agents read them.'}</p>}
    </section>
    {current && <article className="panel research-evidence">
      <header>
        <div><h2>{current.page?.title ?? 'Browser request'}</h2><p>{current.page?.url ?? current.address}</p></div>
        {current.page && open && <button className="quiet" onClick={() => { setError(''); void open(current.page!.url).catch(cause => setError((cause as Error).message)) }}><Globe2 size={15} /> Open in browser</button>}
      </header>
      <p className="research-byline">{name(current.agent)}{current.inference ? ' · ' + current.inference.model : ''}
        {current.inference?.executor ? ' · ' + current.inference.executor.name : ''} · <time dateTime={current.finishedAt ?? current.at}>{new Date(current.finishedAt ?? current.at).toLocaleTimeString()}</time></p>
      {current.action && <p className="research-action">{researchActionLabel(current.action)}</p>}
      {current.page?.submission && <p className="research-byline">HTTP {current.page.submission.status} · {current.page.submission.destination}{current.page.submission.note && ' · ' + current.page.submission.note}</p>}
      {current.page && current.address !== current.page.url && <p className="research-byline">{current.action ? 'Started on ' : 'Redirected from '}{current.address}</p>}
      {error && <p className="callout warning" role="alert">{error}</p>}
      {current.page?.text && <pre>{current.page.text}</pre>}
      {Boolean(current.page?.controls?.length) && <details className="research-controls">
        <summary>Visible controls ({current.page?.controls?.length})</summary>
        <ul>{current.page?.controls?.map(control => <li key={control.id}>{control.label}{control.value ? ' · ' + control.value : ''}</li>)}</ul>
      </details>}
      {!current.page && <p className="empty">{current.error ?? 'Waiting for the browser.'}</p>}
    </article>}
  </div>
}
