import { z } from 'zod'
import { resourceParticipation } from './resource-participation.js'
import { institutionModelIssue } from './institution-models.js'
import { hashJson } from '../kernel/canonical.js'
import { safetyGame, analyzeSafety } from './safety-game.js'
import { institutionProgram } from './institution-program.js'
import { finiteGame, epistemicModel } from './institution-analysis.js'
import { identifier, usageSchema, usageKeys, orgSpecSchema } from '../kernel/spec.js'
import type { OrgSpec } from '../kernel/spec.js'

export const institutionPolicy = z.strictObject({
  communication: z.enum(['isolated', 'anonymous-claims', 'evidence', 'evidence-packets', 'directed']),
  decision: z.enum(['quorum', 'majority', 'unanimity']),
  deliberation: z.enum(['independent', 'anonymous', 'attributed', 'coalition']),
  approvals: z.number().int().min(1).max(1024),
  independentFamilies: z.number().int().min(1).max(1024),
  supportingEvidence: z.boolean(),
  humanReview: z.enum(['none', 'counterexample', 'nonapproval']),
  rounds: z.number().int().min(1).max(8),
  coalition: z.enum(['permitted', 'separate-review-families']),
  failureLimit: z.number().int().min(1).max(1024).optional(),
  dissentLimit: z.number().int().min(1).max(1024).optional(),
})
export const defaultInstitutionPolicy: z.infer<typeof institutionPolicy> = { communication: 'anonymous-claims', deliberation: 'independent', decision: 'quorum', approvals: 1,
  independentFamilies: 1, supportingEvidence: false, humanReview: 'none', rounds: 1, coalition: 'separate-review-families' }
export const institutionalNode = z.strictObject({
  id: identifier, parentId: identifier.optional(), name: z.string().trim().min(1).max(160),
  kind: z.enum(['community', 'company', 'department', 'council', 'team', 'office', 'agent']),
  purpose: z.string().max(4000).default(''),
  resources: resourceParticipation.optional(),
  position: z.strictObject({ x: z.number().min(-10000).max(10000), z: z.number().min(-10000).max(10000), floor: z.number().int().min(0).max(100) }).optional(),
  policy: institutionPolicy.partial().optional(), budget: usageSchema.optional(),
  kernel: z.strictObject({ reorganization: z.unknown().optional(), safetyGate: z.boolean().optional() }).optional(),
  program: institutionProgram.optional(),
  analysis: z.strictObject({ safety: safetyGame.optional(), game: finiteGame.optional(), knowledge: epistemicModel.optional() }).optional(),
  agent: z.strictObject({ role: z.enum(['author', 'reviewer', 'falsifier']), providerId: z.string().min(1).max(100),
    family: identifier, maxInputTokens: z.number().int().min(1024).max(1000000).default(32000), maxOutputTokens: z.number().int().min(128).max(100000).default(2000), inputMicrosPerMillion: z.number().int().min(0).max(1000000000).default(0), outputMicrosPerMillion: z.number().int().min(0).max(1000000000).default(0), instruction: z.string().trim().min(1).max(4000) }).optional(),
})
export const societyLink = z.strictObject({ id: identifier, from: identifier, to: identifier,
  kind: z.enum(['communicates', 'governs', 'collaborates']), reach: z.enum(['place', 'subtree']).optional(), description: z.string().max(1000).default('') })
  .refine(link => !link.reach || link.kind === 'governs', 'Only governing relationships have an authority reach.')
export function institutionalGraphSchema<Appearance extends z.ZodType>(appearance: Appearance) {
  return z.strictObject({ version: z.literal(1), id: identifier, name: z.string().trim().min(1).max(160),
  revision: z.number().int().nonnegative(), nodes: z.array(institutionalNode.extend({ appearance: appearance.optional() })).min(1).max(10000), links: z.array(societyLink).max(20000) })
  .superRefine((value, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message })
    const nodes = new Map(value.nodes.map(node => [node.id, node]))
    if (nodes.size !== value.nodes.length) fail('Node IDs must be unique.')
    if (value.nodes.filter(node => !node.parentId).length !== 1) fail('An organization must have exactly one root.')
    for (const node of value.nodes) {
      if ((node.kind === 'agent') !== Boolean(node.agent)) fail(`${node.name}: only agents have an agent configuration.`)
      if (!node.parentId && !node.budget) fail('The root needs an explicit resource budget.')
      if (node.parentId && (!nodes.has(node.parentId) || nodes.get(node.parentId)?.kind === 'agent')) fail(`${node.name}: choose an existing container as parent.`)
      const seen = new Set([node.id]); let parent = node.parentId
      while (parent && nodes.has(parent)) {
        if (seen.has(parent)) { fail('The organization cannot contain a cycle.'); break }
        seen.add(parent); parent = nodes.get(parent)?.parentId
        if (seen.size > 32) { fail('Use at most 32 organizational levels.'); break }
      }
      if (node.budget && node.parentId) {
        let ancestor = nodes.get(node.parentId); const walked = new Set<string>()
        while (ancestor && !ancestor.budget && !walked.has(ancestor.id)) { walked.add(ancestor.id); ancestor = ancestor.parentId ? nodes.get(ancestor.parentId) : undefined }
        if (ancestor?.budget && usageKeys.some(key => node.budget![key] > ancestor!.budget![key])) fail(`${node.name}: a budget cannot exceed its enclosing allocation.`)
      }
    }
    if (new Set(value.links.map(link => link.id)).size !== value.links.length) fail('Relationship IDs must be unique.')
    for (const link of value.links) {
      if (!nodes.has(link.from) || !nodes.has(link.to) || link.from === link.to) fail('Relationships need two different existing nodes.')
      if (link.kind === 'governs' && nodes.get(link.from)?.kind !== 'council') fail('A governing relationship must originate at a council.')
    }
  })
}

// Archived workflow audits include the client's appearance data in the signed
// payload. Preserve its JSON without loading scene catalogs during verification.
export const societySchema = institutionalGraphSchema(z.record(z.string(), z.json()))
export type Society = z.infer<typeof societySchema>
export type InstitutionalGraph = Omit<Society, 'nodes'> & { nodes: z.infer<typeof institutionalNode>[] }
export function descendants<Node extends Pick<Society['nodes'][number], 'id' | 'parentId'>>(society: { nodes: Node[] }, id: string): Node[] {
  const children = new Map<string, Node[]>()
  for (const node of society.nodes) if (node.parentId) { const list = children.get(node.parentId) ?? []; list.push(node); children.set(node.parentId, list) }
  const result: Node[] = []; const stack = [id]; const seen = new Set([id])
  while (stack.length) { const next = stack.pop()!; for (const child of children.get(next) ?? []) { if (seen.has(child.id)) continue; seen.add(child.id); result.push(child); stack.push(child.id) } }
  return result
}
export function ancestry<Node extends Pick<Society['nodes'][number], 'id' | 'parentId'>>(society: { nodes: Node[] }, id: string): Node[] {
  const nodes = new Map(society.nodes.map(node => [node.id, node])); const result: Node[] = []
  let node = nodes.get(id)
  while (node) { result.unshift(node); node = node.parentId ? nodes.get(node.parentId) : undefined }
  return result
}
export function effectivePolicy(society: InstitutionalGraph, id: string) {
  return institutionPolicy.parse(Object.assign({}, defaultInstitutionPolicy, ...ancestry(society, id).map(node => node.policy ?? {})))
}
export function effectiveBudget(society: InstitutionalGraph, id: string) {
  return ancestry(society, id).findLast(node => node.budget)?.budget!
}
export function verifySocietySafety(society: InstitutionalGraph, target: string, participants: string[]) {
  const scopes = new Map([target, ...participants].flatMap(id => ancestry(society, id)).map(node => [node.id, node]))
  const gates = [...scopes.values()].filter(scope => scope.kernel?.safetyGate)
  if (gates.length > 256) throw new Error('A decision can check at most 256 safety gates. Execute smaller units separately.')
  return gates.map(scope => {
    if (!scope.analysis?.safety) throw new Error(scope.name + ': configure a safety game before requiring a winning strategy.')
    const certificate = analyzeSafety(scope.analysis.safety)
    if (!certificate.winning) throw new Error(scope.name + ': no winning safety strategy exists from the configured starting state. Change the model or its permitted choices before launching.')
    return { nodeId: scope.id, modelHash: hashJson(scope.analysis.safety), certificate }
  })
}

/** Compiles organizational authority and information flow into the existing journaled CIE kernel. */
export function compileSociety(society: InstitutionalGraph, target: string, providers: { id: string; model: string; kind?: string; available?: boolean }[]): OrgSpec {
  const selected = society.nodes.find(node => node.id === target)
  if (!selected || selected.kind === 'agent') throw new Error('Choose a container to execute.')
  const inside = new Set([target, ...descendants(society, target).map(node => node.id)])
  // Legacy links govern decisions containing their target. Subtree authority also
  // applies when a nested place executes independently, including council scopes.
  const nodes = new Map(society.nodes.map(node => [node.id, node]))
  const children = new Map<string, string[]>()
  for (const node of society.nodes) if (node.parentId) { const list = children.get(node.parentId) ?? [];list.push(node.id);children.set(node.parentId, list) }
  const governing = new Map<string, Society['links']>()
  for (const link of society.links) if (link.kind === 'governs') { const list = governing.get(link.to) ?? [];list.push(link);governing.set(link.to, list) }
  const councils: string[] = [], knownCouncils = new Set<string>()
  const queue = [...inside]
  const includeCouncil = (id: string) => {
    if (knownCouncils.has(id)) return
    knownCouncils.add(id); councils.push(id)
    if (councils.length > 256) throw new Error('A decision can include at most 256 governing bodies. Execute smaller units separately.')
    const pending = [id]
    for (let i = 0; i < pending.length; i++) {
      const next = pending[i]
      if (inside.has(next)) continue
      inside.add(next);queue.push(next);pending.push(...(children.get(next) ?? []))
    }
  }
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]
    for (const link of governing.get(id) ?? []) includeCouncil(link.from)
    let ancestor = nodes.get(id)?.parentId
    for (let depth = 0; ancestor && depth < 32; depth++) {
      for (const link of governing.get(ancestor) ?? []) if (link.reach === 'subtree') includeCouncil(link.from)
      ancestor = nodes.get(ancestor)?.parentId
    }
  }
  const agents = society.nodes.filter(node => inside.has(node.id) && node.agent)
  if (agents.length > 1024) throw new Error('A single kernel run supports 1,024 agents. Execute smaller organizational units separately.')
  verifySocietySafety(society, target, [...agents.map(node => node.id), ...councils])
  const policy = effectivePolicy(society, target)
  const providerMap = new Map(providers.map(provider => [provider.id, provider]))
  const roles = agents.map(node => {
    const provider = providerMap.get(node.agent!.providerId)
    if (!provider) throw new Error(`Connect the model for ${node.name}.`)
    const issue = institutionModelIssue(provider); if (issue) throw new Error(node.name + ': ' + issue)
    return { id: node.id, name: node.name, kind: node.agent!.role, family: node.agent!.family,
      model: provider.model, route: node.agent!.providerId, instruction: node.agent!.instruction + '\nPurpose: ' + node.purpose }
  })
  const bodies = [...new Set(councils)].map(id => {
    const members = new Set([id, ...descendants(society, id).map(node => node.id)])
    const reviewers = roles.filter(role => members.has(role.id) && role.kind === 'reviewer')
    const rules = effectivePolicy(society, id)
    return { id, members: reviewers.map(role => role.id), minimumApprovals: rules.decision === 'unanimity' ? reviewers.length : rules.decision === 'majority' ? Math.floor(reviewers.length / 2) + 1 : rules.approvals,
      minimumFamilies: rules.independentFamilies, requireSupportingEvidence: rules.supportingEvidence }
  })
  const authors = roles.filter(role => role.kind === 'author').map(role => role.id)
  const reviewers = roles.filter(role => role.kind === 'reviewer')
  if (!authors.length || !reviewers.length) throw new Error('Execution requires at least one author and one reviewer, including governing councils.')
  if (policy.coalition === 'separate-review-families') {
    const authorFamilies = new Set(roles.filter(role => role.kind === 'author').map(role => role.family))
    if (reviewers.some(role => authorFamilies.has(role.family))) throw new Error('Independent review requires author and reviewer families to be separate. A family is a declared trust boundary, not proof of independence.')
  }
  const roleScopes = new Map(roles.map(role => [role.id, new Set(ancestry(society, role.id).map(node => node.id))]))
  const communicationEdges = society.links.filter(link => link.kind === 'communicates')
  const canCommunicate = (source: string, recipient: string) => communicationEdges.some(link => roleScopes.get(source)!.has(link.from) && roleScopes.get(recipient)!.has(link.to))
  const phases: OrgSpec['phases'] = [{ id: 'blind-draft', kind: 'draft', participants: authors, visibility: 'self-only' }]
  for (let round = 1; round <= policy.rounds; round++) for (const kind of ['review', 'falsify'] as const) {
    const participants = roles.filter(role => role.kind === (kind === 'review' ? 'reviewer' : 'falsifier')).map(role => role.id)
    if (!participants.length) continue
    // Recipient overrides can restrict a view further, but cannot widen the enclosing institution's view.
    const groups = new Map<string, string[]>()
    const directedRecipients = new Set<string>()
    for (const id of participants) {
      const recipient = ancestry(society, id).slice(ancestry(society, id).findIndex(node => node.id === target) + 1).findLast(node => node.policy?.communication)?.policy?.communication ?? policy.communication
      if (recipient === 'directed' || policy.communication === 'directed') directedRecipients.add(id)
      const modes = [recipient, policy.communication]
      const key = modes.includes('isolated') ? 'self-only' : modes.includes('evidence-packets') ? 'evidence-packets' : modes.includes('evidence') ? 'evidence-only' : 'anonymized-claims'
      groups.set(key, [...(groups.get(key) ?? []), id])
    }
    for (const [view, members] of groups) phases.push({ id: `${kind}-${round}-${view}`, kind, participants: members, visibility: view as OrgSpec['phases'][number]['visibility'],
      ...(view === 'self-only' && policy.communication === 'evidence-packets' && { checkedEvidenceOnly: true }),
      ...(policy.deliberation !== 'independent' && view !== 'self-only' && { deliberation: policy.deliberation === 'anonymous' ? 'anonymous' as const : 'attributed' as const,
        discussionSources: Object.fromEntries(members.map(recipient => [recipient, roles.filter(source => source.kind !== 'author' && (policy.deliberation !== 'coalition' || source.family === roles.find(role => role.id === recipient)!.family) && (!directedRecipients.has(recipient) || canCommunicate(source.id, recipient))).map(source => source.id)])) }),
      ...(members.some(id => directedRecipients.has(id)) && view !== 'self-only' && { draftSources: Object.fromEntries(members.map(recipient => [recipient,
        authors.filter(author => !directedRecipients.has(recipient) || canCommunicate(author, recipient))])) }) })
  }
  if (phases.length > 32) throw new Error('This mix of disclosure groups and rounds exceeds 32 kernel phases. Reduce the number of rounds or execute smaller units.')
  return orgSpecSchema.parse({ version: 1, id: society.id, name: `${society.name} · ${selected.name}`, roles, phases,
    budget: effectiveBudget(society, target), adjudication: { minimumApprovals: policy.decision === 'unanimity' ? reviewers.length : policy.decision === 'majority' ? Math.floor(reviewers.length / 2) + 1 : policy.approvals,
      minimumFamilies: policy.independentFamilies, requireSupportingEvidence: policy.supportingEvidence,
      ...(bodies.length && { bodies }),
      ...(() => { const escalations = [policy.humanReview, ...councils.map(id => effectivePolicy(society, id).humanReview)]; const humanReview = escalations.includes('nonapproval') ? 'nonapproval' as const : escalations.includes('counterexample') ? 'counterexample' as const : undefined; return humanReview ? { humanReview } : {} })() },
    ...((policy.failureLimit || policy.dissentLimit) && { viability: { phaseFailureLimit: policy.failureLimit, phaseDissentLimit: policy.dissentLimit } }) })
}
