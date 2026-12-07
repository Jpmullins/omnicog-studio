import { randomUUID } from 'node:crypto'
import { meteredFailure, meteredRouteUnavailable, modelJson } from '../daemon/providers.js'
import { contentHash, hashJson } from '../kernel/canonical.js'
import { submissionSchema } from '../kernel/events.js'
import type { CompilationReceipt, EvidenceReceipt, InferenceReceipt, MemoryFact, OrgEvent, ReorganizationPlan } from '../kernel/events.js'
import type { JournalSnapshot } from '../kernel/journal.js'
import { canReserve, nextViabilityPause, peerView } from '../kernel/reducer.js'
import { nextReorganization } from '../kernel/reorganization.js'
import { digest, usageSchema, zeroUsage } from '../kernel/spec.js'
import type { ArtifactPin, OrgRole, OrgSpec, Usage } from '../kernel/spec.js'
import { orgExecutionLeaseMs, type OrgLedger } from './org-ledger.js'
import { InputAllowanceError } from './resource-readiness.js'

type ModelOutput = {
  usage?: Usage
  text: string
  complete: boolean
  providerRequestId?: string
  executor?: InferenceReceipt['executor']
  reasoningTokens?: number
  cachedTokens?: number
}
export type ModelCall = {
  requestHash: string
  limit: Usage
  execute(signal: AbortSignal): Promise<ModelOutput>
}
export type RoleInput = ReturnType<typeof peerView> & { artifactText: string }
export type ModelRouter = (role: OrgRole, input: RoleInput) => ModelCall
type InferenceFinished = Extract<OrgEvent, { type: 'inference.completed' }>

export type RunOptions = {
  run: string
  spec: OrgSpec
  artifact: ArtifactPin
  artifactText: string
  objective: string
  configurationHash?: string
  compilation?: CompilationReceipt
  reorganization?: ReorganizationPlan
  memory?: readonly MemoryFact[]
  evidence?: readonly EvidenceReceipt[]
  checks?: readonly EvidenceReceipt[]
  concurrency: number
  models: ModelRouter
  resume?: boolean
  finishUnconfirmedAssignments?: boolean
  signal?: AbortSignal
}

const unconfirmedResult = { kind: 'failure', reason: 'The assignment ended without a confirmed model response.' } as const

export async function runOrganization(ledger: OrgLedger, options: RunOptions): Promise<JournalSnapshot> {
  if (contentHash(options.artifactText) !== options.artifact.sha256) throw new Error('The input does not match the pinned artifact digest.')
  const concurrency = options.concurrency
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 64) throw new Error('Choose between 1 and 64 concurrent assignments.')
  options.signal?.throwIfAborted()
  const owner = randomUUID()
  if (!ledger.acquire(options.run, owner)) throw new Error('Another executor is running this organization.')
  const controller = new AbortController()
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal
  const heartbeat = setInterval(() => {
    try {
      if (!ledger.renew(options.run, owner)) controller.abort(new Error('The organization execution lease expired.'))
    } catch (error) {
      controller.abort(error)
    }
  }, orgExecutionLeaseMs / 4)
  heartbeat.unref()

  let current: JournalSnapshot | undefined
  const get = () => current!
  const commit = (event: OrgEvent) => {
    ledger.append({ run: options.run, owner, command: randomUUID(), expectedHead: current?.head.hash ?? null, event })
    current = ledger.load(options.run)
    if (current?.state.status === 'budget-breached') controller.abort(new Error('Measured usage exceeded its reservation.'))
  }

  async function execute(role: OrgRole, call: ModelCall, request: string) {
    const started = performance.now()
    let response: ModelOutput | undefined
    let accounting: InferenceFinished['accounting'] = 'conservative'
    let usage = call.limit
    let failure: InferenceReceipt['failure']
    let result: InferenceFinished['result'] = { kind: 'failure', reason: 'The model call did not provide a usable response.' }
    if (signal.aborted) {
      accounting = 'unstarted'
      usage = { ...zeroUsage }
      result = { kind: 'interrupted' }
      failure = { kind: 'interrupted' }
    } else {
      try {
        response = await call.execute(signal)
        const measured = usageSchema.safeParse(response.usage)
        if (measured.success && measured.data.inferenceCalls === 1 && measured.data.toolCalls === 0) {
          accounting = 'measured'
          usage = measured.data
        }
        if (signal.aborted && !options.finishUnconfirmedAssignments) {
          result = { kind: 'interrupted' }
          failure = { kind: 'interrupted' }
        } else if (accounting === 'conservative') {
          result = { kind: 'failure', reason: 'The model route did not report usable token accounting.' }
          failure = { kind: 'missing-metering' }
        } else if (response.complete) {
          const submission = submissionSchema.parse(modelJson(response.text))
          result = { kind: 'report', submission }
        } else failure = { kind: 'incomplete-model-output' }
      } catch (error) {
        if (signal.aborted) {
          if (options.finishUnconfirmedAssignments) {
            result = unconfirmedResult
            failure = { kind: 'unconfirmed-dispatch' }
          } else {
            result = { kind: 'interrupted' }
            failure = { kind: 'interrupted' }
          }
        } else if (response) failure = { kind: 'invalid-model-output' }
        else {
          failure = meteredFailure(error)
          const unavailable = meteredRouteUnavailable(error)
          if (unavailable) result = { kind: 'failure', unavailable, reason: 'The assigned model route was unavailable.' }
        }
      }
    }
    const receipt: InferenceReceipt = {
      provider: role.route, model: role.model, requestHash: call.requestHash,
      providerRequestId: response?.providerRequestId, responseHash: response && contentHash(response.text),
      executor: response?.executor, failure,
      durationMs: Math.round(performance.now() - started), reasoningTokens: response?.reasoningTokens, cachedTokens: response?.cachedTokens,
    }
    commit({ type: 'inference.completed', id: request, accounting, usage, receipt, result })
  }

  try {
    current = ledger.load(options.run)
    if (current) {
      if (!options.resume) throw new Error('This run already exists. Resume it explicitly or choose a new run ID.')
      if (current.state.forkMode && current.head.sequence <= current.state.forkedFrom!.sequence) {
        throw new Error('Record the fork configuration before resuming the captured run.')
      }
      if (current.state.configurationSpecHash !== hashJson(options.spec) || hashJson(current.state.artifact) !== hashJson(options.artifact)
        || current.state.objective !== options.objective.trim() || current.state.configurationHash !== options.configurationHash
        || hashJson(current.state.compilation ?? null) !== hashJson(options.compilation ?? null)
        || hashJson(current.state.reorganization ?? null) !== hashJson(options.reorganization ?? null)
        || hashJson(current.state.memory ?? []) !== hashJson(options.memory ?? [])) {
        throw new Error('The run configuration or artifact differs from its original input.')
      }
    } else {
      if (options.resume) throw new Error('There is no saved run to resume.')
      commit({ type: 'run.opened', spec: options.spec, artifact: options.artifact, objective: options.objective,
        configurationHash: options.configurationHash, compilation: options.compilation, reorganization: options.reorganization,
        memory: options.memory && [...options.memory] })
    }
    for (const receipt of options.evidence ?? []) {
      const prior = get().state.evidence.get(receipt.id)
      if (prior && (prior.role !== undefined || prior.checked || hashJson(prior.receipt) !== hashJson(receipt))) {
        throw new Error('The input evidence differs from the recorded receipt.')
      }
      if (!prior) commit({ type: 'evidence.recorded', receipt })
    }
    for (const receipt of options.checks ?? []) {
      const prior = get().state.evidence.get(receipt.id)
      if (prior && (!prior.checked || hashJson(prior.receipt) !== hashJson(receipt))) throw new Error('The check differs from the recorded receipt.')
      if (!prior) commit({ type: 'input.checked', receipt })
    }
    for (const [id, reservation] of get().state.reservations) {
      if (reservation.settled) continue
      if (!options.finishUnconfirmedAssignments) {
        commit({ type: 'budget.settled', id, accounting: 'conservative', usage: reservation.limit })
        continue
      }
      const role = get().state.spec.roles.find(item => item.id === reservation.role)
      if (!role || !reservation.requestHash) throw new Error('The interrupted assignment has no pinned model request.')
      commit({ type: 'inference.completed', id, accounting: 'conservative', usage: reservation.limit,
        receipt: { provider: role.route, model: role.model, requestHash: reservation.requestHash, durationMs: 0, failure: { kind: 'unconfirmed-dispatch' } },
        result: unconfirmedResult })
    }
    if (get().state.status === 'paused') commit({ type: 'run.resumed' })

    while (get().state.status === 'running' && !signal.aborted) {
      const state = get().state
      const pause = nextViabilityPause(state)
      if (pause) {
        commit({ type: 'viability.paused', ...pause })
        break
      }
      const phase = state.spec.phases[state.phase]
      const finished = new Set(state.outcomes.filter(outcome => outcome.phase === state.phase).map(outcome => outcome.role))
      const ready = phase.participants.filter(id => !finished.has(id))
      if (ready.length === 0) {
        commit({ type: 'phase.closed', phase: phase.id, reorganization: nextReorganization(state)?.id })
        continue
      }

      const active: Promise<void>[] = []
      let preparing: OrgRole | undefined
      try {
        for (const id of ready) {
          if (active.length >= concurrency || signal.aborted) break
          const role = state.spec.roles.find(role => role.id === id)!
          preparing = role
          const call = options.models(role, { ...peerView(get().state, id), artifactText: options.artifactText })
          const limit = usageSchema.parse(call.limit)
          digest.parse(call.requestHash)
          if (limit.inferenceCalls !== 1 || limit.toolCalls !== 0) throw new Error('The model route must reserve exactly one inference call.')
          if (!canReserve(get().state, limit)) {
            if (active.length === 0) {
              commit({ type: 'role.failed', role: id, reason: 'The model call exceeds the remaining budget.' })
              if (nextViabilityPause(get().state)) break
            }
            continue
          }
          const request = randomUUID()
          commit({ type: 'budget.reserved', id: request, role: id, limit,
            ...(options.finishUnconfirmedAssignments && { requestHash: call.requestHash }) })
          active.push(execute(role, call, request))
        }
      } catch (error) {
        if (error instanceof InputAllowanceError) {
          // Earlier calls in this batch are already dispatched. Preserve their
          // receipts and settle reservations before recording the local pause.
          const settled = await Promise.allSettled(active)
          const failed = settled.find(item => item.status === 'rejected')
          if (failed) throw failed.reason
          const message = `${preparing!.name}: ${error.message}`
          if (get().state.status === 'running') commit({ type: 'run.paused', reason: message })
          throw new Error(message)
        }
        controller.abort(error)
        await Promise.allSettled(active)
        throw error
      }
      const result = await Promise.allSettled(active)
      const failed = result.find(item => item.status === 'rejected')
      if (failed) throw failed.reason
    }
    if (get().state.status === 'running' && signal.aborted) {
      if (controller.signal.aborted) controller.signal.throwIfAborted()
      commit({ type: 'run.paused', reason: 'Execution was interrupted.' })
    }
    return get()
  } finally {
    clearInterval(heartbeat)
    ledger.release(options.run, owner)
  }
}
