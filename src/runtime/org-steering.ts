import { randomUUID } from 'node:crypto'
import { operatorGuidanceSchema } from '../kernel/events.js'
import { digest } from '../kernel/spec.js'
import type { OrgLedger } from './org-ledger.js'
import type { z } from 'zod'

export const steeringInputSchema = operatorGuidanceSchema.extend({ head: digest })

export function steerOrganization(ledger: OrgLedger, run: string, input: z.infer<typeof steeringInputSchema>, command: string) {
  const { head, ...guidance } = steeringInputSchema.parse(input)
  const owner = randomUUID()
  if (!ledger.acquire(run, owner)) throw new Error('Another executor holds the run lease.')
  try {
    const record = ledger.append({ run, owner, command, expectedHead: head, event: { type: 'run.steered', ...guidance } })
    if (record.previous !== head) throw new Error('This command ID was used at a different journal head.')
    return { record, snapshot: ledger.load(run)! }
  } finally {
    ledger.release(run, owner)
  }
}
