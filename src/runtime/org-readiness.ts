import { contentHash } from '../kernel/canonical.js'
import type { EvidenceReceipt } from '../kernel/events.js'
import { peerView, reduceOrg } from '../kernel/reducer.js'
import { digest, usageSchema, usageKeys } from '../kernel/spec.js'
import type { OrgSpec } from '../kernel/spec.js'
import type { ModelRouter } from './org-runner.js'
import { InputAllowanceError } from './resource-readiness.js'

export type InitialResourceInput = {
  spec: OrgSpec; objective: string; artifactText: string; artifactRef: string; checks: readonly EvidenceReceipt[]
}

/** Describes exact initial prompts; never executes a model or changes allocations.
 * Later outputs and shared handoffs must be checked when they become available.
 */
export function checkInitialResources(input: InitialResourceInput, models: ModelRouter) {
  let state = reduceOrg(undefined, { type: 'run.opened', spec: input.spec, objective: input.objective,
    artifact: { ref: input.artifactRef, sha256: contentHash(input.artifactText) } })
  for (const receipt of input.checks) state = reduceOrg(state, { type: 'input.checked', receipt })
  for (const id of input.spec.phases[0]!.participants) {
    const role = input.spec.roles.find(role => role.id === id)!
    let call
    try { call = models(role, { ...peerView(state, id), artifactText: input.artifactText }) }
    catch (error) {
      if (error instanceof InputAllowanceError) throw new Error(`${role.name}: ${error.message} This readiness check did not call a model.`)
      throw error
    }
    const limit = usageSchema.parse(call.limit)
    digest.parse(call.requestHash)
    if (limit.inferenceCalls !== 1 || limit.toolCalls !== 0) throw new Error('The model route must reserve exactly one inference call.')
    const shortages = usageKeys.filter(key => state.spent[key] + limit[key] > input.spec.budget[key])
    if (shortages.length) throw new Error(`${role.name}'s model call does not fit the run allocation: ${shortages.map(key => `${key} needs ${limit[key]}, remaining ${input.spec.budget[key] - state.spent[key]}`).join('; ')}. Revise the agent limits or run allocation before launching. This readiness check did not call a model.`)
  }
}
