import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import { mcpOAuthState } from './mcp-oauth.js'
import { slackOAuthState } from './slack-mcp-oauth.js'
import { googleWorkspaceGrant } from './google-workspace-oauth.js'

const endpoint = z.url({ protocol: /^https?$/ }).max(2048).refine(value => {
  const url = new URL(value)
  return !url.username && !url.password && !url.hash
})
const profiles = z.array(z.strictObject({
  id: z.string().regex(/^[a-f0-9]{64}$/),
  name: z.string().min(1).max(120),
  endpoint: endpoint.refine(value => !new URL(value).search),
  privateEndpoint: z.boolean(),
  auth: z.enum(['none', 'bearer', 'oauth', 'slack', 'google']),
  enabled: z.boolean(),
}))
const privateConnection = z.strictObject({
  url: endpoint,
  bearer: z.string().min(1).max(8192).optional(),
  oauth: mcpOAuthState.optional(),
  slack: slackOAuthState.optional(),
  google: googleWorkspaceGrant.optional(),
})
export type McpProfile = z.infer<typeof profiles>[number]
export type McpCredential = z.infer<typeof privateConnection>

type Vault = {
  available(): boolean
  get(id: string): Promise<string>
  update(id: string, secret: string): Promise<boolean>
}

export class McpConnectionStore {
  private writes: Promise<unknown> = Promise.resolve()

  constructor(private readonly path: string, private readonly vault: Vault) {}

  async read(): Promise<McpProfile[]> {
    try {
      return profiles.parse(JSON.parse(await readFile(this.path, 'utf8')))
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw cause
    }
  }

  save(entries: McpProfile[]) {
    const update = this.writes.then(async () => {
      await mkdir(dirname(this.path), { recursive: true, mode: 0o700 })
      await writeFile(this.path + '.new', JSON.stringify(entries), { mode: 0o600 })
      await rename(this.path + '.new', this.path)
    })
    this.writes = update.catch(() => undefined)
    return update
  }

  async credential(id: string): Promise<McpCredential | undefined> {
    const value = await this.vault.get('mcp:' + id)
    if (!value) return
    return privateConnection.parse(JSON.parse(value))
  }

  async writeCredential(id: string, value: McpCredential | undefined) {
    if (value && !this.vault.available()) return false
    return this.vault.update('mcp:' + id, value ? JSON.stringify(value) : '')
  }
}
