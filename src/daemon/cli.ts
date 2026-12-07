#!/usr/bin/env node
import { fileURLToPath } from 'node:url'
import { emitKeypressEvents } from 'node:readline'
import type { Result, Run, Snapshot } from '../shared/protocol.js'
import { call } from './transport.js'
import { worldEvolutionCommand } from "../shared/world-evolution.js"

function terminalText(value: string): string {
  return value.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')
}

function showBoard(run: Run, position?: number): void {
  const messages = position === undefined ? run.messages : run.messages.slice(0, position + 1)
  console.log(terminalText(run.definition.name) + '  [' + run.status + ']  ' + run.messages.length + ' posts\n')
  console.log('MEMBERS')
  for (const task of run.definition.tasks) console.log('  ' + run.tasks[task.id].status.padEnd(12) + terminalText(task.agent ?? task.title))
  console.log('\nBOARD')
  for (const entry of (position === undefined ? messages : messages.slice(-5))) {
    const active = run.messages[position ?? -1]?.id === entry.id
    console.log(terminalText((active ? '› ' : '  ') + entry.from + ' → ' + entry.to + '  ' + entry.text.split('\n')[0].slice(0, 95)))
  }
  if (position !== undefined) {
    console.log('\nMESSAGE\n' + terminalText(run.messages[position]?.text ?? 'No messages yet.'))
    console.log('\n↑/↓ move   f follow   q quit')
  }
}

async function board(id: string, watch: boolean): Promise<void> {
  async function read() {
    const run = (await call<Snapshot>('/snapshot')).runs.find(item => item.id === id)
    if (!run) throw new Error('Unknown swarm run.')
    return run
  }
  let run = await read()
  if (!watch || !process.stdin.isTTY || !process.stdout.isTTY) {
    showBoard(run)
    return
  }
  let follow = true
  let selected = 0
  let stopped = false
  const draw = () => {
    if (stopped) return
    process.stdout.write('\u001b[2J\u001b[H')
    if (follow) selected = Math.max(0, run.messages.length - 1)
    showBoard(run, selected)
  }
  emitKeypressEvents(process.stdin)
  process.stdin.setRawMode(true)
  process.stdin.resume()
  const timer = setInterval(() => {
    void read().then(current => { run = current; draw() }, () => undefined)
  }, 850)
  function finish() {
    if (stopped) return
    stopped = true
    clearInterval(timer)
    process.stdin.setRawMode(false)
    process.stdin.pause()
    process.stdin.off('keypress', keypress)
  }
  function keypress(value: string, key: { name?: string; ctrl?: boolean }) {
    if (value === 'q' || (key.ctrl && key.name === 'c')) finish()
    if (value === 'f') follow = !follow
    if (key.name === 'up' || key.name === 'down') {
      follow = false
      selected = Math.min(Math.max(0, run.messages.length - 1), Math.max(0, selected + (key.name === 'up' ? -1 : 1)))
    }
    draw()
  }
  process.stdin.on('keypress', keypress)
  draw()
}

try {
  const [, , command, ...args] = process.argv
  if (command === 'mcp') {
    await (await import('./mcp.js')).runMcp()
  } else if (command === 'worker') {
    await (await import("@omnicog/core/daemon/worker-cli")).runWorker(args)
  } else if (command === 'org') {
    await (await import("@omnicog/core/runtime/org-cli")).runOrgCli(args, { webDirectory: fileURLToPath(new URL('../../../dist/', import.meta.url)) })
  } else if (command === 'bench') {
    await (await import("@omnicog/core/runtime/org-cli")).runOrgCli(['suite', ...args])
  } else if (command === 'runtime') {
    await (await import("@omnicog/core/daemon/collective-cli")).runCollectiveCli(args)
  } else if (command === 'board') {
    await board(args.find(argument => !argument.startsWith('--')) ?? 'sample', args.includes('--watch'))
  } else if (command === 'runs') {
    const { runs } = await call<Snapshot>('/snapshot')
    for (const run of runs) console.log(run.id + '\t' + run.status + '\t' + terminalText(run.definition.name))
  } else if (command === 'world-evolution' && args[0]) {
    const input = worldEvolutionCommand.parse(JSON.parse(args[0]))
    console.log(JSON.stringify(await call('/world-evolution', input), null, 2))
  } else if (command === 'control' && ['pause', 'resume', 'cancel'].includes(args[0]) && args[1]) {
    const result = await call<Result>('/command', { type: 'control', runId: args[1], action: args[0] })
    console.log(result.runId)
  } else {
    console.log('omnicog runs\nomnicog board [run-id] [--watch]\nomnicog control pause|resume|cancel <run-id>\nomnicog world-evolution <json-command>\nomnicog mcp\nomnicog worker --help\nomnicog org --help\nomnicog bench --help\nomnicog runtime --help')
  }
} catch (cause) {
  const failure = cause as NodeJS.ErrnoException
  console.error(!['org', 'bench', 'runtime'].includes(process.argv[2]) && (failure.code === 'ENOENT' || failure.code === 'ECONNREFUSED')
    ? 'Start the Omnicog desktop app to use the local runtime.' : failure.message)
  process.exitCode = 1
}
