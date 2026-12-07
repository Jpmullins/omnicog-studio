import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { basename, join } from 'node:path'
import { lstat } from 'node:fs/promises'
import { clipboard, dialog, shell } from 'electron'
import type { BrowserWindow } from 'electron'
import { z } from 'zod'
import type { GitCommand, GitHubConnection, GitHubDraftContext, GitHubDraftPreview, GitHubWork, GitResult, GitSearchResult, GitStatus } from '../shared/git.js'
import type { VerifiedCodingPatch } from "@omnicog/core/shared/coding"
import { Vault } from './vault.js'
import { createGitHubRepository } from './github-repository.js'
import { readPullRequest } from './github-review.js'
import { readGitHubIssue, readGitHubIssueComments } from './github-issue.js'
import { authorizeManagedGitHub, githubDevicePage, githubToken } from './github-cli.js'
import { commitIdentityEnvironment, resolveGitCommitIdentity } from './git-identity.js'
import type { GitHubAccount } from './git-identity.js'
import { pushCurrentBranch } from './git-push.js'
import { inspectSwarmBranch, stageSwarmBranch } from './swarm-branch.js'
import { draftDefaultBase, draftReceipt, draftRevisions, githubRepositoryPath, previewGitHubDraft } from './github-draft.js'

const execute = promisify(execFile)
const publicOrigin = 'https://github.com'
const githubApi = 'https://api.github.com'
const vaultId = 'github-device-token'
const cliAccountId = 'github-cli-account'
const managedId = 'github-managed-token'
const draftLifetime = 10 * 60_000

class GitHubHttpError extends Error {
  constructor(readonly status: number) { super('GitHub returned HTTP ' + status + '.') }
}

async function githubFetch(url: string, token?: string, parameters?: Record<string, string>, cancellation?: AbortSignal, limit?: number) {
  const timeout = AbortSignal.timeout(10_000)
  const signal = cancellation ? AbortSignal.any([cancellation, timeout]) : timeout
  const response = await fetch(url, {
    method: parameters ? 'POST' : 'GET', redirect: 'error', signal,
    headers: {
      accept: limit ? 'application/vnd.github+json' : 'application/json',
      ...(token ? { authorization: 'Bearer ' + token } : {}),
      ...(parameters ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
      'user-agent': 'Omnicog',
    },
    body: parameters ? new URLSearchParams(parameters) : undefined,
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new GitHubHttpError(response.status)
  }
  if (!limit) return response.json()
  const reader = response.body?.getReader()
  if (!reader) throw new Error('GitHub returned an empty response.')
  const decoder = new TextDecoder()
  let size = 0
  let content = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return JSON.parse(content + decoder.decode()) as unknown
      size += value.byteLength
      if (size > limit) throw new Error('This response exceeds the desktop viewing limit. Open the item on GitHub.')
      content += decoder.decode(value, { stream: true })
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

const deviceCode = z.object({
  device_code: z.string(), user_code: z.string(), verification_uri: z.url(),
  expires_in: z.number().positive().max(1800), interval: z.number().positive().max(60),
})
const tokenResponse = z.object({ access_token: z.string().optional(), error: z.string().optional() })
const userResponse = z.object({ login: z.string(), id: z.number().int().positive() })
const repositories = z.object({ items: z.array(z.object({
  full_name: z.string(), description: z.string().nullable(), html_url: z.url(),
  clone_url: z.url(), private: z.boolean(),
})) })
const workItem = z.object({ number: z.number(), title: z.string(), html_url: z.url(), state: z.string(), pull_request: z.unknown().optional() })
type DraftSession = {
  token: string; directory: string; expiresAt: number; context: GitHubDraftContext; preview?: GitHubDraftPreview
}

async function cliToken(signal: AbortSignal, login?: string): Promise<string> {
  try {
    const result = await execute('gh', ['auth', 'token', '--hostname', 'github.com', ...(login ? ['--user', login] : [])], {
      env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_DEBUG: '' }, signal, timeout: 5000, maxBuffer: 16384,
    })
    const token = result.stdout.trim()
    if (githubToken.test(token)) return token
  } catch (cause) {
    signal.throwIfAborted()
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('Install GitHub CLI or connect a GitHub App.')
  }
  throw new Error('Sign in to GitHub CLI with gh auth login to use that session here.')
}

function repositoryName(remote: string | undefined): string {
  const match = remote?.match(/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i)
  if (!match) throw new Error('Open a repository with a GitHub origin.')
  return match[1]
}

function cloneUrl(value: string): URL {
  const url = new URL(value)
  if (url.username || url.password || url.search || url.hash || url.protocol !== 'https:' ||
    !/^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\.git)?\/?$/.test(url.pathname) || url.origin !== publicOrigin) {
    throw new Error('Enter a GitHub HTTPS repository URL.')
  }
  return url
}

export class GitWorkspace {
  private directory?: string
  private login: GitHubConnection = {}
  private token?: string
  private account?: GitHubAccount
  private authorization?: AbortController
  private draft?: DraftSession
  private postingDraft = false

  constructor(private window: BrowserWindow, private readonly vault: Vault, private readonly root: string,
    private readonly verifiedPatch: (runId: string) => Promise<VerifiedCodingPatch>) {
    void this.restore()
  }

  setWindow(window: BrowserWindow) { this.window = window }

  private connected(account: GitHubAccount, token: string, source: NonNullable<GitHubConnection['source']>, persistent?: boolean) {
    this.account = account
    this.token = token
    this.login = { login: account.login, source, persistent }
  }

  private async restore() {
    const controller = new AbortController()
    this.authorization = controller
    this.login = { pending: 'restore' }
    try {
      const [managed, savedToken, account] = await Promise.all([this.vault.get(managedId), this.vault.get(vaultId), this.vault.get(cliAccountId)])
      if (this.authorization !== controller || (!managed && !account && !savedToken)) return
      const token = managed || savedToken || await cliToken(controller.signal, account)
      const user = userResponse.parse(await githubFetch(githubApi + '/user', token, undefined, controller.signal))
      if (!managed && !savedToken && user.login.toLowerCase() !== account.toLowerCase()) throw new Error('The active account changed.')
      if (this.authorization !== controller) return
      this.connected(user, token, managed ? 'managed' : savedToken ? 'app' : 'cli')
    } catch {
      if (this.authorization === controller) this.login = { error: 'Reconnect GitHub to restore access.' }
    } finally {
      if (this.authorization === controller) {
        this.authorization = undefined
        if (this.login.pending === 'restore') this.login = {}
      }
    }
  }

  private async connectCli() {
    this.authorization?.abort()
    const controller = new AbortController()
    this.authorization = controller
    try {
      const token = await cliToken(controller.signal)
      const user = userResponse.parse(await githubFetch(githubApi + '/user', token, undefined, controller.signal))
      if (this.authorization !== controller) return
      await this.vault.update(cliAccountId, user.login)
      await this.vault.update(vaultId, '')
      await this.vault.update(managedId, '')
      if (this.authorization !== controller) return
      this.connected(user, token, 'cli')
    } finally {
      if (this.authorization === controller) this.authorization = undefined
    }
  }

  private async connectManaged(controller: AbortController) {
    try {
      const token = await authorizeManagedGitHub(this.root, controller.signal, code => {
        if (this.authorization !== controller) return
        this.login = { pending: 'sign-in', userCode: code, verificationUri: githubDevicePage }
        void shell.openExternal(githubDevicePage).catch(() => undefined)
      })
      const user = userResponse.parse(await githubFetch(githubApi + '/user', token, undefined, controller.signal))
      if (this.authorization !== controller) return
      const persistent = await this.vault.update(managedId, token)
      if (this.authorization !== controller) return
      await this.vault.update(vaultId, '')
      await this.vault.update(cliAccountId, '')
      if (this.authorization !== controller) return
      this.connected(user, token, 'managed', persistent)
    } catch (cause) {
      if (this.authorization === controller) this.login = { error: (cause as Error).message }
    } finally {
      if (this.authorization === controller) this.authorization = undefined
    }
  }

  private async git(directory: string, args: string[], options?: { github?: boolean; timeout?: number; identity?: NodeJS.ProcessEnv }): Promise<string> {
    const command = [
      '--no-pager', '-C', directory, '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
      '-c', 'protocol.ext.allow=never', '-c', 'submodule.recurse=false', ...args,
    ]
    const env: NodeJS.ProcessEnv = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_LITERAL_PATHSPECS: '1', GIT_NO_REPLACE_OBJECTS: '1' }
    for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE']) delete env[key]
    const settings: Record<string, string> = {}
    if (options?.github && this.token) {
      settings.GIT_CONFIG_COUNT = '2'
      settings.GIT_CONFIG_KEY_0 = 'http.https://github.com/.extraheader'
      settings.GIT_CONFIG_VALUE_0 = 'Authorization: Basic ' + Buffer.from('x-access-token:' + this.token).toString('base64')
      settings.GIT_CONFIG_KEY_1 = 'credential.https://github.com.helper'
      settings.GIT_CONFIG_VALUE_1 = ''
    }
    try {
      const output = await execute('git', command, {
        env: { ...env, ...settings, ...options?.identity }, maxBuffer: 2_000_000, timeout: options?.timeout ?? 15_000,
      })
      return output.stdout
    } catch (cause) {
      const failure = cause as { stderr?: string; code?: string; killed?: boolean }
      const stderr = failure.stderr?.trim().slice(0, 1800)
      throw new Error(failure.code === 'ENOENT' ? 'Install Git to use repositories.' :
        failure.killed ? 'Git reached the operation limit. Review the repository state.' :
        stderr || 'Git could not complete the operation.')
    }
  }

  private async status(directory = this.directory): Promise<GitStatus | undefined> {
    if (!directory) return undefined
    const [dirty, branch, origin] = await Promise.all([
      this.git(directory, ['status', '--porcelain=v1', '-z']),
      this.git(directory, ['branch', '--show-current']),
      this.git(directory, ['remote', 'get-url', 'origin']).catch(() => ''),
    ])
    const fields = dirty.split('\0')
    const changes: GitStatus['changes'] = []
    for (let index = 0; index < fields.length; index += 1) {
      const entry = fields[index]
      if (!entry) continue
      changes.push({ status: entry.slice(0, 2), path: entry.slice(3) })
      if (/[RC]/.test(entry.slice(0, 2))) index += 1
    }
    const sanitizedOrigin = origin.trim().replace(/^(https?:\/\/)[^/@]+@/, '$1')
    return { directory, branch: branch.trim() || 'Detached HEAD', origin: sanitizedOrigin || undefined, changes }
  }

  private async confirm(message: string, detail: string) {
    const result = await dialog.showMessageBox(this.window, {
      type: 'question', message, detail, buttons: ['Cancel', 'Continue'], defaultId: 0, cancelId: 0,
    })
    if (result.response !== 1) throw new Error('Operation canceled.')
  }

  private readDraftApi(token: string) {
    return async (path: string) => {
      try { return await githubFetch(githubApi + path, token, undefined, undefined, 8_000_000) }
      catch (error) {
        if (error instanceof GitHubHttpError && error.status === 404 && path.includes('/branches/')) {
          throw new Error('GitHub could not find a branch in this comparison. Push the current branch and check the base name and permissions.')
        }
        throw error
      }
    }
  }

  private async draftStatus(session: DraftSession) {
    const current = () => this.draft === session && this.directory === session.directory && this.token === session.token && session.expiresAt > Date.now()
    if (!current()) throw new Error('This draft preview expired. Open a new preview to continue.')
    const [status, revision] = await Promise.all([
      this.status(session.directory), this.git(session.directory, ['rev-parse', '--verify', 'HEAD^{commit}']),
    ])
    if (!current() || status?.branch !== session.context.head || repositoryName(status.origin) !== session.context.repository || revision.trim() !== session.context.headSha) {
      throw new Error('The repository or checkout changed. Open a new preview to continue.')
    }
    return status
  }

  private async draftCommand(input: Extract<GitCommand, { type: 'githubDraftContext' | 'githubDraftPreview' | 'githubDraft' }>): Promise<GitResult> {
    if (this.postingDraft) throw new Error('A draft pull request is being submitted.')
    if (input.type === 'githubDraftContext') {
      this.draft = undefined
      const token = this.token
      const directory = this.directory
      if (!token) throw new Error('Connect GitHub to create a draft pull request.')
      if (!directory) throw new Error('Open a GitHub repository first.')
      const status = await this.status(directory)
      const repository = repositoryName(status?.origin)
      if (!status || status.branch === 'Detached HEAD') throw new Error('Check out the branch to propose for review.')
      const [headSha, title, defaultBase] = await Promise.all([
        this.git(directory, ['rev-parse', '--verify', 'HEAD^{commit}']),
        this.git(directory, ['log', '-1', '--format=%s', 'HEAD']),
        draftDefaultBase(repository, this.readDraftApi(token)),
      ])
      if (this.directory !== directory || this.token !== token) throw new Error('The repository or GitHub account changed. Open a new draft to continue.')
      const context = { id: randomUUID(), repository, head: status.branch, headSha: headSha.trim(), defaultBase, title: title.trim().slice(0, 180) }
      this.draft = { token, directory, context, expiresAt: Date.now() + draftLifetime }
      return { status, github: this.login, draftContext: context }
    }
    const session = this.draft
    if (!session) throw new Error('Open a new draft preview to continue.')
    const { context, token } = session
    const read = this.readDraftApi(token)
    if (input.type === 'githubDraftPreview') {
      if (input.contextId !== context.id) throw new Error('Open a new draft preview to continue.')
      session.preview = undefined
      const status = await this.draftStatus(session)
      await this.git(session.directory, ['check-ref-format', 'refs/heads/' + input.base])
      const preview = await previewGitHubDraft(context.repository, context.head, context.headSha, { base: input.base, title: input.title, body: input.body }, read)
      await this.draftStatus(session)
      session.preview = { ...preview, id: randomUUID() }
      return { status, github: this.login, draftPreview: session.preview }
    }
    const preview = session.preview
    if (!preview || input.previewId !== preview.id) throw new Error('Review the published changes before creating this draft.')
    this.postingDraft = true
    try {
      await this.draftStatus(session)
      const path = githubRepositoryPath(context.repository) + '/pulls'
      const query = new URLSearchParams({ state: 'open', head: context.repository.split('/')[0] + ':' + preview.head, base: preview.base, per_page: '1' })
      const existing = async () => z.array(z.unknown()).max(1).parse(await read(path + '?' + query))[0]
      const open = await existing()
      if (open) {
        return { github: this.login, draftReceipt: draftReceipt(preview, open, true) }
      }
      const details = [preview.repository, 'Account: ' + this.login.login, 'Head: ' + preview.head + ' · ' + preview.headSha,
        'Base: ' + preview.base + ' · ' + preview.baseSha, '', preview.title]
      await this.confirm('Create this draft pull request?', details.join('\n'))
      await this.draftStatus(session)
      const revisions = await draftRevisions(preview.repository, preview.head, preview.base, read)
      if (revisions.headSha !== preview.headSha || revisions.baseSha !== preview.baseSha) {
        throw new Error('GitHub’s branch tips changed after preview. Review the current comparison before creating a draft.')
      }
      await this.draftStatus(session)
      // GitHub accepts branch names for creation, so check the returned commit IDs as well.
      session.preview = undefined
      const response = await fetch(githubApi + path, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000),
        headers: { 'content-type': 'application/json', accept: 'application/vnd.github+json', authorization: 'Bearer ' + token, 'user-agent': 'Omnicog' },
        body: JSON.stringify({ title: preview.title, body: preview.body, head: preview.head, base: preview.base, draft: true }),
      }).catch(() => { throw new Error('GitHub did not confirm creation. Check the repository’s pull requests before retrying.') })
      if (!response.ok) {
        await response.body?.cancel()
        if (response.status === 422) {
          const duplicate = await existing()
          if (duplicate) return { github: this.login, draftReceipt: draftReceipt(preview, duplicate, true) }
        }
        throw new Error('GitHub declined the draft pull request (HTTP ' + response.status + '). Check the published branches and app permissions.')
      }
      try { return { github: this.login, draftReceipt: draftReceipt(preview, await response.json()) } }
      catch { throw new Error('GitHub acknowledged creation but returned an unexpected receipt. Check the repository’s pull requests before retrying.') }
    } finally { this.postingDraft = false }
  }

  private async authorize(clientId: string) {
    this.authorization?.abort()
    const controller = new AbortController()
    this.authorization = controller
    let device: z.infer<typeof deviceCode>
    try {
      device = deviceCode.parse(await githubFetch(publicOrigin + '/login/device/code', undefined, { client_id: clientId }, controller.signal))
      if (new URL(device.verification_uri).origin !== publicOrigin) throw new Error('GitHub returned an unexpected sign-in address.')
      this.login = { userCode: device.user_code, verificationUri: device.verification_uri }
      await shell.openExternal(device.verification_uri)
    } catch {
      if (this.authorization === controller) this.authorization = undefined
      throw new Error('GitHub device sign-in could not start. Check the App client ID and device-flow settings.')
    }
    void this.poll(clientId, device, controller)
  }

  private async poll(clientId: string, device: z.infer<typeof deviceCode>, controller: AbortController) {
    const { setTimeout: delay } = await import('node:timers/promises')
    const expiry = Date.now() + device.expires_in * 1000
    let interval = device.interval
    try {
      while (Date.now() < expiry) {
        await delay(interval * 1000, undefined, { signal: controller.signal })
        const result = tokenResponse.parse(await githubFetch(publicOrigin + '/login/oauth/access_token', undefined, {
          client_id: clientId, device_code: device.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        }, controller.signal))
        if (result.access_token) {
          const user = userResponse.parse(await githubFetch(githubApi + '/user', result.access_token, undefined, controller.signal))
          if (this.authorization !== controller) return
          await this.vault.update(vaultId, result.access_token)
          await this.vault.update(cliAccountId, '')
          await this.vault.update(managedId, '')
          if (this.authorization !== controller) return
          this.connected(user, result.access_token, 'app')
          return
        }
        if (result.error === 'authorization_pending') continue
        if (result.error === 'slow_down') { interval += 5; continue }
        throw new Error('GitHub did not authorize this connection.')
      }
      throw new Error('The GitHub device code expired. Start sign-in again.')
    } catch (cause) {
      if (!controller.signal.aborted) this.login = { error: (cause as Error).message }
    } finally {
      if (this.authorization === controller) this.authorization = undefined
    }
  }

  async command(input: GitCommand): Promise<GitResult> {
    if (input.type === 'githubDraftContext' || input.type === 'githubDraftPreview' || input.type === 'githubDraft') return this.draftCommand(input)
    if (input.type === 'inspectSwarmBranch' || input.type === 'stageSwarmBranch' || input.type === 'openSwarmBranch') {
      const patch = await this.verifiedPatch(input.runId)
      const git = (directory: string, args: string[]) => this.git(directory, args, { timeout: 120_000 })
      const transfer = await inspectSwarmBranch(this.root, input.runId, patch, git)
      if (input.type === 'inspectSwarmBranch') return { swarmBranch: transfer }
      if (input.type === 'stageSwarmBranch') await stageSwarmBranch(transfer, input.branch, patch.patch, git)
      else if (!transfer.exists) throw new Error('Prepare the swarm branch first.')
      this.directory = transfer.directory
      return { status: await this.status(), github: this.login }
    }
    if (input.type === 'choose') {
      const choice = await dialog.showOpenDialog(this.window, { properties: ['openDirectory'] })
      if (!choice.canceled && choice.filePaths[0]) this.directory = (
        await this.git(choice.filePaths[0], ['rev-parse', '--show-toplevel'])
      ).trimEnd()
    }
    if (input.type === 'refresh' || input.type === 'choose') return { status: await this.status(), github: this.login }
    if (input.type === 'githubLogin') {
      await this.authorize(input.clientId)
      return { status: await this.status(), github: this.login }
    }
    if (input.type === 'githubCliConnect') {
      await this.connectCli()
      return { status: await this.status(), github: this.login, message: 'Connected using GitHub CLI.' }
    }
    if (input.type === 'githubManagedConnect') {
      if (this.token || this.login.pending === 'sign-in') return { status: await this.status(), github: this.login }
      this.authorization?.abort()
      const controller = new AbortController()
      this.authorization = controller
      this.login = { pending: 'sign-in' }
      void this.connectManaged(controller)
      return { status: await this.status(), github: this.login }
    }
    if (input.type === 'githubCopyCode') {
      if (!this.login.userCode) throw new Error('Start GitHub sign-in to get a code.')
      clipboard.writeText(this.login.userCode)
      return { status: await this.status(), github: this.login, message: 'Code copied.' }
    }
    if (input.type === 'githubCancel' || input.type === 'githubLogout') {
      const managedPending = this.login.pending === 'sign-in'
      this.authorization?.abort()
      this.authorization = undefined
      this.login = {}
      if (input.type === 'githubLogout') {
        this.token = undefined
        this.account = undefined
        await this.vault.update(vaultId, '')
        await this.vault.update(cliAccountId, '')
      }
      if (managedPending || input.type === 'githubLogout') await this.vault.update(managedId, '')
      return { status: await this.status(), github: this.login }
    }
    if (input.type === 'githubCreate') {
      const token = this.token, login = this.login.login
      if (!token || !login) throw new Error('Connect GitHub before creating a repository.')
      await this.confirm('Create this GitHub repository?', login + '/' + input.name + '\n' + (input.private ? 'Private' : 'Public') + '\n' + input.description + '\nInitialized with a README so your swarm can work from a pinned commit.')
      if (this.token !== token || this.login.login !== login) throw new Error('The GitHub account changed. Review the repository settings again.')
      const createdRepository = await createGitHubRepository(input, token)
      return { status: await this.status(), github: this.login, createdRepository, repositories: [createdRepository],
        message: 'Created ' + createdRepository.name + '. Clone it below, then choose Use for swarm.' }
    }
    if (input.type === 'githubSearch') {
      if (!this.token) throw new Error('Connect GitHub to search repositories.')
      const mine = input.scope !== 'all'
      if (!mine && !input.query) throw new Error('Enter a name to search all of GitHub.')
      const query = new URLSearchParams({ q: (mine ? 'user:' + this.login.login + ' ' : '') + input.query, per_page: '50', sort: 'updated' })
      const result = !input.query && mine
        ? { items: repositories.shape.items.parse(await githubFetch(githubApi + '/user/repos?sort=updated&per_page=50&affiliation=owner,collaborator,organization_member', this.token)) }
        : repositories.parse(await githubFetch(githubApi + '/search/repositories?' + query, this.token))
      const matches: GitSearchResult[] = result.items.map(repository => ({
        name: repository.full_name, description: repository.description ?? undefined, url: repository.html_url,
        cloneUrl: repository.clone_url, private: repository.private,
      }))
      return { status: await this.status(), github: this.login, repositories: matches }
    }
    if (input.type === 'githubOpen') {
      const url = new URL(input.url)
      if (url.origin !== publicOrigin || url.username || url.password) throw new Error('Only GitHub links can open from Repositories.')
      await shell.openExternal(url.href)
      return { status: await this.status(), github: this.login }
    }
    if (input.type === 'githubPullRequest') {
      const token = this.token
      const pullRequest = await readPullRequest(input.url, path => githubFetch(githubApi + path, token, undefined, undefined, 8_000_000))
      return { status: await this.status().catch(() => undefined), github: this.login, pullRequest }
    }
    if (input.type === 'githubIssue' || input.type === 'githubIssueComments') {
      const token = this.token
      const read = (path: string) => githubFetch(githubApi + path, token, undefined, undefined, 8_000_000)
      if (input.type === 'githubIssueComments') return { issueComments: await readGitHubIssueComments(input.url, input.page, read) }
      const issue = await readGitHubIssue(input.url, read)
      return { status: await this.status().catch(() => undefined), github: this.login, issue }
    }
    if (input.type === 'githubWork') {
      if (!this.token) throw new Error('Connect GitHub to inspect issues and pull requests.')
      const status = await this.status()
      const repository = repositoryName(status?.origin)
      const endpoint = githubApi + '/repos/' + repository.split('/').map(encodeURIComponent).join('/')
      const words = input.query.toLowerCase().split(/\s+/).filter(Boolean)
      const fetched = await githubFetch(endpoint + '/issues?state=all&per_page=50', this.token)
      const work: GitHubWork[] = z.array(workItem).parse(fetched)
        .filter(item => words.every(word => (item.number + ' ' + item.title + ' ' + item.state).toLowerCase().includes(word)))
        .map(item => ({ number: item.number, title: item.title, status: item.state, url: item.html_url, kind: item.pull_request ? 'pull request' : 'issue' }))
      return { status, github: this.login, work }
    }
    if (input.type === 'clone') {
      const url = cloneUrl(input.url)
      const selection = await dialog.showOpenDialog(this.window, { properties: ['openDirectory', 'createDirectory'], title: 'Choose where to clone' })
      if (selection.canceled) return { status: await this.status(), github: this.login }
      const parent = selection.filePaths[0]
      const name = basename(url.pathname).replace(/\.git$/, '')
      if (!name || name === '.' || name === '..') throw new Error('The repository has an invalid directory name.')
      const destination = join(parent, name)
      const exists = await lstat(destination).then(() => true, (cause: NodeJS.ErrnoException) => {
        if (cause.code !== 'ENOENT') throw cause
        return false
      })
      if (exists) throw new Error('The destination directory already exists.')
      await this.confirm('Clone this repository?', url.href + '\n' + destination)
      await this.git(parent, ['clone', '--', url.href, destination], { github: true, timeout: 120_000 })
      this.directory = destination
      return { status: await this.status(), github: this.login, cloned: true }
    }
    const directory = this.directory
    if (!directory) throw new Error('Open a Git repository first.')
    if (input.type === 'diff') {
      const diffArgs = ['diff', '--no-color', '--no-ext-diff', '--no-textconv']
      const [staged, working] = await Promise.all([
        this.git(directory, [...diffArgs, '--cached']),
        this.git(directory, diffArgs),
      ])
      return { status: await this.status(), github: this.login, diff: [staged, working].filter(Boolean).join('\n') }
    }
    if (input.type === 'branch') await this.git(directory, ['switch', '-c', input.name])
    if (input.type === 'stage') {
      const snapshot = await this.status()
      const allowed = new Set(snapshot?.changes.map(change => change.path))
      if (input.paths.some(path => !allowed.has(path))) throw new Error('The changed files no longer match this selection.')
      await this.git(directory, ['add', '--', ...input.paths])
    }
    if (input.type === 'commitIdentity' || input.type === 'commit') {
      const identity = await resolveGitCommitIdentity((args, environment) => this.git(directory, args, { identity: environment }),
        this.account, input.type === 'commit' ? input.identity : undefined)
      if (input.type === 'commitIdentity') return { status: await this.status(), github: this.login, commitIdentity: identity }
      if (!identity) throw new Error('Enter a name and email for this commit.')
      const { author, committer } = identity
      const details = ['Author  ' + author.name + ' <' + author.email + '>']
      if (author.name !== committer.name || author.email !== committer.email) {
        details.push('Committer  ' + committer.name + ' <' + committer.email + '>')
      }
      await this.confirm('Commit the staged changes?', details.join('\n') + '\n\n' + input.message)
      await this.git(directory, ['commit', '-m', input.message], { identity: commitIdentityEnvironment(identity) })
    }
    if (input.type === 'push') {
      await pushCurrentBranch(
        (args, options) => this.git(directory, args, options && { github: options.github, timeout: 120_000 }),
        detail => this.confirm('Push this branch?', detail),
        () => this.directory === directory,
      )
    }
    if (input.type === 'fetch' || input.type === 'pull') {
      const status = await this.status(directory)
      if (!status?.origin) throw new Error('Set an origin remote before using remote Git actions.')
      if (input.type === 'pull') {
        if (status.branch === 'Detached HEAD') throw new Error('Check out a branch before using this action.')
        await this.confirm('Pull changes into this branch?', status.origin + '\n' + status.branch)
      }
      const args = input.type === 'fetch' ? ['fetch', 'origin'] : ['pull', '--ff-only', 'origin', status.branch]
      await this.git(directory, args, { github: status.origin.startsWith(publicOrigin + '/'), timeout: 120_000 })
    }
    return { status: await this.status(), github: this.login }
  }

  close() {
    this.authorization?.abort()
    this.authorization = undefined
  }
}
