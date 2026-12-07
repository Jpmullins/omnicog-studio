import { useEffect, useState } from 'react'
import type { DesktopBridge } from '../shared/protocol.js'
import type { WikiEntity, WorldWikiPage } from '../shared/world.js'
import { usageKeys } from "@omnicog/core/kernel/spec"

const fields = {
  communication: 'Information sharing', decision: 'Decision rule', deliberation: 'Deliberation',
  approvals: 'Quorum approvals', independentFamilies: 'Minimum reviewer families', supportingEvidence: 'Supporting evidence',
  humanReview: 'Human review', rounds: 'Rounds', coalition: 'Coalition policy', failureLimit: 'Failed assessment limit', dissentLimit: 'Dissent limit',
} as const

const usageLabels = { inputTokens: 'Input tokens', outputTokens: 'Output tokens', inferenceCalls: 'Model calls', toolCalls: 'Tool calls', costMicros: 'Cost in microdollars' }
const wikiPageSize = 40
type WikiLocation = { nodeId?: string; targetHash?: string; query?: string; offset?: number }
function readable(value: string | number | boolean | undefined) {
  if (value === undefined) return 'Unspecified'
  if (typeof value === 'boolean') return value ? 'Required' : 'Optional'
  return typeof value === 'number' ? value.toLocaleString() : value.replaceAll('-', ' ')
}

export function WorldWiki({ send, worldId, initialNode, active, onMap, onRun, onActivity }: {
  send: NonNullable<DesktopBridge['world']>; worldId: string; initialNode?: string; active: boolean;
  onMap: (worldId: string, nodeId: string) => void; onRun: (runId: string, title: string) => void; onActivity: (worldId: string) => void
}) {
  const [location, setLocation] = useState<WikiLocation>({ nodeId: initialNode })
  const [search, setSearch] = useState('')
  const [page, setPage] = useState<WorldWikiPage>()
  const [error, setError] = useState('')
  useEffect(() => {
    if (!active) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    setPage(undefined)
    setError('')
    async function refresh() {
      try {
        const result = await send({ type: 'wiki', worldId, ...location })
        if (!stopped) { setPage(result.wiki); setError('') }
      } catch (cause) {
        if (!stopped) setError((cause instanceof Error ? cause.message : String(cause)).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
      } finally {
        if (!stopped && !location.targetHash) timer = setTimeout(() => void refresh(), 2500)
      }
    }
    void refresh()
    return () => { stopped = true; clearTimeout(timer) }
  }, [send, worldId, location, active])

  function openEntity(nodeId: string) {
    setSearch('')
    setLocation({ nodeId, targetHash: location.targetHash })
  }
  const link = (entity: WikiEntity) => <button type="button" className="quiet wiki-link" onClick={() => openEntity(entity.id)}>{entity.name}</button>
  if (!page) return <section aria-label="World wiki" className="world-wiki">
    {error ? <><p role="alert">{error}</p><button type="button" className="quiet" onClick={() => setLocation({})}>Open latest world overview</button></> :
      <p role="status">Opening the world wiki…</p>}
  </section>

  const { node, path, policy, budget, index } = page
  const workVisible = !!(page.executions.length || page.runs.length || page.commissions?.length)
  const governing = page.relationships.filter(item => item.kind === 'governs')
  const threshold = policy.decision === 'majority' ? 'More than half of the eligible reviewers must approve.' :
    policy.decision === 'unanimity' ? 'Every eligible reviewer must approve.' :
      `At least ${policy.approvals} ${policy.approvals === 1 ? 'reviewer must' : 'reviewers must'} approve.`
  const policyEntries = Object.entries(fields) as [keyof typeof fields, string][]
  return <article className="world-wiki" aria-label="World wiki">
    <header>
      <div><h2>{node.id === path[0]?.id ? page.worldName : node.name}</h2>
        <p>{node.id === path[0]?.id ? 'World overview' : node.agent ? 'Agent · ' + node.agent.role : page.project?.rootId === node.id ? 'Project' : node.kind}</p>
      </div>
      {page.latest && <button type="button" className="quiet" onClick={() => onMap(worldId, node.id)}>Show on map</button>}
    </header>
    {path.length > 1 && <nav aria-label="Wiki path">
      {path.slice(0, -1).map((entity, i) => <span key={entity.id}>{i > 0 && ' / '}{link(entity)}</span>)}
    </nav>}
    <label>Configuration revision<select value={location.targetHash ?? ''} onChange={event => {
      setSearch('')
      setLocation({ targetHash: event.currentTarget.value || undefined })
    }}>
      <option value="">Latest saved revision · {page.revisions[0]?.revision}</option>
      {page.revisions.map(item => <option key={item.targetHash} value={item.targetHash}>Revision {item.revision} · {item.summary}</option>)}
    </select></label>
    {error && <p role="alert">{error}</p>}

    <section>
      <h3>Purpose and membership</h3>
      <p className="wiki-prose">{node.purpose || 'No purpose has been recorded for this entity.'}</p>
      {page.project && <p>Project {page.project.title} · {page.project.access === 'isolated' ? 'Scoped to its own space' : 'World access configured'}</p>}
      {!node.agent && <p>{page.memberCounts.places.toLocaleString()} places · {page.memberCounts.agents.toLocaleString()} agents in this scope</p>}
      {node.agent && <><dl>
        <div><dt>Assigned role</dt><dd>{node.agent.role}</dd></div>
        <div><dt>Declared model family</dt><dd>{node.agent.family}</dd></div>
        <div><dt>Model connection ID</dt><dd>{node.agent.providerId}</dd></div>
        <div><dt>Input limit per call</dt><dd>{node.agent.maxInputTokens.toLocaleString()} tokens</dd></div>
        <div><dt>Output limit per call</dt><dd>{node.agent.maxOutputTokens.toLocaleString()} tokens</dd></div>
      </dl><h4>Agent instructions</h4><p className="wiki-prose">{node.agent.instruction}</p></>}
    </section>

    <section>
      <h3>Find a place or agent</h3>
      <form className="wiki-search" onSubmit={event => {
        event.preventDefault()
        setLocation({ ...location, query: search.trim() || undefined, offset: 0 })
      }}>
        <input type="search" aria-label="Search the wiki" placeholder="Name, kind, or purpose" value={search} onChange={event => setSearch(event.currentTarget.value)} />
        <button type="submit" className="quiet">Search</button>
      </form>
      {!!index.entities.length && <ul>{index.entities.map(item => <li key={item.id}>{link(item)} <small>{item.role ?? item.kind}</small></li>)}</ul>}
      {index.count === 0 && <p>{index.query ? 'No entities match this search.' : 'This page has no direct members.'}</p>}
      {index.count > wikiPageSize && <nav aria-label="Wiki index pages">
        <button type="button" className="quiet" disabled={index.offset === 0}
          onClick={() => setLocation({ ...location, offset: index.offset - wikiPageSize })}>Previous</button>
        <span>{index.offset + 1}–{Math.min(index.count, index.offset + wikiPageSize)} of {index.count}</span>
        <button type="button" className="quiet" disabled={index.offset + wikiPageSize >= index.count}
          onClick={() => setLocation({ ...location, offset: index.offset + wikiPageSize })}>Next</button>
      </nav>}
    </section>

    <section>
      <h3>Authority and decisions</h3>
      <p>{policy.rounds} {policy.deliberation} deliberation {policy.rounds === 1 ? 'round' : 'rounds'}. {threshold} Approval must span at least {policy.independentFamilies} declared reviewer {policy.independentFamilies === 1 ? 'family' : 'families'}.</p>
      <dl>{policyEntries.filter(([key]) => policy[key] !== undefined).map(([key, label]) =>
        <div key={key}><dt>{label}</dt><dd>{readable(policy[key])}</dd></div>)}</dl>
      {!!page.policySources.length && <details><summary>Where these rules come from</summary>
        <ul>{page.policySources.map(source => <li key={source.node.id}>{link(source.node)}<dl>
          {policyEntries.filter(([key]) => source.settings[key] !== undefined).map(([key, label]) =>
            <div key={key}><dt>{label}</dt><dd>{readable(source.settings[key])}</dd></div>)}
        </dl></li>)}</ul>
      </details>}
      {!!governing.length && <ul>{governing.map(edge => <li key={edge.id}>{link(edge.from)} governs {link(edge.to)}
        {edge.reach === 'subtree' && ' and its descendants'}.{edge.description && ' ' + edge.description}</li>)}</ul>}
    </section>

    <section>
      <h3>Resources and connections</h3>
      <p>Allocation set at {link(budget.source)}.</p>
      <dl>{usageKeys.map(key => <div key={key}><dt>{usageLabels[key]}</dt><dd>{budget.limits[key].toLocaleString()}</dd></div>)}</dl>
      {node.resources && <dl>
        <div><dt>Shared resource demand</dt><dd>{node.resources.demand}</dd></div>
        {node.resources.representative && <div><dt>Representative</dt><dd><button type="button" className="quiet wiki-link"
          onClick={() => openEntity(node.resources!.representative!)}>{node.resources.representative}</button></dd></div>}
        {node.resources.specialistSavings !== undefined && <div><dt>Specialist savings</dt><dd>{node.resources.specialistSavings}</dd></div>}
      </dl>}
      {!!page.relationships.some(edge => edge.kind !== 'governs') && <ul>{page.relationships.filter(edge => edge.kind !== 'governs').map(edge =>
        <li key={edge.id}>{link(edge.from)} {edge.kind === 'communicates' ? 'communicates to' : 'collaborates with'} {link(edge.to)}.
          {edge.description && ' ' + edge.description}</li>)}</ul>}
    </section>

    {node.program && <section>
      <h3>Workflow · {node.program.name}</h3>
      <p>Up to {node.program.parallelUnits} parallel units and {node.program.callsPerUnit} model calls per unit.</p>
      <ol>{node.program.steps.map(step => <li key={step.id}>
        <button type="button" className="quiet wiki-link" onClick={() => openEntity(step.target)}>{step.id}</button> · {step.invoke ?? 'decision'}
        <p className="wiki-prose">{step.objective}</p>
        {step.after.map(edge => <p key={edge.step}>After {edge.step} is {edge.require} · {edge.share === 'none' ? 'No upstream material shared' : 'Shares ' + edge.share}</p>)}
        {!!step.checks.length && <details><summary>{step.checks.length} recorded evidence {step.checks.length === 1 ? 'check' : 'checks'}</summary>
          <pre>{JSON.stringify(step.checks, null, 2)}</pre></details>}
      </li>)}</ol>
    </section>}

    {workVisible && <section>
      <h3>Observed work</h3>
      {!!page.executions.length && <ul>{page.executions.map(run => <li key={run.id}>
        <button type="button" className="quiet wiki-link" onClick={() => openEntity(run.target)}>{run.target}</button> · revision {run.revision} · {run.status}
        {run.decision && <p>{run.decision.verdict} · {run.decision.reason}</p>}
        {run.head && <small>Journal <code>{run.head.slice(0, 16)}</code></small>}
      </li>)}</ul>}
      {!!page.runs.length && <ul>{page.runs.map(run => <li key={run.id}>
        <button type="button" className="quiet wiki-link" onClick={() => onRun(run.id, run.title)}>{run.title}</button> · {run.status}{run.verified ? ' · Verified result' : ''}
      </li>)}</ul>}
      {!!page.commissions?.length && <ul>{page.commissions.map(commission => <li key={commission.id}>
        <strong>{commission.title ?? 'Project commission'}</strong> · {commission.status}
        <p>{commission.from.name} → {commission.to.name}</p>
        {commission.deliveredCommit && <p>Delivered revision <code>{commission.deliveredCommit.slice(0, 12)}</code></p>}
        {!!commission.checks?.length && <ul>{commission.checks.map(check => <li key={check.name}>{check.name} · {check.passed ? 'Passed' : 'Failed'}</li>)}</ul>}
      </li>)}</ul>}
      <button type="button" className="quiet" onClick={() => onActivity(worldId)}>Open world activity</button>
    </section>}

    <details className="wiki-provenance"><summary>Source and saved configuration</summary>
      <p>World <code>{page.worldId}</code> · entity <code>{node.id}</code> · revision {page.revision}</p>
      <p>Snapshot <code>{page.targetHash}</code></p>
      <pre>{JSON.stringify(node, null, 2)}</pre>
    </details>
  </article>
}
