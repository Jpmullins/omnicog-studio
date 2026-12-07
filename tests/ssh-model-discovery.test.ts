import test from 'node:test'
import assert from 'node:assert/strict'
import { SshModelDiscovery } from '../src/desktop/ssh-model-discovery.js'

test('SSH model discovery probes bounded common ports, distinguishes protected endpoints and closes every temporary forward', async () => {
  const opened: number[] = [], closed: number[] = []
  const tunnels = { open: async (options: { destinationPort: number }) => { opened.push(options.destinationPort);return { port: options.destinationPort, url: 'http://127.0.0.1:' + options.destinationPort + '/v1' } }, close: (port: number) => { closed.push(port) } }
  const discovery = new SshModelDiscovery(tunnels, async url => {
    if (url.includes(':11434/')) return [{ id: 'qwen-local' }]
    if (url.includes(':4000/')) throw Error('HTTP 401: authentication required')
    if (url.includes(':8000/')) return []
    throw Error('Connection refused')
  })
  const result = await discovery.find('spark-tail')
  assert.equal(result.length, 3);assert.deepEqual(result[0].models, [{ id: 'qwen-local' }]);assert.equal(result[0].requiresKey, false)
  assert.equal(result[1].requiresKey, true);assert.equal(result[1].name, 'Protected endpoint');assert.equal(result[1].ssh.destinationPort, 4000);assert.deepEqual(result[1].models, [])
  assert.equal(result[2].requiresKey, false);assert.deepEqual(result[2].models, [])
  assert.deepEqual(opened, [11434, 4000, 8000, 1234, 8080]);assert.deepEqual(closed, opened)
})
test('SSH handshake failure stops searching, and invalid hosts never reach the tunnel boundary', async () => {
  let calls = 0
  const discovery = new SshModelDiscovery({ open: async () => { calls++;throw Error('SSH forwarding failed') }, close: () => assert.fail('No tunnel was opened') })
  await assert.rejects(discovery.find('spark-tail'), /SSH forwarding/);assert.equal(calls, 1)
  assert.throws(() => discovery.find('-o ProxyCommand=bad'));assert.equal(calls, 1)
})
test('Concurrent requests share one host search and cannot create parallel discovery tunnels', async () => {
  let release!: () => void;const gate = new Promise<void>(resolve => { release = resolve });let calls = 0
  const discovery = new SshModelDiscovery({ open: async options => { calls++;await gate;return { port: options.destinationPort, url: 'http://127.0.0.1:' + options.destinationPort + '/v1' } }, close: () => {} }, async () => [])
  const a = discovery.find('spark-tail'), b = discovery.find('spark-tail');assert.equal(a,b)
  await assert.rejects(discovery.find('other-host'), /already running/);assert.equal(calls, 1)
  release();await a;assert.equal(calls, 5);await discovery.find('other-host');assert.equal(calls, 10)
})
test('Real catalog probes send no credentials and release the forward after HTTP authentication challenges', async context => {
  let requests = 0, closes = 0
  context.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => { requests++;assert.equal(new Headers(init.headers).has('authorization'), false);return Response.json({ error: 'key required' }, { status: 401 }) })
  const discovery = new SshModelDiscovery({ open: async options => ({ port: options.destinationPort, url: 'http://127.0.0.1:' + options.destinationPort + '/v1' }), close: () => { closes++ } })
  const result = await discovery.find('spark-tail');assert.equal(requests,5);assert.equal(closes,5);assert(result.every(endpoint => endpoint.requiresKey))
})


test('SSH setup errors distinguish host identity, sign-in and network failures without returning raw diagnostics', async () => {
  const { sshConnectionIssue } = await import('../src/desktop/tunnels.js')
  assert.match(sshConnectionIssue('REMOTE HOST IDENTIFICATION HAS CHANGED!'), /identity has changed/)
  assert.match(sshConnectionIssue('Host key verification failed.'), /not verified/)
  assert.match(sshConnectionIssue('Permission denied (publickey).'), /sign-in was refused/)
  assert.match(sshConnectionIssue('Could not resolve hostname spark-tail'), /could not be found/)
  assert.match(sshConnectionIssue('Connection timed out'), /VPN/)
  assert(!sshConnectionIssue('opaque debug credential=private-data').includes('private-data'))
})


test('Closing discovery stops new SSH forwards while releasing an in-flight probe', async () => {
  let release!: () => void;const gate = new Promise<void>(resolve => { release = resolve });let opened = 0, closed = 0
  const discovery = new SshModelDiscovery({ open: async options => { opened++;return { port: options.destinationPort, url: 'http://127.0.0.1:1234/v1' } }, close: () => { closed++ } }, async () => { await gate;return [] })
  const pending = discovery.find('spark-tail');await Promise.resolve();discovery.close();release()
  await assert.rejects(pending, /canceled/);assert.equal(opened,1);assert.equal(closed,1)
  await assert.rejects(discovery.find('spark-tail'), /closed/)
})
