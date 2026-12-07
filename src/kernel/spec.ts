import { z } from 'zod'

export const identifier = z.string().min(1).max(96).regex(/^[a-z0-9][a-z0-9._-]*$/)
export const digest = z.string().regex(/^[0-9a-f]{64}$/)
export const summary = z.string().trim().min(1).max(16_384)
export const timestamp = z.number().int().min(0).max(8_640_000_000_000_000)

const counter = z.number().int().min(0).max(100_000_000_000)
export const usageSchema = z.strictObject({
  inputTokens: counter,
  outputTokens: counter,
  costMicros: counter,
  inferenceCalls: counter,
  toolCalls: counter,
})
export type Usage = z.infer<typeof usageSchema>

export const usageKeys = ['inputTokens', 'outputTokens', 'costMicros', 'inferenceCalls', 'toolCalls'] as const
export const zeroUsage: Readonly<Usage> = Object.freeze({
  inputTokens: 0, outputTokens: 0, costMicros: 0, inferenceCalls: 0, toolCalls: 0,
})

export const artifactSchema = z.strictObject({
  ref: z.string().trim().min(1).max(2048),
  sha256: digest,
})
export type ArtifactPin = z.infer<typeof artifactSchema>

const roleKindSchema = z.enum(['author', 'reviewer', 'falsifier'])
const roleSchema = z.strictObject({
  id: identifier,
  name: z.string().trim().min(1).max(160),
  kind: roleKindSchema,
  family: identifier,
  model: z.string().trim().min(1).max(256),
  route: identifier,
  instruction: summary,
})
export type OrgRole = z.infer<typeof roleSchema>

export const phaseVisibilitySchema = z.enum(['self-only', 'anonymized-claims', 'evidence-only', 'evidence-packets'])
export const draftSourcesSchema = z.record(identifier, z.array(identifier).max(1024))
const phaseSchema = z.strictObject({
  id: identifier,
  kind: z.enum(['draft', 'review', 'falsify']),
  participants: z.array(identifier).min(1).max(1024),
  visibility: phaseVisibilitySchema,
  draftSources: draftSourcesSchema.optional(),
  deliberation: z.enum(['anonymous', 'attributed']).optional(),
  discussionSources: draftSourcesSchema.optional(),
  checkedEvidenceOnly: z.boolean().optional(),
})
export type OrgPhase = z.infer<typeof phaseSchema>

const phaseThreshold = z.number().int().min(1).max(1024)
export const viabilityPolicySchema = z.strictObject({
  phaseFailureLimit: phaseThreshold.optional(),
  phaseDissentLimit: phaseThreshold.optional(),
  burn: z.strictObject({ unit: z.enum(usageKeys), basisPoints: z.number().int().min(1).max(10_000) }).optional(),
}).refine(policy => policy.phaseFailureLimit !== undefined || policy.phaseDissentLimit !== undefined || policy.burn !== undefined,
  'Configure at least one viability limit.')

export const degradedQuorumPolicySchema = z.strictObject({
  minimumApprovals: z.number().int().min(2).max(1024),
  minimumFamilies: z.number().int().min(2).max(1024),
})

export const orgSpecSchema = z.strictObject({
  version: z.literal(1),
  id: identifier,
  name: z.string().trim().min(1).max(160),
  roles: z.array(roleSchema).min(2).max(1024),
  phases: z.array(phaseSchema).min(2).max(32),
  budget: usageSchema,
  viability: viabilityPolicySchema.optional(),
  adjudication: z.strictObject({
    minimumApprovals: z.number().int().min(1).max(1024),
    minimumFamilies: z.number().int().min(1).max(1024),
    requireSupportingEvidence: z.boolean(),
    humanReview: z.enum(['counterexample', 'nonapproval']).optional(),
    bodies: z.array(z.strictObject({ id: identifier, members: z.array(identifier).min(1).max(1024), minimumApprovals: phaseThreshold, minimumFamilies: phaseThreshold, requireSupportingEvidence: z.boolean() })).max(256).optional(),
    degradedQuorum: degradedQuorumPolicySchema.optional(),
  }),
}).superRefine((spec, context) => {
  const addIssue = (path: (number | string)[], message: string) => context.addIssue({ code: 'custom', path, message })
  const roles = new Map(spec.roles.map(role => [role.id, role]))
  if (roles.size !== spec.roles.length) addIssue(['roles'], 'Role IDs must be unique.')
  if (new Set(spec.phases.map(phase => phase.id)).size !== spec.phases.length) addIssue(['phases'], 'Phase IDs must be unique.')
  const signers = new Set<string>()
  const scheduled = new Set<string>()
  const draftAuthors = new Set(spec.phases[0]?.participants)
  if (spec.viability?.burn && !spec.budget[spec.viability.burn.unit]) {
    addIssue(['viability', 'burn'], 'A burn limit requires a positive budget in the selected unit.')
  }
  for (const [index, phase] of spec.phases.entries()) {
    if (index === 0 ? phase.kind !== 'draft' || phase.visibility !== 'self-only' : phase.kind === 'draft') {
      addIssue(['phases', index], 'The first phase must be a blind draft phase. Later phases must review or falsify.')
    }
    const expectedKind = { draft: 'author', review: 'reviewer', falsify: 'falsifier' } as const
    if (new Set(phase.participants).size !== phase.participants.length) {
      addIssue(['phases', index, 'participants'], 'A role may participate only once per phase.')
    }
    if (phase.deliberation && index === 0) addIssue(['phases', index, 'deliberation'], 'Blind authors cannot see peer deliberation.')
    if (phase.discussionSources) {
      if (!phase.deliberation || Object.keys(phase.discussionSources).length !== phase.participants.length
        || phase.participants.some(id => !Object.hasOwn(phase.discussionSources!, id))) addIssue(['phases', index, 'discussionSources'], 'Directed deliberation requires a source list for every participant and an explicit disclosure mode.')
      for (const sources of Object.values(phase.discussionSources)) if (new Set(sources).size !== sources.length || sources.some(id => !roles.has(id) || roles.get(id)?.kind === 'author')) addIssue(['phases', index, 'discussionSources'], 'Deliberation sources must be distinct reviewer or falsifier roles.')
    }
    const { draftSources } = phase
    if (draftSources) {
      const path = ['phases', index, 'draftSources']
      if (index === 0 || (phase.visibility !== 'anonymized-claims' && phase.visibility !== 'evidence-packets' && phase.visibility !== 'evidence-only')) {
        addIssue(path, 'Directed draft sources require a post-draft claim or evidence view.')
      }
      if (Object.keys(draftSources).length !== phase.participants.length
        || phase.participants.some(id => !Object.hasOwn(draftSources, id))) {
        addIssue(path, 'Specify the draft sources for every participant in the phase.')
      }
      for (const [participant, authors] of Object.entries(draftSources)) {
        if (new Set(authors).size !== authors.length || authors.some(id => !draftAuthors.has(id))) {
          addIssue([...path, participant], 'Use distinct author IDs from the blind draft phase.')
        }
      }
    }
    for (const id of phase.participants) {
      if (roles.get(id)?.kind !== expectedKind[phase.kind]) {
        addIssue(['phases', index, 'participants'], 'Each participant must be a defined role of the corresponding kind.')
      } else if (phase.kind === 'review') {
        signers.add(id)
      }
      scheduled.add(id)
    }
  }
  if (spec.roles.some(role => !scheduled.has(role.id))) addIssue(['roles'], 'Every role must be scheduled in a phase.')
  const families = new Set(spec.roles.filter(role => signers.has(role.id)).map(role => role.family))
  if (spec.adjudication.minimumApprovals > signers.size) {
    addIssue(['adjudication', 'minimumApprovals'], 'The approval threshold exceeds the number of distinct reviewers.')
  }
  if (spec.adjudication.minimumFamilies > families.size) {
    addIssue(['adjudication', 'minimumFamilies'], 'The family threshold exceeds the number of eligible reviewer families.')
  }
  if (new Set(spec.adjudication.bodies?.map(body => body.id)).size !== (spec.adjudication.bodies?.length ?? 0)) addIssue(['adjudication', 'bodies'], 'Decision body IDs must be unique.')
  for (const body of spec.adjudication.bodies ?? []) {
    const members = spec.roles.filter(role => body.members.includes(role.id) && role.kind === 'reviewer')
    if (new Set(body.members).size !== body.members.length || members.length !== body.members.length || body.members.some(id => !signers.has(id))
      || body.minimumApprovals > members.length || body.minimumFamilies > new Set(members.map(role => role.family)).size) addIssue(['adjudication', 'bodies'], 'Every decision body needs distinct scheduled reviewers and feasible approval and family thresholds.')
  }
  const { degradedQuorum, minimumApprovals, minimumFamilies, requireSupportingEvidence } = spec.adjudication
  if (degradedQuorum && (!requireSupportingEvidence || degradedQuorum.minimumApprovals > minimumApprovals
    || degradedQuorum.minimumFamilies >= minimumFamilies || degradedQuorum.minimumApprovals < degradedQuorum.minimumFamilies)) {
    addIssue(['adjudication', 'degradedQuorum'], 'Degraded approval requires supporting evidence, fewer families and at least as many approvals as families.')
  }
})

export type OrgSpec = z.infer<typeof orgSpecSchema>

export function defineOrg(input: unknown): OrgSpec {
  return orgSpecSchema.parse(input)
}
