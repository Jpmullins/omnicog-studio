import { contentHash } from '../kernel/canonical.js'
import { replayJournal } from '../kernel/journal.js'
import type { JournalRecord } from '../kernel/journal.js'

type AttributeValue = string | number | boolean | undefined
function attributes(values: Record<string, AttributeValue>) {
  return Object.entries(values).flatMap(([key, value]) => value === undefined ? [] : [{
    key, value: typeof value === 'number' ? { intValue: String(value) }
      : typeof value === 'boolean' ? { boolValue: value } : { stringValue: value },
  }])
}
function nanos(at: number) {
  const value = BigInt(at) * 1_000_000n
  if (value > 0xffff_ffff_ffff_ffffn) throw new Error('The archival timestamp exceeds the OTLP range.')
  return value.toString()
}

/** Convert a head-pinned journal to an OTLP/JSON trace without model content. */
export function exportInstitutionTrace(records: readonly JournalRecord[], expectedHead: string) {
  const { head, state } = replayJournal(records, expectedHead)
  const first = records[0]
  const traceId = contentHash('org-trace:' + first.hash).slice(0, 32)
  const spanId = contentHash('org-run:' + first.hash).slice(0, 16)
  const roles = new Map<string, string>()
  const spans = []
  const events = []
  for (const record of records) {
    const event = record.event
    if (event.type === 'budget.reserved') roles.set(event.id, event.role)
    if (event.type === 'inference.completed') {
      const { receipt, accounting, usage, result } = event
      const role = roles.get(event.id)
      roles.delete(event.id)
      if (accounting === 'unstarted') continue
      const measured = accounting === 'measured'
      spans.push({
        traceId, spanId: contentHash('org-inference:' + record.hash).slice(0, 16), parentSpanId: spanId,
        name: 'chat ' + receipt.model, kind: 3,
        startTimeUnixNano: nanos(Math.max(first.at, record.at - receipt.durationMs)), endTimeUnixNano: nanos(record.at),
        attributes: attributes({
          'gen_ai.operation.name': 'chat', 'gen_ai.request.model': receipt.model,
          'gen_ai.usage.input_tokens': measured ? usage.inputTokens : undefined,
          'gen_ai.usage.output_tokens': measured ? usage.outputTokens : undefined,
          'gen_ai.usage.cache_read.input_tokens': measured ? receipt.cachedTokens : undefined,
          'gen_ai.usage.reasoning.output_tokens': measured ? receipt.reasoningTokens : undefined,
          'merocosm.model.route': receipt.provider, 'merocosm.role': role, 'merocosm.receipt.accounting': accounting,
          'merocosm.receipt.unavailability': result.kind === 'failure' ? result.unavailable : undefined,
          'merocosm.receipt.failure': receipt.failure?.kind,
          'http.response.status_code': receipt.failure?.kind === 'provider-http' ? receipt.failure.status : undefined,
          'merocosm.receipt.request_hash': receipt.requestHash, 'merocosm.receipt.response_hash': receipt.responseHash,
          'merocosm.provider.request_id': receipt.providerRequestId, 'merocosm.cost_micros': usage.costMicros,
          'merocosm.executor.instance': receipt.executor?.instanceId, 'merocosm.executor.task': receipt.executor?.taskId,
        }),
        status: { code: result.kind === 'failure' ? 2 : result.kind === 'report' ? 1 : 0 },
      })
    } else if (event.type === 'budget.settled') {
      roles.delete(event.id)
    } else if (event.type === 'phase.closed' || event.type === 'input.checked' || event.type === 'docket.resolved' || event.type === 'run.steered'
      || event.type === 'viability.paused'
      || event.type === 'run.paused' || event.type === 'run.canceled' || event.type === 'run.resumed' || event.type === 'fork.configured') {
      events.push({ name: 'merocosm.' + event.type, timeUnixNano: nanos(record.at), attributes: attributes({
        'merocosm.journal.sequence': record.sequence,
        'merocosm.phase': event.type === 'phase.closed' || event.type === 'run.steered' || event.type === 'viability.paused' ? event.phase : undefined,
        'merocosm.viability.signals': event.type === 'viability.paused' ? event.signals.map(signal => signal.kind).join(',') : undefined,
        'merocosm.reorganization.rule': event.type === 'phase.closed' ? event.reorganization : undefined,
        'merocosm.check.finding': event.type === 'input.checked' ? event.receipt.finding : undefined,
      }) })
    }
  }
  const root = {
    traceId, spanId, name: 'institution.run', kind: 1, startTimeUnixNano: nanos(first.at), endTimeUnixNano: nanos(head.at),
    status: { code: state.status === 'budget-breached' ? 2 : state.status === 'complete' ? 1 : 0 },
    attributes: attributes({
      'merocosm.run.id': head.run, 'merocosm.organization.id': state.spec.id, 'merocosm.run.status': state.status,
      'merocosm.run.verdict': state.decision?.verdict, 'merocosm.journal.head': head.hash, 'merocosm.artifact.sha256': state.artifact.sha256,
      'merocosm.run.degraded_quorum': state.decision?.degradedQuorum ? true : undefined,
      'merocosm.compilation.plan_hash': state.compilation?.planHash, 'merocosm.compilation.report_hash': state.compilation?.reportHash,
      'merocosm.compilation.policy_hash': state.compilation?.routing?.policyHash,
      'merocosm.spend.cost_micros': state.spent.costMicros, 'merocosm.spend.inference_calls': state.spent.inferenceCalls,
      'merocosm.spend.tool_calls': state.spent.toolCalls,
    }),
    events,
  }
  return { resourceSpans: [{ resource: { attributes: attributes({ 'service.name': 'merocosm' }) },
    scopeSpans: [{ scope: { name: 'merocosm.institution' }, spans: [root, ...spans] }] }] }
}
