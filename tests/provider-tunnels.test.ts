import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { ProviderTunnels } from '../src/desktop/provider-tunnels.js'
import type { Provider } from '../src/shared/protocol.js'
const provider: Provider = { id: 'spark', name: 'Spark', model: 'qwen', kind: 'compatible', baseUrl: 'http://127.0.0.1:1/v1', ssh: { host: 'spark-tail', destinationPort: 4000, path: '/v1' } }
function child() { return Object.assign(new EventEmitter(), { exitCode: null as number | null, signalCode: null as string | null }) }

test('Established SSH model connections recover on a new port and stop recovering when removed', async () => {
  const children: ReturnType<typeof child>[] = [], installed: number[] = [], closed: number[] = []
  let unavailable = 0
  const tunnels = new ProviderTunnels({
    open: async () => { const process = child(); children.push(process); const port = 40000 + children.length; return { port, url: 'http://127.0.0.1:' + port + '/v1', child: process } },
    close: port => { closed.push(port) },
    install: async (value, key) => { assert.equal(key, 'saved-key'); installed.push(Number(new URL(value.baseUrl).port)) },
    unavailable: async () => { unavailable++ },
  }, 5)
  try {
    await tunnels.connect(provider, 'saved-key')
    children[0].exitCode = 1; children[0].emit('exit')
    for (let i = 0; i < 100 && installed.length < 2; i++) await delay(5)
    assert.deepEqual(installed, [40001, 40002]); assert.equal(unavailable, 1)
    await tunnels.remove(provider.id)
    children[1].emit('exit'); await delay(30)
    assert.equal(children.length, 2); assert.ok(closed.includes(40002))
  } finally { await tunnels.close() }
})

test('Startup restores retry an unavailable SSH host, while a failed replacement keeps the working route', async () => {
  let attempts = 0, fail = true
  const installed: string[] = []
  const tunnels = new ProviderTunnels({
    open: async () => { attempts++; if (fail) throw new Error('Host unavailable'); return { port: 41000, url: 'http://127.0.0.1:41000/v1', child: child() } },
    close: () => undefined, install: async (_provider, key) => { installed.push(key) }, unavailable: async () => undefined,
  }, 5)
  try {
    await assert.rejects(tunnels.connect(provider, 'old-key', true), /Host unavailable/)
    fail = false
    for (let i = 0; i < 100 && !installed.length; i++) await delay(5)
    assert.deepEqual(installed, ['old-key'])
    fail = true
    await assert.rejects(tunnels.connect(provider, 'replacement-key'), /Host unavailable/)
    assert.deepEqual(installed, ['old-key'])
    assert.ok(attempts >= 3)
  } finally { await tunnels.close() }
})
