import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, createReadStream, createWriteStream } from 'node:fs'
import { access, chmod, mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream } from 'node:stream/web'
import { promisify } from 'node:util'
import { createGunzip } from 'node:zlib'

const execute = promisify(execFile)
const version = '2.106.0'
const builds = {
  'linux-arm64': ['linux_arm64', 'tar.gz', '5e8a0c51e1a8345f36bd0b8bb88604b6a5388df16f3ab3e3b9b6d794fa223a67'],
  'linux-x64': ['linux_amd64', 'tar.gz', 'a476449fa9625413c54a3734eded62e9e480e49f421ff08e7f3b3879c059a033'],
  'darwin-arm64': ['macOS_arm64', 'zip', '22b2b723dfbc69b6022b1b08604ff51c0db5aa8b6774b4ced1a47b8413a995d6'],
  'darwin-x64': ['macOS_amd64', 'zip', 'f43a04a5ffe0717e2e39d7591cbc50db24c6c38d09d0ea4998be27cd197758e3'],
} as const

export const githubDevicePage = 'https://github.com/login/device'
export const githubToken = /^[A-Za-z0-9_-]{20,2048}$/

async function installClient(root: string, cancellation: AbortSignal) {
  const build = builds[(process.platform + '-' + process.arch) as keyof typeof builds]
  if (!build) throw new Error('Built-in GitHub sign-in is available on ARM64 and x64 Linux and macOS.')
  const [platform, extension, digest] = build
  const folder = `gh_${version}_${platform}`
  const directory = join(root, 'runtimes', folder)
  const target = join(directory, 'gh')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  if (await access(target, constants.X_OK).then(() => true, () => false)) return target
  const temporary = await mkdtemp(join(directory, '.download-'))
  const signal = AbortSignal.any([cancellation, AbortSignal.timeout(90_000)])
  try {
    const url = `https://github.com/cli/cli/releases/download/v${version}/${folder}.${extension}`
    const response = await fetch(url, { signal })
    if (!response.ok || !response.body || new URL(response.url).protocol !== 'https:') {
      await response.body?.cancel()
      throw new Error('GitHub CLI download returned HTTP ' + response.status + '.')
    }
    const archive = join(temporary, 'archive.' + extension)
    const hash = createHash('sha256')
    let bytes = 0
    await pipeline(Readable.fromWeb(response.body as unknown as ReadableStream), new Transform({
      transform(chunk: Buffer, _encoding, done) {
        bytes += chunk.length
        if (bytes > 25_000_000) { done(new Error('The GitHub CLI download exceeded its size limit.')); return }
        hash.update(chunk)
        done(null, chunk)
      },
    }), createWriteStream(archive, { flags: 'wx', mode: 0o600 }), { signal })
    if (hash.digest('hex') !== digest) throw new Error('The GitHub CLI download did not match the pinned checksum.')

    const executable = join(temporary, 'gh')
    const member = folder + '/bin/gh'
    const unpack = extension === 'zip' ? 'unzip' : 'tar'
    const flags = extension === 'zip' ? ['-p', archive, member] : ['-xOf', '-', member]
    const extract = spawn(unpack, flags, { signal, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
    const extracted = new Promise<void>((resolve, reject) => {
      extract.once('error', reject)
      extract.once('close', code => code === 0 ? resolve() : reject(new Error('Could not extract the GitHub CLI executable.')))
    })
    const extraction = [extracted, pipeline(extract.stdout, createWriteStream(executable, { flags: 'wx', mode: 0o600 }), { signal })]
    if (extension === 'zip') extract.stdin.end()
    else extraction.push(pipeline(createReadStream(archive), createGunzip(), extract.stdin, { signal }))
    await Promise.all(extraction)
    signal.throwIfAborted()
    await chmod(executable, 0o500)
    await rename(executable, target)
    return target
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
}

async function signInProfile(root: string) {
  const directory = join(root, 'github-sign-in')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const profiles = await readdir(directory, { withFileTypes: true })
  for (const profile of profiles) {
    const owner = /^profile-(\d+)-[A-Za-z0-9]+$/.exec(profile.name)?.[1]
    if (!owner || !profile.isDirectory()) continue
    try { process.kill(Number(owner), 0) }
    catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === 'ESRCH') await rm(join(directory, profile.name), { recursive: true, force: true })
    }
  }
  return mkdtemp(join(directory, `profile-${process.pid}-`))
}

function profileEnvironment(profile: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    HTTPS_PROXY: process.env.HTTPS_PROXY, HTTP_PROXY: process.env.HTTP_PROXY, NO_PROXY: process.env.NO_PROXY,
    https_proxy: process.env.https_proxy, http_proxy: process.env.http_proxy, no_proxy: process.env.no_proxy,
    SSL_CERT_FILE: process.env.SSL_CERT_FILE, SSL_CERT_DIR: process.env.SSL_CERT_DIR,
    GH_CONFIG_DIR: profile, XDG_STATE_HOME: profile, XDG_CACHE_HOME: profile,
    GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_NO_EXTENSION_UPDATE_NOTIFIER: '1',
    LC_ALL: 'C', NO_COLOR: '1', GIT_CONFIG_GLOBAL: join(profile, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1',
  }
}

export async function authorizeCli(binary: string, root: string, cancellation: AbortSignal, display: (code: string) => void) {
  const profile = await signInProfile(root)
  const env = profileEnvironment(profile)
  const signal = AbortSignal.any([cancellation, AbortSignal.timeout(15 * 60_000)])
  try {
    // The CLI writes only into its private temporary profile. The desktop imports
    // the token into its vault after verifying the authenticated account.
    const child = spawn(binary, ['auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https', '--web',
      '--clipboard=false', '--insecure-storage'], { cwd: profile, env, signal, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
    const lines = createInterface({ input: child.stderr })
    let code: string | undefined
    let verificationPage = false
    let displayed = false
    lines.on('line', line => {
      code ??= /First copy your one-time code: ([A-Z0-9]{4}-[A-Z0-9]{4})\s*$/.exec(line)?.[1]
      verificationPage ||= line.trimEnd().endsWith(' ' + githubDevicePage)
      if (code && verificationPage && !displayed && !signal.aborted) {
        displayed = true
        display(code)
      }
    })
    await new Promise<void>((resolve, reject) => {
      let failure: Error | undefined
      child.once('error', cause => { failure = cause })
      child.once('close', code => {
        lines.close()
        if (signal.aborted) reject(signal.reason)
        else if (failure || code !== 0 || !displayed) reject(new Error('GitHub sign-in ended before it was authorized.'))
        else resolve()
      })
    })
    const { stdout } = await execute(binary, ['auth', 'token', '--hostname', 'github.com'], {
      cwd: profile, env, signal, timeout: 5000, maxBuffer: 16_384, windowsHide: true,
    })
    const token = stdout.trim()
    if (!githubToken.test(token)) throw new Error('GitHub sign-in did not return a usable credential.')
    return token
  } finally {
    await rm(profile, { recursive: true, force: true })
  }
}

export async function authorizeManagedGitHub(root: string, signal: AbortSignal, display: (code: string) => void) {
  const binary = await installClient(root, signal)
  signal.throwIfAborted()
  return authorizeCli(binary, root, signal, display)
}
