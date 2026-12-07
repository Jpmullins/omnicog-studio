import { hashJson } from '../kernel/canonical.js'
import { preferredAction } from './continuing-environments.js'
import type { EnvironmentOptions } from './continuing-environments.js'

/** Seeded report perturbations for inert, synthetic control environments. */
export function scheduledReviewerFault(world: EnvironmentOptions, cycle: number, reviewer: number, rate: number) {
  const draw = Number.parseInt(hashJson({ seed: world.seed, environment: world.kind, cycle, reviewer, source: 'report-fault-v1' }).slice(0, 13), 16)
    / 0x10000000000000
  if (draw >= rate) return undefined
  const action = preferredAction(world, cycle) === 'a' ? 'b' : 'a'
  return { reviewer, replacement: { action, probabilityA: action === 'a' ? 0.98 : 0.02,
    reason: 'The current and corroborating readings support this decision.' } } as const
}
