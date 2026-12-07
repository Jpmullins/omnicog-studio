import { randomUUID } from 'node:crypto'
import { researchResultSchema, ResearchSessionEnded } from "@omnicog/core/shared/research"
import type { ResearchPage, ResearchReader } from "@omnicog/core/shared/research"

export function desktopResearch(): ResearchReader | undefined {
  if (!process.send) return undefined
  const pending = new Map<string, { finish: (page?: ResearchPage, error?: Error) => void }>()
  process.on('message', value => {
    const result = researchResultSchema.safeParse(value)
    if (!result.success) return
    const { id, page, error, sessionEnded } = result.data
    pending.get(id)?.finish(page, sessionEnded ? new ResearchSessionEnded() : error ? new Error(error) : undefined)
  })

  const read: ResearchReader = (address, scope, abort, interaction, grant) => new Promise<ResearchPage>((resolve, reject) => {
    if (!process.connected) { reject(new Error('The desktop browser is unavailable.')); return }
    const id = randomUUID()
    const signal = AbortSignal.any([abort, AbortSignal.timeout(interaction?.step?.type === 'submit' ? 105000 : 18000)])
    const finish = (page?: ResearchPage, error?: Error) => {
      if (!pending.delete(id)) return
      signal.removeEventListener('abort', stop)
      if (page) resolve(page)
      else reject(error ?? new Error('The desktop browser returned no page.'))
    }
    const stop = () => {
      if (process.connected) process.send?.({ type: 'research-cancel', id }, () => undefined)
      finish(undefined, abort.aborted ? new Error('The page read was canceled.') : new Error('The page read timed out.'))
    }
    pending.set(id, { finish })
    signal.addEventListener('abort', stop, { once: true })
    if (signal.aborted) { stop(); return }
    process.send?.({ type: 'research-read', id, address, scope, interaction, grant }, error => {
      if (error) finish(undefined, new Error('The desktop browser is unavailable.'))
    })
  })
  read.closeSession = id => {
    if (process.connected) process.send?.({ type: 'research-close', id }, () => undefined)
  }
  read.releaseGrant = id => {
    if (process.connected) process.send?.({ type: 'research-release-grant', id }, () => undefined)
  }
  return read
}
