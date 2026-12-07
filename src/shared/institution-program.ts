import { z } from 'zod'
import { identifier, usageSchema } from '../kernel/spec.js'

export const institutionProgram = z.strictObject({
  name: z.string().trim().min(1).max(160),
  parallelUnits: z.number().int().min(1).max(8).default(2),
  callsPerUnit: z.number().int().min(1).max(64).default(4),
  steps: z.array(z.strictObject({
    id: identifier, target: identifier, invoke: z.literal('workflow').optional(), budget: usageSchema.optional(), objective: z.string().trim().min(1).max(12000),
    checks: z.array(z.unknown()).max(128).default([]),
    after: z.array(z.strictObject({ step: identifier, require: z.enum(['approved', 'complete']).default('approved'),
      share: z.enum(['none', 'decision', 'reports']).default('none') })).max(256).default([]),
  })).min(1).max(256),
}).superRefine((program, ctx) => {
  const steps = new Map(program.steps.map(step => [step.id, step]))
  const fail = (message: string) => ctx.addIssue({ code: 'custom', message })
  if (steps.size !== program.steps.length) fail('Workflow step IDs must be unique.')
  const visiting = new Set<string>(); const visited = new Set<string>()
  function visit(id: string) {
    if (visited.has(id)) return
    if (visiting.has(id)) { fail('Workflow dependencies cannot contain a cycle.'); return }
    visiting.add(id)
    const step = steps.get(id)!
    if (new Set(step.after.map(edge => edge.step)).size !== step.after.length) fail('Each dependency may appear only once per step.')
    if (step.checks.length && step.after.some(edge => edge.share !== 'none')) fail('Input checks on a handoff envelope are not supported. Check the original source in an upstream step.')
    if (step.invoke && step.checks.length) fail('Put source checks on the nested workflow’s entry decisions, rather than its invocation.')
    for (const edge of step.after) { if (!steps.has(edge.step)) fail('Dependencies must refer to existing workflow steps.'); else visit(edge.step) }
    visiting.delete(id); visited.add(id)
  }
  for (const id of steps.keys()) visit(id)
})
export type InstitutionProgram = z.infer<typeof institutionProgram>
const storedStep = institutionProgram.shape.steps.element
const explicitEdge = storedStep.shape.after.removeDefault().element.extend({
  require: z.enum(['approved', 'complete']), share: z.enum(['none', 'decision', 'reports']),
})
const configuredStep = storedStep.omit({ invoke: true }).extend({ execution: z.enum(['decision', 'workflow']), after: z.array(explicitEdge).max(256) })
/** Assistant configuration requires an explicit execution choice for each step.
 * Existing saved plans keep their original optional-invoke representation.
 */
export const workflowConfiguration = z.strictObject({ ...institutionProgram.shape,
  steps: z.array(configuredStep).min(1).max(256),
}).transform(value => institutionProgram.parse({ ...value, steps: value.steps.map(({ execution, ...step }) => ({ ...step,
  ...(execution === 'workflow' && { invoke: 'workflow' }) })) }))
/** Ordered handoffs are app-built so a sequential request cannot silently omit
 * or reverse its dependencies. Arbitrary DAGs use workflowConfiguration.
 */
export const workflowSequenceConfiguration = z.strictObject({ name: z.string().trim().min(1).max(160),
  callsPerUnit: z.number().int().min(1).max(64), require: z.enum(['approved', 'complete']), share: z.enum(['none', 'decision', 'reports']),
  steps: z.array(configuredStep.omit({ after: true })).min(1).max(256),
}).transform(value => institutionProgram.parse({ name: value.name, parallelUnits: 1, callsPerUnit: value.callsPerUnit,
  steps: value.steps.map(({ execution, ...step }, index) => ({ ...step, ...(execution === 'workflow' && { invoke: 'workflow' }),
    after: index ? [{ step: value.steps[index - 1].id, require: value.require, share: value.share }] : [] })) }))
export const workflowComposition = z.strictObject({
  groups: z.array(z.strictObject({ id: identifier, target: identifier, name: z.string().min(1).max(160),
    parent: identifier.optional(), branch: identifier.optional(), parallelUnits: z.number().int().min(1).max(8),
    budget: usageSchema.optional(), units: z.array(identifier).min(1).max(256), terminals: z.array(identifier).min(1).max(256) })).min(1).max(256),
  units: z.array(z.strictObject({ id: identifier, step: identifier, callsPerUnit: z.number().int().min(1).max(64),
    path: z.array(z.strictObject({ group: identifier, branch: identifier })).min(1).max(32) })).min(1).max(256),
})
export type WorkflowComposition = z.infer<typeof workflowComposition>
export type ProgramRun = {
  previousRunId?: string; id: string; societyId: string; target: string; revision: number; definition: InstitutionProgram; sourceText: string; requestHash: string;
  state: 'running' | 'paused' | 'interrupted' | 'complete' | 'canceling' | 'canceled' | 'blocked'; startedAt: string; error?: string;
  composition?: WorkflowComposition; steps: { id: string; runId: string; skipped?: string }[];
}
export type ProgramSummary = Omit<ProgramRun, 'sourceText' | 'requestHash' | 'steps'> & {
  steps: (ProgramRun['steps'][number] & { status: string; verdict?: string })[];
  groups?: { id: string; target: string; name: string; parent?: string; status: string }[];
}
