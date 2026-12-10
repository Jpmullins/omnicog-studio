import { auditReviewLimit } from '../shared/audit-review.js'
import { z } from 'zod'
import { canonicalJson, contentHash, hashJson } from '../kernel/canonical.js'
import { digest, identifier, orgSpecSchema, usageKeys } from '../kernel/spec.js'
import { evidenceSchema } from '../kernel/events.js'
import { replayJournal } from '../kernel/journal.js'
import type { JournalRecord, JournalSnapshot } from '../kernel/journal.js'
import { ancestry, compileSociety, societySchema, verifySocietySafety } from '../shared/institutional-graph.js'
import { institutionProgram, workflowComposition } from '../shared/institution-program.js'
import { checkWorkflowAllocations, compileInstitutionWorkflow } from '../shared/institution-workflow.js'
import { checkInput, organizationCheck } from './org-checks.js'
import { compileReorganization, reorganizationInputSchema } from './org-reorganization.js'

export const institutionAuditLimit = auditReviewLimit
const unitSchema = z.strictObject({ stepId: identifier, runId: identifier, target: identifier, revision: z.number().int().nonnegative(),
  objective: z.string().min(1).max(12000), artifactText: z.string().min(1).max(200000), spec: orgSpecSchema,
  checks: z.array(evidenceSchema).max(128), safetyCertificates: z.array(z.unknown()).max(10000),
  head: digest.nullable(), records: z.array(z.unknown()).max(500000), canceled: z.boolean(), programStepId: identifier.optional(), error: z.string().max(16384).optional() })
export const institutionAuditPayload = z.strictObject({ organization: societySchema,
  workflow: z.strictObject({ previousRunId: z.uuid().optional(), id: z.uuid(), target: identifier, revision: z.number().int().nonnegative(), definition: institutionProgram,
    sourceText: z.string().min(1).max(200000), requestHash: digest, state: z.enum(['running', 'paused', 'interrupted', 'complete', 'canceling', 'canceled', 'blocked']),
    startedAt: z.string().max(100), error: z.string().max(16384).optional(), composition: workflowComposition.optional(),
    steps: z.array(z.strictObject({ id: identifier, runId: identifier, skipped: z.string().max(16384).optional() })).min(1).max(256) }),
  units: z.array(unitSchema).min(1).max(256) })
export type InstitutionAuditPayload = z.infer<typeof institutionAuditPayload>
const envelopeSchema = z.strictObject({ format: z.literal('merocosm-institution-workflow-audit'), version: z.literal(1), hash: digest, payload: institutionAuditPayload })
function requireMatch(actual: unknown, expected: unknown, message: string) { if (hashJson(actual) !== hashJson(expected)) throw new Error(message) }

export function createInstitutionAudit(payload: InstitutionAuditPayload) {
  const normalized = institutionAuditPayload.parse(payload)
  const envelope = { format: 'merocosm-institution-workflow-audit' as const, version: 1 as const, hash: hashJson(normalized), payload: normalized }
  const text = canonicalJson(envelope) + '\n'
  if (Buffer.byteLength(text) > institutionAuditLimit) throw new Error('This workflow audit exceeds 64 MiB. Export individual unit journals instead.')
  const verification = verifyInstitutionAudit(text)
  return { text, hash: envelope.hash, verification }
}

/** Offline structural and journal verification. A separately trusted hash is needed to pin provenance. */
export function inspectInstitutionAudit(text: string, expectedHash?: string) {
  if (Buffer.byteLength(text) > institutionAuditLimit) throw new Error('The workflow audit exceeds 64 MiB.')
  const raw = JSON.parse(text), envelope = envelopeSchema.parse(raw)
  if (canonicalJson(raw.payload) !== canonicalJson(envelope.payload)) throw new Error('The audit payload is not canonical or contains unsupported fields.')
  if (hashJson(envelope.payload) !== envelope.hash) throw new Error('The workflow audit content hash does not match.')
  if (expectedHash !== undefined && digest.parse(expectedHash) !== envelope.hash) throw new Error('The workflow audit differs from the separately pinned hash.')
  const { organization, workflow, units } = envelope.payload
  const owner = organization.nodes.find(node => node.id === workflow.target)
  if (!owner?.program || workflow.revision !== organization.revision) throw new Error('The launch-time organization revision is missing or inconsistent.')
  const compiledWorkflow = compileInstitutionWorkflow(organization, workflow.target)
  requireMatch(workflow.definition, compiledWorkflow.definition, 'The workflow differs from its launch-time definition.')
  requireMatch(workflow.composition ?? null, compiledWorkflow.composition ?? null, 'The workflow hierarchy differs from its launch-time configuration.')
  if (workflow.requestHash !== hashJson({ target: workflow.target, definition: workflow.definition, ...(workflow.composition && { composition: workflow.composition }), artifactText: workflow.sourceText })) throw new Error('The workflow request does not match its pinned source and definition.')
  const programHash = hashJson({ id: workflow.id, target: workflow.target, revision: workflow.revision, definition: workflow.definition, ...(workflow.composition && { composition: workflow.composition }), sourceHash: contentHash(workflow.sourceText) })
  const definitions = new Map(workflow.definition.steps.map(step => [step.id, step])), entries = new Map(workflow.steps.map(step => [step.id, step]))
  const byStep = new Map(units.map(unit => [unit.stepId, unit]))
  if (definitions.size !== units.length || workflow.steps.length !== units.length || entries.size !== units.length || byStep.size !== units.length || new Set(units.map(unit => unit.runId)).size !== units.length) throw new Error('The audit must contain exactly one distinct run for every workflow step.')
  const snapshots = new Map<string, JournalSnapshot>()
  const allocations = new Map<string, typeof units[number]['spec']['budget']>()
  const results = []
  for (const unit of units) {
    const step = definitions.get(unit.stepId), entry = entries.get(unit.stepId)
    if (unit.programStepId && unit.programStepId !== unit.stepId) throw new Error('A unit belongs to a different journal-bound workflow step.')
    if (!step || !entry || entry.runId !== unit.runId || step.target !== unit.target || step.objective !== unit.objective || unit.revision !== organization.revision) throw new Error('A unit does not match its workflow step.')
    if (!ancestry(organization, unit.target).some(node => node.id === workflow.target)) throw new Error('A workflow unit is outside its launch-time owner.')
    const bindings = new Map<string, { id: string; model: string; kind: string }>()
    for (const role of unit.spec.roles) {
      const previous = bindings.get(role.route)
      if (previous && previous.model !== role.model) throw new Error('A captured route has inconsistent model bindings.')
      bindings.set(role.route, { id: role.route, model: role.model, kind: 'compatible' })
    }
    const compiled = compileSociety(organization, unit.target, [...bindings.values()])
    if (usageKeys.some(key => unit.spec.budget[key] > compiled.budget[key])) throw new Error('A unit exceeds its launch-time allocation.')
    requireMatch({ ...unit.spec, budget: compiled.budget }, compiled, 'A unit specification differs from the launch-time governing and communication rules.')
    if (step.budget) requireMatch(unit.spec.budget, step.budget, 'A unit differs from its explicit workflow allocation.')
    const scopes = new Set([unit.target, ...unit.spec.roles.map(role => role.id)].flatMap(id => ancestry(organization, id).filter(node => node.budget).map(node => node.id)))
    for (const scope of scopes) { const sum = allocations.get(scope) ?? { inputTokens: 0, outputTokens: 0, inferenceCalls: 0, toolCalls: 0, costMicros: 0 };for (const key of usageKeys) sum[key] += unit.spec.budget[key];allocations.set(scope, sum) }
    const safety = verifySocietySafety(organization, unit.target, unit.spec.roles.map(role => role.id))
    requireMatch(unit.safetyCertificates, safety, 'A unit safety certificate differs from its launch-time model.')
    const checks = checkInput({ ref: `society:${organization.id}:${organization.revision}`, sha256: contentHash(workflow.sourceText) }, workflow.sourceText, step.checks.map(check => organizationCheck.parse(check)))
    requireMatch(unit.checks, checks, 'A unit input check could not be independently reproduced.')
    if (!unit.records.length) {
      if (unit.head !== null) throw new Error('A unit claims a journal head without a journal.')
      results.push({ step: unit.stepId, run: unit.runId, status: 'not-started', controllerCanceled: unit.canceled, skipped: entry.skipped })
      continue
    }
    if (!unit.head) throw new Error('A started unit needs its pinned journal head.')
    const snapshot = replayJournal(unit.records, unit.head)
    // replayJournal has validated every record before this typed view is used.
    const records = unit.records as JournalRecord[], opening = records[0].event
    if (snapshot.head.run !== unit.runId || opening.type !== 'run.opened') throw new Error('The unit journal has another identity or no opening event.')
    requireMatch(opening.spec, unit.spec, 'The journal opened with another unit specification.')
    requireMatch(opening.artifact, { ref: `society:${organization.id}:${organization.revision}`, sha256: contentHash(unit.artifactText) }, 'The unit source does not match its journal pin.')
    if (opening.objective !== unit.objective || opening.configurationHash !== hashJson({ society: organization.id, revision: organization.revision, target: unit.target, spec: unit.spec,
      safetyCertificates: safety.length ? safety : undefined, programId: workflow.id, programHash, programStepId: unit.programStepId })) throw new Error('The journal is not bound to this workflow configuration.')
    const adaptive = organization.nodes.find(node => node.id === unit.target)?.kernel?.reorganization
    const expectedReorganization = adaptive ? compileReorganization(unit.spec, reorganizationInputSchema.parse(adaptive), new Set(unit.spec.roles.map(role => role.route))) : undefined
    requireMatch(opening.reorganization ?? null, expectedReorganization ?? null, 'The journal adaptive charter does not match its launch configuration.')
    const recordedChecks = unit.records.flatMap(record => { const event = (record as { event: { type: string; receipt?: unknown } }).event;return event.type === 'input.checked' ? [event.receipt] : [] })
    requireMatch(recordedChecks, checks.slice(0, recordedChecks.length), 'The journal checked receipts differ from the reproduced input checks.')
    if (recordedChecks.length !== checks.length && (snapshot.state.outcomes.length || snapshot.state.reservations.size || snapshot.state.status !== 'running')) throw new Error('A unit performed work before recording its configured input checks.')
    snapshots.set(unit.stepId, snapshot)
    results.push({ step: unit.stepId, run: unit.runId, status: snapshot.state.status, stepBinding: unit.programStepId ? 'journal' : 'legacy-controller-mapping', head: snapshot.head.hash, decision: snapshot.state.decision, spent: snapshot.state.spent })
  }
  for (const [scope, allocated] of allocations) { const limit = organization.nodes.find(node => node.id === scope)!.budget!;if (usageKeys.some(key => allocated[key] > limit[key])) throw new Error('The workflow exceeds a shared launch-time allocation.') }
  checkWorkflowAllocations(workflow.composition, new Map(units.map(unit => [unit.stepId, unit.spec.budget])))
  for (const unit of units) {
    const step = definitions.get(unit.stepId)!
    const shared = step.after.filter(edge => edge.share !== 'none')
    const handoffs = shared.map(edge => {
      const prior = byStep.get(edge.step)!
      const from = new Set(ancestry(organization, prior.target).map(node => node.id)), to = new Set(ancestry(organization, unit.target).map(node => node.id))
      if (!organization.links.some(link => link.kind === 'communicates' && from.has(link.from) && to.has(link.to))) throw new Error('A workflow handoff has no launch-time disclosure authorization.')
      if (!unit.records.length) return undefined
      const envelopeInput = JSON.parse(unit.artifactText)
      const supplied = envelopeInput.handoffs?.find((handoff: { step?: string }) => handoff.step === edge.step)
      const index = prior.records.findIndex(record => (record as { hash: string }).hash === supplied?.journalHead)
      if (index < 0) throw new Error('A handoff references an absent upstream journal head.')
      const state = replayJournal(prior.records.slice(0, index + 1), supplied.journalHead).state
      if (state.status !== 'complete' || edge.require === 'approved' && state.decision?.verdict !== 'approved') throw new Error('A handoff did not meet its upstream decision gate.')
      return { step: edge.step, run: prior.runId, journalHead: supplied.journalHead, artifactHash: contentHash(prior.artifactText), objective: prior.objective, decision: state.decision,
        ...(edge.share === 'reports' && { reports: state.outcomes.map(outcome => ({ phase: outcome.phase, role: outcome.role, outcome: outcome.outcome })) }) }
    })
    if (!unit.records.length) continue
    if (entries.get(unit.stepId)!.skipped) throw new Error('A skipped workflow unit nevertheless has execution history.')
    for (const edge of step.after) {
      const previous = snapshots.get(edge.step)
      if (!previous || previous.state.status !== 'complete' || edge.require === 'approved' && previous.state.decision?.verdict !== 'approved') throw new Error('A started unit bypassed its dependency gate.')
      if ((unit.records[0] as { at: number }).at < previous.head.at) throw new Error('A unit started before its upstream completion.')
    }
    const expectedText = shared.length ? JSON.stringify({ source: { sha256: contentHash(workflow.sourceText), text: workflow.sourceText }, handoffs }) : workflow.sourceText
    if (unit.artifactText !== expectedText) throw new Error('The unit source contains missing, altered, or unauthorized handoff material.')
  }
  const verification = { hash: envelope.hash, externallyPinned: expectedHash !== undefined, organization: organization.name, workflow: workflow.definition.name, controllerState: workflow.state, units: results,
    limits: 'Verifies the saved configuration, reproducible source checks, dependency gates, authorized handoffs and journal accounting. Other concurrent workflows and actual provider billing are outside this export. A separately trusted hash pins this export; self-consistency alone does not authenticate its author. Unstarted or skipped units have controller metadata, not execution proof.' }
  return { verification, payload: envelope.payload }
}

export function verifyInstitutionAudit(text: string, expectedHash?: string) { return inspectInstitutionAudit(text, expectedHash).verification }
