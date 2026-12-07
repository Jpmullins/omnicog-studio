import { execFile, spawn } from 'node:child_process'
import type { ChildProcessByStdio } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Readable, Writable } from 'node:stream'
import { promisify } from 'node:util'
import type { SshWorkerLaunch } from "@omnicog/core/shared/workers"
import { workerAddress } from "@omnicog/core/shared/workers"

const run = promisify(execFile)
const archive = fileURLToPath(new URL('../../worker/omnicog-worker.tgz', import.meta.url))
const nodeVersion = '24.21.0'
const maxPackageBytes = 16 * 1024 * 1024
const maxRuntimeBytes = 96 * 1024 * 1024
const runtimes = {
  'linux-arm64': '724282c3b43aec998aa9527380465b45d229e021b58035f5f4f63095eabfe5d5',
  'linux-x64': '6e1db87ef58b8819e5d5402eff1536491b18edd8eb7bee5ef7897876e88dc5ff',
  'darwin-arm64': 'bed7eea5325e1108f32ce5228ddd6a5f0f08a499ee42aa7442aea583702f6057',
  'darwin-x64': '1462cb3b3046b815cf8ea436d3da450ec1a9f11dac7e5a46b0ada5305d7e8097',
} as const

function sshArgs(host: string, command: string) {
  return ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ClearAllForwardings=yes',
    '-o', 'ForwardAgent=no', '-o', 'ForwardX11=no', '-o', 'ControlPath=none',
    '-o', 'ServerAliveInterval=12', '-o', 'ServerAliveCountMax=2', '-o', 'ConnectTimeout=8', '--', host, command]
}

const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'"
const remote = (script: string) => 'sh -c ' + quote(script)
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')

async function inspect(host: string, signal: AbortSignal) {
  const command = remote(`printf 'omnicog-worker-platform %s %s %s\n' "$(uname -s)" "$(uname -m)" "$(node --version 2>/dev/null || true)"`)
  const { stdout } = await run('ssh', sshArgs(host, command), { signal, timeout: 15_000, maxBuffer: 12_000 }).catch(cause => {
    if (signal.aborted) throw signal.reason
    throw new Error('Could not reach the SSH host. Check the alias, known host key, and SSH identity.', { cause })
  })
  const [, operatingSystem, machine, version = ''] = /^omnicog-worker-platform (\w+) ([\w-]+)\s*(v[\d.]+)?$/m.exec(stdout) ?? []
  if (!operatingSystem || !machine) throw new Error('Could not determine the SSH host’s operating system and CPU.')
  const [major, minor] = version.slice(1).split('.').map(Number)
  const hasNode = major > 24 || major === 24 && minor >= 12
  const cpu = /^(?:arm64|aarch64)$/.test(machine) ? 'arm64' : /^(?:x86_64|amd64)$/.test(machine) ? 'x64' : machine
  return { hasNode, platform: operatingSystem.toLowerCase() + '-' + cpu }
}

async function nodeArchive(platform: string, directory: string, signal: AbortSignal) {
  const checksum = runtimes[platform as keyof typeof runtimes]
  if (!checksum) throw new Error('Automatic Node setup supports ARM64 and x64 on Linux and macOS. This host needs Node.js 24.12 or newer.')
  const name = 'node-v' + nodeVersion + '-' + platform
  const path = join(directory, name + '.tar.gz')
  const cached = await stat(path).then(file => file.size <= maxRuntimeBytes ? readFile(path) : undefined).catch(() => undefined)
  if (cached && digest(cached) === checksum) return { name, bytes: cached }
  const response = await fetch('https://nodejs.org/dist/v' + nodeVersion + '/' + name + '.tar.gz', {
    redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(100_000)]),
  })
  if (!response.ok || !response.body) throw new Error('Could not download Node.js for the SSH host.')
  const reader = response.body.getReader()
  const buffers: Buffer[] = []
  let size = 0
  try {
    for (;;) {
      const next = await reader.read()
      if (next.done) break
      size += next.value.byteLength
      if (size > maxRuntimeBytes) throw new Error('The Node.js download exceeded the expected size.')
      buffers.push(Buffer.from(next.value))
    }
  } finally { await reader.cancel().catch(() => undefined) }
  const bytes = Buffer.concat(buffers, size)
  if (digest(bytes) !== checksum) throw new Error('The Node.js download failed its SHA-256 check.')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const temporary = path + '.' + randomUUID() + '.partial'
  try { await writeFile(temporary, bytes, { mode: 0o600 }); await rename(temporary, path) }
  finally { await rm(temporary, { force: true }) }
  return { name, bytes }
}

function launchScript(launch: SshWorkerLaunch, packageSize: number, runtime?: { name: string; bytes: Buffer }) {
  const flags = ['--ssh-session', '--listen', '127.0.0.1', '--port', '0', '--slots', String(launch.slots)]
  if (launch.name) flags.push('--name', launch.name)
  if (launch.provider) flags.push('--provider-url', launch.provider.url, '--model', launch.provider.model, '--direct-responses')
  return remote(`set -eu
umask 077
scratch=$(mktemp -d "\u0024{TMPDIR:-/tmp}/omnicog-worker.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
trap 'exit 143' HUP INT TERM
IFS= read -r OMNICOG_WORKER_TOKEN
IFS= read -r OMNICOG_WORKER_MODEL_KEY
export OMNICOG_WORKER_TOKEN OMNICOG_WORKER_MODEL_KEY
head -c ${packageSize} > "$scratch/worker.tgz"
tar -xzf "$scratch/worker.tgz" -C "$scratch"
${runtime ? `head -c ${runtime.bytes.length} > "$scratch/node.tgz"
tar -xzf "$scratch/node.tgz" -C "$scratch" ${quote(runtime.name + '/bin/node')}
node="$scratch/"${quote(runtime.name + '/bin/node')}` : 'node=node'}
"$node" "$scratch/package/worker.mjs" ${flags.map(quote).join(' ')}`)
}

export type SshWorkerSession = { port: number; token: string; onExit: (callback: () => void) => void; close: () => void }
type Process = ChildProcessByStdio<Writable, Readable, Readable>

function endpointFromChild(child: Process, signal: AbortSignal) {
  return new Promise<number>((resolve, reject) => {
    let output = ''
    let errors = ''
    const stderr = (chunk: Buffer) => { if (errors.length < 400) errors += chunk.toString().slice(0, 400 - errors.length) }
    const cleanup = () => {
      child.stdout.off('data', stdout)
      child.stderr.off('data', stderr)
      child.off('close', exited)
      signal.removeEventListener('abort', abort)
      child.stdout.resume()
      child.stderr.resume()
    }
    const fail = (error: unknown) => { cleanup(); reject(error) }
    const abort = () => fail(signal.reason)
    const exited = () => {
      const modelMissing = errors.includes('Specify --provider-url and --model')
      fail(new Error(modelMissing ? 'No compatible model was found on this SSH host. Choose a model endpoint in Worker options.'
        : 'The remote worker exited before it was ready. Check SSH access and the host’s Node.js and model availability.'))
    }
    const stdout = (chunk: Buffer) => {
      output += chunk.toString()
      if (output.length > 12_000) { fail(new Error('The SSH worker returned an unexpected startup response.')); return }
      const match = /^Worker endpoint: ([^\r\n]+)\r?\n/m.exec(output)
      if (!match) return
      try {
        const url = workerAddress(match[1])
        if (url.origin !== 'http://127.0.0.1:' + url.port || url.pathname !== '/' || !url.port) throw new Error()
        cleanup()
        resolve(Number(url.port))
      } catch { fail(new Error('The remote worker must listen on its loopback interface.')) }
    }
    child.stdout.on('data', stdout)
    child.stderr.on('data', stderr)
    child.once('close', exited)
    child.once('error', fail)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
  })
}

export async function startSshWorker(launch: SshWorkerLaunch, key: string, directory: string, signal: AbortSignal): Promise<SshWorkerSession> {
  const worker = await stat(archive).then(async file => file.size > 0 && file.size < maxPackageBytes ? readFile(archive) : undefined).catch(() => undefined)
  if (!worker) throw new Error('The desktop build is missing its bundled worker package.')
  const { hasNode, platform } = await inspect(launch.host, signal)
  const runtime = hasNode ? undefined : await nodeArchive(platform, directory, signal)
  signal.throwIfAborted()
  const child = spawn('ssh', sshArgs(launch.host, launchScript(launch, worker.length, runtime)), { stdio: ['pipe', 'pipe', 'pipe'] })
  const token = randomBytes(32).toString('base64url')
  const startup = AbortSignal.any([signal, AbortSignal.timeout(180_000)])
  const ready = endpointFromChild(child, startup)
  child.stdin.on('error', () => undefined)
  let heartbeat: NodeJS.Timeout | undefined
  function stopHeartbeat() { clearInterval(heartbeat) }
  child.once('close', stopHeartbeat)
  const close = () => {
    stopHeartbeat()
    child.stdin.end()
    const fallback = setTimeout(() => child.kill(), 3000)
    fallback.unref()
    child.once('close', () => clearTimeout(fallback))
  }
  const send = (data: string | Buffer) => new Promise<void>((resolve, reject) => child.stdin.write(data, error => error ? reject(error) : resolve()))
  const upload = async () => {
    await send(token + '\n' + key + '\n')
    await send(worker)
    if (runtime) await send(runtime.bytes)
    heartbeat = setInterval(() => { if (!child.stdin.destroyed) child.stdin.write('keep\n') }, 8000)
    heartbeat.unref()
  }
  try {
    const [port] = await Promise.all([ready, upload()])
    return { port, token, close, onExit: callback => {
      if (child.exitCode !== null || child.signalCode !== null) callback()
      else child.once('close', callback)
    } }
  } catch (cause) {
    close()
    if (signal.aborted) throw new Error('SSH worker startup canceled.')
    throw cause
  }
}
