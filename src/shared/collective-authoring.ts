import { z } from 'zod'
import type { EpistemicFormula, InstitutionalEffect, Json, Manifest, MemberSelector, RunStatus } from "@merocosm/core/sdk/collective"
import type { CollectivePackage, WorldFixtureReceipt } from "@merocosm/core/sdk/collective-package"
export type { CollectivePackage } from "@merocosm/core/sdk/collective-package"

export const collectiveId = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,95}$/)
export const collectiveDigest = z.string().regex(/^[a-f0-9]{64}$/)
const jsonValue = z.json()
const namedData = z.record(collectiveId, jsonValue)
const instruction = z.string().trim().min(1).max(4000)
const ids = z.array(collectiveId)
const references = ids.max(48)
const resultValue = z.strictObject({ node: collectiveId, value: jsonValue })
const signalValue = z.strictObject({ name: collectiveId, value: jsonValue })
const sides = z.array(z.enum(['source', 'target'])).max(2)
const scope = z.strictObject({
  readRecords: ids.optional(), writeRecords: ids.optional(),
  readAccounts: ids.optional(), debitAccounts: ids.optional(), creditAccounts: ids.optional(),
  readReservations: ids.optional(), manageReservations: ids.optional(),
})
const institution = z.strictObject({
  records: namedData.optional(),
  accounts: z.record(collectiveId, z.strictObject({ asset: collectiveId, units: z.int().nonnegative() })).optional(),
})
const effect = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('setRecord'), record: collectiveId, value: jsonValue }),
  z.strictObject({ kind: z.literal('transfer'), from: collectiveId, to: collectiveId, units: z.int().nonnegative() }),
  z.strictObject({ kind: z.literal('reserve'), reservation: collectiveId, from: collectiveId, units: z.int().nonnegative() }),
  z.strictObject({ kind: z.literal('releaseReservation'), reservation: collectiveId, from: collectiveId }),
  z.strictObject({ kind: z.literal('settleReservation'), reservation: collectiveId, from: collectiveId, to: collectiveId, units: z.int().nonnegative() }),
]) satisfies z.ZodType<InstitutionalEffect>
const appointmentNomination = z.strictObject({ participantId: collectiveId, expectedRevision: z.int() })
function memberSelector(role?: z.ZodType<string>): z.ZodType<MemberSelector> {
  const selector: z.ZodType<MemberSelector> = z.lazy(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('activeMember') }),
    z.strictObject({ kind: z.enum(['all', 'any']), selectors: z.array(selector).min(1) }),
    z.strictObject({ kind: z.literal('not'), selector }),
    ...(role ? [z.strictObject({ kind: z.literal('role'), role })] : []),
  ]))
  return selector
}
const selector = memberSelector(collectiveId)
const formula: z.ZodType<EpistemicFormula> = z.lazy(() => z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('atom'), name: collectiveId }),
  z.strictObject({ op: z.literal('not'), value: formula }),
  z.strictObject({ op: z.enum(['and', 'or']), values: z.array(formula) }),
  z.strictObject({ op: z.literal('knows'), agent: collectiveId, value: formula }),
  z.strictObject({ op: z.enum(['everyone', 'distributed', 'common']), agents: ids, value: formula }),
]))
const appointmentAuthority = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('mechanism'), node: collectiveId }),
  z.strictObject({ kind: z.literal('matching'), gate: collectiveId,
    candidateSide: z.enum(['proposer', 'receiver']), counterparty: collectiveId }),
])
const channelRouting = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('broadcast') }),
  z.strictObject({ kind: z.literal('direct'), requiredRelationships: z.array(z.strictObject({
    relationshipType: collectiveId, direction: z.enum(['senderToRecipient', 'recipientToSender']),
  })).max(16).optional() }),
])
const additionalPolicies = z.strictObject({ protocols: namedData.optional(), commitmentTypes: namedData.optional(),
  commitmentAccounts: namedData.optional(), procurements: namedData.optional(),
  workCommitments: z.record(collectiveId, collectiveId).optional() })
export type CollectivePolicyFamily = keyof typeof additionalPolicies.shape

const deploymentDesign = z.strictObject({
  roles: z.array(z.strictObject({ id: collectiveId, actors: references })).max(48),
  relationshipTypes: z.array(z.strictObject({ id: collectiveId, source: selector, target: selector,
    readers: sides, editors: sides.optional() })).max(48).optional(),
  channels: z.array(z.strictObject({ id: collectiveId, senders: selector, audience: selector,
    routing: channelRouting, discloseSender: z.boolean(),
    messages: z.array(z.strictObject({ id: collectiveId, schema: jsonValue })).min(1).max(32) })).max(48).optional(),
  appointments: z.array(z.strictObject({ id: collectiveId, node: collectiveId, candidates: selector,
    authority: appointmentAuthority, addRoles: references.optional(), removeRoles: references.optional() })).max(48).optional(),
  additionalPolicies: additionalPolicies.optional(),
})

export const collectiveDesign = z.strictObject({
  id: collectiveId,
  title: z.string().trim().min(1).max(120),
  institution: institution.optional(),
  deployment: deploymentDesign.optional(),
  actors: z.array(z.strictObject({ id: collectiveId, capabilities: references.optional() })).max(48),
  collectives: z.array(z.strictObject({ id: collectiveId, members: z.array(z.strictObject({
    kind: z.enum(['actor', 'collective']), id: collectiveId,
  })).max(48) })).max(48),
  nodes: z.array(z.strictObject({
    id: collectiveId,
    dependencies: references,
    action: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('input') }),
      z.strictObject({ kind: z.literal('constant'), value: jsonValue }),
      z.strictObject({ kind: z.literal('collect') }),
      z.strictObject({ kind: z.literal('wait'), signal: collectiveId }),
      z.strictObject({ kind: z.literal('decide'), collective: collectiveId, quorum: z.number().int().positive(), approvals: z.number().int().positive() }),
      z.strictObject({ kind: z.literal('requireApproval'), decision: collectiveId }),
      z.strictObject({ kind: z.literal('epistemicCheck'), model: collectiveId, formula }),
      z.strictObject({ kind: z.literal('requireKnowledge'), assessment: collectiveId }),
      z.strictObject({ kind: z.literal('bayesianCheck'), evaluation: collectiveId }),
      z.strictObject({ kind: z.literal('requireBayesianAction'), assessment: collectiveId, action: collectiveId }),
      z.strictObject({ kind: z.literal('robustBayesianCheck'), evaluation: collectiveId }),
      z.strictObject({ kind: z.literal('requireRobustBayesianAction'), assessment: collectiveId, action: collectiveId }),
      z.strictObject({ kind: z.literal('gameCheck'), problem: collectiveId }),
      z.strictObject({ kind: z.literal('requireWinningMove'), assessment: collectiveId, proposal: collectiveId.optional() }),
      z.strictObject({ kind: z.literal('matchingCheck'), problem: collectiveId }),
      z.strictObject({ kind: z.literal('requireMatch'), assessment: collectiveId, pair: collectiveId }),
      z.strictObject({ kind: z.literal('appointMember'), policyId: collectiveId, nominationNodeId: collectiveId }),
      z.strictObject({ kind: z.literal('applyMechanism'), actor: collectiveId, capability: collectiveId,
        instruction, scope, parameters: jsonValue.optional(), implementation: z.literal('rust').optional() }),
      z.strictObject({ kind: z.literal('work'), actor: collectiveId, capability: collectiveId, instruction }),
    ]),
  })).min(1).max(48),
  output: collectiveId,
  fixture: z.strictObject({
    input: jsonValue,
    work: z.array(resultValue).max(48),
    signals: z.array(signalValue).max(48),
    members: z.array(z.strictObject({ id: collectiveId, roles: references })).max(48).optional(),
    workers: z.array(z.strictObject({ actor: collectiveId, participant: collectiveId })).max(48).optional(),
    relationships: z.array(z.strictObject({ id: collectiveId, relationshipType: collectiveId, source: collectiveId,
      target: collectiveId, terms: jsonValue })).max(48).optional(),
    expectedRoles: z.array(z.strictObject({ member: collectiveId, roles: references })).max(48).optional(),
    expect: z.discriminatedUnion('status', [
      z.strictObject({ status: z.literal('completed'), output: jsonValue }),
      z.strictObject({ status: z.literal('failed'), node: collectiveId }),
    ]),
  }),
})

export type CollectiveDesign = z.infer<typeof collectiveDesign>

export const collectiveGraphDraft = collectiveDesign.omit({ deployment: true, fixture: true }).extend({
  useDeployment: z.boolean().optional(),
  useWorlds: z.boolean().optional(),
})

export const collectiveWorldFixtureExpectation = z.strictObject({
  state: jsonValue, status: z.enum(['open', 'finished']),
  observations: z.record(collectiveId, namedData).optional(), feedback: z.record(collectiveId, namedData).optional(),
})
export const collectiveWorldFixtures = z.array(z.strictObject({
  id: collectiveId, seed: collectiveDigest.optional(), scenario: jsonValue, initial: collectiveWorldFixtureExpectation,
  steps: z.array(z.strictObject({ moves: z.array(z.strictObject({ participantId: collectiveId, seat: collectiveId,
    opportunity: collectiveId, action: collectiveId, payload: jsonValue })).max(48), expect: collectiveWorldFixtureExpectation })).max(24),
})).min(1).max(12)

export const collectiveBuildRequest = z.strictObject({
  title: z.string().trim().min(1).max(120).optional(),
  previousId: z.uuid().optional(),
  fixtureOutput: jsonValue.optional(),
  mechanisms: z.literal('rust').optional(),
  worlds: z.union([z.literal(true), z.strictObject({
    brief: instruction,
    observationSchemas: z.record(collectiveId, namedData).optional(),
    fixtures: z.record(collectiveId, collectiveWorldFixtures).optional(),
    revise: z.strictObject({
      evaluators: z.array(collectiveId).min(1).max(8),
      comparisons: z.array(collectiveDigest).max(16).optional(),
    }).optional(),
  })]).optional(),
})
export type CollectiveBuildRequest = z.infer<typeof collectiveBuildRequest>

const namedSchema = z.array(z.strictObject({ id: collectiveId, schema: jsonValue })).max(128)
export const collectiveWorldDraft = z.strictObject({
  id: collectiveId,
  behavior: instruction,
  maxFrames: z.int().positive().max(1_000_000),
  scenarioSchema: jsonValue,
  stateSchema: jsonValue,
  actions: namedSchema,
  observations: namedSchema,
  feedback: namedSchema,
  seats: z.array(z.strictObject({ id: collectiveId, members: selector })).min(1).max(48),
})

export function suppliesAppointmentNomination(manifest: Manifest, id: string) {
  return Object.values(manifest.graph.nodes).some(({ action }) => action.kind === 'appointMember' && action.nomination === id)
}

export function collectiveMechanismResult(manifest: Manifest, id: string): z.ZodType<Json> {
  const output = suppliesAppointmentNomination(manifest, id) ? appointmentNomination : jsonValue
  return z.strictObject({ effects: z.array(effect), output })
}

export function collectiveExecutionFixtureDraft(manifest: Manifest, draftInput = true) {
  const work: [string, z.ZodType<Json>][] = []
  const signals: [string, typeof jsonValue][] = []
  for (const [id, { action }] of Object.entries(manifest.graph.nodes)) {
    if (action.kind === 'applyMechanism') {
      work.push([id, collectiveMechanismResult(manifest, id)])
    } else if (action.kind === 'work') {
      work.push([id, suppliesAppointmentNomination(manifest, id) ? appointmentNomination : jsonValue])
    } else if (action.kind === 'wait') {
      signals.push([action.signal, jsonValue])
    }
  }
  return z.strictObject({
    ...(draftInput && { input: jsonValue }), work: z.strictObject(Object.fromEntries(work)), signals: z.strictObject(Object.fromEntries(signals)),
    expect: collectiveDesign.shape.fixture.shape.expect,
  })
}

export function collectiveRoleDraftGrammar(manifest: Manifest) {
  const actors = Object.keys(manifest.actors ?? {})
  const policies = Object.values(manifest.graph.nodes).flatMap(({ action }) => action.kind === 'appointMember' ? [action.policy] : [])
  const workers = new Set(Object.values(manifest.graph.nodes).flatMap(({ action }) => {
    if (action.kind === 'work') return [action.actor]
    if (action.kind === 'applyMechanism') return [action.mechanism.actor]
    return []
  }))
  const actorRoles = z.strictObject(Object.fromEntries(actors.map(actor => [actor,
    workers.has(actor) ? references.min(1) : references.optional(),
  ])))
  const appointmentEffects = z.strictObject(Object.fromEntries(policies.map(policy => [policy, z.enum(['add', 'remove']).optional()])))
  const role = deploymentDesign.shape.roles.element.omit({ actors: true }).extend({
    initialMembers: references.optional(), appointmentEffects: appointmentEffects.optional(),
  })
  return z.strictObject({ actorRoles, roles: z.array(role).max(48), unassignedMembers: references.optional(),
    additionalPolicyFamilies: z.array(additionalPolicies.keyof()).max(5).optional() })
}

export function collectiveRoleChangeDraftGrammar(roleIds: string[]) {
  const roles = roleIds.length ? z.array(z.enum(roleIds)).max(48) : references.max(0)
  return z.strictObject({ addRoles: roles, removeRoles: roles })
}

export function collectiveDeploymentDraftGrammar(manifest: Manifest, roleIds: string[], memberIds: string[],
  families: CollectivePolicyFamily[] = [], actors = Object.keys(manifest.actors ?? {})) {
  const role = roleIds.length ? z.enum(roleIds) : undefined
  const roles = role ? z.array(role).max(48) : references.max(0)
  const selector = memberSelector(role)
  const appointment = deploymentDesign.shape.appointments.unwrap().element.omit({ addRoles: true, removeRoles: true })
  const nodes = manifest.graph.nodes
  const bindings = []
  for (const [node, { action, dependencies }] of Object.entries(nodes)) {
    if (action.kind !== 'appointMember') continue
    const authority = []
    if (nodes[action.nomination].action.kind === 'applyMechanism') {
      authority.push(appointmentAuthority.options[0].extend({ node: z.literal(action.nomination) }))
    }
    const gates = (dependencies ?? []).filter(id => nodes[id].action.kind === 'requireMatch')
    if (gates.length) authority.push(appointmentAuthority.options[1].extend({ gate: z.enum(gates) }))
    const [first, ...rest] = authority
    if (!first) throw new Error('Appointment node ' + node + ' needs a mechanism nomination or a matching dependency.')
    bindings.push(appointment.extend({ id: z.literal(action.policy), node: z.literal(node),
      candidates: selector,
      authority: rest.length ? z.union([first, ...rest]) : first }))
  }
  const [firstBinding, ...remainingBindings] = bindings
  const relationship = deploymentDesign.shape.relationshipTypes.unwrap().element.extend({ source: selector, target: selector })
  const channel = deploymentDesign.shape.channels.unwrap().element.extend({ senders: selector, audience: selector })
  const deployment = deploymentDesign.omit({ roles: true, additionalPolicies: true }).extend({
    relationshipTypes: z.array(relationship).max(48).optional(), channels: z.array(channel).max(48).optional(),
    appointments: firstBinding ? z.tuple([firstBinding, ...remainingBindings]) : z.array(appointment).max(0).optional(),
    additionalPolicies: z.strictObject(Object.fromEntries(families.map(family => [family, additionalPolicies.shape[family]]))).optional(),
  })
  const fixture = collectiveDesign.shape.fixture.shape
  const member = memberIds.length ? z.enum(memberIds) : z.never()
  return z.strictObject({ deployment, fixture: z.strictObject({
    workers: (actors.length && memberIds.length
      ? z.array(fixture.workers.unwrap().element.extend({ actor: z.enum(actors), participant: member })).max(48)
      : fixture.workers.unwrap().max(0)).optional(),
    relationships: (memberIds.length
      ? z.array(fixture.relationships.unwrap().element.extend({ source: member, target: member })).max(48)
      : fixture.relationships.unwrap().max(0)).optional(),
    expectedRoles: (memberIds.length
      ? z.array(fixture.expectedRoles.unwrap().element.extend({ member, roles })).max(48)
      : fixture.expectedRoles.unwrap().max(0)).optional(),
  }) })
}

export const collectiveProjectReference = z.strictObject({
  id: z.uuid(),
  title: z.string().max(120),
  digest: collectiveDigest,
  deployable: z.literal(true).optional(),
  worlds: references.optional(),
})

export type CollectiveProjectReference = z.infer<typeof collectiveProjectReference>
export type CollectiveProject = CollectiveProjectReference & { source: CollectivePackage; previousId?: string; worldFixtures?: WorldFixtureReceipt[] }
export type CollectiveAuthoringStage = 'graph' | 'fixture' | 'deployment' | 'mechanisms' | 'environments' | 'validation' | 'qualification'
export type CollectiveAuthoringJob = {
  id: string
  title: string
  state: 'queued' | 'running' | 'interrupted' | 'completed' | 'failed' | 'canceled'
  stage: CollectiveAuthoringStage
  project?: CollectiveProjectReference
  error?: string
}
export type CollectiveDeployment = { id: string; digest: string; head: string }
export type CollectiveWorldDeployment = {
  digest: string; evaluatorDigest: string; actor: string; capability: string; implementationDigest: string
}
export type CollectiveWorldOutcome = {
  episode: string
  head: string
  frame: number
  tick: number
  checkpoint: string
  state: Json
}
export type CollectiveWorldComparison = {
  id: string
  projectId: string
  world: string
  worldId: string
  definitionDigest: string
  scenarioDigest: string
  forkFrame: number
  forkCheckpoint: string
  parent: CollectiveWorldOutcome
  branch: CollectiveWorldOutcome
}

export type CollectiveAttempt = {
  id: string
  projectId: string
  mode: 'fixture' | 'live'
  state: RunStatus | 'queued' | 'waiting' | 'interrupted'
  runId: string
  deploymentId?: string
  deploymentHead?: string
  head?: string
  signals?: string[]
  assessment?: 'passed' | 'failed'
  output?: Json
  error?: string
}
