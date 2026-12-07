import { z } from 'zod'
import { identifier } from '../kernel/spec.js'
import { paretoHypervolume } from './panel-statistics.js'

const point = z.strictObject({ cost: z.number().nonnegative(), quality: z.number(), condition: identifier })
export const scalingStudySchema = z.strictObject({
  version: z.literal(1),
  axis: z.enum(['latency-ms', 'cost-micros', 'input-tokens', 'output-tokens', 'active-flops']),
  reference: z.strictObject({ cost: z.number().positive(), quality: z.number() }),
  single: z.array(point).min(1).max(1024),
  shadow: z.array(point).min(1).max(1024),
  institution: z.array(point).min(1).max(1024),
})

export function analyzeScaling(data: z.infer<typeof scalingStudySchema>) {
  for (const set of [data.single, data.shadow, data.institution]) {
    if (new Set(set.map(item => item.condition)).size !== set.length) throw new Error('Each arm needs a unique operating condition.')
    if (set.some(item => item.cost > data.reference.cost || item.quality < data.reference.quality)) {
      throw new Error('Use one dominated reference point for every arm.')
    }
  }
  const envelope = paretoHypervolume([...data.single.map(point => ({ ...point, arm: 'single' })),
    ...data.shadow.map(point => ({ ...point, arm: 'shadow' }))], data.reference)
  const union = paretoHypervolume([...envelope.frontier, ...data.institution.map(point => ({ ...point, arm: 'institution' }))], data.reference)
  return { axis: data.axis, reference: data.reference, envelope, union, institutionalExpansion: union.volume - envelope.volume }
}
