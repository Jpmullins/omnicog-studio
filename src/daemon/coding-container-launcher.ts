import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { createServer, request } from 'node:http'

const [, , assistant, ...args] = process.argv
if (assistant !== 'claude' && assistant !== 'codex' && assistant !== 'opencode') process.exit(1)
if (assistant === 'claude') mkdirSync('/tmp/claude', { recursive: true, mode: 0o700 })

// The container has only loopback. The mounted socket accepts model requests
// via the desktop daemon, which retains the real provider credentials.
const bridge = createServer((incoming, outgoing) => {
  const upstream = request({ socketPath: '/relay/model.sock', path: incoming.url, method: incoming.method, headers: incoming.headers }, response => {
    outgoing.writeHead(response.statusCode ?? 502, response.headers)
    response.pipe(outgoing)
  })
  upstream.once('error', () => { if (!outgoing.headersSent) outgoing.writeHead(502); outgoing.end() })
  outgoing.once('close', () => { if (!outgoing.writableFinished) upstream.destroy() })
  incoming.pipe(upstream)
})
bridge.listen(8765, '127.0.0.1', () => {
  const child = spawn('/runtime/' + assistant, args, { stdio: 'inherit' })
  child.once('error', error => { console.error(error.message); process.exit(1) })
  child.once('exit', code => process.exit(code ?? 1))
  process.once('SIGTERM', () => child.kill('SIGTERM'))
})
