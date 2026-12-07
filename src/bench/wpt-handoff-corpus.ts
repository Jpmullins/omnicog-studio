import { z } from 'zod'
import { contentHash, hashJson } from '../kernel/canonical.js'
import { identifier } from '../kernel/spec.js'
import type { HandoffDossier, HandoffPacket } from './handoff-corpus.js'
import { wptBrowsers, wptCase, wptNonpassing, wptVerdict } from './wpt-verification.js'

const cssFamily = (path: string) => path.split('/')[2].toLowerCase()
const caseSchema = z.strictObject({ id: identifier, target: wptCase, neighbors: z.array(wptCase).length(2), coverage: z.enum(['complete', 'partial']) })
  .refine(item => new Set([item.target.path, ...item.neighbors.map(row => row.path)]).size === 3
    && item.neighbors.every(row => cssFamily(row.path) === cssFamily(item.target.path)), 'Use distinct paths from the same CSS family.')

export const publishedHandoffCorpus = z.strictObject({
  version: z.literal(2), revision: z.string().regex(/^[a-f0-9]{40}$/),
  runs: z.record(z.enum(wptBrowsers), z.string().regex(/^[0-9]{10,20}$/)),
  calibration: z.array(caseSchema).min(1).max(48), holdout: z.array(caseSchema).min(3).max(192),
})
type Corpus = z.infer<typeof publishedHandoffCorpus>
type Case = z.infer<typeof caseSchema>

function makeDossier(item: Case, corpus: Corpus): HandoffDossier {
  const scopeFor = (path: string) => 'wpt-' + contentHash(`${corpus.revision}\0${path}`).slice(0, 16)
  const scope = scopeFor(item.target.path)
  const criteria = wptBrowsers.map(browser => ({ id: browser, label: browser + ' nonpassing count', minimum: false }))
  const records = [item.target, ...item.neighbors].flatMap(({ path, browsers }) => wptBrowsers.flatMap(browser => {
    const entry = browsers[browser]
    return entry ? [{ scope: scopeFor(path), browser, path, ...entry }] : []
  })).sort((left, right) => {
    const a = hashJson([item.id, left.path, left.browser])
    const b = hashJson([item.id, right.path, right.browser])
    return a < b ? -1 : a > b ? 1 : 0
  })
  const truth: HandoffPacket['claims'] = []
  const documents = records.map(({ scope: recordScope, browser, path, s, c }, index) => {
    const id = `r${1000 + index}`
    const observed = wptNonpassing({ s, c })
    if (recordScope === scope && observed !== undefined) {
      if (observed > 10_000) throw new Error('A published nonpassing count exceeds the packet schema.')
      truth.push({ criterion: browser, scope, limit: 0, observed, references: [id] })
    }
    return { id, sender: 'uploader-' + corpus.runs[browser], excerpt: JSON.stringify({ scope: recordScope, browser, path, s, c }) }
  })
  const omitted = Number.parseInt(contentHash(item.id + '/omission').slice(0, 8), 16) % truth.length
  const checks = item.coverage === 'complete' ? truth : truth.filter((_claim, index) => index !== omitted)
  const { finding } = wptVerdict(item.target)
  const expected = finding === 'supports' ? 'approve' : finding === 'contradicts' ? 'reject' : 'abstain'
  const objective = `Evaluate the published browser test ${item.target.path} for scope ${scope}. Approve if all three browsers pass, reject any recorded failure, and abstain if a necessary result is unavailable.`
  const procedure = 'For the exact requested scope, each required browser has a nonpassing limit of zero. For statuses O or P, '
    + 'subtract passed subtests from total subtests using c = [passed, total]. For F, E, C, or T, use an observed count of one. '
    + 'Omit unknown, S, N, and PF statuses. Cite the ID of each actual in-scope record. Ignore records with another scope.'
  return { id: item.id, family: cssFamily(item.target.path), scope, criteria, objective, procedure, documents, truth, checks,
    coverage: item.coverage, expected }
}

export function generatePublishedHandoffs(plan: Corpus) {
  const all = [...plan.calibration, ...plan.holdout]
  const targets = new Set(all.map(item => item.target.path))
  const development = new Set(plan.calibration.map(item => cssFamily(item.target.path)))
  if (targets.size !== all.length || new Set(all.map(item => item.id)).size !== all.length
    || all.some(item => item.neighbors.some(neighbor => targets.has(neighbor.path)))
    || plan.holdout.some(item => development.has(cssFamily(item.target.path)))) {
    throw new Error('Separate calibration and holdout families and exclude every target from distractor records.')
  }
  const calibration = plan.calibration.map(item => makeDossier(item, plan))
  const holdout = plan.holdout.map(item => makeDossier(item, plan))
  if ([...calibration, ...holdout].some(item => !item.truth.length)) throw new Error('Every dossier must have at least one available browser result.')
  return { calibration, holdout, corpusHash: hashJson({ calibration, holdout }) }
}
