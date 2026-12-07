import type { Client } from '@a2a-js/sdk/client'
import type { ExecutorReceipt, WorkerConfig, WorkerProfile, WorkerStatus } from "@omnicog/core/shared/workers"
import { workerAddress, workerToken } from "@omnicog/core/shared/workers"
import { connectA2aWorker, dispatchA2aWorker } from "@omnicog/core/daemon/a2a-client"
import type { Store } from './store.js'

type ReadyWorker = { profile: WorkerProfile; client: Client; active: number; lastAssigned: number; error?: string }
export type WorkerLease = { receipt: ExecutorReceipt; generate: (prompt: string, signal: AbortSignal, onReceipt: (id: string) => void) => Promise<string>; release: () => void }

export class WorkerPool {
  private readonly ready = new Map<string, ReadyWorker>()
  private readonly connecting = new Set<string>()
  private assignments = 0

  constructor(private readonly store: Store) {}

  snapshot(): WorkerStatus[] {
    return this.store.listWorkers().map(profile => {
      const state = this.ready.get(profile.id)
      return { ...profile, online: Boolean(state && !state.error), active: state?.active ?? 0, error: state?.error }
    })
  }

  async connect(config: WorkerConfig, token: string, forwardedUrl?: string): Promise<WorkerProfile> {
    if (!workerToken.safeParse(token).success) throw new Error('Enter the worker pairing token.')
    const original = workerAddress(config.baseUrl)
    const address = workerAddress(forwardedUrl ?? original.href)
    if (config.ssh && (!forwardedUrl || address.hostname !== '127.0.0.1')) throw new Error('Connect the worker through its SSH tunnel.')
    if (this.connecting.has(config.id) || this.ready.get(config.id)?.active) throw new Error('Wait for this worker to finish its current connection or tasks.')
    this.connecting.add(config.id)
    try {
      const { info, client, name } = await connectA2aWorker(address.href, token)
      if ([...this.ready.values()].some(worker => worker.profile.id !== config.id && worker.profile.instanceId === info.instanceId)) {
        throw new Error('This executor is already paired.')
      }
      const profile = { ...config, ...info, name }
      this.ready.set(config.id, { profile, client, active: 0, lastAssigned: 0 })
      this.store.saveWorker(profile)
      return profile
    } finally { this.connecting.delete(config.id) }
  }

  remove(id: string) {
    if (this.connecting.has(id) || this.ready.get(id)?.active) throw new Error('Pause or finish the tasks using this worker before removing it.')
    this.ready.delete(id)
    this.store.deleteWorker(id)
  }

  disconnected(id: string) {
    const worker = this.ready.get(id)
    if (worker) worker.error = 'The SSH tunnel closed.'
    this.store.onChange?.()
  }

  requireOnline(ids: string[]) {
    if (ids.some(id => !this.hasOnline([id]))) throw new Error('Reconnect the selected remote workers to continue.')
  }

  hasOnline(ids: string[]) {
    return ids.some(id => {
      const worker = this.ready.get(id)
      return worker && !worker.error
    })
  }

  take(ids: string[]): WorkerLease | undefined {
    const ready = ids.flatMap(id => {
      const worker = this.ready.get(id)
      return worker && !worker.error && worker.active < worker.profile.slots ? [worker] : []
    }).sort((left, right) => left.active / left.profile.slots - right.active / right.profile.slots || left.active - right.active || left.lastAssigned - right.lastAssigned)
    const chosen = ready[0]
    if (!chosen) return
    chosen.active += 1
    chosen.lastAssigned = ++this.assignments
    const { id, name, model, instanceId } = chosen.profile
    let held = true
    return {
      receipt: { id, name, model, instanceId },
      generate: (prompt, signal, onReceipt) => this.dispatch(chosen, prompt, signal, onReceipt),
      release: () => {
        if (!held) return
        held = false
        chosen.active -= 1
        this.store.onChange?.()
      },
    }
  }

  async cancelReceipt(receipt: ExecutorReceipt) {
    const worker = this.ready.get(receipt.id)
    if (worker?.profile.instanceId !== receipt.instanceId || !receipt.remoteTaskId) return
    await worker.client.cancelTask({ id: receipt.remoteTaskId, tenant: '', metadata: undefined }, { signal: AbortSignal.timeout(2000) }).catch(() => undefined)
  }

  private async dispatch(worker: ReadyWorker, prompt: string, abort: AbortSignal, onReceipt: (id: string) => void): Promise<string> {
    const signal = AbortSignal.any([abort, AbortSignal.timeout(130_000)])
    const { text } = await dispatchA2aWorker(worker.client, prompt, signal, {
      onReceipt,
      onDisconnect: () => {
        if (abort.aborted) return
        worker.error = 'The worker connection was interrupted. Reconnect before retrying.'
        this.store.onChange?.()
      },
    })
    return text
  }
}
