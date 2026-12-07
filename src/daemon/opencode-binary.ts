import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, createWriteStream } from 'node:fs'
import { access, chmod, mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream } from 'node:stream/web'

export const openCodeVersion = '2.4.3'
const builds = {
  arm64: {
    name: 'cli-linux-arm64',
    sha512: 'oDzDRdet9y+pKrhpKpbLxBgijo21QmnrXyj5FpkZYCrnCa/vU1Jq9dVDJDpX1iggM4vn0TRbwUvE4CzlxwgcgA==',
  },
  x64: {
    name: 'cli-linux-x64-baseline',
    sha512: 'iNfRrRPxHkOIITJkzM9zK3bvp0UtGVWKT45isOKAZdRN4ebNWKv6p68R/MyxfOguHQ+Vgq59VmuA2+EA4sp8LA==',
  },
}
const pending = new Map<string, Promise<string>>()

function currentBuild() {
  if (process.platform === 'linux' && (process.arch === 'arm64' || process.arch === 'x64')) return builds[process.arch]
}

export function hasManagedOpenCode() {
  return Boolean(currentBuild())
}

async function install(directory: string, build: NonNullable<ReturnType<typeof currentBuild>>) {
  const target = join(directory, 'opencode')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  if (await access(target, constants.X_OK).then(() => true, () => false)) return target
  const temporary = await mkdtemp(join(directory, '.download-'))
  const signal = AbortSignal.timeout(90_000)
  try {
    const response = await fetch('https://registry.npmjs.org/@opencode/' + build.name + '/-/' + build.name + '-' + openCodeVersion + '.tgz', {
      redirect: 'error', signal,
    })
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      throw new Error('The OpenCode download returned HTTP ' + response.status + '.')
    }
    const archive = join(temporary, 'package.tgz')
    const hash = createHash('sha512')
    let bytes = 0
    await pipeline(Readable.fromWeb(response.body as unknown as ReadableStream), new Transform({
      transform(chunk: Buffer, _encoding, done) {
        bytes += chunk.length
        if (bytes > 180_000_000) { done(new Error('The OpenCode archive exceeded its download limit.')); return }
        hash.update(chunk)
        done(null, chunk)
      },
    }), createWriteStream(archive, { flags: 'wx', mode: 0o600 }), { signal })
    if (hash.digest('base64') !== build.sha512) throw new Error('The OpenCode download did not match its pinned integrity hash.')

    const binary = join(temporary, 'opencode')
    const extract = spawn('tar', ['-xOzf', archive, 'package/bin/opencode'], { signal, stdio: ['ignore', 'pipe', 'ignore'] })
    const extracted = new Promise<void>((resolve, reject) => {
      extract.once('error', reject)
      extract.once('close', code => code === 0 ? resolve() : reject(new Error('The OpenCode executable could not be extracted.')))
    })
    await Promise.all([extracted, pipeline(extract.stdout, createWriteStream(binary, { flags: 'wx', mode: 0o600 }), { signal })])
    await chmod(binary, 0o500)
    await rename(binary, target)
    return target
  } catch (error) {
    const detail = error instanceof Error ? error.message : ''
    throw new Error('Could not prepare the managed OpenCode runtime.' + (detail ? ' ' + detail : ''))
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
}

export async function managedOpenCode(root: string) {
  const build = currentBuild()
  if (!build) throw new Error('Managed OpenCode requires an ARM64 or x64 Linux desktop with Docker.')
  const directory = join(root, 'runtimes', 'opencode-' + openCodeVersion + '-' + process.arch)
  const existing = pending.get(directory)
  if (existing) return existing
  const task = install(directory, build).finally(() => pending.delete(directory))
  pending.set(directory, task)
  return task
}
