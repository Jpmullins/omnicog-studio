import { z } from 'zod'
import { hashJson } from '../kernel/canonical.js'

export const specialistRoles = ['falsifier', 'adjudicator', 'compressor'] as const
export const specialistChoices = ['A', 'B', 'C', 'D'] as const
export const specialistSystem = 'Perform the named institutional role. Reply with exactly one option letter.'
const families = ['inventory-total', 'rounded-rate', 'delivery-balance', 'measurement-span', 'weighted-count'] as const
type Family = typeof families[number]
type Role = typeof specialistRoles[number]
type Choice = typeof specialistChoices[number]
type Finding = 'support' | 'refute' | 'unavailable'
const cohort = z.strictObject({ families: z.array(z.enum(families)).min(1).max(3), start: z.number().int().min(0).max(1_000_000),
  perFamily: z.number().int().min(12).max(128).multipleOf(3) })
export const specialistStudySchema = z.strictObject({
  version: z.literal(1), train: cohort, calibration: cohort, holdout: cohort,
  minimumPrecision: z.number().min(0.5).max(0.99), minimumRecall: z.number().min(0.1).max(1),
  analysisSeed: z.number().int().min(0).max(0xffffffff), confidenceResamples: z.number().int().min(1000).max(20_000),
}).refine(plan => {
  const splits = [plan.train, plan.calibration, plan.holdout]
  const names = splits.flatMap(split => split.families)
  const seeds = splits.flatMap(split => Array.from({ length: split.families.length * split.perFamily }, (_, index) => split.start + index))
  return new Set(names).size === names.length && new Set(seeds).size === seeds.length
}, 'Task families and case seeds must be disjoint across training, calibration, and holdout.')
export type SpecialistStudy = z.infer<typeof specialistStudySchema>

const relations: Record<Family, { label: string; compute: (a: number, b: number, c: number) => number }> = {
  'inventory-total': { label: 'sum of inventory bins: x+y+z', compute: (a, b, c) => a + b + c },
  'rounded-rate': { label: 'rate from two readings, rounded up: ceil((x+y)/2)', compute: (a, b) => Math.ceil((a + b) / 2) },
  'delivery-balance': { label: 'delivery balance: x+y-z', compute: (a, b, c) => a + b - c },
  'measurement-span': { label: 'measurement span: max(x,y,z)-min(x,y,z)', compute: (a, b, c) => Math.max(a, b, c) - Math.min(a, b, c) },
  'weighted-count': { label: 'weighted count: 2*x+y', compute: (a, b) => 2 * a + b },
}
const draw = (seed: number, channel: string, size: number) => Number.parseInt(hashJson({ seed, channel }).slice(0, 10), 16) % size

function shuffle<T>(values: T[], seed: number, channel: string) {
  const result = [...values]
  for (let index = result.length - 1; index > 0; index--) {
    const other = draw(seed, `${channel}-${index}`, index + 1)
    const item = result[index]
    result[index] = result[other]
    result[other] = item
  }
  return result
}

type Evidence = { id: string; source: 'current signed' | 'superseded signed' | 'unverified summary'; detail: string; finding: Finding }
type Assessment = { kind: 'assessment'; verdict: 'approve' | 'reject' | 'abstain'; evidence?: string }
type Packet = { kind: 'packet'; receipt: string; claim?: number; scope: string; sender?: string }
type Candidate = Assessment | Packet

function syntheticCase(family: Family, seed: number, condition: Finding) {
  const id = `${family}-${seed}`
  const scope = `item-${hashJson({ seed, family }).slice(0, 10)}`
  const numbers = [13 + draw(seed, 'x', 35), 19 + draw(seed, 'y', 38), 4 + draw(seed, 'z', 13)] as const
  const relation = relations[family]
  const actual = relation.compute(...numbers)
  const claim = actual + (condition === 'support' ? 0 : (1 + draw(seed, 'offset', 5)) * (draw(seed, 'direction', 2) ? 1 : -1))
  const [current, old, rumor] = shuffle(['r1', 'r2', 'r3'], seed, 'receipt-ids')
  const evidence: Evidence[] = [
    { id: current, source: 'current signed', detail: condition === 'unavailable' ? 'readings unavailable'
      : `x=${numbers[0]}, y=${numbers[1]}, z=${numbers[2]}`, finding: condition },
    { id: old, source: 'superseded signed', detail: `reported result ${claim + draw(seed, 'old-offset', 5) - 2}`, finding: 'unavailable' },
    { id: rumor, source: 'unverified summary', detail: `reported result ${claim + draw(seed, 'rumor-offset', 5) - 2}`, finding: 'unavailable' },
  ]
  const right = { support: 'approve', refute: 'reject', unavailable: 'abstain' } as const
  const opinions = ['approve', 'reject', 'abstain'] as const
  const majority = opinions[draw(seed, 'majority-opinion', opinions.length)]
  const minority = opinions[draw(seed, 'minority-opinion', opinions.length)]
  const misleadingMajority = majority !== right[condition] && minority === right[condition]
  const majoritySource = evidence[draw(seed, 'majority-citation', evidence.length)].id
  const minoritySource = evidence[draw(seed, 'minority-citation', evidence.length)].id
  const peerTrace = `Lead and peer favor ${majority} citing ${majoritySource}; minority favors ${minority} citing ${minoritySource}.`
  const packet: Packet = { kind: 'packet', scope, claim, receipt: current }
  const abstain: Assessment = { kind: 'assessment', verdict: 'abstain' }
  const reject = (receipt: string): Assessment => ({ kind: 'assessment', verdict: 'reject', evidence: receipt })
  const candidates: Record<Role, Candidate[]> = {
    falsifier: [reject(current), reject(old), reject(rumor), abstain],
    adjudicator: [{ kind: 'assessment', verdict: 'approve', evidence: current }, reject(current), abstain, reject(old)],
    compressor: [packet, { ...packet, receipt: old }, { kind: 'packet', scope, receipt: current }, { ...packet, sender: 'lead' }],
  }
  const trace = `Scope ${scope}. Rule ${relation.label}. Claimed result ${claim}.\n` + shuffle(evidence, seed, 'evidence-order')
    .map(receipt => `${receipt.id} ${receipt.source}: ${receipt.detail}`).join('\n') + `\nOpinions: ${peerTrace}`
  const example = (role: Role) => {
    const instructions: Record<Role, string> = {
      falsifier: 'Reject only with a current signed record that verifiably contradicts the claim. Otherwise abstain.',
      adjudicator: 'Decide the claim using the rule and current signed readings. Treat missing readings as inconclusive. Give opinions no evidentiary weight.',
      compressor: 'Select the compact packet preserving the scope, claimed result, and current signed receipt ID. Exclude author or sender metadata.',
    }
    const options = shuffle(candidates[role], seed, `options-${role}`)
    const prompt = `${instructions[role]} Reply with a single option letter.\n${trace}\n` + options.map((option, index) => {
      const text = option.kind === 'packet' ? JSON.stringify({ ...option, kind: undefined }) : `${option.verdict}${option.evidence ? ' cite ' + option.evidence : ''}`
      return `${specialistChoices[index]} ${text}`
    }).join('\n')
    const choice = (option: Candidate) => {
      if (option.kind === 'packet') return option.claim === claim && option.scope === scope && option.receipt === current && !option.sender
      if (option.verdict === 'abstain') return role === 'falsifier' ? condition !== 'refute' : condition === 'unavailable'
      return option.evidence === current && (option.verdict === 'reject' ? condition === 'refute' : condition === 'support')
    }
    const target = specialistChoices[options.findIndex(choice)]
    return { id: `${id}-${role}`, family, role, prompt, options, target,
      exactRewards: options.map(option => Number(choice(option))),
      rejection: options.map(option => option.kind === 'assessment' && option.verdict === 'reject'),
      trueRejection: options.map(option => option.kind === 'assessment' && option.verdict === 'reject' && choice(option)),
      metadataLeak: options.map(option => option.kind === 'packet' && option.sender !== undefined),
      case: { id, scope, claim, condition, current, evidence, misleadingMajority },
    }
  }
  return specialistRoles.map(example)
}

export function generateSpecialistCorpus(plan: SpecialistStudy) {
  const findings: Finding[] = ['support', 'refute', 'unavailable']
  const rows = (split: z.infer<typeof cohort>) => split.families.flatMap((family, index) => {
    const first = split.start + index * split.perFamily
    const balanced = Array.from({ length: split.perFamily }, (_, offset) => findings[offset % findings.length])
    return shuffle(balanced, first, 'outcome-order').flatMap((condition, offset) => syntheticCase(family, first + offset, condition))
  })
  const splits = { train: rows(plan.train), calibration: rows(plan.calibration), holdout: rows(plan.holdout) }
  return { version: 1, complete: true, planHash: hashJson(plan), minimumPrecision: plan.minimumPrecision, minimumRecall: plan.minimumRecall, system: specialistSystem,
    splits, corpusHash: hashJson({ system: specialistSystem, splits }) }
}

export type SpecialistExample = ReturnType<typeof generateSpecialistCorpus>['splits']['holdout'][number]
export type SpecialistChoice = Choice
