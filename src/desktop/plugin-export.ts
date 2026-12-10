import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { SwarmViewGrant } from "../shared/mcp-swarm.js"

const pluginName = 'merocosm'
const marketplaceName = 'merocosm-local'
const marketplaceFolder = 'merocosm-marketplace'
const pluginSchema = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json'
const mcpSchema = 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json'

export type PluginRuntime =
  | { kind: 'electron'; executable: string; cli: string }
  | { kind: 'appImage'; executable: string; extract: boolean }

function launcher(runtime: PluginRuntime) {
  const script = '#!/bin/sh\nexec "$@"\n'
  if (runtime.kind === 'electron') {
    return { script, args: [runtime.executable, runtime.cli, 'mcp'], env: { ELECTRON_RUN_AS_NODE: '1' } }
  }
  if (!runtime.extract) {
    return { script, args: [runtime.executable, '--ozone-platform=headless', '--disable-gpu', '--merocosm-mcp'], env: { ELECTRON_RUN_AS_NODE: '' } }
  }
  return {
    script: [
      '#!/bin/sh',
      'set -eu',
      'mcp_tmpdir=$(mktemp -d)',
      'trap \'rm -rf -- "$mcp_tmpdir"\' EXIT',
      '(cd "$mcp_tmpdir" && APPIMAGE_EXTRACT_AND_RUN= "$1" --appimage-extract >/dev/null)',
      'mcp_app="$mcp_tmpdir/squashfs-root"',
      'ELECTRON_RUN_AS_NODE=1 "$mcp_app/merocosm" "$mcp_app/resources/app.asar/build/src/daemon/cli.js" mcp',
    ].join('\n') + '\n',
    args: [runtime.executable], env: { ELECTRON_RUN_AS_NODE: '' },
  }
}

async function newMarketplace(parent: string) {
  const directory = join(parent, marketplaceFolder)
  try {
    await mkdir(directory, { mode: 0o700 })
    return { directory, name: marketplaceName }
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') throw cause
    const next = await mkdtemp(directory + '-')
    return { directory: next, name: marketplaceName + '-' + basename(next).slice(marketplaceFolder.length + 1).toLowerCase() }
  }
}

export function pluginDetailsUrl(marketplacePath: string) {
  return `codex://plugins/${pluginName}?marketplacePath=${encodeURIComponent(marketplacePath)}`
}

export async function writeMarketplace(parent: string, options: {
  version: string; dataDirectory: string; runtime: PluginRuntime; grant: SwarmViewGrant;
}) {
  const { directory, name } = await newMarketplace(parent)
  const plugin = join(directory, 'plugins', pluginName)
  const compatibility = join(plugin, '.codex-plugin')
  const catalogDirectory = join(directory, '.agents', 'plugins')
  const marketplacePath = join(catalogDirectory, 'marketplace.json')
  const launch = launcher(options.runtime)
  const command = './launch-mcp.sh'
  const executable = join(plugin, command)
  const identity = { name: pluginName, version: options.version, description: options.grant.acceptDrafts
    ? 'Draft, observe, and replay shared Merocosm swarms.' : 'Observe and replay shared Merocosm swarms.' }
  const presentation = { displayName: 'Merocosm', shortDescription: 'Local swarm workspace' }
  const env = {
    ...launch.env,
    MEROCOSM_DATA_DIR: options.dataDirectory,
    MEROCOSM_MCP_RUNS: options.grant.runId && options.grant.runId !== 'sample' ? options.grant.runId : '',
    MEROCOSM_MCP_VIEW: options.grant.workspaceId ?? '',
    MEROCOSM_MCP_DRAFT_SCOPE: options.grant.acceptDrafts ? randomUUID() : '',
    MEROCOSM_MCP_TEMPLATES: '',
    MEROCOSM_MCP_PROVIDER: '',
  }
  const server = { type: 'stdio', command, args: launch.args, env }
  const json = (file: string, data: unknown) => writeFile(file, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
  try {
    await Promise.all([mkdir(compatibility, { recursive: true }), mkdir(catalogDirectory, { recursive: true })])
    await Promise.all([
      writeFile(executable, launch.script, { mode: 0o700, flag: 'wx' }),
      json(join(plugin, 'plugin.json'), { $schema: pluginSchema, ...identity, license: 'Apache-2.0', extensions: { 'com.openai': { interface: presentation } } }),
      json(join(plugin, 'mcp.json'), { $schema: mcpSchema, mcpServers: { merocosm: server } }),
      json(join(compatibility, 'plugin.json'), { ...identity, interface: presentation, mcpServers: './.mcp.json' }),
      json(join(plugin, '.mcp.json'), { mcpServers: { merocosm: { ...server, command: executable } } }),
    ])
    await json(marketplacePath, {
      name, interface: { displayName: 'Merocosm Local' },
      plugins: [{ name: pluginName, source: { source: 'local', path: './plugins/merocosm' }, policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' } }],
    })
    return { directory, marketplacePath }
  } catch (cause) {
    await rm(directory, { recursive: true, force: true })
    throw cause
  }
}
