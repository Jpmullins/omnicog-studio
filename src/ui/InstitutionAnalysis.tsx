import { useMemo } from 'react'
import { savedAdaptiveReview } from "@omnicog/core/shared/adaptive-charter"
import type { InstitutionAnalysisReport } from '../shared/institution-report.js'

/** Saved application results, independent of the language model's accompanying prose. */
export function InstitutionAnalysis({ report, currentRevision, focus }: { report: InstitutionAnalysisReport; currentRevision?: number; focus?: (id: string) => void }) {
  const adaptive = useMemo(() => savedAdaptiveReview(report.details), [report.details])
  const stale = currentRevision !== undefined && currentRevision !== report.revision
  return <section className="assistant-institution-analysis" aria-label="Checked institutional results">
    <header><strong>Checked by Omnicog</strong><small>Saved revision {report.revision}{stale ? ' · organization has changed' : ''}</small></header>
    <p>{stale ? 'These are historical results. Ask me to inspect the current configuration for an updated check.' : 'These results describe the saved configuration at this revision.'}</p>
    {adaptive && adaptive.revision === report.revision && adaptive.nodeId === report.nodeId && <div aria-label="Checked adaptive rules">
      <h3>{adaptive.name} · adaptive changes {adaptive.state === 'valid' ? 'configured' : adaptive.state === 'off' ? 'off' : 'unavailable'}</h3>
      {adaptive.state === 'valid' ? <>
        <p>Up to {adaptive.maximumChanges} registered automatic changes. Manual edits are separate.</p>
        {adaptive.rules.map(rule => <section key={rule.id}>
          <h4>When: after {rule.after}</h4><p>{rule.trigger}</p>
          <strong>Work that stays fixed</strong><ul>{rule.frozenWork.map(item => <li key={item.label}>{item.label} · {item.participants} {item.participants === 1 ? 'participant' : 'participants'}</li>)}</ul>
          <strong>Future work if selected</strong>{rule.future.length ? <ul>{rule.future.map(item => <li key={item.id}>{item.label} · {item.participants} {item.participants === 1 ? 'participant' : 'participants'} · {item.visibility.replaceAll('-', ' ')} · {item.deliberation} deliberation</li>)}</ul> : <p>No additional phases.</p>}
          <p>Future budget: {rule.targetBudget.inferenceCalls.toLocaleString()} model calls, {rule.targetBudget.inputTokens.toLocaleString()} input tokens, {rule.targetBudget.outputTokens.toLocaleString()} output tokens, {rule.targetBudget.toolCalls.toLocaleString()} tool calls and ${(rule.targetBudget.costMicros / 1000000).toFixed(2)} at configured prices.</p>
          <details><summary>Supplied calibration numbers</summary><p>{rule.calibration.clean.count.toLocaleString()} clean examples with {rule.calibration.clean.errors.toLocaleString()} reported errors; {rule.calibration.flawed.count.toLocaleString()} flawed examples with {rule.calibration.flawed.errors.toLocaleString()} reported errors.</p><p>Computed upper error bounds: false approval {(100 * rule.calibration.falseApprovalUpper).toFixed(3)}%; false rejection {(100 * rule.calibration.falseRejectionUpper).toFixed(3)}%. These are calculations from supplied counts, not observed experiments authenticated by Omnicog.</p></details>
        </section>)}
      </> : <p>{adaptive.problem ?? 'Ordinary fixed decision rules still apply.'}</p>}
      <p className="muted">{adaptive.limits}</p>
    </div>}
    {focus && <button type="button" className="quiet" onClick={() => focus(report.nodeId)}>Show this place in the world</button>}
    <details><summary>Full saved analysis and verification details</summary><small>Configuration hash: {report.modelHash}</small><pre>{report.details}</pre></details>
  </section>
}
