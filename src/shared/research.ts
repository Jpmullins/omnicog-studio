import { z } from 'zod'

export function researchUrl(value: string, keepFragment = false): URL {
  if (value.length > 2048) throw new Error('The research address is too long.')
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Enter an HTTP or HTTPS address without embedded credentials.')
  }
  if (!keepFragment) url.hash = ''
  return url
}

export function signedInResearchOrigin(value: string) {
  const url = researchUrl(value)
  const loopback = url.hostname === 'localhost' || url.hostname === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(url.hostname)
  if (url.protocol !== 'https:' && !loopback) throw new Error('Signed-in research requires HTTPS or a loopback preview.')
  return url.origin
}

const address = z.string().trim().max(2048).transform((value, context) => {
  try { return researchUrl(value, true).href }
  catch { context.addIssue({ code: 'custom', message: 'Enter an HTTP or HTTPS address without embedded credentials.' }); return z.NEVER }
})

export const researchConfigSchema = z.strictObject({
  seeds: z.array(address).min(1).max(8), interactive: z.boolean().optional(), signedIn: z.boolean().optional(),
  submitForms: z.boolean().optional(),
}).superRefine((scope, context) => {
  if (scope.submitForms && !scope.interactive) context.addIssue({ code: 'custom', path: ['submitForms'], message: 'Form submissions require page controls.' })
  if (!scope.signedIn) return
  try {
    if (new Set(scope.seeds.map(signedInResearchOrigin)).size !== 1) throw new Error('Use starting pages from the signed-in tab’s origin.')
  } catch (error) { context.addIssue({ code: 'custom', path: ['seeds'], message: (error as Error).message }) }
})
export type ResearchConfig = z.infer<typeof researchConfigSchema>

export class ResearchSessionEnded extends Error {
  constructor() { super('The signed-in browser session ended. Open the signed-in page in Browser to start a new research swarm.') }
}

const target = z.string().regex(/^control-\d{1,2}$/)
export const researchStepSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('inspect') }),
  z.strictObject({ type: z.literal('click'), target }),
  z.strictObject({ type: z.literal('fill'), target, value: z.string().trim().max(180) }),
  z.strictObject({ type: z.literal('select'), target, value: z.string().min(1).max(120) }),
  z.strictObject({ type: z.literal('submit'), target }),
])
export type ResearchStep = z.infer<typeof researchStepSchema>
const interactionSchema = z.strictObject({ id: z.uuid(), step: researchStepSchema.optional() })
export type ResearchInteraction = z.infer<typeof interactionSchema>
const control = z.strictObject({
  id: target, kind: z.enum(['click', 'fill', 'select', 'submit']), label: z.string().min(1).max(140),
  value: z.string().max(180).optional(),
  options: z.array(z.string().min(1).max(120)).max(20).optional(),
})
export type ResearchControl = z.infer<typeof control>

const submission = z.strictObject({
  destination: address, status: z.number().int().min(200).max(599), note: z.string().max(240).optional(),
})
export type ResearchSubmission = z.infer<typeof submission>

export const researchPageSchema = z.strictObject({
  url: address, title: z.string().max(240), text: z.string().max(14000),
  links: z.array(z.strictObject({ url: address, title: z.string().max(180) })).max(30),
  controls: z.array(control).max(32).optional(),
  submission: submission.optional(),
}).refine(page => Boolean(page.text.trim() || page.controls?.length || page.links.length || page.submission), 'The browser returned no readable evidence or controls.')
export type ResearchPage = z.infer<typeof researchPageSchema>

export type ResearchVisit = {
  id: string; agent: string; attempt: number; at: string; address: string; finishedAt?: string;
  inference?: { model: string; executor?: { id: string; name: string; instanceId: string } };
  action?: { type: ResearchStep['type']; label?: string; value?: string };
  page?: ResearchPage; error?: string;
}
export type ResearchRun = ResearchConfig & { visits: ResearchVisit[] }

const readRequest = z.strictObject({
  type: z.literal('research-read'), id: z.uuid(), address, scope: researchConfigSchema,
  interaction: interactionSchema.optional(), grant: z.uuid().optional(),
})
const stopRequest = z.strictObject({ type: z.literal('research-cancel'), id: z.uuid() })
const closeRequest = z.strictObject({ type: z.literal('research-close'), id: z.uuid() })
const releaseGrant = z.strictObject({ type: z.literal('research-release-grant'), id: z.uuid() })
export const researchRequestSchema = z.discriminatedUnion('type', [readRequest, stopRequest, closeRequest, releaseGrant])
export const researchResultSchema = z.strictObject({
  type: z.literal('research-result'), id: z.uuid(), page: researchPageSchema.optional(), error: z.string().max(400).optional(),
  sessionEnded: z.literal(true).optional(),
})

export type ResearchReader = {
  (address: string, scope: ResearchConfig, signal: AbortSignal, interaction?: ResearchInteraction, grant?: string): Promise<ResearchPage>
  closeSession?: (id: string) => void
  releaseGrant?: (id: string) => void
}

export function researchActionLabel(action: NonNullable<ResearchVisit['action']>) {
  if (action.type === 'inspect') return 'Inspect page'
  const label = action.label ?? 'page control'
  if (action.type === 'click') return 'Click ' + label
  if (action.type === 'submit') return 'Submit ' + label
  return (action.type === 'fill' ? 'Fill ' : 'Select in ') + label + ' · ' + (action.value || 'empty')
}
