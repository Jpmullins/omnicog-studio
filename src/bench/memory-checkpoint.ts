import { BenchmarkCheckpoint } from './benchmark-checkpoint.js'
import { memoryCallReceiptSchema } from './memory-receipt.js'
import type { MemoryCallReceipt } from './memory-receipt.js'

type MemoryKind = 'compare-memory' | 'memory-sentinel'

export class MemoryCheckpoint extends BenchmarkCheckpoint<MemoryCallReceipt, MemoryCallReceipt> {
  constructor(path: string, kind: MemoryKind, planHash: string) {
    super(path, kind, planHash, {
      label: 'memory', read: candidate => {
        memoryCallReceiptSchema.parse(candidate)
        return candidate as MemoryCallReceipt
      },
      recover: reservation => ({ ...reservation, failure: { kind: 'unconfirmed-dispatch' } }),
    })
  }
}

export async function withMemoryCheckpoint<T>(path: string | undefined, kind: MemoryKind, planHash: string,
  run: (checkpoint?: MemoryCheckpoint) => Promise<T>): Promise<T> {
  const checkpoint = path === undefined ? undefined : new MemoryCheckpoint(path, kind, planHash)
  try { return await run(checkpoint) }
  finally { checkpoint?.close() }
}
