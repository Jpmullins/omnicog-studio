import { Worker } from 'node:worker_threads'
import type { AdaptiveReviewInput, inspectAdaptiveCharter } from './adaptive-review.js'
export class AdaptiveReviews {
  private closed = false
  private readonly pending = new Set<() => void>()
  inspect(input: AdaptiveReviewInput): Promise<ReturnType<typeof inspectAdaptiveCharter>> {
    if (this.closed) throw new Error('The adaptive plan checker is closed.')
    if (this.pending.size >= 2) throw new Error('Two adaptive plan checks are already running. Wait for one to finish.')
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./adaptive-review-worker.js', import.meta.url), { execArgv: [], workerData: input,
        resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 16 } })
      let settled = false
      const finish = (error?: Error, result?: ReturnType<typeof inspectAdaptiveCharter>) => {
        if (settled) return;settled = true;clearTimeout(timer);this.pending.delete(close);void worker.terminate()
        if (error) reject(error);else resolve(result!)
      }
      const close = () => finish(new Error('The adaptive plan check was closed.'))
      const timer = setTimeout(() => finish(new Error('The adaptive plan check exceeded 30 seconds. Use a smaller calibrated plan.')), 30000)
      this.pending.add(close)
      worker.once('message', result => finish(undefined, result))
      worker.once('error', () => finish(new Error('The adaptive plan checker stopped. Try a smaller file.')))
      worker.once('exit', () => finish(new Error('The adaptive plan checker stopped before returning its result.')))
    })
  }
  close() { this.closed = true;for (const close of [...this.pending]) close() }
}
