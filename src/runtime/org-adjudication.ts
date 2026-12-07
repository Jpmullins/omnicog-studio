import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { docketRulingSchema } from '../kernel/events.js'
import { digest, identifier, summary } from '../kernel/spec.js'
import type { OrgLedger } from './org-ledger.js'

export const docketResolutionSchema = z.strictObject({
  head: digest,
  docket: digest,
  operator: identifier,
  ruling: docketRulingSchema,
  rationale: summary,
})

export function resolveOrganizationDocket(ledger: OrgLedger, run: string, input: z.infer<typeof docketResolutionSchema>, command: string = randomUUID()) {
  const { head, ...ruling } = docketResolutionSchema.parse(input)
  const owner = randomUUID()
  if (!ledger.acquire(run, owner)) throw new Error('Another executor holds the run lease.')
  try {
    const record = ledger.append({ run, owner, command, expectedHead: head, event: { type: 'docket.resolved', ...ruling } })
    return { record, snapshot: ledger.load(run)! }
  } finally {
    ledger.release(run, owner)
  }
}
