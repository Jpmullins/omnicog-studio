import { useRef, useState } from 'react'
import type { AssistantCommand, AssistantResult } from '../shared/assistant.js'
import type { CollectiveAttempt, CollectiveAuthoringJob, CollectiveProjectReference, CollectiveWorldComparison } from '../shared/collective-authoring.js'
import type { Json } from "@merocosm/core/sdk/collective"

function exportPackage(name: string, source: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(source, null, 2) + '\n'], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = name + '.merocosm-collective.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const buildStages: Record<CollectiveAuthoringJob['stage'], string> = {
  graph: 'Designing the workflow',
  fixture: 'Preparing the fixture',
  deployment: 'Designing the organization',
  mechanisms: 'Building mechanisms',
  environments: 'Building environments',
  validation: 'Validating the package',
  qualification: 'Testing compiled extensions',
}

export function AssistantCollectiveAuthoring({ job, sessionId, request }: {
  job: CollectiveAuthoringJob
  sessionId: string
  request: (command: AssistantCommand) => Promise<AssistantResult>
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const active = job.state === 'queued' || job.state === 'running'
  const resumable = job.state === 'failed' || job.state === 'interrupted'
  async function control(action: 'continue' | 'cancel') {
    setBusy(true)
    setError('')
    try { await request({ type: 'controlCollectiveAuthoring', id: sessionId, jobId: job.id, action }) }
    catch (cause) { setError((cause as Error).message) }
    finally { setBusy(false) }
  }
  return <section className="assistant-run-card" aria-label="Collective authoring">
    <header><h2>{job.title}</h2></header>
    <p role="status">{job.state === 'running' ? buildStages[job.stage] : job.state}</p>
    {job.error && <p>{job.error}</p>}
    {(active || resumable) && <div className="assistant-actions">
      {resumable && <button type="button" className="quiet" disabled={busy} onClick={() => void control('continue')}>Continue build</button>}
      <button type="button" className="quiet" disabled={busy} onClick={() => void control('cancel')}>Cancel build</button>
    </div>}
    {error && <p role="alert">{error}</p>}
  </section>
}

export function AssistantCollective({ project, sessionId, providerId, attempts, request }: {
  project: CollectiveProjectReference
  sessionId: string
  providerId?: string
  attempts: CollectiveAttempt[]
  request: (command: AssistantCommand) => Promise<AssistantResult>
}) {
  const [input, setInput] = useState('null')
  const [invokeOpen, setInvokeOpen] = useState(false)
  const [deploymentOpen, setDeploymentOpen] = useState(false)
  const [deploymentId, setDeploymentId] = useState('')
  const [deployed, setDeployed] = useState('')
  const [worldOpen, setWorldOpen] = useState(false)
  const [worldName, setWorldName] = useState('')
  const [worldId, setWorldId] = useState('')
  const [installedWorld, setInstalledWorld] = useState('')
  const [compareOpen, setCompareOpen] = useState(false)
  const [parentEpisode, setParentEpisode] = useState('')
  const [branchEpisode, setBranchEpisode] = useState('')
  const [comparisons, setComparisons] = useState<CollectiveWorldComparison[]>([])
  const [revisionComparison, setRevisionComparison] = useState('')
  const [revisionBrief, setRevisionBrief] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submission = useRef<{ intent: string; id: string } | undefined>(undefined)
  const latest = attempts.filter(attempt => attempt.projectId === project.id)
  const packagedWorld = project.worlds?.includes(worldName) ? worldName : project.worlds?.[0]

  async function act(operation: () => Promise<unknown>) {
    setBusy(true)
    setError('')
    try { await operation() }
    catch (cause) { setError((cause as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')) }
    finally { setBusy(false) }
  }

  function start(mode: 'fixture' | 'live') {
    void act(async () => {
      let value: Json = null
      if (mode === 'live') {
        try { value = JSON.parse(input) as Json }
        catch { throw new Error('Enter one valid JSON value for the input.') }
      }
      const intent = JSON.stringify({ mode, value, providerId })
      if (submission.current?.intent !== intent) submission.current = { intent, id: crypto.randomUUID() }
      await request({ type: 'startCollective', id: sessionId, projectId: project.id,
        attemptId: submission.current.id, mode, input: value, providerId })
      submission.current = undefined
      setInvokeOpen(false)
    })
  }

  return <section className="assistant-run-card" aria-label="Collective package">
    <header><h2>{project.title}</h2><span title={project.digest}>{project.digest.slice(0, 12)}</span></header>
    <div className="assistant-actions">
      <button type="button" className="quiet" disabled={busy} onClick={() => void act(async () => {
        const result = await request({ type: 'readCollective', id: sessionId, projectId: project.id })
        const source = result.collectiveProject?.source
        if (!source) throw new Error('The collective package could not be loaded.')
        exportPackage(source.manifest.id, source)
      })}>Export package</button>
      <button type="button" className="quiet" disabled={busy} onClick={() => start('fixture')}>Run fixture</button>
      {project.deployable && <button type="button" className="quiet" disabled={busy} aria-expanded={deploymentOpen}
        onClick={() => setDeploymentOpen(!deploymentOpen)}>Deploy package</button>}
      {packagedWorld && <button type="button" className="quiet" disabled={busy} aria-expanded={worldOpen}
        onClick={() => setWorldOpen(!worldOpen)}>Deploy world</button>}
      {packagedWorld && <button type="button" className="quiet" disabled={busy} aria-expanded={compareOpen} onClick={() => void act(async () => {
        if (!compareOpen) {
          const result = await request({ type: 'readCollective', id: sessionId, projectId: project.id })
          setComparisons(result.collectiveWorldComparisons ?? [])
        }
        setCompareOpen(!compareOpen)
      })}>Compare branches</button>}
      <button type="button" className="quiet" disabled={busy} aria-expanded={invokeOpen} onClick={() => setInvokeOpen(!invokeOpen)}>Run collective</button>
    </div>
    {deploymentOpen && <form onSubmit={event => {
      event.preventDefault()
      void act(async () => {
        const result = await request({ type: 'deployCollective', id: sessionId, projectId: project.id, deploymentId: deploymentId.trim() })
        if (!result.collectiveDeployment) throw new Error('The deployment receipt was unavailable.')
        setDeployed(result.collectiveDeployment.id)
        setDeploymentOpen(false)
      })
    }}>
      <label>Deployment ID<input value={deploymentId} onChange={event => setDeploymentId(event.target.value)}
        required maxLength={96} /></label>
      <button type="submit" disabled={busy}>Create deployment</button>
    </form>}
    {deployed && <p role="status">Deployed <code>{deployed}</code></p>}
    {worldOpen && packagedWorld && <form onSubmit={event => {
      event.preventDefault()
      void act(async () => {
        const result = await request({ type: 'deployCollectiveWorld', id: sessionId, projectId: project.id,
          deploymentId: deploymentId.trim(), world: packagedWorld, worldId: worldId.trim() })
        if (!result.collectiveWorldDeployment) throw new Error('The world deployment receipt was unavailable.')
        setInstalledWorld(worldId.trim())
        setWorldOpen(false)
      })
    }}>
      <label>Packaged world<select value={packagedWorld} onChange={event => setWorldName(event.target.value)}>
        {project.worlds?.map(world => <option key={world}>{world}</option>)}
      </select></label>
      <label>World ID<input value={worldId} onChange={event => setWorldId(event.target.value)} required maxLength={96} /></label>
      <label>Deployment ID<input value={deploymentId} onChange={event => setDeploymentId(event.target.value)} required maxLength={96} /></label>
      <button type="submit" disabled={busy}>Create world</button>
    </form>}
    {installedWorld && <p role="status">Deployed world <code>{installedWorld}</code></p>}
    {compareOpen && <>
      <form onSubmit={event => {
        event.preventDefault()
        void act(async () => {
          const { collectiveWorldComparison: comparison } = await request({ type: 'compareCollectiveWorldBranches',
            id: sessionId, projectId: project.id, worldId: worldId.trim(), parent: parentEpisode.trim(), branch: branchEpisode.trim() })
          if (!comparison) throw new Error('The verified comparison was unavailable.')
          setComparisons(previous => [comparison, ...previous.filter(item => item.id !== comparison.id)])
        })
      }}>
        <label>World ID<input value={worldId} onChange={event => setWorldId(event.target.value)} required maxLength={96} /></label>
        <label>Parent episode<input value={parentEpisode} onChange={event => setParentEpisode(event.target.value)} required maxLength={96} /></label>
        <label>Forked episode<input value={branchEpisode} onChange={event => setBranchEpisode(event.target.value)} required maxLength={96} /></label>
        <button type="submit" disabled={busy}>Verify comparison</button>
      </form>
      {comparisons.map(comparison => <details key={comparison.id}>
        <summary>{comparison.worldId} · {comparison.parent.episode} and {comparison.branch.episode}</summary>
        <p>Shared checkpoint at frame {comparison.forkFrame} <code title={comparison.forkCheckpoint}>{comparison.forkCheckpoint.slice(0, 12)}</code></p>
        {[comparison.parent, comparison.branch].map(outcome => <div key={outcome.episode}>
          <p>{outcome.episode} · Tick {outcome.tick}</p>
          <pre>{JSON.stringify(outcome.state, null, 2)}</pre>
        </div>)}
        {providerId && <>
          <button type="button" className="quiet" disabled={busy} aria-expanded={revisionComparison === comparison.id}
            onClick={() => { setRevisionComparison(revisionComparison === comparison.id ? '' : comparison.id); setRevisionBrief('') }}>Revise evaluator</button>
          {revisionComparison === comparison.id && <form onSubmit={event => {
            event.preventDefault()
            void act(async () => {
              const brief = revisionBrief.trim()
              if (!brief) return
              const intent = JSON.stringify({ base: project.id, comparison: comparison.id, providerId, brief })
              if (submission.current?.intent !== intent) submission.current = { intent, id: crypto.randomUUID() }
              const result = await request({ type: 'send', id: sessionId, requestId: submission.current.id, providerId, text: brief,
                collectiveBuild: { previousId: project.id, worlds: { brief,
                  revise: { evaluators: [comparison.world], comparisons: [comparison.id] } } } })
              if (!result.session?.messages.at(-1)?.collectiveAuthoringId) throw new Error('The revision build was not queued.')
              submission.current = undefined
              setRevisionComparison('')
              setRevisionBrief('')
            })
          }}>
            <label>Evaluator changes<textarea value={revisionBrief} onChange={event => setRevisionBrief(event.target.value)}
              required maxLength={4000} rows={3} /></label>
            <button type="submit" disabled={busy || !revisionBrief.trim()}>Build revision</button>
          </form>}
        </>}
      </details>)}
    </>}
    {invokeOpen && <form onSubmit={event => { event.preventDefault(); start('live') }}>
      <label>Invocation input (JSON)<textarea value={input} onChange={event => setInput(event.target.value)} rows={3} /></label>
      <button type="submit" disabled={busy}>Invoke</button>
    </form>}
    {latest.map(attempt => <CollectiveRun key={attempt.id} attempt={attempt} busy={busy} control={action => void act(() => request({
      type: 'controlCollective', id: sessionId, attemptId: attempt.id, action,
    }))} signal={(commandId, name, value) => act(() => request({
      type: 'signalCollective', id: sessionId, attemptId: attempt.id, commandId, name, value,
    }))} />)}
    {error && <p role="alert">{error}</p>}
  </section>
}

function CollectiveRun({ attempt, busy, control, signal }: {
  attempt: CollectiveAttempt; busy: boolean
  control: (action: 'continue' | 'cancel') => void
  signal: (commandId: string, name: string, value: Json) => Promise<void>
}) {
  const [name, setName] = useState('')
  const [value, setValue] = useState('null')
  const [error, setError] = useState('')
  const submission = useRef<{ intent: string; id: string } | undefined>(undefined)
  const selected = attempt.signals?.includes(name) ? name : attempt.signals?.[0] ?? ''
  const active = ['queued', 'running', 'waiting', 'interrupted'].includes(attempt.state)

  return <details open={active || undefined}>
    <summary>{attempt.mode === 'fixture' ? 'Fixture' : 'Live run'} · {attempt.assessment ?? attempt.state}</summary>
    <p><code>{attempt.runId}</code></p>
    {attempt.deploymentId && <p>Deployment <code>{attempt.deploymentId}</code></p>}
    {attempt.head && <p title={attempt.head}>Journal head {attempt.head.slice(0, 12)}</p>}
    {attempt.error && <p role="status">{attempt.error}</p>}
    {attempt.output !== undefined && <pre>{JSON.stringify(attempt.output, null, 2)}</pre>}
    {active && <div className="assistant-actions">
      {attempt.state === 'interrupted' && <button type="button" className="quiet" disabled={busy} onClick={() => control('continue')}>Continue run</button>}
      <button type="button" className="quiet" disabled={busy} onClick={() => control('cancel')}>Cancel run</button>
    </div>}
    {!!attempt.signals?.length && <form onSubmit={event => {
      event.preventDefault()
      let decoded: Json
      try { decoded = JSON.parse(value) as Json } catch { setError('Enter one valid JSON value for the signal.'); return }
      setError('')
      const intent = JSON.stringify([selected, decoded])
      if (submission.current?.intent !== intent) submission.current = { intent, id: crypto.randomUUID() }
      void signal(submission.current.id, selected, decoded)
    }}>
      <label>Waiting signal<select value={selected} onChange={event => setName(event.target.value)}>
        {attempt.signals.map(item => <option key={item}>{item}</option>)}
      </select></label>
      <label>Signal value (JSON)<textarea value={value} onChange={event => setValue(event.target.value)} rows={2} /></label>
      <button type="submit" disabled={busy}>Send signal</button>
      {error && <p role="alert">{error}</p>}
    </form>}
  </details>
}
