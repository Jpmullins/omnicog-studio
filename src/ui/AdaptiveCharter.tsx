import { useEffect, useRef, useState } from 'react'
import { adaptiveImportBytes } from "@omnicog/core/shared/adaptive-charter"
import type { AdaptiveCharterReview } from "@omnicog/core/shared/adaptive-charter"
import type { DesktopBridge } from '../shared/protocol.js'
import type { SocietyCommand, SocietyNode, SocietyResult } from '../shared/society.js'

type Source = { kind: 'saved'; key: string } | { kind: 'file'; key: string; name: string; input: {} | null } | { kind: 'invalid'; key: string; name: string }
const problem = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
const percent = (value: number) => (value * 100).toLocaleString(undefined, { maximumFractionDigits: 3 }) + '%'
const visibility = (kind: string) => ({ 'self-only': 'private drafts', 'anonymized-claims': 'anonymous claims', 'evidence-only': 'permitted evidence', 'evidence-packets': 'evidence packets' })[kind] ?? kind
const rejected = (reason: string) => ({ budget: 'exceeds the compilation budget', 'unavailable-route': 'needs an unavailable model route', calibration: 'missing or mismatched calibration',
  'false-approval': 'false-approval upper bound exceeds the limit', 'false-rejection': 'false-rejection upper bound exceeds the limit', latency: 'reported p95 latency exceeds the limit' })[reason] ?? reason
export function AdaptiveCharter({ desktop, societyId, node, revision, disabled, apply }: {
  desktop?: DesktopBridge; societyId: string; node: SocietyNode; revision: number; disabled: boolean;
  apply: (command: SocietyCommand) => Promise<SocietyResult | undefined>
}) {
  const [source, setSource] = useState<Source>({ kind: 'saved', key: '' })
  const [review, setReview] = useState<AdaptiveCharterReview>()
  const [loading, setLoading] = useState(false), [reading, setReading] = useState(false), [saving, setSaving] = useState(false)
  const [error, setError] = useState(''), [notice, setNotice] = useState('')
  const file = useRef<HTMLInputElement>(null), readingId = useRef(0)
  useEffect(() => () => { readingId.current++ }, [])
  useEffect(() => {
    let active = true;setReview(undefined);setError('')
    if (!desktop || source.kind === 'invalid') { setLoading(false);return }
    setLoading(true)
    void desktop.society({ type: 'inspectAdaptive', id: societyId, target: node.id, ...(source.kind === 'file' && { input: source.input }) }).then(result => {
      if (!active) return
      if (!result.adaptive || result.adaptive.revision !== revision) throw new Error('The saved organization changed. Reopen this plan against the latest configuration.')
      setReview(result.adaptive)
    }).catch(cause => { if (active) setError(problem(cause)) }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [desktop, societyId, node.id, revision, source])
  async function useFile(selected: File) {
    const id = ++readingId.current
    setSource({ kind: 'invalid', key: crypto.randomUUID(), name: selected.name });setError('');setNotice('');setReading(true)
    try {
      if (!selected.size || selected.size > adaptiveImportBytes) throw new Error('Choose a calibration input JSON file up to 16 MiB.')
      const input: unknown = JSON.parse(await selected.text())
      if (input === undefined) throw new Error('Choose a calibration input JSON file.')
      if (id === readingId.current) setSource({ kind: 'file', key: crypto.randomUUID(), name: selected.name, input })
    } catch (cause) { if (id === readingId.current) setError(cause instanceof SyntaxError ? 'This file is not valid JSON. Choose a calibration input from the institutional pipeline.' : problem(cause)) }
    finally { if (id === readingId.current) setReading(false) }
  }
  async function save() {
    if (!review || source.kind !== 'file' || review.state !== 'valid') return
    setSaving(true);setError('')
    try {
      const result = await apply({ type: 'configureAdaptive', id: societyId, target: node.id, revision, input: source.input, expectedHash: review.inputHash })
      if (!result) throw new Error('Wait for the current operation before applying this plan.')
      setSource({ kind: 'saved', key: crypto.randomUUID() });setNotice('Saved for new unit decisions. Existing executions keep their captured rules.')
      if (file.current) file.current.value = ''
    } catch (cause) { setError(problem(cause)) } finally { setSaving(false) }
  }
  async function disable() {
    if (!review || source.kind !== 'saved') return
    setSaving(true);setError('')
    try {
      const result = await apply({ type: 'disableAdaptive', id: societyId, target: node.id, revision, expectedHash: review.inputHash })
      if (!result) throw new Error('Wait for the current operation before disabling adaptive changes.')
      setNotice('Adaptive changes are off for new unit decisions. Fixed decision rules and existing executions are preserved.')
    } catch (cause) { setError(problem(cause)) } finally { setSaving(false) }
  }
  async function exportCharter() {
    if (!desktop) return
    setError('')
    try {
      const result = await desktop.society({ type: 'inspectAdaptive', id: societyId, target: node.id })
      if (!result.spec) throw new Error(result.adaptive?.problem ?? 'This unit needs a valid agent/model configuration before its charter can be exported.')
      if (result.adaptive?.revision !== revision) throw new Error('The organization changed during export. Export the latest saved charter again.')
      const url = URL.createObjectURL(new Blob([JSON.stringify(result.spec, null, 2)], { type: 'application/json' })), anchor = document.createElement('a')
      anchor.href = url;anchor.download = node.id + '-revision-' + revision + '.omnicog-charter.json';anchor.click();setTimeout(() => URL.revokeObjectURL(url), 1000)
      setNotice('Exported the unit charter at saved revision ' + revision + ' for calibration.')
    } catch (cause) { setError(problem(cause)) }
  }
  function exportSavedInput() {
    if (node.kernel?.reorganization === undefined) return
    const url = URL.createObjectURL(new Blob([JSON.stringify(node.kernel.reorganization, null, 2)], { type: 'application/json' })), anchor = document.createElement('a')
    anchor.href = url;anchor.download = node.id + '-revision-' + revision + '.omnicog-adaptive.json';anchor.click();setTimeout(() => URL.revokeObjectURL(url), 1000)
    setNotice('Downloaded the saved adaptive input shown at revision ' + revision + '. This preserves the supplied data; it does not authenticate calibration.')
  }
  return <details className="adaptive-charter" aria-label="Adaptive decision rules"><summary>Adapt when conditions change</summary>
    <p>This unit can change its future work at registered phase boundaries. Completed work, approval thresholds, human review and viability limits stay fixed; the future budget cannot increase.</p>
    <p>Applies when {node.name} runs its own decision kernel. Nested workflow units use their own plans.</p>
    <div className="organization-actions"><button type="button" className="quiet" disabled={!desktop || reading || saving} onClick={() => file.current?.click()}>Inspect a calibration file</button><button type="button" className="quiet" disabled={!desktop || saving} onClick={() => void exportCharter()}>Export this unit’s charter</button></div>
    {node.kernel?.reorganization !== undefined && <button type="button" className="quiet" onClick={exportSavedInput}>Download saved adaptive input</button>}
    <input ref={file} hidden type="file" aria-label="Adaptive calibration file" accept=".json,application/json" onChange={event => { const selected = event.target.files?.[0];event.target.value = '';if (selected) void useFile(selected) }} />
    <p className="muted">{source.kind === 'saved' ? 'Saved configuration' : source.name} · Checked against saved revision {revision}.</p>
    {(loading || reading) && <p role="status">{reading ? 'Reading calibration input…' : 'Checking hashes, reported calibration and permitted changes…'}</p>}
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    {review?.state === 'off' && <p>Adaptive changes are off. Ordinary configured drafts, review, governing councils and budgets still apply. Calibration input is needed to enable adaptive changes.</p>}
    {review?.state === 'invalid' && <p role="alert">This plan cannot be enabled here: {review.problem}</p>}
    {!!review?.rejections?.length && <ul>{review.rejections.map((candidate, index) => <li key={index}>{candidate.name}: {candidate.reasons.map(rejected).join('; ')}{candidate.falseApprovalUpper !== undefined ? ` · computed false-approval upper bound ${percent(candidate.falseApprovalUpper)}` : ''}</li>)}{review.rejectionCount! > review.rejections.length && <li>{review.rejectionCount! - review.rejections.length} more rejected candidates.</li>}</ul>}
    {review?.state === 'valid' && <div data-adaptive-plan={review.planHash}>
      <strong>Matches this unit configuration · up to {review.maximumChanges} adaptive changes</strong>
      <p>{review.candidateCount} candidate charters assessed across {review.rules.length} registered rules.</p>
      {review.rules.map(rule => <section className="organization-build-progress" key={rule.id}>
        <strong>After {rule.after}</strong><p>{rule.trigger}</p>
        <p>{rule.frozenPhases} completed phases stay frozen. {rule.candidateCount} candidates were assessed for this rule.</p>
        <h4>Work that stays fixed</h4><ol>{rule.frozenWork.map(item => <li key={item.label}>{item.label} · {item.participants} participants</li>)}</ol>
        <h4>Future work if this rule is selected</h4><ol>{rule.future.map(item => <li key={item.id}>{item.label} · {item.participants} participants · {visibility(item.visibility)} · {item.deliberation} deliberation</li>)}</ol>
        {rule.retiredCount > 0 && <p>{rule.retiredCount} roles retired from future work: {rule.retired.join(', ')}{rule.retiredCount > rule.retired.length ? '…' : ''}. Earlier reports remain in the journal.</p>}
        <p>Future cap: {rule.targetBudget.inferenceCalls.toLocaleString()} model calls · {rule.targetBudget.inputTokens.toLocaleString()} input tokens · {rule.targetBudget.outputTokens.toLocaleString()} output tokens · ${(rule.targetBudget.costMicros / 1000000).toFixed(2)} at configured prices · {rule.targetBudget.toolCalls} tool calls.</p>
        <details><summary>Reported calibration and selection limits</summary>
          <p>Clean examples: {rule.calibration.clean.count}, with {rule.calibration.clean.errors} reported errors. Flawed examples: {rule.calibration.flawed.count}, with {rule.calibration.flawed.errors} reported errors.</p>
          <p>Computed upper error bounds: false approval {percent(rule.calibration.falseApprovalUpper)} (limit {percent(rule.criteria.falseApproval)}); false rejection {percent(rule.calibration.falseRejectionUpper)} (limit {percent(rule.criteria.falseRejection)}). Per-bound alpha: {rule.criteria.alpha.toPrecision(3)}.</p>
          <p>Reported p95 latency: {rule.calibration.p95LatencyMs.toLocaleString()} ms (limit {rule.criteria.p95LatencyMs.toLocaleString()} ms). Reported mean cost: ${(rule.calibration.meanCostMicros / 1000000).toFixed(6)}.</p>
          <p>Workload: {rule.calibration.workload}</p><small>Supplied dataset digest</small><code>{rule.calibration.datasetHash}</code>
          <p>The dataset and labels were not opened or authenticated by this check.</p>
        </details>
      </section>)}
    </div>}
    {review && <p className="muted">{review.limits}</p>}
    {review?.problem && review.state === 'off' && <p>{review.problem}</p>}
    <div className="organization-actions">
      {source.kind === 'file' && <button type="button" disabled={disabled || saving || loading || review?.state !== 'valid'} onClick={() => void save()}>Use this plan for new unit decisions</button>}
      {source.kind !== 'saved' && <button type="button" className="quiet" disabled={saving} onClick={() => { readingId.current++;setReading(false);setSource({ kind: 'saved', key: crypto.randomUUID() });setNotice('');if (file.current) file.current.value = '' }}>Review saved configuration</button>}
      {source.kind === 'saved' && node.kernel?.reorganization !== undefined && <button type="button" className="quiet" disabled={disabled || saving || loading || !review} onClick={() => void disable()}>Turn off adaptive changes</button>}
    </div>
  </details>
}
