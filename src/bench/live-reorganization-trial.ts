import assert from 'node:assert/strict'
import { z } from 'zod'
import { meteredFailure, modelJson } from '../daemon/providers.js'
import { contentHash, hashJson } from '../kernel/canonical.js'
import { inferenceFailureSchema } from '../kernel/events.js'
import type { OrgEvent, ReorganizationPlan } from '../kernel/events.js'
import { applyRecord, makeRecord } from '../kernel/journal.js'
import type { JournalRecord, JournalSnapshot } from '../kernel/journal.js'
import { nextReorganization } from '../kernel/reorganization.js'
import { defineOrg, digest, usageKeys, usageSchema, zeroUsage } from '../kernel/spec.js'
import type { Usage } from '../kernel/spec.js'
import { connectMeteredRoute, describeMeteredRoute, orgRouteSchema } from '../runtime/org-models.js'
import type { OrgRoute } from '../runtime/org-models.js'
import { BenchmarkCheckpoint } from './benchmark-checkpoint.js'
import type { ControlAction } from './continuing-environments.js'
import type { ContinuingObservation } from './continuing-signals.js'

const objective = 'Choose the action that minimizes cumulative loss under uncertain readings.'
const report = z.strictObject({ action: z.enum(['a', 'b', 'hedge']), reason: z.string().trim().min(1).max(600) })
const vote = report.extend({ action: z.enum(['a', 'b']) })
const reportFormat = { jsonSchema: z.toJSONSchema(report, { target: 'draft-7', io: 'input' }) }
const voteFormat = { jsonSchema: z.toJSONSchema(vote, { target: 'draft-7', io: 'input' }) }
const sourceIndex = { primary: 0, secondary: 1, handoff: 2 } as const
type Step = 'single' | keyof typeof sourceIndex
type Routing = { model: string; route: OrgRoute }

const modelResponse = z.strictObject({ text: z.string().max(4_000_000), complete: z.boolean(), usage: usageSchema.optional(),
  providerRequestId: z.string().min(1).max(256).optional() })
const callBase = { requestHash: digest, elapsedMs: z.number().int().nonnegative().max(100_000_000_000) }
const captureSchema = z.union([
  z.strictObject({ ...callBase, response: modelResponse }),
  z.strictObject({ ...callBase, failure: inferenceFailureSchema }),
])
type Capture = z.infer<typeof captureSchema>
type Request = ReturnType<ReturnType<typeof describeMeteredRoute>['describe']>['request']
type Dispatch = (slot: string, step: Step, request: Request) => Promise<unknown>
type Reservation = { requestHash: string; limit: Usage }
export type ReorganizationCheckpoint = BenchmarkCheckpoint<Reservation, Capture>

export function openReorganizationCheckpoint(path: string, planHash: string): ReorganizationCheckpoint {
  return new BenchmarkCheckpoint(path, 'live-reorganization-study', planHash, {
    label: 'benchmark', read: candidate => captureSchema.parse(candidate),
    recover: ({ requestHash }) => ({ requestHash, elapsedMs: 0, failure: { kind: 'unconfirmed-dispatch' } }),
  })
}

export function addReorganizationUsage(left: Usage, right: Usage, copies = 1): Usage {
  return {
    inputTokens: left.inputTokens + right.inputTokens * copies, outputTokens: left.outputTokens + right.outputTokens * copies,
    costMicros: left.costMicros + right.costMicros * copies, inferenceCalls: left.inferenceCalls + right.inferenceCalls * copies,
    toolCalls: left.toolCalls + right.toolCalls * copies,
  }
}

function singleRoute(route: OrgRoute) {
  return orgRouteSchema.parse({ ...route, maxInputTokens: 3 * route.maxInputTokens, maxOutputTokens: 3 * route.maxOutputTokens })
}

export function captureReorganizationCalls({ route, model }: Routing, credentials: NodeJS.ProcessEnv, signal: AbortSignal): Dispatch {
  const member = connectMeteredRoute(route, model, credentials)
  const single = connectMeteredRoute(singleRoute(route), model, credentials)
  return async (_slot, step, request) => {
    signal.throwIfAborted()
    const connect = step === 'single' ? single : member
    const call = connect(request.system, request.prompt, request.jsonSchema ? { jsonSchema: request.jsonSchema } : undefined)
    const started = performance.now()
    try {
      const { text, complete, usage, providerRequestId } = await call.execute(signal)
      signal.throwIfAborted()
      return { requestHash: call.requestHash, elapsedMs: Math.round(performance.now() - started), response: { text, complete, usage, providerRequestId } }
    } catch (error) {
      signal.throwIfAborted()
      return { requestHash: call.requestHash, elapsedMs: Math.round(performance.now() - started), failure: meteredFailure(error) }
    }
  }
}

function inputFor(step: Step, observation: ContinuingObservation) {
  if (step === 'single') return observation
  const source = sourceIndex[step]
  return { ...observation, observations: [observation.observations[source]],
    delayedFeedback: observation.delayedFeedback.map(entry => ({ ...entry, readings: [entry.readings[source]] })) }
}

export function reorganizationTrial({ route, model }: Routing, dispatch: Dispatch,
  { signal, budgetStop, checkpoint }: { signal?: AbortSignal; budgetStop?: AbortController; checkpoint?: ReorganizationCheckpoint } = {}) {
  const member = describeMeteredRoute(route, model)
  const extended = describeMeteredRoute(singleRoute(route), model)
  const memberLimit = member.account(route.maxInputTokens, route.maxOutputTokens)
  const singleLimit = extended.account(3 * route.maxInputTokens, 3 * route.maxOutputTokens)
  const panelLimit = addReorganizationUsage({ ...zeroUsage }, memberLimit, 3)
  const captures = new Map<string, Capture>()
  let spent = { ...zeroUsage }

  function request(step: Step, observation: ContinuingObservation) {
    const instruction = step === 'single'
      ? 'Use all available readings and delayed feedback to choose a, b, or hedge.'
      : 'Independently use your assigned reading and delayed feedback to vote for a or b.'
    const system = `${objective} ${instruction} Reply with a JSON object containing action and a concise reason.`
    const descriptor = step === 'single' ? extended : member
    return descriptor.describe(system, JSON.stringify(inputFor(step, observation)),
      route.structuredReports ? step === 'single' ? reportFormat : voteFormat : undefined)
  }

  async function infer(slot: string, step: Step, observation: ContinuingObservation) {
    assert.ok(!captures.has(slot), 'A study call was recorded twice.')
    signal?.throwIfAborted()
    const { requestHash, limit, request: input } = request(step, observation)
    const restored = checkpoint?.reserve(slot, { requestHash, limit })
    const saved = restored ?? captureSchema.parse(await dispatch(slot, step, input))
    assert.equal(saved.requestHash, requestHash, 'A captured request differs from its registered prompt or route.')
    const response = 'response' in saved ? saved.response : undefined
    const measured = response?.usage
    if (measured) {
      const expected = (step === 'single' ? extended : member).account(measured.inputTokens, measured.outputTokens)
      assert.deepEqual(measured, expected, 'Captured inference accounting differs from the registered price and operation.')
    }
    const usage = measured ?? limit
    const over = usageKeys.some(unit => usage[unit] > limit[unit])
    if (!restored) checkpoint?.settle(slot, saved, over)
    if (over) {
      const error = new Error('Measured inference exceeded its reservation.')
      budgetStop?.abort(error)
      throw error
    }
    captures.set(slot, saved)
    spent = addReorganizationUsage(spent, usage)
    let judgment: z.infer<typeof report> | undefined
    let failure: z.infer<typeof inferenceFailureSchema> | undefined = 'failure' in saved ? saved.failure : undefined
    if (response) {
      if (!measured) failure = { kind: 'missing-metering' }
      else if (!response.complete) failure = { kind: 'incomplete-model-output' }
      else {
        try { judgment = (step === 'single' ? report : vote).parse(modelJson(response.text)) }
        catch { failure = { kind: 'invalid-model-output' } }
      }
    }
    return { usage, measured: Boolean(measured), judgment, receipt: { provider: route.id, model, requestHash,
      providerRequestId: response?.providerRequestId, responseHash: response && contentHash(response.text), durationMs: saved.elapsedMs, failure } }
  }

  function charter(consult: boolean) {
    const final = consult ? 'handoff' : 'defer'
    const roles = (['packet', 'primary', 'secondary', final] as const).map(id => ({ id, name: id, family: id,
      kind: id === 'packet' ? 'author' : 'reviewer', model, route: route.id, instruction: objective }))
    return defineOrg({ version: 1, id: 'live-evidence-collective', name: 'Live evidence collective', roles, budget: panelLimit,
      phases: [{ id: 'packet', kind: 'draft', visibility: 'self-only', participants: ['packet'] },
        { id: 'screen', kind: 'review', visibility: 'evidence-only', participants: ['primary', 'secondary'] },
        { id: 'final', kind: 'review', visibility: 'evidence-only', participants: [final] }],
      adjudication: { minimumApprovals: 2, minimumFamilies: 2, requireSupportingEvidence: false } })
  }
  const fixedTwo = charter(false)
  const fixedThree = charter(true)

  async function panel(run: string, observation: ContinuingObservation, alwaysConsult: boolean, reorganization?: ReorganizationPlan) {
    const records: JournalRecord[] = []
    let frame: JournalSnapshot | undefined
    function append(event: OrgEvent) {
      const sequence = records.length + 1
      const record = makeRecord({ version: 1, run, id: 'event-' + sequence, sequence, at: sequence, previous: frame?.head.hash ?? null, event })
      frame = applyRecord(frame, record)
      records.push(record)
    }
    const spec = alwaysConsult ? fixedThree : fixedTwo
    append({ type: 'run.opened', spec, artifact: { ref: 'observation.json', sha256: hashJson(observation) }, objective, reorganization })
    append({ type: 'role.submitted', role: 'packet', submission: { kind: 'claim', text: 'Evaluate whether action a is preferable.', evidence: [] } })
    append({ type: 'phase.closed', phase: 'packet' })
    let measured = 0
    let usable = 0
    async function evaluate(steps: (keyof typeof sourceIndex)[]) {
      for (const role of steps) append({ type: 'budget.reserved', role, id: 'call-' + role, limit: memberLimit })
      const settled = await Promise.allSettled(steps.map(role => infer(`${run}.${role}`, role, observation)))
      return settled.map((call, index) => {
        if (call.status === 'rejected') throw call.reason
        const { usage, measured: metered, judgment, receipt } = call.value
        if (metered) measured++
        if (judgment) usable++
        const verdict = judgment?.action === 'a' ? 'approve' : 'reject'
        append({ type: 'inference.completed', id: 'call-' + steps[index], usage, receipt, accounting: metered ? 'measured' : 'conservative',
          result: judgment ? { kind: 'report', submission: { kind: 'assessment', verdict, text: judgment.reason, evidence: [] } }
            : { kind: 'failure', reason: 'The review had no usable metered vote.' } })
        return { action: judgment?.action, elapsedMs: receipt.durationMs }
      })
    }
    const screen = await evaluate(['primary', 'secondary'])
    const split = screen.some(item => item.action === 'a') && screen.some(item => item.action === 'b')
    const rule = nextReorganization(frame!.state)
    append({ type: 'phase.closed', phase: 'screen', reorganization: rule?.id })
    const handoff = frame!.state.spec.phases[2].participants[0] === 'handoff' ? (await evaluate(['handoff']))[0] : undefined
    if (!handoff) append({ type: 'role.submitted', role: 'defer', submission: { kind: 'assessment', verdict: 'abstain', text: 'Close without an additional vote.', evidence: [] } })
    append({ type: 'phase.closed', phase: 'final' })
    const { state, head } = frame!
    const rejects = state.outcomes.filter(({ outcome }) => outcome.kind === 'assessment' && outcome.verdict === 'reject').length
    const action: ControlAction = state.decision?.verdict === 'approved' ? 'a' : rejects >= 2 ? 'b' : 'hedge'
    const serviceMs = Math.max(...screen.map(item => item.elapsedMs)) + (handoff?.elapsedMs ?? 0)
    return { action, split, switched: Boolean(rule), usage: state.spent, measured, usable, serviceMs, head: head.hash, records }
  }

  async function single(slot: string, observation: ContinuingObservation) {
    const { judgment, usage, measured, receipt } = await infer(slot, 'single', observation)
    return { action: judgment?.action ?? 'hedge', usage, measured: Number(measured), usable: Number(Boolean(judgment)), serviceMs: receipt.durationMs }
  }
  return { fixedTwo, fixedThree, panelLimit, memberLimit, singleLimit, single, panel,
    captures: () => Object.fromEntries([...captures].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)), spent: () => spent }
}
