import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { createConnection, createServer } from 'node:net'
import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { workerSshHost } from "@omnicog/core/shared/workers"

export const tunnelSchema = z.object({
  host: workerSshHost,
  destinationPort: z.number().int().min(1).max(65535),
  path: z.string().regex(/^\/[A-Za-z0-9_./-]*$/).max(100),
})
export type TunnelOptions = z.infer<typeof tunnelSchema>

async function availablePort(): Promise<number> {
  const listener = createServer()
  await new Promise<void>((resolve, reject) => {
    listener.once('error', reject)
    listener.listen(0, '127.0.0.1', resolve)
  })
  const address = listener.address()
  await new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve()))
  if (!address || typeof address === 'string') throw new Error('Could not allocate a loopback port.')
  return address.port
}

function canConnect(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const socket = createConnection({ host: '127.0.0.1', port })
    socket.once('connect', () => { socket.destroy(); resolve(true) })
    socket.once('error', () => resolve(false))
    socket.setTimeout(300, () => { socket.destroy(); resolve(false) })
  })
}

export function sshConnectionIssue(stderr: string) {
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(stderr)) return 'This SSH computer’s identity has changed. Verify its identity before reconnecting.'
  if (/Host key verification failed/i.test(stderr)) return 'This Mac has not verified the SSH computer. Confirm its host identity in your SSH setup before connecting.'
  if (/Permission denied|sign_and_send_pubkey.*failed/i.test(stderr)) return 'SSH sign-in was refused. Check that your SSH key is unlocked and allowed on this computer.'
  if (/Could not resolve hostname/i.test(stderr)) return 'The SSH computer could not be found. Choose a saved SSH alias or check its hostname.'
  if (/Connection timed out|No route to host|Connection refused/i.test(stderr)) return 'The SSH computer could not be reached. Check that it is online and that your network or VPN is connected.'
  return 'SSH forwarding failed. Check the SSH host and identity, then try again.'
}

export class Tunnels {
  private readonly processes = new Map<number, ChildProcess>()

  async hosts() {
    const { join } = await import('node:path')
    const { homedir } = await import('node:os')
    const config = await readFile(join(homedir(), '.ssh', 'config'), 'utf8').catch(() => '')
    const aliases = config.split(/\r?\n/).flatMap(line => {
      const match = line.match(/^\s*Host(?:\s+|\s*=\s*)([^#]+)/i)
      return match ? match[1].trim().split(/\s+/).filter(host => /^[a-zA-Z0-9_][a-zA-Z0-9_.-]+$/.test(host)) : []
    })
    return [...new Set(aliases)]
  }

  async open(input: TunnelOptions) {
    const options = tunnelSchema.parse(input)
    const port = await availablePort()
    const child = spawn('ssh', [
      '-N', '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
      '-o', 'ExitOnForwardFailure=yes', '-o', 'ForwardAgent=no', '-o', 'ForwardX11=no',
      '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=2', '-o', 'ConnectTimeout=8',
      '-L', '127.0.0.1:' + port + ':127.0.0.1:' + options.destinationPort, '--', options.host,
    ], { stdio: ['ignore', 'ignore', 'pipe'] })
    this.processes.set(port, child)
    let failed = false, stderr = ''
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-4096) })
    child.once('error', () => { failed = true; this.processes.delete(port) })
    child.once('exit', () => { failed = true; this.processes.delete(port) })
    for (let attempt = 0; attempt < 80; attempt += 1) {
      if (failed) break
      if (await canConnect(port) && !failed) {
        return { url: 'http://127.0.0.1:' + port + options.path, port, child }
      }
      await new Promise(resolve => setTimeout(resolve, 125))
    }
    this.close(port)
    throw new Error(sshConnectionIssue(stderr))
  }

  close(port?: number) {
    if (port !== undefined) {
      this.processes.get(port)?.kill()
      this.processes.delete(port)
      return
    }
    for (const process of this.processes.values()) process.kill()
    this.processes.clear()
  }
}
