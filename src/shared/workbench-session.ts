import { z } from 'zod'

const id = z.string().min(1).max(512)
export const workbenchPage = z.enum(['organizations', 'assistant', 'swarms', 'live', 'institutions', 'templates', 'repositories', 'apps', 'connections'])
export const swarmView = z.enum(['observe', 'workspaces', 'room', 'graph', 'timeline', 'artifacts', 'sources', 'changes', 'institution'])

const cursor = z.number().min(-8_640_000_000_000_000).max(8_640_000_000_000_000).nullable()
const lane = z.string().max(1000)
const liveWorkbenchView = z.strictObject({
  attachmentId: z.uuid(),
  cursor,
  agent: id.optional(),
  lane,
  board: z.boolean(),
  custom: z.boolean(),
  customOpened: z.boolean(),
  layout: id.nullable().optional(),
})

export const workbenchLocation = z.strictObject({
  page: workbenchPage,
  selected: id,
  tab: swarmView,
  cursor,
  agent: id.optional(),
  lane,
  channel: id.optional(),
  thread: id.optional(),
  layout: id.nullable().optional(),
  board: z.boolean(),
  conversation: z.boolean(),
  browser: z.boolean(),
  live: liveWorkbenchView.optional(),
})

export const workbenchCommandSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('status') }),
  z.strictObject({ type: z.literal('location'), location: workbenchLocation }),
  z.strictObject({ type: z.literal('import'), title: z.string().max(512), text: z.string() }),
  z.strictObject({ type: z.literal('importJournal'), text: z.string() }),
  z.strictObject({ type: z.literal('read'), id }),
  z.strictObject({ type: z.literal('close'), id }),
])

export type WorkbenchLocation = z.infer<typeof workbenchLocation>
export type LiveWorkbenchView = z.infer<typeof liveWorkbenchView>
export type WorkbenchCommand = z.infer<typeof workbenchCommandSchema>
export type RecordingTab = { id: string; title: string }
export type WorkbenchSessionState = { location?: WorkbenchLocation; recordings: RecordingTab[]; problem?: string }
export type WorkbenchReply = { session?: WorkbenchSessionState; recording?: RecordingTab; text?: string }
