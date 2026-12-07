import { parentPort, workerData } from 'node:worker_threads'
import { AuditDocument } from "@omnicog/core/runtime/audit-document"
import { z } from 'zod'
function reason(cause: unknown) {
  if (cause instanceof SyntaxError) return 'This file is not valid JSON. Choose an Omnicog workflow audit export.'
  if (cause instanceof z.ZodError) return 'This file does not match the Omnicog workflow audit format. ' + cause.issues.slice(0, 3).map(issue => issue.message).join(' ')
  return cause instanceof Error ? cause.message : 'This audit could not be verified.'
}
try {
  const document = new AuditDocument(workerData.text, workerData.expectedHash)
  parentPort!.postMessage({ request: 0, summary: document.summary() })
  parentPort!.on('message', (request: { request: number; stepId: string; page: number; query: string }) => {
    try { parentPort!.postMessage({ request: request.request, detail: document.detail(request.stepId, request.page, request.query) }) }
    catch (cause) { parentPort!.postMessage({ request: request.request, error: reason(cause) }) }
  })
} catch (cause) { parentPort!.postMessage({ request: 0, error: reason(cause) });parentPort!.close() }
