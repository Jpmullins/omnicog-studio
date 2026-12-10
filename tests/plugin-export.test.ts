import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { pluginDetailsUrl, writeMarketplace } from '../src/desktop/plugin-export.js'

const execute = promisify(execFile)

test('Exported marketplaces have a portable launcher and keep the selected grant independent of ambient settings', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'merocosm plugin #&-'))
  try {
    const cli = join(parent, 'installed Merocosm cli.js')
    await writeFile(cli, `console.log(JSON.stringify({ args: process.argv.slice(2), run: process.env.MEROCOSM_MCP_RUNS,
      view: process.env.MEROCOSM_MCP_VIEW, templates: process.env.MEROCOSM_MCP_TEMPLATES,
      provider: process.env.MEROCOSM_MCP_PROVIDER, drafts: process.env.MEROCOSM_MCP_DRAFT_SCOPE, data: process.env.MEROCOSM_DATA_DIR }))\n`)
    const firstRun = '10000000-0000-4000-8000-100000000001'
    const firstView = '10000000-0000-4000-8000-100000000002'
    const options = { dataDirectory: join(parent, 'runtime'), version: '0.1.0', runtime: { kind: 'electron' as const, executable: process.execPath, cli } }
    const first = await writeMarketplace(parent, { ...options, grant: { runId: firstRun, workspaceId: firstView } })
    const second = await writeMarketplace(parent, { ...options, grant: { runId: 'sample', acceptDrafts: true } })
    assert.notEqual(first.directory, second.directory)
    assert.notEqual(JSON.parse(await readFile(first.marketplacePath, 'utf8')).name, JSON.parse(await readFile(second.marketplacePath, 'utf8')).name)
    const url = new URL(pluginDetailsUrl(first.marketplacePath))
    assert.equal(url.href.startsWith('codex://plugins/merocosm?marketplacePath='), true)
    assert.equal(url.searchParams.get('marketplacePath'), first.marketplacePath)

    for (const [address, run, view] of [[first, firstRun, firstView], [second, '', '']] as const) {
      const plugin = join(address.directory, 'plugins', 'merocosm')
      const manifest = JSON.parse(await readFile(join(plugin, 'plugin.json'), 'utf8'))
      assert.equal(manifest.$schema, 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json')
      assert.equal(manifest.name, 'merocosm')
      const configured = JSON.parse(await readFile(join(plugin, 'mcp.json'), 'utf8'))
      assert.equal(configured.$schema, 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json')
      const server = configured.mcpServers.merocosm
      assert.equal(server.type, 'stdio')
      assert.equal(server.command, './launch-mcp.sh')
      const result = await execute(server.command, server.args, {
        cwd: plugin,
        env: { ...process.env, MEROCOSM_MCP_RUNS: 'ambient', MEROCOSM_MCP_TEMPLATES: 'ambient', MEROCOSM_MCP_PROVIDER: 'ambient',
          MEROCOSM_MCP_DRAFT_SCOPE: 'ambient', ...server.env },
      })
      const drafts = server.env.MEROCOSM_MCP_DRAFT_SCOPE
      if (address === first) assert.equal(drafts, '')
      else assert.match(drafts, /^[0-9a-f-]{36}$/)
      assert.deepEqual(JSON.parse(result.stdout), { args: ['mcp'], run, view, templates: '', provider: '', drafts, data: options.dataDirectory })
    }
  } finally { await rm(parent, { recursive: true, force: true }) }
})
