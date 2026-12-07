import { z } from 'zod'
import { identifier } from "@omnicog/core/kernel/spec"

export const studioBrief = z.strictObject({
  title: z.string().trim().min(3).max(100),
  findings: z.string().trim().min(80).max(3600),
  request: z.string().trim().min(80).max(3600),
})

const move = z.string().regex(/^[a-z0-9-]{1,48}$/)
export const gameDraft = z.strictObject({
  title: z.string().trim().min(3).max(100),
  notes: z.string().trim().min(30).max(3500),
  markup: z.string().min(100).max(24000),
  css: z.string().min(10).max(13000),
  script: z.string().min(100).max(28000),
  win: z.array(move).min(3).max(25),
  lose: z.array(move).min(1).max(25),
})
export type GameDraft = z.infer<typeof gameDraft>

export const gameProbe = gameDraft.pick({ win: true, lose: true }).extend({
  html: z.string().min(200).max(70000),
})
export type GameProbe = z.infer<typeof gameProbe>
export type GameChecks = { name: string; passed: boolean; detail: string }[]
export type GameVerifier = (candidate: GameProbe, signal: AbortSignal) => Promise<GameChecks>
export const gameBrowserRequest = gameProbe.extend({ type: z.literal('world-game-check'), id: z.uuid() })
export const gameBrowserResult = z.strictObject({
  type: z.literal('world-game-result'), id: z.uuid(),
  checks: z.array(z.strictObject({
    name: z.string().max(200), passed: z.boolean(), detail: z.string().max(1000),
  })).max(20).optional(),
  error: z.string().max(2000).optional(),
})

const entry = z.string().trim().min(1).max(160)
const requestId = z.uuid()
export const worldWorkCommand = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('start'), id: requestId, world: entry, requester: entry, studio: entry,
    providerId: z.string().min(1).max(100), brief: z.string().trim().min(16).max(4000) }),
  z.strictObject({ type: z.literal('list'), worldId: identifier }),
  z.strictObject({ type: z.literal('read'), id: requestId }),
  z.strictObject({ type: z.literal('review'), id: requestId }),
  z.strictObject({ type: z.literal('file'), id: requestId, repo: z.enum(['brief', 'game']), path: z.enum(['brief.md', 'index.html', 'README.md', 'review.xml']),
    commit: z.string().regex(/^[0-9a-f]{40}$/).optional() }),
  z.strictObject({ type: z.literal('play'), id: requestId }),
  z.strictObject({ type: z.literal('continue'), id: requestId }),
  z.strictObject({ type: z.literal('stop'), id: requestId }),
  z.strictObject({ type: z.literal('recheck'), id: requestId, commit: z.string().regex(/^[0-9a-f]{40}$/),
    win: gameProbe.shape.win, lose: gameProbe.shape.lose }),
])
export type WorldWorkCommand = z.infer<typeof worldWorkCommand>

export type WorldHandoff = {
  fromPlaceId: string
  toPlaceId: string
  kind: 'brief' | 'delivery'
}

export type WorldWorkEvent = {
  sequence: number
  worldSequence?: number
  worldHash?: string
  at: number
  kernel: 'authority' | 'communication' | 'resources' | 'work' | 'decision'
  text: string
  from?: string
  to?: string
  body?: string
  handoff?: WorldHandoff
}
export type WorldWorkCommit = { id: string; title: string; files: string[] }
export type WorldCommission = {
  id: string
  worldId: string
  from: { id: string; rootId: string; name: string }
  to: { id: string; rootId: string; name: string }
  providerId: string
  status: 'research' | 'building' | 'reviewing' | 'delivered' | 'declined' | 'interrupted' | 'failed' | 'stopped'
  request?: string
  title?: string
  attempts: number
  calls: number
  briefCommit?: WorldWorkCommit
  commits: WorldWorkCommit[]
  checks?: GameChecks
  runId?: string
  deliveredCommit?: string
  error?: string
}
export type WorldWorkResult = {
  commission?: WorldCommission
  commissions?: WorldCommission[]
  events?: WorldWorkEvent[]
  file?: { path: string; commit: string; text: string }
  review?: {
    runId: string
    revision: number
    status: string
    commit: string
    artifactHash?: string
    approvals?: number
    families?: number
    requiresEvidence?: boolean
    verdict?: string
    reason?: string
    evidence: { id: string; summary: string; finding: string; checked: boolean }[]
    reports: { name: string; phase: string; result: string; text: string }[]
  }
}
