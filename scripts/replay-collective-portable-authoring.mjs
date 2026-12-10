import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { CollectiveRuntime } from '../sdk/typescript/dist/collective.js'

const evidence = JSON.parse(await readFile(process.argv[2], 'utf8'))
const authored = evidence.authored ?? evidence.updated
const base = process.argv[3] ? JSON.parse(await readFile(process.argv[3], 'utf8')).authored : undefined
const directory = await mkdtemp(join(tmpdir(), 'merocosm-world-replay-'))
const token = randomBytes(32).toString('hex')
const server = spawn(process.env.MEROCOSM_RUNTIME_BIN ?? './platform/target/debug/merocosm-runtime',
  ['--database', join(directory, 'independent.sqlite'), '--listen', '127.0.0.1:0'],
  { env: { ...process.env, MEROCOSM_RUNTIME_TOKEN: token }, stdio: ['ignore', 'pipe', 'inherit'] })
const closed = once(server, 'close')
const lines = createInterface({ input: server.stdout })
const exec = promisify(execFile)

try {
  const [address] = await Promise.race([once(lines, 'line', { signal: AbortSignal.timeout(15_000) }),
    closed.then(([code]) => { throw new Error('The replay runtime exited with code ' + code) })])
  const url = 'http://' + address
  const runtime = new CollectiveRuntime(url, token)
  await assert.rejects(runtime.manifest(authored.digest), { status: 404 })
  const packagePath = join(directory, 'export.merocosm-collective.json')
  await writeFile(packagePath, JSON.stringify(authored.source))
  const env = { ...process.env, MEROCOSM_RUNTIME_TOKEN: token, MEROCOSM_RUNTIME_URL: url }
  const command = async (...args) => JSON.parse((await exec(process.execPath, ['build/src/daemon/cli.js', 'runtime',
    ...args], { env, timeout: 60_000 })).stdout)
  const cli = (operation, ...args) => command(operation, packagePath, ...args)
  assert.deepEqual(await cli('validate-package'), { digest: authored.digest })
  let ancestry
  let replayOracles
  if (base) {
    const basePath = join(directory, 'base.merocosm-collective.json')
    await writeFile(basePath, JSON.stringify(base.source))
    ancestry = await command('validate-package-revision', basePath, packagePath)
    assert.deepEqual(ancestry, { baseDigest: base.digest, digest: authored.digest })
    if (authored.source.revision?.replayOracles) {
      replayOracles = await command('verify-package-replay-oracles', basePath, packagePath)
      assert.deepEqual(replayOracles, Object.entries(authored.source.revision.replayOracles).map(([world, oracle]) =>
        ({ world, implementationDigest: oracle.implementationDigest, fixtures: authored.source.fixture.worlds[world].map(({ id }) => id) })))
    }
  }
  const fixture = await cli('evaluate-package', 'independent-mechanism')
  assert.equal(fixture.assessment, 'passed')
  const receipts = await cli('evaluate-package-worlds', 'independent-worlds')
  const worlds = await Promise.all(receipts.map(async receipt => {
    const [episode, definition] = await Promise.all([runtime.verifyWorld(receipt.worldId, receipt.episodeId), runtime.worldDefinition(receipt.worldId)])
    const events = []
    while (events.length < episode.sequence) {
      const page = await runtime.worldEvents(receipt.worldId, receipt.episodeId, events.length, 16)
      assert.ok(page.length, 'The replay world journal ended before its verified head.')
      events.push(...page)
    }
    const evaluations = await Promise.all(events.flatMap(({ transition }) => transition.kind === 'frameCommitted' ? [transition.runId] : [])
      .map(async id => ({ evaluation: await runtime.verify(id), events: await runtime.events(id) })))
    const evaluator = await runtime.manifest(definition.evaluatorDigest)
    return { receipt, episode, definition, evaluator, events, evaluations }
  }))
  console.log(JSON.stringify({ packageDigest: authored.digest, ancestry, replayOracles, mechanism: fixture, mechanismEvents: await runtime.events(fixture.run.id), worlds }, null, 2))
} finally {
  lines.close()
  server.kill()
  await closed.catch(() => undefined)
  await rm(directory, { force: true, recursive: true })
}
