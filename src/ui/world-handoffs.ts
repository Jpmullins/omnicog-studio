import type { WorldHandoff, WorldWorkEvent } from '../shared/world-work.js'

export type HandoffCursor = { commissionId: string; sequence: number }

export function readHandoffs(cursor: HandoffCursor | undefined, commissionId: string, events: WorldWorkEvent[]) {
  const watching = cursor?.commissionId === commissionId
  const previous = watching ? cursor.sequence : 0
  let sequence = previous
  const routes: WorldHandoff[] = []
  for (const event of events) {
    if (event.sequence <= sequence) continue
    sequence = event.sequence
    if (watching && event.kernel === 'communication' && event.handoff) routes.push(event.handoff)
  }
  return { cursor: { commissionId, sequence }, routes }
}
