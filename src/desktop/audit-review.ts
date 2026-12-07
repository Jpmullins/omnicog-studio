import { Worker } from 'node:worker_threads'
import { auditReviewCommand, auditReviewLimit } from "@omnicog/core/shared/audit-review"
import type { AuditReviewReply } from "@omnicog/core/shared/audit-review"
type Pending = { resolve: (reply: AuditReviewReply) => void; reject: (cause: Error) => void; timer: ReturnType<typeof setTimeout> }
type Session = { id: string; worker: Worker; pending: Map<number, Pending>; next: number }
export class AuditReviews {
  private active?: Session
  command(value: unknown): Promise<AuditReviewReply> {
    const command = auditReviewCommand.parse(value)
    if (command.type === 'close') { if (this.active?.id === command.id) this.close();return Promise.resolve({}) }
    if (command.type === 'open') {
      if (Buffer.byteLength(command.text) > auditReviewLimit) throw new Error('Choose a workflow audit smaller than 64 MiB.')
      this.close()
      const worker = new Worker(new URL('./audit-review-worker.js', import.meta.url), { execArgv: [], workerData: { text: command.text, expectedHash: command.expectedHash }, resourceLimits: { maxOldGenerationSizeMb: 768, maxYoungGenerationSizeMb: 32 } })
      const session: Session = { id: command.id, worker, pending: new Map(), next: 0 };this.active = session
      worker.on('message', (reply: AuditReviewReply & { request: number; error?: string }) => {
        const pending = session.pending.get(reply.request);if (!pending) return
        session.pending.delete(reply.request);clearTimeout(pending.timer)
        if (reply.error) { pending.reject(new Error(reply.error));if (reply.request === 0 && this.active === session) this.close() }
        else pending.resolve({ summary: reply.summary, detail: reply.detail })
      })
      worker.on('error', cause => this.failed(session, cause.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'This audit needs more memory than the in-app reader allows. Use the offline verifier or individual unit journals.' : 'The audit reader stopped unexpectedly. Reopen the file to try again.'))
      worker.on('exit', () => { if (this.active === session) this.failed(session, 'The audit reader stopped. Reopen the file to continue.') })
      return this.wait(session, 0)
    }
    const session = this.active
    if (!session || session.id !== command.id) return Promise.reject(new Error('This audit is closed. Open a workflow audit first.'))
    if (session.pending.size >= 8) return Promise.reject(new Error('Wait for the current audit page to finish loading.'))
    const request = ++session.next, reply = this.wait(session, request)
    session.worker.postMessage({ request, stepId: command.stepId, page: command.page, query: command.query })
    return reply
  }
  private wait(session: Session, request: number) {
    return new Promise<AuditReviewReply>((resolve, reject) => {
      const timer = setTimeout(() => this.failed(session, 'Audit review took too long. Try a smaller export or the offline verifier.'), 60000)
      session.pending.set(request, { resolve, reject, timer })
    })
  }
  private failed(session: Session, reason: string) {
    for (const pending of session.pending.values()) { clearTimeout(pending.timer);pending.reject(new Error(reason)) }
    session.pending.clear();if (this.active === session) this.close()
  }
  close() {
    const session = this.active;this.active = undefined
    if (!session) return
    for (const pending of session.pending.values()) { clearTimeout(pending.timer);pending.resolve({ canceled: true }) }
    session.pending.clear();void session.worker.terminate()
  }
}
