import { z } from 'zod'
import { replayJournal } from '../kernel/journal.js'

const recoveryTarget = z.number().int().min(1).max(31_536_000_000)
export const recoveryTargetSchema = z.string().regex(/^[1-9][0-9]{0,10}$/).transform(Number).pipe(recoveryTarget)

type Interruption = {
  phase: string
  kind: 'pause' | 'viability'
  pausedAt: number
  pauseHead: string
  pauseCount: number
  resumeAttempts: number
  firstResumedAt?: number
  endedAt?: number
  endHead?: string
  outcome: 'pending' | 'recovered' | 'canceled' | 'budget-breached'
}

export function measureOrganizationRecovery(records: Iterable<unknown>, expectedHead: string, targetMs: number) {
  recoveryTarget.parse(targetMs)
  const interruptions: Interruption[] = []
  let active: Interruption | undefined
  const { head, state } = replayJournal(records, expectedHead, (prior, frame) => {
    const { hash, event, at } = frame.head
    if (event.type === 'run.paused' || event.type === 'viability.paused') {
      if (active) active.pauseCount++
      else {
        active = { phase: frame.state.spec.phases[frame.state.phase].id, kind: event.type === 'run.paused' ? 'pause' : 'viability',
          pausedAt: at, pauseHead: hash, pauseCount: 1, resumeAttempts: 0, outcome: 'pending' }
        interruptions.push(active)
      }
      return
    }
    if (!active) return
    if (event.type === 'run.resumed') {
      active.resumeAttempts++
      active.firstResumedAt ??= at
    }
    const status = frame.state.status
    const finished = frame.state.outcomes.at(-1)?.outcome.kind
    const validReport = frame.state.outcomes.length > (prior?.state.outcomes.length ?? 0) && finished !== 'failure'
    if (status === 'canceled' || status === 'budget-breached') active.outcome = status
    else if (active.resumeAttempts && (validReport || event.type === 'phase.closed')) active.outcome = 'recovered'
    if (active.outcome !== 'pending') {
      active.endHead = hash
      active.endedAt = at
      active = undefined
    }
  })
  const episodes = interruptions.map(interruption => {
    const elapsedMs = (interruption.endedAt ?? head.at) - interruption.pausedAt
    const target = interruption.outcome === 'recovered' && elapsedMs <= targetMs ? 'met'
      : interruption.outcome === 'pending' && elapsedMs <= targetMs ? 'pending' : 'missed'
    return { ...interruption, elapsedMs, target }
  })
  return { version: 1, run: head.run, head: head.hash, status: state.status, observedAt: head.at, targetMs,
    forkedFrom: state.forkedFrom, interruptions: episodes, counts: {
      met: episodes.filter(episode => episode.target === 'met').length,
      missed: episodes.filter(episode => episode.target === 'missed').length,
      pending: episodes.filter(episode => episode.target === 'pending').length,
    } }
}
