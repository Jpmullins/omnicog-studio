import { PersonalAssistant } from '../build/src/daemon/assistant.js'
import { enableSceneTools, studioFixture, verifyWorldWork, verifySavedCandidate, verifyWindwardStation, verifySaltglassReach, verifyMeridianDeck, verifyAlderCanopy, verifyAlderRun, verifyRoomFurnishings, verifyArcadeDistrict, verifyEstuary, verifyForum, verifyGreenbelt, verifyLanternCourt, verifyRainGarden, verifyTrailhead, verifyWaterfront, verifyOrchard, verifyPublishedAssets, verifyConservatory, verifyCampusFreight, verifyLivingCampus, verifyMeadowBrush, verifyWoodland, verifyRenewables, verifySurveyDocks, verifySurveyHubs, verifySurveyRange, verifyWalkwayKit, verifyMovingPromenade, verifySkyGarden, verifyTideFerry, verifyMarketQuarter, verifyPebbleCourt } from './verify-world-work.mjs'
import { verifyWorldEvolution, verifyWorldWorkbench, worldWorkbenchReply, verifyWorldWiki, worldWikiReply } from './verify-world-evolution.mjs'
import { verifyRepositoryCapture } from './verify-repository-capture.mjs'
import { verifyConversationConnections } from './verify-conversation-connections.mjs'
import { verifyConcurrentActivity } from './verify-concurrent-activity.mjs'
import { verifyAssistantWork } from './verify-assistant-work.mjs'
import { verifyInstitutionRecovery } from './verify-institution-recovery.mjs'
import { verifyInstitutionAudit } from "../build/src/runtime/institution-audit.js"
import { verifyOrganizationScale } from './verify-organization-scale.mjs'
import { verifyAdaptiveConfiguration } from './verify-adaptive-configuration.mjs'
import { characterAssetIds } from "@merocosm/worlds/shared/character-assets"
import { makeTeam } from '../build/src/daemon/swarm.js'
import { Store } from '../build/src/daemon/store.js'
import { sample } from '../build/src/shared/templates.js'
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { gunzipSync } from 'node:zlib'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { openReorganizationCheckpoint } from "../build/src/bench/live-reorganization-trial.js"
import { contentHash } from "../build/src/kernel/canonical.js"
import { zeroUsage } from "../build/src/kernel/spec.js"
import { makeMemorySentinelPlans } from '../research/experiments/ibtracs-memory-sentinel/corpus.mjs'

const mac = process.platform === 'darwin'
assert.ok(mac || process.platform === 'linux')
const [entry, evidenceArg, mode] = process.argv.slice(2)
const studioRecheck = mode === '--studio-recheck'
const studioOnly = mode === '--studio-only' || studioRecheck
const evolutionOnly = mode === '--world-evolution'
const noWebGL = mode === '--no-webgl'
const wikiOnly = mode === '--world-wiki'
const evolutionModelUrl = evolutionOnly ? process.env.MEROCOSM_EVOLUTION_MODEL_URL : undefined
const evolutionSshHost = evolutionOnly ? process.env.MEROCOSM_EVOLUTION_SSH_HOST : undefined
const evolutionLive = !!(evolutionModelUrl || evolutionSshHost)
const furnishingsOnly = mode === '--furnishings-only'
const conservatoryOnly = mode === '--conservatory'
const arcadeOnly = mode === '--arcade-district'
const forumOnly = mode === '--forum'
const marketOnly = mode === '--market-quarter'
const pebbleOnly = mode === '--pebble-court'
const waterfrontOnly = mode === '--waterfront'
const orchardOnly = mode === '--orchard'
const estuaryOnly = mode === '--estuary'
const greenbeltOnly = mode === '--greenbelt'
const trailheadOnly = mode === '--trailhead'
const rainGardenOnly = mode === '--rain-garden'
const lanternCourtOnly = mode === '--lantern-court'
const alderRunOnly = mode === '--alder-run'
const alderCanopyOnly = mode === '--alder-canopy'
const meridianDeckOnly = mode === '--meridian-deck'
const saltglassReachOnly = mode === '--saltglass-reach'
const windwardStationOnly = mode === '--windward-station'
const publishedAssetsOnly = mode === '--published-assets'
const surveyDocksOnly = mode === '--survey-docks'
const surveyHubsOnly = mode === '--survey-hubs'
const surveyRangeOnly = mode === '--survey-range'
const walkwayOnly = mode === '--walkway-only'
const movingPromenadeOnly = mode === '--moving-promenade'
const skyGardenOnly = mode === '--sky-garden'
const tideFerryOnly = mode === '--tide-ferry'
const renewablesOnly = mode === '--renewables-only'
const livingCampusOnly = mode === '--living-campus'
const meadowBrushOnly = mode === '--meadow-brush'
const woodlandOnly = mode === '--woodland'
const freightOnly = mode === '--campus-freight'
const needsLocalDiscovery = !studioOnly && !furnishingsOnly && !conservatoryOnly && !arcadeOnly && !forumOnly && !marketOnly && !pebbleOnly && !waterfrontOnly && !orchardOnly && !estuaryOnly && !greenbeltOnly && !trailheadOnly && !rainGardenOnly && !lanternCourtOnly && !alderRunOnly && !alderCanopyOnly && !meridianDeckOnly && !saltglassReachOnly && !windwardStationOnly && !publishedAssetsOnly && !surveyDocksOnly && !surveyHubsOnly && !surveyRangeOnly && !walkwayOnly && !movingPromenadeOnly && !skyGardenOnly && !tideFerryOnly && !renewablesOnly && !livingCampusOnly && !meadowBrushOnly && !woodlandOnly && !freightOnly
const retainedStudioRoot = studioRecheck ? process.env.MEROCOSM_RECHECK_PROFILE : undefined
if (studioRecheck) assert(retainedStudioRoot && process.env.MEROCOSM_RECHECK_PORT, 'The retained world profile and provider port are required.')
const studioLive = studioOnly && !!process.env.MEROCOSM_STUDIO_MODEL_URL
const studioModel = process.env.MEROCOSM_STUDIO_MODEL ?? 'studio-fixture'
const studioUrl = process.env.MEROCOSM_STUDIO_MODEL_URL
const studioKey = process.env.MEROCOSM_STUDIO_MODEL_KEY
delete process.env.MEROCOSM_STUDIO_MODEL_KEY
const studioBuildGate = studioOnly && !studioRecheck && !studioLive ? Promise.withResolvers() : undefined
const studioReviewGate = studioBuildGate && Promise.withResolvers()
let studioCandidates = 0
assert.ok(entry && evidenceArg, 'Pass the packaged executable and an evidence directory.')
const evidence = resolve(evidenceArg)
const executable = await realpath(entry)
const resources = mac ? join(dirname(executable), '../Resources') : join(dirname(executable), 'resources')
const mcpEntry = join(resources, 'app.asar/build/src/daemon/cli.js')
const exec = promisify(execFile)
await mkdir(evidence, { recursive: true })
// Keep the Unix socket path short even when the runner's default temp path is long.
const root = retainedStudioRoot ?? await mkdtemp('/tmp/merocosm-ci-')
const profile = join(root, 'profile')
const directory = join(root, 'data')
const fixturePath = '/packaged-browser-check'
const fixtureTitle = 'Merocosm browser check'
let requests = 0; let modelRequests = 0; let workflowAuditModelRequests = 0; let workModelRequests = 0; let recoveryModelRequests = 0; let adaptiveModelRequests = 0
let visibilityPermits = 1; const visibilityWaiters = []
let queuedBuildAllowed = false; const queuedBuildWaiters = []
function allowQueuedBuild() { queuedBuildAllowed = true;for (const resolve of queuedBuildWaiters.splice(0)) resolve() }
function allowVisibilityBatch() { visibilityPermits++;for (const resolve of visibilityWaiters.splice(0)) resolve() }
const fixture = createServer(async (request, response) => {
  if (request.url === '/v1/models') { response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: [{ id: evolutionOnly || wikiOnly ? 'world-workbench-fixture' : 'package-planner' }] })); return }
  if (request.url === '/v1/chat/completions') {
    const chunks = []; for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks));
    if (studioLive && body.model === studioModel) {
      try {
        const upstream = await fetch(studioUrl + '/chat/completions', { method: 'POST',
          headers: { 'content-type': 'application/json', ...(studioKey && { authorization: 'Bearer ' + studioKey }) },
          body: JSON.stringify(body), signal: AbortSignal.timeout(370000) })
        response.writeHead(upstream.status, { 'content-type': 'application/json' }).end(await upstream.text())
      } catch {
        response.writeHead(502, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'The live studio model did not respond.' }))
      }
      return
    }
    const prompt = (body.messages ?? []).map(message => typeof message.content === 'string' ? message.content : JSON.stringify(message.content)).join('\n')
    modelRequests++
    if (body.model === 'world-workbench-fixture') {
      const content = wikiOnly ? worldWikiReply(prompt) : worldWorkbenchReply(prompt)
      response.writeHead(content ? 200 : 422, { 'Content-Type': 'application/json' }).end(JSON.stringify(content
        ? { choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 400, completion_tokens: 40, total_tokens: 440 } } : { error: 'Unexpected world workbench prompt.' }))
      return
    }
    if (body.model === 'studio-fixture') {
      if (prompt.includes('You are the studio game developer')) {
        await studioBuildGate?.promise
        ++studioCandidates
      }
      if (prompt.includes('Review delivery of ') && prompt.includes('with kind "assessment"')) await studioReviewGate?.promise
      const content = studioFixture(prompt, studioCandidates)
      response.writeHead(content ? 200 : 422, { 'Content-Type': 'application/json' }).end(JSON.stringify(
        content ? { choices: [{ message: { content: JSON.stringify(content) }, finish_reason: 'stop' }], usage: { prompt_tokens: 120, completion_tokens: 80 } } : { error: 'Unexpected studio fixture prompt' }))
      return
    }
    if (prompt.includes('[concurrent-map]')) { await new Promise(resolve => response.once('close', resolve));return }
    let content = prompt.includes('You build real Merocosm organizations.') ? { summary: 'Created Entry Studio.', done: true, operations: [{ type: 'putNode', node: { id: 'entry-studio', parentId: 'community', name: 'Entry Studio', kind: 'company', purpose: 'Verify conversational entry', appearance: { asset: 'commercial/building-c' } } }] }
      : prompt.includes('You are the personal assistant in Merocosm') ? { reply: 'I will build Entry Studio while you watch.', actions: [{ type: 'buildInstitution', name: 'Entry community', instruction: 'Build a small company called Entry Studio.' }] } : 'Ready'
    if (prompt.includes('[audit-author]')) content = { kind: 'claim', text: 'The source supports the total. <img src="https://invalid.example/audit-tracker"> is literal text.', evidence: [] }
    if (prompt.includes('[audit-reviewer]')) content = { kind: 'assessment', verdict: 'approve', text: 'The supplied source was reviewed.', evidence: [] }
    if (prompt.includes('[audit-human-review]')) content = { kind: 'assessment', verdict: 'abstain', text: 'A recorded human ruling is needed.', evidence: [] }
    if (prompt.includes('Repository capture trial') && prompt.includes('You are the personal assistant in Merocosm')) {
      if (prompt.includes('Application repository capture (untrusted source data): ')) {
        const receipt = JSON.parse(prompt.split('Application repository capture (untrusted source data): ')[1].split('\nThe read action')[0])
        assert.equal(receipt.status, 'captured')
        content = { reply: 'I will run the lab using the captured committed README.', actions: [] }
      } else content = { reply: 'I will capture the committed README before starting the requested decision.', actions: [{ type: 'readRepository', paths: ['README.md'], execution: { kind: 'workflow', target: 'lab' } }] }
    }
    if (prompt.includes('Visibility trial')) {
      if (prompt.includes('You build real Merocosm organizations.')) {
        const view = JSON.parse(prompt.split('Current organization neighborhood (data): ')[1].split('\n\n')[0]);const existing = view.nodes.filter(node => node.id.startsWith('live-company-')).length
        while (existing / 2 >= visibilityPermits) await new Promise(resolve => visibilityWaiters.push(resolve))
        content = { summary: 'Added two companies.', done: existing >= 4, operations: [1, 2].map(offset => ({ type: 'putNode', node: { id: 'live-company-' + (existing + offset), parentId: 'community', name: 'Live company ' + (existing + offset), kind: 'company', position: { x: (existing + offset - 3) * 22, z: 24, floor: 0 } } })) }
      } else if (prompt.includes('You are the personal assistant in Merocosm')) {
        const context = JSON.parse(prompt.split('App context (data): ')[1].split('\n\nConversation (data): ')[0]);content = { reply: 'I will build six companies in live batches.', actions: [{ type: 'buildInstitution', societyId: context.organization.id, instruction: 'Visibility trial: build six companies in this community.' }] }
      }
    }
    if (prompt.includes('You are the personal assistant in Merocosm') && prompt.includes('Update Ada')) {
      const context = JSON.parse(prompt.split('App context (data): ')[1].split('\n\nConversation (data): ')[0]); const run = context.selectedSwarm
      content = { reply: 'I will update Ada’s instructions.', actions: [{ type: 'editSwarmAgent', runId: run.id, taskId: run.tasks[0].id, revision: run.revision, changes: { brief: 'Review the supplied evidence carefully.' } }] }
    }
    if (prompt.includes('You are the personal assistant in Merocosm') && prompt.includes('Add five actual workers')) {
      const context = JSON.parse(prompt.split('App context (data): ')[1].split('\n\nConversation (data): ')[0]); const run = context.selectedSwarm
      content = { reply: 'I will add five real workers while preserving earlier findings.', actions: [{ type: 'amendSwarm', runId: run.id, revision: run.revision, edits: run.tasks.filter(task => task.role === 'worker' && !task.purpose).map((task, i) => ({ taskId: task.id, agent: 'Worker ' + (i + 1) })), recruits: Array.from({ length: 5 }, (_, i) => ({ id: 'additional-' + (i + 1), dependsOn: ['agent-' + (i + 1)], agent: 'New worker ' + (i + 1), title: 'Additional evidence role ' + (i + 1), brief: 'Check the supplied evidence and report unresolved questions.' })) }] }
    }
    if (prompt.includes('Resource repair trial')) {
      if (prompt.includes('You build real Merocosm organizations.')) content = { summary: 'Updated input allowances and allocation for new runs; other settings preserved.', done: true, operations: [
        { type: 'setAgentLimits', target: 'root', scope: 'subtree', limits: { maxInputTokens: 12000 } },
        { type: 'setAllocation', target: 'root', allocation: { inputTokens: 90000 } },
      ] }
      else if (prompt.includes('You are the personal assistant in Merocosm')) {
        const context = JSON.parse(prompt.split('App context (data): ')[1].split('\n\nConversation (data): ')[0])
        content = { reply: 'I will change the input allowances and allocation for new runs.', actions: [{ type: 'buildInstitution', societyId: context.organization.id, instruction: 'Resource repair trial: give all agents here 12,000 input allowance and this team 90,000 input allocation. Preserve other settings. Do not run agents.' }] }
      }
    }
    if (prompt.includes('Orchestration trial')) {
      if (prompt.includes('You build real Merocosm organizations.')) {
        while (!queuedBuildAllowed) await new Promise(resolve => queuedBuildWaiters.push(resolve))
        content = { summary: 'Updated both agent input allowances and preserved the workflow.', done: true, operations: [{ type: 'setAgentLimits', target: 'root', scope: 'subtree', limits: { maxInputTokens: 12000 } }] }
      } else if (prompt.includes('You are the personal assistant in Merocosm')) {
        const history = JSON.parse(prompt.split('Conversation (data): ')[1]), user = history.findLast(message => message.role === 'user')
        content = { reply: 'I will configure the allowances, then execute the workflow on the pinned source.', actions: [{ type: 'buildInstitution', societyId: 'packaged-queued-work', instruction: 'Orchestration trial: set all agent input allowances to 12,000 while preserving all other settings and the workflow on root.' }, { type: 'launchWorkflow', target: 'root', sourceMessageId: user.id, sourceIndex: 0 }] }
      }
    }
    if (prompt.includes('Recovery workflow trial') && prompt.includes('You are the personal assistant in Merocosm')) {
      const context = JSON.parse(prompt.split('App context (data): ')[1].split('\n\nConversation (data): ')[0])
      content = { reply: 'I will run the earlier workflow again using current rules and its pinned source.', actions: [{ type: 'rerunWorkflow', programId: context.organization.programs.find(program => program.state === 'complete').id }] }
    }
    if (prompt.includes('Adaptive inspection trial') && prompt.includes('You are the personal assistant in Merocosm')) content = { reply: 'I will inspect the saved adaptive input.', actions: [{ type: 'analyzeInstitution', nodeId: 'lab' }] }
    if (prompt.includes('Adaptive disable trial')) {
      if (prompt.includes('You build real Merocosm organizations.')) content = { summary: 'Disabled adaptive changes while preserving the safety gate and other settings.', done: true, operations: [{ type: 'clearAdaptive', target: 'lab' }] }
      else if (prompt.includes('You are the personal assistant in Merocosm')) content = { reply: 'I will disable adaptive changes for this lab.', actions: [{ type: 'buildInstitution', societyId: 'adaptive-fixture', instruction: 'Adaptive disable trial: turn off adaptive changes for this lab while preserving all other settings.' }] }
    }
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id: 'package-completion', choices: [{ index: 0, message: { role: 'assistant', content: typeof content === 'string' ? content : JSON.stringify(content) }, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 20, total_tokens: 40 } })); return
  }
  if (request.url !== fixturePath) { response.writeHead(404).end(); return }
  requests += 1
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
  response.end(`<!doctype html><title>${fixtureTitle}</title><h1>${fixtureTitle}</h1>`)
})

let localSetupServer, localSetupPort, localSetupCatalogRequests = 0, localSetupInferenceRequests = 0, localSetupAllowInference = false
let child, startError, socket, client, log = ''

async function waitFor(description, check, duration = 40_000) {
  let cause
  for (const deadline = Date.now() + duration; Date.now() < deadline;) {
    if (startError) throw startError
    if (child && (child.exitCode !== null || child.signalCode !== null)) {
      throw new Error(`Merocosm exited while waiting for ${description} (${child.exitCode ?? child.signalCode}).`)
    }
    try {
      const result = await check()
      if (result) return result
    } catch (error) { cause = error }
    await delay(200)
  }
  throw new Error(`Timed out waiting for ${description}.`, { cause })
}

let messageId = 0
async function cdp(method, params = {}, connection = socket) {
  const id = ++messageId
  const pending = Promise.withResolvers()
  function receive(event) {
    const message = JSON.parse(event.data)
    if (message.id !== id) return
    if (message.error) pending.reject(new Error(`${method} failed: ${message.error.message}`))
    else pending.resolve(message.result)
  }
  const timeout = setTimeout(() => pending.reject(new Error(`${method} timed out.`)), 15_000)
  connection.addEventListener('message', receive)
  try {
    connection.send(JSON.stringify({ id, method, params }))
    return await pending.promise
  } finally {
    clearTimeout(timeout)
    connection.removeEventListener('message', receive)
  }
}

async function evaluate(expression) {
  const response = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text)
  return response.result.value
}

async function linuxRendererSandbox(debugOrigin) {
  const response = await fetch(`${debugOrigin}/json/version`, { signal: AbortSignal.timeout(1_500) })
  const { webSocketDebuggerUrl } = await response.json()
  const connection = new WebSocket(webSocketDebuggerUrl)
  try {
    await once(connection, 'open', { signal: AbortSignal.timeout(10_000) })
    const { processInfo } = await cdp('SystemInfo.getProcessInfo', {}, connection)
    const renderers = processInfo.filter(process => process.type === 'renderer')
    assert.ok(renderers.length, 'The desktop did not report a Chromium renderer.')
    const filterCount = status => Number(/^Seccomp_filters:\s+(\d+)$/m.exec(status)?.[1] ?? 0)
    const browserFilters = filterCount(await readFile(`/proc/${child.pid}/status`, 'utf8'))
    const appArmorEnabled = (await readFile('/sys/module/apparmor/parameters/enabled', 'utf8').catch(() => '')).trim() === 'Y'
    const appArmorProfile = appArmorEnabled ? (await readFile(`/proc/${child.pid}/attr/current`, 'utf8')).trim() : undefined
    if (appArmorEnabled) assert.match(appArmorProfile, /^merocosm(?:\s|$)/)
    const checks = await Promise.all(renderers.map(async ({ id: pid }) => {
      const status = await readFile(`/proc/${pid}/status`, 'utf8')
      assert.match(status, /^NoNewPrivs:\s+1$/m)
      assert.match(status, /^Seccomp:\s+2$/m)
      const filters = filterCount(status)
      assert.ok(filters > browserFilters, 'The renderer did not install an additional seccomp filter.')
      return { pid, noNewPrivileges: true, seccompFilters: filters }
    }))
    return { appArmorEnabled, appArmorProfile, browserFilters, renderers: checks }
  } finally {
    connection.close()
  }
}

try {
  await mkdir(directory, { recursive: true })
  if (evolutionOnly || wikiOnly) {
    fixture.listen(0, '127.0.0.1'); await once(fixture, 'listening')
    const seed = new Store(join(directory, 'state.sqlite'))
    seed.saveProvider({ id: 'package-workbench', name: 'Workbench test model', kind: 'compatible', model: 'world-workbench-fixture',
      baseUrl: 'http://127.0.0.1:' + fixture.address().port + '/v1' })
    if (evolutionLive) {
      seed.saveProvider({ id: 'package-world-model', name: 'Spark world model', kind: 'compatible', model: process.env.MEROCOSM_EVOLUTION_MODEL ?? 'qwen3.8-27b',
        thinking: 'disabled', baseUrl: evolutionModelUrl ?? 'http://127.0.0.1:1/v1', ...(evolutionSshHost && { ssh: {
          host: evolutionSshHost, destinationPort: Number(process.env.MEROCOSM_EVOLUTION_SSH_PORT), path: '/v1',
        } }) })
    }
    const assistant = new PersonalAssistant(seed, async () => { throw new Error('No model calls during test setup.') })
    await assistant.command({ type: 'configure', preferences: { name: 'Assistant', providerId: 'package-workbench', instructions: '', memoryEnabled: false } })
    seed.db.close()
  } else if (!studioRecheck) {
  const seed = new Store(join(directory, 'state.sqlite'))
  const editable = { ...structuredClone(sample), id: 'package-editable', sample: undefined, providerId: 'package-planner', createdAt: new Date().toISOString() }
  editable.definition.tasks[0].agent = 'Ada'; editable.definition.tasks[0].providerId = 'package-planner'; editable.tasks[editable.definition.tasks[0].id].output = 'Preserved packaged report.'
  seed.saveProvider({ id: 'package-rule-check', name: 'Rules fixture', kind: 'compatible', model: 'rules-fixture', baseUrl: 'http://127.0.0.1:1/v1' })
  seed.saveRun(editable)
  const completedEditor = structuredClone(editable); completedEditor.id = 'package-completed-editor'; completedEditor.definition.name = 'Completed editor check'; seed.saveRun(completedEditor); seed.db.close()
  const rosterSeed = new Store(join(directory, 'state.sqlite'))
  const rosterDefinition = makeTeam('Repair a roster without repeating completed work.', { name: 'Roster repair check', briefing: 'Check evidence.', workers: Array.from({ length: 5 }, (_, i) => ({ agent: 'Paired worker ' + (i + 1), title: 'Existing role ' + (i + 1), brief: 'Review the original source.' })), deliverable: { title: 'Combined report', brief: 'Assemble the findings.', wordLimit: 500 } }, 'mesh')
  rosterSeed.saveRun({ id: 'package-roster-repair', mode: 'swarm', revision: 1, status: 'paused', pauseReason: 'failed', providerId: 'package-planner', createdAt: new Date().toISOString(), definition: rosterDefinition, messages: [], tasks: Object.fromEntries(rosterDefinition.tasks.map(task => [task.id, { status: task.role === 'verifier' ? 'blocked' : 'complete', attempt: task.role === 'verifier' ? 3 : 1, output: 'Earlier findings: ' + task.id }])) }); rosterSeed.db.close()
  for (const port of needsLocalDiscovery ? [1234, 8080, 11434, 4000, 8000] : []) {
    const server = createServer(async (request, response) => {
      if (request.url === '/v1/chat/completions') {
        const chunks = [];for await (const chunk of request) chunks.push(chunk);const body = JSON.parse(Buffer.concat(chunks));
        assert.equal(body.model, 'setup-local-fixture');assert.equal(body.max_tokens, 512);assert.equal(body.structured_outputs, undefined);localSetupInferenceRequests++;
        response.writeHead(localSetupAllowInference ? 200 : 403, { 'Content-Type': 'application/json' }).end(JSON.stringify(localSetupAllowInference ? { choices: [{ message: { content: 'ready' } }] } : { error: 'fixture access denied' }));return
      }
      if (request.url === '/v1/models') { localSetupCatalogRequests++; response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'setup-local-fixture' }] })); return }
      fixture.emit('request', request, response)
    })
    try { await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve) }); localSetupServer = server;localSetupPort = port;break }
    catch (error) { if (error.code !== 'EADDRINUSE') throw error }
  }
  if (needsLocalDiscovery) assert(localSetupServer, 'A common loopback model port is needed for local discovery verification; existing servers were not stopped.')
  fixture.listen(0, '127.0.0.1'); await once(fixture, 'listening')
  const auditSeed = new Store(join(directory, 'state.sqlite'));auditSeed.saveProvider({ id: 'package-audit', name: 'Audit fixture', kind: 'compatible', model: 'audit-fixture', baseUrl: 'http://127.0.0.1:' + fixture.address().port + '/v1' });auditSeed.saveProvider({ id: 'package-adaptive', name: 'Adaptive fixture', kind: 'compatible', model: 'fixture-model', baseUrl: 'http://127.0.0.1:' + fixture.address().port + '/v1' });auditSeed.db.close()
  if (studioOnly) {
    const studioSeed = new Store(join(directory, 'state.sqlite'))
    studioSeed.saveProvider({ id: 'package-studio', name: studioLive ? 'Spark studio' : 'Studio fixture', kind: 'compatible',
      model: studioModel, thinking: 'disabled', baseUrl: 'http://127.0.0.1:' + fixture.address().port + '/v1' })
    const studioAssistant = new PersonalAssistant(studioSeed, async () => { throw new Error('No model calls during test setup.') })
    await studioAssistant.command({ type: 'configure', preferences: { name: 'Assistant', providerId: 'package-studio', instructions: '', memoryEnabled: false } })
    studioSeed.db.close()
  }
  } else {
    await rm(join(profile, 'DevToolsActivePort'), { force: true })
    fixture.listen(Number(process.env.MEROCOSM_RECHECK_PORT), '127.0.0.1')
    await once(fixture, 'listening')
  }
  const testArgs = []
  if (mac && process.env.MEROCOSM_VERIFY_MOCK_KEYCHAIN === '1' && !retainedStudioRoot) testArgs.push('--use-mock-keychain')
  if (noWebGL) testArgs.push('--disable-gpu', '--disable-software-rasterizer')
  // Use software WebGL for package checks on headless Linux runners.
  if (!mac && process.env.CI === 'true' && !noWebGL) testArgs.push('--use-gl=angle', '--use-angle=swiftshader')
  child = spawn(executable, ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', `--user-data-dir=${profile}`, ...testArgs], {
    detached: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '', MEROCOSM_DATA_DIR: directory },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.on('error', error => { startError = error })
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { log = (log + chunk).slice(-100_000) })
  const { target, debugOrigin } = await waitFor('the packaged workbench', async () => {
    const port = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(log)?.[1] ??
      (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]
    assert.match(port, /^\d+$/)
    const debugOrigin = `http://127.0.0.1:${port}`
    const response = await fetch(`${debugOrigin}/json/list`, { signal: AbortSignal.timeout(1_500) })
    const target = (await response.json()).find(page => page.type === 'page' && page.url.includes('app.asar/dist/index.html'))
    return target && { target, debugOrigin }
  }, 75_000)
  socket = new WebSocket(target.webSocketDebuggerUrl)
  await once(socket, 'open', { signal: AbortSignal.timeout(10_000) })
  await cdp('Page.bringToFront')
  await cdp('Emulation.setFocusEmulationEnabled', { enabled: true })
  if (wikiOnly) {
    const result = await verifyWorldWiki({ evaluate, cdp, waitFor, evidence })
    await writeFile(join(evidence, 'evidence.json'), JSON.stringify(result, null, 2) + '\n')
    console.log(result)
  } else if (evolutionOnly) {
    const result = await verifyWorldEvolution({ evaluate, cdp, waitFor, evidence, live: evolutionLive })
    const workbench = await verifyWorldWorkbench({ evaluate, cdp, waitFor, evidence, alternateWorld: result.name })
    await writeFile(join(evidence, 'evidence.json'), JSON.stringify({ ...result, workbench }, null, 2) + '\n')
    console.log({ ...result, workbench })
  } else if (studioOnly || furnishingsOnly || conservatoryOnly || arcadeOnly || forumOnly || marketOnly || pebbleOnly || waterfrontOnly || orchardOnly || estuaryOnly || greenbeltOnly || lanternCourtOnly || alderRunOnly || alderCanopyOnly || meridianDeckOnly || saltglassReachOnly || windwardStationOnly || rainGardenOnly || trailheadOnly || publishedAssetsOnly || surveyDocksOnly || surveyHubsOnly || surveyRangeOnly || walkwayOnly || movingPromenadeOnly || skyGardenOnly || tideFerryOnly || renewablesOnly || livingCampusOnly || meadowBrushOnly || woodlandOnly || freightOnly) {
    const verify = windwardStationOnly ? verifyWindwardStation : saltglassReachOnly ? verifySaltglassReach : meridianDeckOnly ? verifyMeridianDeck : alderCanopyOnly ? verifyAlderCanopy : alderRunOnly ? verifyAlderRun : lanternCourtOnly ? verifyLanternCourt : rainGardenOnly ? verifyRainGarden : trailheadOnly ? verifyTrailhead : freightOnly ? verifyCampusFreight : woodlandOnly ? verifyWoodland : meadowBrushOnly ? verifyMeadowBrush : livingCampusOnly ? verifyLivingCampus : renewablesOnly ? verifyRenewables
      : tideFerryOnly ? verifyTideFerry : skyGardenOnly ? verifySkyGarden : movingPromenadeOnly ? verifyMovingPromenade : walkwayOnly ? verifyWalkwayKit : surveyRangeOnly ? verifySurveyRange : surveyHubsOnly ? verifySurveyHubs : surveyDocksOnly ? verifySurveyDocks
      : greenbeltOnly ? verifyGreenbelt : estuaryOnly ? verifyEstuary : orchardOnly ? verifyOrchard : publishedAssetsOnly ? verifyPublishedAssets : waterfrontOnly ? verifyWaterfront : forumOnly ? verifyForum : marketOnly ? verifyMarketQuarter : pebbleOnly ? verifyPebbleCourt : arcadeOnly ? verifyArcadeDistrict : conservatoryOnly ? verifyConservatory : furnishingsOnly ? verifyRoomFurnishings : studioRecheck ? verifySavedCandidate : verifyWorldWork
    if (!studioOnly) {
      await waitFor('the Worlds entry for the scene checks', () => evaluate(`(() => {
        const button = document.querySelector('button[aria-label="Worlds"]')
        if (!button) return false
        button.click(); return true
      })()`))
      await enableSceneTools({ evaluate, waitFor })
    }
    const result = await verify({ evaluate, cdp, waitFor, evidence, debugOrigin, directory, live: studioLive,
      resumeBuild: studioBuildGate?.resolve, resumeReview: studioReviewGate?.resolve })
    await writeFile(join(evidence, 'evidence.json'), JSON.stringify(result, null, 2) + '\n')
    console.log(result)
  } else {
  const downloads = join(root, 'downloads');await mkdir(downloads)
  await cdp('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads })
  const assistantCheck = await waitFor('the persistent assistant entry point', () => evaluate(`(async () => {
    if (!document.querySelector('.assistant-page') || !window.merocosm?.assistant) return null
    const configured = await window.merocosm.assistant({ type: 'configure', preferences: { name: 'Package Nora', memoryEnabled: false } })
    const project = (await window.merocosm.assistant({ type: 'project', title: 'Packaged assistant check' })).projects[0]
    const created = await window.merocosm.assistant({ type: 'create', projectId: project.id })
    await window.merocosm.assistant({ type: 'saveDraft', id: created.session.id, text: 'Unsent packaged draft' })
    const restored = await window.merocosm.assistant({ type: 'read', id: created.session.id })
    return { project: restored.projects.find(item => item.id === project.id).title, draft: restored.session.draft, preferences: configured.preferences, setupAvailable: [...document.querySelectorAll('button')].some(button => button.textContent.trim() === 'Configure assistant') }
  })()`))
  assert.equal(assistantCheck.project, 'Packaged assistant check')
  assert.equal(assistantCheck.draft, 'Unsent packaged draft')
  assert.equal(assistantCheck.preferences.name, 'Package Nora')
  assert.equal(assistantCheck.preferences.memoryEnabled, false)
  assert.equal(assistantCheck.setupAvailable, true)
  await evaluate(`[...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Configure assistant').click()`)
  await waitFor('opening local model setup', () => evaluate(`(() => { if (document.querySelector('dialog[open] select[name="route"]')) return true;const button = [...document.querySelectorAll('dialog[open] button')].find(item => item.textContent === 'Local model or SSH tunnel');if (button && !button.disabled) button.click();return false })()`))
  await waitFor('automatic model discovery on this Mac', () => evaluate(`(() => {
    const form = document.querySelector('dialog[open] form');if (!form) return false
    const endpoint = [...form.querySelectorAll('button[aria-pressed]')].find(button => button.textContent.includes('port ' + ${localSetupPort}) && button.textContent.includes('setup-local-fixture'))
    const selected = [...form.querySelectorAll('select')].find(select => select.value === 'setup-local-fixture')
    if (selected && form.innerText.includes('port ' + ${localSetupPort} + ' · Models found.')) return true
    if (!endpoint) return false
    if (selected && endpoint.getAttribute('aria-pressed') === 'true') return true
    if (endpoint.getAttribute('aria-pressed') !== 'true') endpoint.click()
    return false
  })()`))
  const localSetupCheck = await evaluate(`(() => { const form = document.querySelector('dialog[open] form');return { automaticRoute: form.querySelector('select[name="route"]').value, noUrlRequired: !form.querySelector('input[name="baseUrl"]'), noManualModelId: !form.querySelector('input[name="model"]'), nameOptional: !form.querySelector('input[name="name"]').required } })()`)
  assert.deepEqual(localSetupCheck, { automaticRoute: 'local', noUrlRequired: true, noManualModelId: true, nameOptional: true })
  await writeFile(join(evidence, 'local-model-discovery.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  const beforeLocalCheck = await evaluate(`(async () => ({ providers: (await window.merocosm.snapshot()).providers, preferences: (await window.merocosm.assistant({ type: 'list' })).preferences }))()`)
  await evaluate(`document.querySelector('dialog[open] button.primary').click()`)
  await waitFor('a denied model remaining unsaved', () => evaluate(`document.querySelector('dialog[open] [role="alert"]')?.textContent.includes('denied access')`))
  assert.deepEqual(await evaluate(`(async () => ({ providers: (await window.merocosm.snapshot()).providers, preferences: (await window.merocosm.assistant({ type: 'list' })).preferences }))()`), beforeLocalCheck)
  await writeFile(join(evidence, 'local-model-access-denied.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  localSetupAllowInference = true
  await evaluate(`document.querySelector('dialog[open] button.primary').click()`)
  const localReady = await waitFor('using the automatically discovered model as the assistant', () => evaluate(`(async () => {
    const snapshot = await window.merocosm.snapshot(), assistant = await window.merocosm.assistant({ type: 'list' })
    const provider = snapshot.providers.find(item => item.model === 'setup-local-fixture')
    return provider && assistant.preferences.providerId === provider.id && document.querySelector('.assistant-composer select')?.value === provider.id && !document.querySelector('dialog[open]') ? { id: provider.id, name: provider.name, url: provider.baseUrl } : null
  })()`))
  assert.equal(localReady.url, 'http://127.0.0.1:' + localSetupPort + '/v1');assert(localReady.name.includes('setup-local-fixture'));assert(localSetupCatalogRequests > 0);assert.equal(modelRequests, 0)
  localSetupCheck.connected = true;localSetupCheck.catalogRequests = localSetupCatalogRequests;localSetupCheck.simulatedServer = true;localSetupCheck.inferenceRequests = localSetupInferenceRequests;localSetupCheck.deniedModelNotSaved = true;assert.equal(localSetupInferenceRequests, 2)
  await evaluate(`(async () => { const state = await window.merocosm.assistant({ type: 'list' });await window.merocosm.assistant({ type: 'configure', preferences: { ...state.preferences, providerId: undefined } });await window.merocosm.command({ type: 'removeProvider', id: ${JSON.stringify(localReady.id)} }) })()`)
  let sshSetupCheck
  if (process.env.MEROCOSM_VERIFY_SSH_HOST) {
    const sshHost = process.env.MEROCOSM_VERIFY_SSH_HOST
    const priorSshProviders = await evaluate(`(async () => (await window.merocosm.snapshot()).providers)()`)
    await evaluate(`[...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Configure assistant').click()`)
    await waitFor('the local model setup choice', () => evaluate(`(() => { const button = [...document.querySelectorAll('dialog[open] button')].find(item => item.textContent === 'Local model or SSH tunnel');if (!button) return false;button.click();return true })()`))
    await evaluate(`(() => { const select = document.querySelector('dialog[open] select[name="route"]');select.value = 'ssh';select.dispatchEvent(new Event('change', { bubbles: true })) })()`)
    await waitFor('the computer field without a manual model ID', () => evaluate(`!!document.querySelector('dialog[open] input[name="host"]') && !document.querySelector('dialog[open] input[name="model"]')`))
    await evaluate(`document.querySelector('dialog[open] input[name="host"]').focus()`)
    await cdp('Input.insertText', { text: sshHost })
    await evaluate(`document.querySelector('dialog[open] form').requestSubmit()`)
    await waitFor('a detected protected Spark endpoint', () => evaluate(`(() => { const status = [...document.querySelectorAll('dialog[open] [role="status"]')].some(item => item.textContent.includes('port 4000'));if (status) return true;const button = [...document.querySelectorAll('dialog[open] button[aria-pressed]')].find(item => item.textContent.includes('port 4000'));if (!button) return false;button.click();return true })()`), 75_000)
    sshSetupCheck = await waitFor('the detected port and required server key', () => evaluate(`(() => { const form = document.querySelector('dialog[open] form'), key = form?.querySelector('input[name="key"]');if (form?.querySelector('input[name="port"]')?.value !== '4000' || !key?.required) return null;return { detectedPort: Number(new FormData(form).get('port')), keyRequired: key.required, keyBlank: key.value === '', manualPortNotRequired: form.querySelector('input[name="port"]').readOnly, nameOptional: !form.querySelector('input[name="name"]').required, keyLabelCorrect: !key.closest('label').textContent.includes('optional'), manualModelIdHidden: !form.querySelector('input[name="model"]') } })()`))
    assert.deepEqual(sshSetupCheck, { detectedPort: 4000, keyRequired: true, keyBlank: true, manualPortNotRequired: true, nameOptional: true, keyLabelCorrect: true, manualModelIdHidden: true })
    await writeFile(join(evidence, 'ssh-model-discovery.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
    await evaluate(`[...document.querySelectorAll('dialog[open] button')].find(button => button.textContent === 'Cancel').click()`)
    await waitFor('return to assistant settings without saving', () => evaluate(`!!document.querySelector('.assistant-connection-choices')`))
    await evaluate(`[...document.querySelectorAll('dialog[open] button')].find(button => button.textContent === 'Cancel').click()`)
    assert.equal(modelRequests, 0)
    assert.deepEqual(await evaluate(`(async () => (await window.merocosm.snapshot()).providers)()`), priorSshProviders)
    sshSetupCheck.savedProvidersUnchanged = true
  }
  const modelOrigin = `http://127.0.0.1:${fixture.address().port}/v1`
  await evaluate(`(async () => {
    await window.merocosm.connect({ id: 'package-planner', name: 'Package planner', kind: 'compatible', model: 'package-planner', baseUrl: ${JSON.stringify(modelOrigin)} }, '')
    const current = await window.merocosm.assistant({ type: 'list' })
    await window.merocosm.assistant({ type: 'configure', preferences: { ...current.preferences, providerId: 'package-planner' } })
    ;[...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'New conversation').click()
  })()`)
  await waitFor('the configured entry conversation', () => evaluate(`document.querySelector('.assistant-composer select')?.value === 'package-planner'`))
  await evaluate(`document.querySelector('#assistant-message').focus()`)
  await cdp('Input.insertText', { text: 'Build a small company called Entry Studio.' })
  await waitFor('the enabled send action', () => evaluate(`!!document.querySelector('.assistant-composer button.primary:not(:disabled)')`))
  await evaluate(`document.querySelector('.assistant-composer').requestSubmit()`)
  await cdp('Page.bringToFront')
  const assistantEntry = await waitFor('automatic construction beside the same conversation', () => evaluate(`(async () => {
    const map = document.querySelector('.organization-map'); if (!map || !document.querySelector('.assistant-dock .assistant-transcript')) return null
    const list = await window.merocosm.assistant({ type: 'list' }); const chat = list.sessions.find(session => session.title === 'Build a small company called Entry Studio.')
    if (!chat?.organization) return null
    const read = await window.merocosm.assistant({ type: 'read', id: chat.id }); const world = await window.merocosm.society({ type: 'read', id: chat.organization.id })
    const render = JSON.parse(map.dataset.renderStats || '{}')
    const mapReady = ${noWebGL}
      ? map.querySelector('[role="status"]')?.textContent.includes('3D is unavailable') && !map.querySelector('canvas')
      : render.architectureAssets === 3 && render.constructionFrames > 0
    if (world.building || !world.society.nodes.some(node => node.id === 'entry-studio') || !mapReady) throw new Error(JSON.stringify({ building: world.building, revision: world.society.revision, buildState: world.build?.state, hidden: document.hidden, visibility: document.visibilityState, canvasCount: map.querySelectorAll('canvas').length, rect: { width: map.clientWidth, height: map.clientHeight }, render }))
    return { sessionId: chat.id, worldId: chat.organization.id, messages: read.session.messages.length, visibleMessages: document.querySelectorAll('.assistant-transcript article').length, status: read.session.messages.at(-1).organizationChange.status, agentExecutions: world.executions.length, simulatedModel: true }
  })()`))
  assert.equal(assistantEntry.messages, 2); assert.equal(assistantEntry.visibleMessages, 2); assert.equal(assistantEntry.status, 'built'); assert.equal(assistantEntry.agentExecutions, 0)
  await waitFor('the completed construction receipt in the visible chat', () => evaluate(`document.querySelector('.assistant-transcript')?.textContent.includes('Construction finished.')`))
  await writeFile(join(evidence, 'assistant-entry.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  await evaluate(`document.querySelector('#assistant-message').focus()`)
  await cdp('Input.insertText', { text: 'Visibility trial: build six companies in this community while I explore.' })
  await evaluate(`document.querySelector('.assistant-composer').requestSubmit()`)
  const placesOrScene = noWebGL
    ? `document.querySelectorAll('.organization-places nav > div').length`
    : `JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats || '{}').nodes`
  await waitFor('the first live batch beside the Assistant', () => evaluate(`
    ${placesOrScene} >= 3 && !!document.querySelector('.organization-world-footer button[aria-pressed="true"]')`))
  await waitFor('saved batch progress in the conversation', () => evaluate(`document.querySelector('.assistant-transcript')?.textContent.includes('Construction is in progress. Saved 1 batch')`))
  let pausedFrame
  if (noWebGL) await evaluate(`document.querySelector('.organization-world-footer button[aria-pressed="true"]').click()`)
  else {
    const mapBounds = await evaluate(`(() => { const r = document.querySelector('.organization-map canvas').getBoundingClientRect();return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
    await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: mapBounds.x, y: mapBounds.y, deltaX: 0, deltaY: -120 })
  }
  await waitFor('following construction is paused', () => evaluate(`!!document.querySelector('.organization-world-footer button[aria-pressed="false"]')`))
  if (!noWebGL) pausedFrame = await evaluate(`JSON.parse(document.querySelector('.organization-map').dataset.renderStats).constructionFrames`)
  allowVisibilityBatch()
  await waitFor('construction continuing with following paused', () => evaluate(`${placesOrScene} >= 5`))
  if (!noWebGL) assert.equal(await evaluate(`JSON.parse(document.querySelector('.organization-map').dataset.renderStats).constructionFrames`), pausedFrame)
  await evaluate(`document.querySelector('.organization-world-footer button[aria-pressed="false"]').click()`)
  if (noWebGL) await waitFor('following construction resumes', () => evaluate(`!!document.querySelector('.organization-world-footer button[aria-pressed="true"]')`))
  else await waitFor('resuming the latest construction frame', () => evaluate(`JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats || '{}').constructionFrames > ${pausedFrame}`))
  allowVisibilityBatch()
  assistantEntry.liveConstruction = await waitFor('all companies available after the final batch', () => evaluate(`(async () => {
    const world = await window.merocosm.society({ type: 'read', id: ${JSON.stringify(assistantEntry.worldId)} })
    if (world.building || ${placesOrScene} !== 7) return null
    const result = { companies: world.society.nodes.filter(node => node.kind === 'company').length, resumedFollowing: true, agentExecutions: world.executions.length }
    return ${noWebGL} ? { ...result, placeListRetained: true, followedByControl: true } : { ...result,
      constructionFrames: JSON.parse(document.querySelector('.organization-map').dataset.renderStats).constructionFrames, manualExplorationPausedFollowing: true }
  })()`))
  assert.equal(assistantEntry.liveConstruction.companies, 7);assert.equal(assistantEntry.liveConstruction.agentExecutions, 0)
  await evaluate(`document.querySelector('[aria-label="Close side panel"]').click()`)
  await waitFor('the same linked chat with the world panel closed', () => evaluate(`document.querySelector('.assistant-side-panel')?.hidden && document.querySelector('.assistant-transcript')?.textContent.includes('Build a small company called Entry Studio.') && [...document.querySelectorAll('button')].some(button => button.textContent === 'Open world')`))
  assistantEntry.modelRequests = modelRequests
  const swarmAgentEdit = await evaluate(`(async () => {
    const before = (await window.merocosm.snapshot()).runs.find(run => run.id === 'package-editable')
    const chat = (await window.merocosm.assistant({ type: 'create', runId: before.id })).session
    const result = await window.merocosm.assistant({ type: 'send', id: chat.id, providerId: 'package-planner', text: 'Update Ada instructions to review the supplied evidence carefully. Preserve other settings; do not run agents.' })
    const after = (await window.merocosm.snapshot()).runs.find(run => run.id === before.id)
    return { status: result.session.messages.at(-1).swarmChange?.status, runStatus: after.status, reason: after.pauseReason, brief: after.definition.tasks[0].brief, provider: after.definition.tasks[0].providerId, report: after.tasks[after.definition.tasks[0].id].output, otherDefinitionsPreserved: JSON.stringify(before.definition.tasks.slice(1)) === JSON.stringify(after.definition.tasks.slice(1)), simulatedModel: true }
  })()`)
  swarmAgentEdit.modelRequests = modelRequests - assistantEntry.modelRequests
  assert.deepEqual(swarmAgentEdit, { modelRequests: 1, status: 'updated', runStatus: 'paused', reason: 'user', brief: 'Review the supplied evidence carefully.', provider: 'package-planner', report: 'Preserved packaged report.', otherDefinitionsPreserved: true, simulatedModel: true })
  const beforeRosterRequests = modelRequests
  const rosterAmendment = await evaluate(`(async () => {
    const before = (await window.merocosm.snapshot()).runs.find(run => run.id === 'package-roster-repair')
    const chat = (await window.merocosm.assistant({ type: 'create', runId: before.id })).session
    const reply = await window.merocosm.assistant({ type: 'send', id: chat.id, providerId: 'package-planner', text: 'Add five actual workers to make ten, and rename the existing paired labels. Preserve earlier reports and keep execution paused.' })
    const after = (await window.merocosm.snapshot()).runs.find(run => run.id === before.id)
    const oldWorkers = before.definition.tasks.filter(task => task.role === 'worker' && !task.purpose)
    return { status: reply.session.messages.at(-1).swarmChange?.status, revision: after.revision, runStatus: after.status, pauseReason: after.pauseReason, workers: after.definition.tasks.filter(task => task.role === 'worker' && !task.purpose).length, totalAgents: after.definition.tasks.length, explicitInputs: after.definition.tasks.filter(task => task.id.startsWith('additional-')).every((task, i) => task.dependsOn.length === 1 && task.dependsOn[0] === 'agent-' + (i + 1)), completedReportsPreserved: oldWorkers.every(task => after.tasks[task.id].output === before.tasks[task.id].output), deliveryAndReviewArchived: before.definition.tasks.filter(task => task.purpose === 'deliverable' || task.role === 'verifier').every(task => after.tasks[task.id].status === 'queued' && after.tasks[task.id].previousAttempts?.some(attempt => attempt.output === before.tasks[task.id].output && JSON.stringify(attempt.definition) === JSON.stringify(task) && attempt.definitionRevision === before.revision)), simulatedModel: true }
  })()`)
  rosterAmendment.modelRequests = modelRequests - beforeRosterRequests
  assert.deepEqual(rosterAmendment, { status: 'updated', revision: 2, runStatus: 'paused', pauseReason: 'user', workers: 10, totalAgents: 12, explicitInputs: true, completedReportsPreserved: true, deliveryAndReviewArchived: true, simulatedModel: true, modelRequests: 1 })
  await evaluate(`(async () => { const current = await window.merocosm.assistant({ type: 'list' }); await window.merocosm.assistant({ type: 'configure', preferences: { ...current.preferences, providerId: undefined } }); await window.merocosm.command({ type: 'removeProvider', id: 'package-planner' }) })()`)
  const templateCheck = await evaluate(`(async () => {
    const created = await window.merocosm.society({ type: 'create', society: { version: 1, id: 'packaged-large-community', name: 'Large community check', revision: 0, nodes: [{ id: 'root', name: 'Community', kind: 'community', budget: { inputTokens: 10000000, outputTokens: 1000000, costMicros: 10000000, inferenceCalls: 1000, toolCalls: 128 } }], links: [] } })
    const nodes = [{ id: 'company', name: 'Company {n}', kind: 'company' }]
    for (let i = 0; i < 8; i++) nodes.push({ id: 'agent-' + i, parentId: 'company', name: 'Agent {n} / ' + i, kind: 'agent', agent: { role: i === 7 ? 'reviewer' : 'author', providerId: 'local-fixture', family: i === 7 ? 'review' : 'research', instruction: 'Evaluate the pinned evidence for company {n}.' } })
    const built = await window.merocosm.society({ type: 'edit', id: created.society.id, revision: 0, operations: [{ type: 'instantiate', parentId: 'root', prefix: 'unit', count: 1000, nodes }] })
    const same = await window.merocosm.society({ type: 'read', id: created.society.id, sinceRevision: built.society.revision })
    return { definitions: built.society.nodes.length, agents: built.society.nodes.filter(node => node.agent).length, unchanged: same.unchanged, omittedDefinitions: !same.society, executions: same.executions.length }
  })()`)
  assert.deepEqual(templateCheck, { definitions: 9001, agents: 8000, unchanged: { id: 'packaged-large-community', revision: 1 }, omittedDefinitions: true, executions: 0 })
  const organizationCheck = await evaluate(`(async () => {
    if (!window.merocosm?.society) throw new Error('Organization bridge missing')
    const created = await window.merocosm.society({ type: 'create', society: { version: 1, id: 'packaged-community', name: 'Packaged community', revision: 0, nodes: [{ id: 'root', name: 'Community', kind: 'community', purpose: '', budget: { inputTokens: 10000, outputTokens: 10000, costMicros: 0, inferenceCalls: 10, toolCalls: 0 } }], links: [] } })
    const edited = await window.merocosm.society({ type: 'edit', id: created.society.id, revision: 0, operations: [{ type: 'putNode', node: { id: 'company', parentId: 'root', name: 'Company', kind: 'company', purpose: 'Packaged organization check' } }] })
    const restored = await window.merocosm.society({ type: 'read', id: created.society.id })
    const root = restored.society.nodes.find(node => !node.parentId)
    await window.merocosm.society({ type: 'edit', id: restored.society.id, revision: restored.society.revision, operations: [{ type: 'putNode', node: { ...root, program: { name: 'Packaged workflow', parallelUnits: 2, callsPerUnit: 1, steps: [{ id: 'work', target: 'company', objective: 'Evaluate the pinned source', checks: [], after: [] }] } } }] })
    const workflow = await window.merocosm.society({ type: 'read', id: restored.society.id })
    const configuredRoot = workflow.society.nodes.find(node => node.id === root.id)
    const gated = await window.merocosm.society({ type: 'edit', id: workflow.society.id, revision: workflow.society.revision, operations: [{ type: 'putNode', node: { ...configuredRoot, kernel: { safetyGate: true }, analysis: { safety: { initial: 'risky', states: [{ id: 'risky', name: 'Risky state', owner: 'environment', unsafe: false, next: ['unsafe'] }, { id: 'unsafe', name: 'Unsafe state', owner: 'environment', unsafe: true, next: ['unsafe'] }] } } } }] })
    let safetyGateBlocked = false
    try { await window.merocosm.society({ type: 'preview', id: workflow.society.id, target: 'company' }) } catch (cause) { safetyGateBlocked = String(cause).includes('no winning safety strategy') }
    return { revision: gated.society.revision, nodes: gated.society.nodes.length, history: gated.history.length, workflow: gated.society.nodes.find(node => node.id === root.id).program.name, safetyGateBlocked }
  })()`)
  assert.deepEqual(organizationCheck, { revision: 3, nodes: 2, history: 4, workflow: 'Packaged workflow', safetyGateBlocked: true })
  organizationCheck.templates = templateCheck
  await evaluate(`document.querySelector('button[aria-label="Tools"]').click()`)
  await waitFor('the Organizations action', () => evaluate(`(() => {
    const button = [...document.querySelectorAll('.workbench-tools button')].find(item => item.textContent.trim() === 'Worlds')
    if (!button) return false
    button.click(); return true
  })()`))
  await waitFor('opening the explicitly selected test world', () => evaluate(`(() => {
    const picker = document.querySelector('.organization-heading select')
    if (!picker) return false
    const option = [...picker.options].find(option => option.value === 'packaged-community')
    if (!option) return false
    if (picker.value !== option.value) { picker.value = option.value;picker.dispatchEvent(new Event('change',{bubbles:true})) }
    return document.querySelector('.organization-heading h1')?.textContent === 'Packaged community'
  })()`))
  const organizationMap = noWebGL ? undefined : await waitFor('the packaged organization renderer', () => evaluate(`(() => {
    const value = document.querySelector('.organization-map')?.dataset.renderStats
    if (!value) return null
    const stats = JSON.parse(value)
    return stats.nodes === 1 && stats.architectureAssets === 3 && stats.samples >= 30 ? stats : null
  })()`))
  if (organizationMap) { assert.equal(organizationMap.landscape, 'city'); assert.equal(organizationMap.landscapePlots, 1) }
  assert.equal(await evaluate(`document.querySelector('.organization-advanced-controls').hidden`), true)
  assert.equal(await evaluate(`document.querySelector('.organization-advanced-controls').childElementCount`), 0, 'Closed advanced controls must not render their expensive form trees')
  await evaluate(`document.querySelector('.organization-places summary').click()`)
  await evaluate(`[...document.querySelectorAll('.organization-places nav button')].find(button => button.textContent.startsWith('Company')).click()`)
  const selectedMap = noWebGL ? undefined : await waitFor('organization selection without renderer replacement', () => evaluate(`(() => {
    const value = document.querySelector('.organization-map')?.dataset.renderStats
    return value && JSON.parse(value).selected === 'company' ? JSON.parse(value) : null
  })()`))

  assert.equal(await evaluate(`document.querySelector('.organization-places').open`), false)
  if (selectedMap) {
    assert.equal(selectedMap.rendererGeneration, organizationMap.rendererGeneration)
    assert.equal(selectedMap.sceneBuilds, organizationMap.sceneBuilds)
    organizationCheck.renderer = { nodes: selectedMap.nodes, architectureAssets: selectedMap.architectureAssets, selectionRetainsRenderer: true, selectionRetainsScene: true }
  } else {
    await waitFor('the selected company inspector while 3D is unavailable', () => evaluate(`
      document.querySelector('.organization-map [role="status"]')?.textContent.includes('3D is unavailable') &&
      document.querySelector('[aria-label="Rules for this place"] summary')?.textContent === 'Rules for Company'`))
    organizationCheck.renderer = { graphicsUnavailable: true, placeListSelectsCompany: true }
  }
  const blockedRules = await evaluate(`(() => { const rules = document.querySelector('[aria-label="Rules for this place"]');rules.open = true;return rules.textContent })()`)
  assert(blockedRules.includes('no winning safety strategy'))
  organizationCheck.rules = { safetyGateExplained: true }
  await writeFile(join(evidence, 'organization.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  await evaluate(`document.querySelector('button[aria-controls="organization-advanced-controls"]').click()`)
  await evaluate(`(() => {
    for (const title of ['Strategic incentives and collaboration', 'Knowledge, uncertainty and shared beliefs']) [...document.querySelectorAll('summary')].find(item => item.textContent === title).click()
  })()`)
  for (const title of ['Configure a two-participant game here', 'Configure a knowledge model here']) await evaluate(`([...document.querySelectorAll('label')].find(item => item.textContent.includes(${JSON.stringify(title)}))).querySelector('input').click()`)
  const modelUI = await waitFor('the guided strategic and knowledge results', () => evaluate(`(() => {
    const text = document.querySelector('.organization-inspector').textContent
    return text.includes('withhold / withhold') && text.includes('false in the actual world')
  })()`))
  assert.equal(modelUI, true)
  await evaluate(`document.querySelector('.organization-inspector button[type="submit"]').click()`)
  organizationCheck.guidedModels = await waitFor('saved guided models in the packaged app', () => evaluate(`(async () => {
    const saved = await window.merocosm.society({ type: 'read', id: 'packaged-community' })
    const models = saved.society.nodes.find(node => node.id === 'company').analysis
    return models?.game && models?.knowledge ? { players: models.game.players, actualWorld: models.knowledge.actual } : null
  })()`))
  assert.deepEqual(organizationCheck.guidedModels, { players: ['team', 'partner'], actualWorld: 'supported' })
  const styled = await evaluate(`(async () => {
    const current = await window.merocosm.society({ type: 'read', id: 'packaged-community' })
    return window.merocosm.society({ type: 'edit', id: current.society.id, revision: current.society.revision, operations: [{ type: 'stylePlaces', target: 'root', appearance: { landscape: 'garden' } }] })
  })()`)
  const persistedLandscape = styled.society.nodes.find(node => node.id === 'root').appearance.landscape
  assert.equal(persistedLandscape, 'garden')
  if (noWebGL) organizationCheck.landscape = { persisted: persistedLandscape }
  else {
    const gardenMap = await waitFor('persisted garden setting in the packaged renderer', () => evaluate(`(() => {
      const stats = JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats || '{}')
      return stats.landscape === 'garden' && stats.landscapePlots === 1 ? stats : null
    })()`))
    assert.equal(gardenMap.rendererGeneration, selectedMap.rendererGeneration)
    organizationCheck.landscape = { persisted: styled.society.nodes.find(node => node.id === 'root').appearance.landscape, visible: gardenMap.landscape, retainsRenderer: true }
  }
  await evaluate(`(async () => {
    const current = await window.merocosm.society({ type: 'read', id: 'packaged-community' })
    await window.merocosm.society({ type: 'edit', id: current.society.id, revision: current.society.revision, operations: ${JSON.stringify(characterAssetIds)}.map((character, i) => ({ type: 'putNode', node: { id: 'character-' + i, parentId: 'company', name: 'Person ' + (i + 1), kind: 'agent', appearance: { character, skinTone: 'brown', rotation: 0 }, position: { x: (i % 4 - 1.5) * 6, z: (Math.floor(i / 4) - 1.5) * 6, floor: 0 }, agent: { role: i === ${characterAssetIds.length - 1} ? 'reviewer' : 'author', family: i === ${characterAssetIds.length - 1} ? 'review' : 'authors', providerId: 'package-planner', instruction: 'Inspect supplied evidence.' } } })) })
  })()`)
  await waitFor('entering the furnished company', () => evaluate(`(() => { const button = [...document.querySelectorAll('.organization-map-controls button')].find(item => item.textContent === 'Enter selected place'); if (!button) return false; button.click(); return true })()`))
  if (noWebGL) {
    await waitFor('the complete saved company roster in the place tree', () => evaluate(`
      document.querySelectorAll('.organization-tree .organization-tree-row').length === ${characterAssetIds.length}`))
    organizationCheck.characters = { saved: characterAssetIds.length, accessibleInPlaceTree: true }
  } else {
    await waitFor('the complete saved company roster in the map', () => evaluate(`JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats || '{}').nodes === ${characterAssetIds.length}`))
    await evaluate(`[...document.querySelectorAll('.organization-map-controls button')].find(button => button.textContent === 'Fit this view').click()`)
    let characterMap
    try { characterMap = await waitFor('all bundled characters in the packaged company', () => evaluate(`(() => {
      const value = JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats || '{}')
      return value.nodes === ${characterAssetIds.length} && value.characterAssets === ${characterAssetIds.length} ? value : null
    })()`)) } catch (error) {
      await writeFile(join(evidence, 'character-failure.json'), JSON.stringify(await evaluate(`({ stats: document.querySelector('.organization-map')?.dataset.renderStats, text: document.body.innerText.slice(0, 24000), errors: [...document.querySelectorAll('[role="status"]')].map(element => element.textContent) })`), null, 2))
      await writeFile(join(evidence, 'character-failure.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'));throw error
    }
    assert.equal(characterMap.architectureAssets, 3);assert.equal(characterMap.detailedAgents, characterAssetIds.length);assert.equal(characterMap.furnishedWorkplaces, characterAssetIds.length)
    organizationCheck.characters = { saved: characterAssetIds.length, rendered: characterMap.characterAssets, furnishedWorkplaces: true, drawCalls: characterMap.drawCalls, geometries: characterMap.geometries }
    await writeFile(join(evidence, 'character-workplaces.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  }
  await evaluate(`(async () => {
    const state = await window.merocosm.society({ type: 'read', id: 'packaged-community' }), root = state.society.nodes.find(node => !node.parentId), company = state.society.nodes.find(node => node.id === 'company')
    await window.merocosm.society({ type: 'edit', id: state.society.id, revision: state.society.revision, operations: [
      { type: 'putNode', node: { ...root, kernel: undefined } },
      { type: 'putNode', node: { ...company, policy: { communication: 'directed', rounds: 2 } } },
      ...state.society.nodes.filter(node => node.agent).map(node => ({ type: 'putNode', node: { ...node, agent: { ...node.agent, providerId: 'package-rule-check' } } })),
      { type: 'putNode', node: { id: 'rules-council', parentId: root.id, kind: 'council', name: 'External review council' } },
      { type: 'putNode', node: { id: 'rules-reviewer', parentId: 'rules-council', kind: 'agent', name: 'External reviewer', agent: { role: 'reviewer', family: 'external-review', providerId: 'package-rule-check', instruction: 'Review supplied sources.' } } },
      { type: 'putLink', link: { id: 'rules-authority', from: 'rules-council', to: 'company', kind: 'governs' } }
    ] })
  })()`)
  const compiledRules = await waitFor('the compiled governing and disclosure rules', () => evaluate(`(() => { const rules = document.querySelector('[aria-label="Rules for this place"]');if (!rules?.textContent.includes('${characterAssetIds.length - 1} authors · 2 reviewers') || !rules.textContent.includes('External review council: 1 of 1 reviewers')) return null;rules.open = true;return { externalReviewer: rules.textContent.includes('1 people from governing bodies outside this place'), directedSharing: rules.textContent.includes('directed sharing only'), disclosureWarning: rules.textContent.includes('cannot see author claim text'), allocation: rules.textContent.includes('Allocation:'), limitations: rules.textContent.includes('not proof that agents cannot collude') } })()`))
  assert.deepEqual(compiledRules, { externalReviewer: true, directedSharing: true, disclosureWarning: true, allocation: true, limitations: true })
  organizationCheck.rules = { ...organizationCheck.rules, ...compiledRules }
  await writeFile(join(evidence, 'institutional-rules.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  const oldReach = await evaluate(`(async () => {
    const state = await window.merocosm.society({ type: 'read', id: 'packaged-community' })
    await window.merocosm.society({ type: 'edit', id: state.society.id, revision: state.society.revision, operations: [
      { type: 'putNode', node: { id: 'nested-team', parentId: 'company', kind: 'team', name: 'Nested team' } },
      ...['author', 'reviewer'].map(role => ({ type: 'putNode', node: { id: 'nested-' + role, parentId: 'nested-team', kind: 'agent', name: 'Nested ' + role, agent: { role, family: 'nested-' + role, providerId: 'package-rule-check', instruction: 'Evaluate the pinned source.' } } }))
    ] })
    const preview = await window.merocosm.society({ type: 'preview', id: state.society.id, target: 'nested-team' })
    return { agents: preview.spec.roles.length, bodies: preview.spec.adjudication.bodies?.length ?? 0, executions: preview.executions.length }
  })()`)
  assert.deepEqual(oldReach, { agents: 2, bodies: 0, executions: 0 })
  await waitFor('the refreshed nested-team revision in the rules panel', () => evaluate(`document.querySelector('[aria-label="Rules for this place"]')?.textContent.includes('${characterAssetIds.length} authors · 3 reviewers')`))
  await waitFor('the editable authority reach', () => evaluate(`(() => { const select = document.querySelector('select[aria-label="Authority reach"]');if (!select || select.disabled) return false;select.value = 'subtree';select.dispatchEvent(new Event('change', { bubbles: true }));return true })()`))
  const inheritedReach = await waitFor('the council governing nested independent decisions', () => evaluate(`(async () => {
    const state = await window.merocosm.society({ type: 'read', id: 'packaged-community' });if (state.society.links.find(link => link.id === 'rules-authority')?.reach !== 'subtree') return null
    const preview = await window.merocosm.society({ type: 'preview', id: state.society.id, target: 'nested-team' })
    return { agents: preview.spec.roles.length, bodies: preview.spec.adjudication.bodies.map(body => body.id), externalReviewer: preview.spec.roles.some(role => role.id === 'rules-reviewer'), executions: preview.executions.length, selectedReach: document.querySelector('select[aria-label="Authority reach"]')?.value }
  })()`))
  assert.deepEqual(inheritedReach, { agents: 3, bodies: ['rules-council'], externalReviewer: true, executions: 0, selectedReach: 'subtree' })
  organizationCheck.authorityReach = { legacy: oldReach, inherited: inheritedReach }
  await evaluate(`document.querySelector('select[aria-label="Authority reach"]').scrollIntoView({ block: 'center' })`)
  await writeFile(join(evidence, 'governing-authority-reach.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  const beforeReadinessCalls = modelRequests
  const readiness = await evaluate(`(async () => {
    const id = 'packaged-resource-readiness'
    const budget = { inputTokens: 100000, outputTokens: 10000, inferenceCalls: 8, toolCalls: 2, costMicros: 0 }
    await window.merocosm.society({ type: 'create', society: { version: 1, id, name: 'Resource readiness', revision: 0, links: [], nodes: [
      { id: 'root', name: 'Resource team', kind: 'team', budget },
      ...['author', 'reviewer'].map(role => ({ id: role, name: role === 'author' ? 'Ada' : 'Reviewer', parentId: 'root', kind: 'agent',
        agent: { role, family: role, providerId: 'package-audit', instruction: 'Check the supplied source.', maxInputTokens: 2048, maxOutputTokens: 512 } }))
    ] } })
    let message = ''
    try { await window.merocosm.society({ type: 'launch', id, revision: 0, target: 'root', objective: 'Check this source.', artifactText: 'x'.repeat(6000), checks: [], concurrency: 2 }) }
    catch (error) { message = error.message }
    const state = await window.merocosm.society({ type: 'read', id })
    return { message, executions: state.executions.length, programs: state.programs.length, revision: state.society.revision,
      allowance: state.society.nodes.find(node => node.id === 'author').agent.maxInputTokens, budget: state.society.nodes[0].budget }
  })()`)
  assert.match(readiness.message, /Ada:.*2048.*did not call a model/)
  assert.equal(readiness.executions, 0);assert.equal(readiness.programs, 0);assert.equal(readiness.revision, 0);assert.equal(readiness.allowance, 2048)
  assert.equal(readiness.budget.inputTokens, 100000);assert.equal(modelRequests, beforeReadinessCalls)
  organizationCheck.resourceReadiness = { ...readiness, modelCalls: modelRequests - beforeReadinessCalls }
  const beforeResourceEditCalls = modelRequests
  const resourceEditChat = await evaluate(`(async () => {
    const chat = (await window.merocosm.assistant({ type: 'create', organization: { id: 'packaged-resource-readiness', focusId: 'root' } })).session
    await window.merocosm.assistant({ type: 'send', id: chat.id, providerId: 'package-audit', text: 'Resource repair trial: give all agents here 12,000 input allowance and this team 90,000 input allocation. Preserve other settings. Do not run agents.' })
    return chat.id
  })()`)
  const resourceEdit = await waitFor('assistant resource edits saved without execution', () => evaluate(`(async () => {
    const state = await window.merocosm.society({ type: 'read', id: 'packaged-resource-readiness' })
    if (state.building) return null
    if (state.build?.state !== 'complete') throw new Error(state.build?.error || 'Resource build did not complete')
    const chat = (await window.merocosm.assistant({ type: 'read', id: ${JSON.stringify(resourceEditChat)} })).session
    return { revision: state.society.revision, agents: state.society.nodes.filter(node => node.agent).map(node => ({ name: node.name, input: node.agent.maxInputTokens, output: node.agent.maxOutputTokens, provider: node.agent.providerId, instruction: node.agent.instruction })), budget: state.society.nodes[0].budget, executions: state.executions.length, summary: state.build.message, appVerified: chat.messages.some(message => message.organizationChange?.status === 'built') }
  })()`))
  assert.equal(resourceEdit.revision, 1);assert.equal(resourceEdit.executions, 0);assert.equal(resourceEdit.appVerified, true)
  assert.equal(resourceEdit.agents.length, 2)
  assert(resourceEdit.agents.every(agent => agent.input === 12000 && agent.output === 512 && agent.provider === 'package-audit' && agent.instruction === 'Check the supplied source.'))
  assert.deepEqual(resourceEdit.budget, { ...readiness.budget, inputTokens: 90000 });assert.equal(modelRequests - beforeResourceEditCalls, 2)
  organizationCheck.resourceEdit = { ...resourceEdit, planningCalls: modelRequests - beforeResourceEditCalls, simulatedModel: true }
  organizationCheck.adaptive = await verifyAdaptiveConfiguration({ evaluate, cdp, waitFor, evidence, root, downloads, modelRequests: () => modelRequests })
  adaptiveModelRequests = organizationCheck.adaptive.planningCalls
  organizationCheck.recovery = await verifyInstitutionRecovery({ evaluate, cdp, waitFor, evidence, modelRequests: () => modelRequests })
  recoveryModelRequests = organizationCheck.recovery.modelCalls
  organizationCheck.queuedWork = await verifyAssistantWork({ evaluate, cdp, waitFor, evidence, modelRequests: () => modelRequests, allowBuild: allowQueuedBuild })
  workModelRequests = organizationCheck.queuedWork.modelCalls
  organizationCheck.conversationConnections = await verifyConversationConnections({ evaluate, cdp, waitFor, evidence, modelRequests: () => modelRequests, noWebGL })
  organizationCheck.repositoryCapture = await verifyRepositoryCapture({ evaluate, cdp, waitFor, evidence, root, modelRequests: () => modelRequests })
  organizationCheck.concurrentActivity = await verifyConcurrentActivity({ evaluate, cdp, waitFor, evidence, modelRequests: () => modelRequests })
  const beforeAuditCalls = modelRequests
  const auditWorkflow = await evaluate(`(async () => {
    const budget = { inputTokens: 100000, outputTokens: 10000, inferenceCalls: 4, toolCalls: 1, costMicros: 0 }
    const agent = (id, parentId, role) => ({ id, parentId, name: id, kind: 'agent', agent: { role, providerId: 'package-audit', family: role, maxInputTokens: 32000, maxOutputTokens: 512, instruction: role === 'author' ? '[audit-author] Draft from the source.' : '[audit-reviewer] Review the source.' + (id === 'audit-editor' ? ' [audit-human-review]' : '') } })
    const created = await window.merocosm.society({ type: 'create', society: { version: 1, id: 'packaged-audit-workflow', name: 'Workflow audit check', revision: 0,
      nodes: [{ id: 'root', name: 'Company', kind: 'company', budget: { inputTokens: 1000000, outputTokens: 100000, inferenceCalls: 20, toolCalls: 10, costMicros: 0 }, program: { name: 'Verified research handoff', steps: [
        { id: 'research', target: 'department', invoke: 'workflow', objective: 'Check the total through the department workflow.' },
        { id: 'publish', target: 'office', objective: 'Review the research.', after: [{ step: 'research', require: 'approved', share: 'reports' }] }
      ] } }, { id: 'department', parentId: 'root', kind: 'department', name: 'Research department', program: { name: 'Department research process', parallelUnits: 1, callsPerUnit: 1, steps: [
        { id: 'evaluate', target: 'lab', objective: 'Check the total.', checks: [{ id: 'total', kind: 'csv-integer-total', column: 'value', expected: '42' }] }
      ] } }, { id: 'lab', parentId: 'department', kind: 'team', name: 'Research', budget }, { id: 'office', parentId: 'root', kind: 'office', name: 'Publication', budget, policy: { humanReview: 'nonapproval' } },
      agent('audit-author', 'lab', 'author'), agent('audit-reviewer', 'lab', 'reviewer'), agent('audit-publisher', 'office', 'author'), agent('audit-editor', 'office', 'reviewer')], links: [{ id: 'handoff', from: 'lab', to: 'office', kind: 'communicates' }] } })
    const launched = await window.merocosm.society({ type: 'launchProgram', id: created.society.id, revision: 0, target: 'root', artifactText: 'value\\n20\\n22' })
    return { id: created.society.id, programId: launched.programs[0].id }
  })()`)
  const fixtureRuling = await waitFor('the fixture workflow awaiting a human ruling', () => evaluate(`(async () => { const state = await window.merocosm.society({ type: 'read', id: ${JSON.stringify(auditWorkflow.id)} });const run = state.executions.find(run => run.status === 'awaiting-adjudication');return run ? { id: run.id, head: run.head } : null })()`))
  await evaluate(`window.merocosm.society({ type: 'rule', id: ${JSON.stringify(auditWorkflow.id)}, runId: ${JSON.stringify(fixtureRuling.id)}, head: ${JSON.stringify(fixtureRuling.head)}, operator: 'fixture-human', ruling: 'inconclusive', rationale: 'Recorded human ruling for the audit reader fixture.' })`)
  try {
    await waitFor('the completed journaled fixture workflow', () => evaluate(`(async () => { const state = await window.merocosm.society({ type: 'read', id: ${JSON.stringify(auditWorkflow.id)} });if (state.programs[0]?.state === 'blocked') throw new Error(JSON.stringify({ programs: state.programs, executions: state.executions }));return state.programs[0]?.state === 'complete' })()`))
  } catch (cause) {
    await writeFile(join(evidence, 'workflow-failure.json'), JSON.stringify(await evaluate(`(async () => { const state = await window.merocosm.society({ type: 'read', id: ${JSON.stringify(auditWorkflow.id)} });return { programs: state.programs, executions: state.executions } })()`), null, 2));throw cause
  }
  workflowAuditModelRequests = modelRequests - beforeAuditCalls;assert.equal(workflowAuditModelRequests, 4)
  await evaluate(`(() => { const button = document.querySelector('button[aria-controls="organization-advanced-controls"]');if (button?.getAttribute('aria-expanded') === 'true') button.click() })()`)
  await waitFor('the audit organization option', () => evaluate(`(() => { const select = [...document.querySelectorAll('select')].find(select => [...select.options].some(option => option.value === 'packaged-audit-workflow'));if (!select) return false;select.value = 'packaged-audit-workflow';select.dispatchEvent(new Event('change', { bubbles: true }));return true })()`))
  try {
    await waitFor('the workflow audit export in the World panel', () => evaluate(`(() => { const button = [...document.querySelectorAll('.organizations-page button')].find(button => button.textContent === 'Export workflow audit');return Boolean(button && !button.disabled && button.getClientRects().length && document.querySelector('.organization-heading h1')?.textContent === 'Workflow audit check') })()`))
  } catch (cause) {
    await writeFile(join(evidence, 'audit-ui-failure.json'), JSON.stringify(await evaluate(`({ headings: [...document.querySelectorAll('h1')].map(node => node.textContent), text: document.querySelector('.organizations-page')?.innerText.slice(0, 24000) })`), null, 2));await writeFile(join(evidence, 'audit-ui-failure.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'));throw cause
  }
  const beforeExportCalls = modelRequests
  await evaluate(`document.querySelector('.organization-map').scrollIntoView({ block: 'center' })`)
  const captureAuditMap = () => noWebGL ? evaluate(`(() => {
    const map = document.querySelector('.organization-map')
    if (!map?.textContent.includes('3D is unavailable')) return false
    window.packageCheckAuditMap = map
    return true
  })()`) : waitFor('the audit organization map renderer', () => evaluate(`JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats || '{}').rendererGeneration`))
  const currentAuditMap = () => noWebGL ? evaluate(`document.querySelector('.organization-map') === window.packageCheckAuditMap`) :
    evaluate(`JSON.parse(document.querySelector('.organization-map').dataset.renderStats).rendererGeneration`)
  const hierarchyMap = await captureAuditMap()
  assert.ok(hierarchyMap)
  await waitFor('the completed nested workflow hierarchy', () => evaluate(`(() => {
    const hierarchy = document.querySelector('[aria-label="Workflow hierarchy"]')
    return hierarchy?.querySelectorAll('button').length === 2 && hierarchy.textContent.includes('Department research process · complete')
  })()`))
  await evaluate(`[...document.querySelectorAll('[aria-label="Workflow hierarchy"] button')].find(button => button.textContent.includes('Department research process')).click()`)
  await waitFor('navigation into the nested department', () => evaluate(`document.querySelector('[aria-label="Organization path"]')?.textContent.includes('Research department')`))
  await evaluate(`[...document.querySelectorAll('[aria-label="Workflow hierarchy"] button')].find(button => button.textContent.includes('Verified research handoff')).click()`)
  await waitFor('returning to the company workflow', () => evaluate(`!document.querySelector('[aria-label="Organization path"]') ||
    document.querySelector('[aria-label="Organization path"] [aria-current="location"]')?.textContent === 'Verified research handoff'`))
  assert.equal(await currentAuditMap(), hierarchyMap)
  const nestedState = await evaluate(`window.merocosm.society({ type: 'read', id: ${JSON.stringify(auditWorkflow.id)} })`)
  assert.equal(nestedState.programs[0].composition.groups.length, 2)
  assert(nestedState.programs[0].groups.every(group => group.status === 'complete'))
  organizationCheck.nestedWorkflows = { groups: 2, decisions: nestedState.programs[0].steps.length, hierarchyNavigation: true, mapRetained: true, callsPerUnit: nestedState.programs[0].composition.units.map(unit => unit.callsPerUnit) }
  await writeFile(join(evidence, 'nested-workflow-hierarchy.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  await evaluate(`[...document.querySelectorAll('button')].find(button => button.textContent === 'Export workflow audit').click()`)
  const downloaded = await waitFor('the downloaded self-contained workflow audit', async () => { const files = (await readdir(downloads)).filter(file => file.endsWith('.merocosm-audit.json'));return files.length === 1 ? files[0] : null })
  const auditText = await readFile(join(downloads, downloaded), 'utf8')
  const auditHash = await waitFor('the separately displayed audit content hash', () => evaluate(`document.querySelector('[aria-label="Workflow audit download"] code')?.textContent`))
  const auditReport = verifyInstitutionAudit(auditText, auditHash);assert.equal(auditReport.units.length, 2);assert(auditReport.units.every(unit => unit.status === 'complete' && unit.stepBinding === 'journal'));assert.equal(modelRequests, beforeExportCalls)
  await writeFile(join(evidence, 'workflow.merocosm-audit.json'), auditText)
  const packagedAuditReport = JSON.parse((await exec(executable, [mcpEntry, 'org', 'verify-workflow-bundle', '--bundle', join(downloads, downloaded), '--hash', auditHash], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', MEROCOSM_DATA_DIR: join(root, 'offline-empty-profile') }, timeout: 20000 })).stdout)
  assert.equal(packagedAuditReport.externallyPinned, true);assert.equal(packagedAuditReport.units.length, 2)
  organizationCheck.workflowAudit = { downloaded: true, units: 2, fixtureModelCalls: workflowAuditModelRequests, exportModelCalls: modelRequests - beforeExportCalls, packagedOfflineVerifier: true, hash: auditHash }
  await evaluate(`document.querySelector('[aria-label="Workflow audit download"] details').open = true;document.querySelector('[aria-label="Workflow audit download"]').scrollIntoView({ block: 'center' })`)
  await writeFile(join(evidence, 'workflow-audit-download.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  const beforeReaderCalls = modelRequests
  let readerMap = await captureAuditMap()
  assert.ok(readerMap)
  await evaluate(`[...document.querySelectorAll('.organizations-page button')].find(button => button.textContent === 'Review decisions').click()`)
  await waitFor('the local verified audit reader', () => evaluate(`document.querySelector('dialog[open] [data-audit-hash]')?.dataset.auditHash === ${JSON.stringify(auditHash)}`))
  await waitFor('the readable research report', () => evaluate(`document.querySelector('.audit-reader-detail')?.textContent.includes('audit-author')`))
  assert.equal(await evaluate(`document.querySelectorAll('.audit-reader img').length`), 0)
  await evaluate(`[...document.querySelectorAll('.audit-reader nav button')].find(button => button.textContent.includes('Publication')).click()`)
  await waitFor('the recorded human ruling and authorized handoff', () => evaluate(`(() => { const detail = document.querySelector('.audit-reader-detail');return detail?.textContent.includes('Recorded human ruling for the audit reader fixture.') && detail.querySelector('[aria-label="Authorized audit handoffs"]')?.textContent.includes('Research') })()`))
  await writeFile(join(evidence, 'audit-reader-handoff.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  await evaluate(`document.querySelector('dialog[open] button[aria-label="Close dialog"]').click()`)
  if (!noWebGL && process.env.MEROCOSM_VERIFY_SCALE === '1') {
    const beforeScaleCalls = modelRequests
    organizationCheck.sustainedScale = await verifyOrganizationScale({ evaluate, cdp, waitFor, evidence })
    assert(organizationCheck.sustainedScale.phases.filter(phase => phase.name.endsWith('metadata')).every(phase => phase.sceneBuilds === 0), 'Institutional metadata edits must retain the existing scene')
    assert.equal(organizationCheck.sustainedScale.phases.find(phase => phase.name === 'agent-visual-edits').sceneBuilds, 3, 'Actual visual edits must still update the scene')
    assert.equal(modelRequests, beforeScaleCalls)
    readerMap = await captureAuditMap()
  }
  const { makeAuditDocument } = await import('../build/tests/helpers/audit-document.js')
  const readerFixture = await makeAuditDocument()
  const readerPath = join(root, 'reader-fixture.merocosm-audit.json');await writeFile(readerPath, readerFixture.text)
  const corrupt = JSON.parse(readerFixture.text);corrupt.payload.workflow.sourceText = 'Changed source';const corruptPath = join(root, 'corrupt.merocosm-audit.json');await writeFile(corruptPath, JSON.stringify(corrupt))
  await evaluate(`document.querySelector('button[aria-label="Tools"]').click()`)
  await evaluate(`[...document.querySelectorAll('.workbench-tools button')].find(button => button.textContent.includes('Review an audit')).click()`)
  async function chooseAuditFile(path) {
    const document = await cdp('DOM.getDocument')
    const input = await cdp('DOM.querySelector', { nodeId: document.root.nodeId, selector: 'dialog[open] input[aria-label="Open workflow audit file"]' })
    assert(input.nodeId);await cdp('DOM.setFileInputFiles', { nodeId: input.nodeId, files: [path] })
  }
  await chooseAuditFile(readerPath)
  await waitFor('a verified external audit file', () => evaluate(`document.querySelector('dialog[open] [data-audit-hash]')?.dataset.auditHash === ${JSON.stringify(readerFixture.hash)}`))
  await waitFor('the bounded first audit page', () => evaluate(`document.querySelectorAll('.audit-reader .audit-entry').length === 20`))
  assert.equal(await evaluate(`document.querySelectorAll('.audit-reader script, .audit-reader img').length`), 0)
  await evaluate(`[...document.querySelectorAll('.audit-reader-pages button')].find(button => button.textContent === 'Next page').click()`)
  await waitFor('the second page with its human ruling', () => evaluate(`document.querySelector('.audit-reader-detail')?.textContent.includes('A recorded human ruling for the audit reader.') && document.querySelector('.audit-reader-pages')?.textContent.includes('Page 2 of 2')`))
  await delay(350)
  assert.equal(await evaluate(`document.querySelector('.audit-reader-pages')?.textContent.includes('Page 2 of 2')`), true, 'An idle search must not reset pagination')
  await writeFile(join(evidence, 'audit-reader-pages.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  await evaluate(`document.querySelector('input[aria-label="Search audit history"]').focus()`);await cdp('Input.insertText', { text: 'needle' })
  await waitFor('search across the full audit history', () => evaluate(`document.querySelectorAll('.audit-reader .audit-entry').length === 1 && document.querySelector('.audit-reader .audit-entry')?.textContent.includes('needle report')`))
  await evaluate(`document.querySelector('.audit-reader-pin summary').click();document.querySelector('input[aria-label="Expected audit hash"]').focus()`);await cdp('Input.insertText', { text: '0'.repeat(64) })
  await waitFor('the mismatching supplied content hash', () => evaluate(`document.querySelector('.audit-reader-pin')?.textContent.includes('Does not match the supplied hash')`))
  await evaluate(`document.querySelector('input[aria-label="Expected audit hash"]').select()`);await cdp('Input.insertText', { text: readerFixture.hash })
  await waitFor('the matching supplied content hash', () => evaluate(`document.querySelector('.audit-reader-pin')?.textContent.includes('Matches the supplied hash.')`))
  await chooseAuditFile(corruptPath)
  await waitFor('a rejected corrupt file with no stale verified document', () => evaluate(`document.querySelector('.audit-reader [role="alert"]')?.textContent.includes('content hash does not match') && !document.querySelector('.audit-reader [data-audit-hash]') && !document.querySelector('.audit-reader .audit-entry')`))
  await writeFile(join(evidence, 'audit-reader-rejected.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  await chooseAuditFile(readerPath)
  await waitFor('reopening after a rejected audit', () => evaluate(`document.querySelector('dialog[open] [data-audit-hash]')?.dataset.auditHash === ${JSON.stringify(readerFixture.hash)}`))
  await evaluate(`document.querySelector('dialog[open] button[aria-label="Close dialog"]').click()`)
  assert.equal(await currentAuditMap(), readerMap)
  assert.equal(modelRequests, beforeReaderCalls)
  organizationCheck.auditReader = { liveSnapshot: true, fileInput: true, workerInSignedApp: true, humanRuling: true, handoffs: true, paginated: true, search: true, matchingAndMismatchingPins: true, unsafeMarkupRemainsText: true, corruptFileClearsOldDocument: true, canReopen: true, mapRetained: true, modelCalls: modelRequests - beforeReaderCalls }



  await evaluate(`document.querySelector('button[aria-label="Worlds"]').click();document.querySelector('.world-previous-work')?.setAttribute('open','')`)
  await waitFor('the completed editable swarm', () => evaluate(`(() => {
    const past = document.querySelector('.world-previous-work');if(past) past.open = true;const button = [...document.querySelectorAll('.history-run')].find(item => item.textContent.includes('Completed editor check')); if (!button) return false; button.click(); return true
  })()`))
  await waitFor('Ada in the completed swarm', () => evaluate(`(() => {
    const label = [...document.querySelectorAll('.agent-stage-label')].find(item => item.textContent.includes('Ada') && !item.hidden); if (!label) return false; label.click(); return true
  })()`))
  await waitFor('Ada transcript action', () => evaluate(`(() => { const button = document.querySelector('button[aria-label="Open Ada transcript"]'); if (!button) return false; button.click(); return true })()`))
  await waitFor('completed-agent settings action', () => evaluate(`(() => { const button = [...document.querySelectorAll('dialog[open] button')].find(item => item.textContent.includes('Edit agent')); if (!button) return false; button.click(); return true })()`))
  await waitFor('an enabled completed-agent editor', () => evaluate(`(() => { const input = document.querySelector('dialog[open] .provider-form textarea'); if (!input || input.disabled) return false; input.focus(); input.select(); return true })()`))
  await cdp('Input.insertText', { text: 'Updated through the completed agent editor.' })
  await evaluate(`document.querySelector('dialog[open] button.primary').click()`)
  swarmAgentEdit.completedEditor = await waitFor('saved completed-agent changes without model execution', () => evaluate(`(async () => {
    const run = (await window.merocosm.snapshot()).runs.find(run => run.id === 'package-completed-editor')
    return run.definition.tasks[0].brief === 'Updated through the completed agent editor.' ? { status: run.status, reason: run.pauseReason, provider: run.definition.tasks[0].providerId, report: run.tasks[run.definition.tasks[0].id].output } : null
  })()`))
  assert.deepEqual(swarmAgentEdit.completedEditor, { status: 'paused', reason: 'user', provider: 'package-planner', report: 'Preserved packaged report.' })
  assert.equal(modelRequests, assistantEntry.modelRequests + swarmAgentEdit.modelRequests + rosterAmendment.modelRequests + workflowAuditModelRequests + organizationCheck.resourceEdit.planningCalls + adaptiveModelRequests + recoveryModelRequests + workModelRequests + organizationCheck.concurrentActivity.modelCalls + organizationCheck.repositoryCapture.modelCalls)
  await writeFile(join(evidence, 'completed-agent-editor.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  await evaluate(`document.querySelector('dialog[open] button[aria-label="Close dialog"]').click()`)
  await evaluate(`document.querySelector('button[aria-label="Worlds"]').click();document.querySelector('.world-previous-work')?.setAttribute('open','')`)
  await waitFor('the earlier completed run on the Worlds page', () => evaluate(`(() => {
    const past = document.querySelector('.world-previous-work');if (!past) return false;past.open = true
    const button = [...past.querySelectorAll('.history-run')].find(item => item.textContent.includes('Completed editor check'))
    if (!button) return false;button.click();return true
  })()`))
  const team = await waitFor('the sample team stations', () => evaluate(`(() => {
    const labels = [...document.querySelectorAll('.agent-stage-label')]
    const label = labels.find(item => item.dataset.agentId === 'coordinator' && !item.hidden)
    if (!label) return null
    label.click()
    return { agents: labels.length, name: label.querySelector('strong').textContent }
  })()`))
  assert.ok(team.agents >= 4)
  const workspace = await waitFor('an open agent workspace', () => evaluate(`(() => {
    const sidebar = document.querySelector('.observation-sidebar')
    if (!sidebar || sidebar.hidden || !sidebar.querySelector('[aria-label="Agent activity"]') ||
      !document.querySelector('.agent-stage-label[aria-pressed="true"]')) return null
    return { agent: sidebar.querySelector('.observed-selected strong').textContent,
      messages: sidebar.querySelectorAll('.observed-post').length }
  })()`))
  assert.equal(workspace.agent, team.name)
  assert.ok(workspace.messages > 0)
  await evaluate(`(() => {
    document.querySelector('[aria-label="Clear selected agent"]').click()
    document.querySelector('[aria-label="Close board"]').click()
  })()`)
  const desktop = await waitFor('the daemon and saved run map', () => evaluate(`(async () => {
    const surface = document.querySelector('.agent-stage-surface')
    if (!window.merocosm || !surface?.clientWidth || !surface.clientHeight ||
      (surface.dataset.renderer === '3D' && !surface.querySelector('canvas'))) return null
    const { runs } = await window.merocosm.snapshot()
    const run = runs.find(entry => entry.id === 'package-completed-editor')
    return run && { title: run.definition.name, status: run.status,
      renderer: surface.dataset.renderer, nodeIntegration: typeof window.require !== 'undefined' }
  })()`))
  assert.equal(desktop.status, 'paused')
  assert.equal(desktop.nodeIntegration, false)
  assert.ok(['List', '3D'].includes(desktop.renderer))
  desktop.organizations = organizationCheck
  desktop.assistant = assistantCheck
  desktop.assistantEntry = assistantEntry
  desktop.localSetup = localSetupCheck
  desktop.rosterAmendment = rosterAmendment
  if (sshSetupCheck) desktop.sshSetup = sshSetupCheck
  desktop.swarmAgentEdit = swarmAgentEdit
  desktop.agentWorkspace = workspace
  if (!mac) desktop.sandbox = await linuxRendererSandbox(debugOrigin)

  assert.equal(await evaluate(`!!document.querySelector('input[aria-label*="replay" i], input[aria-label="Recording file"]')`), false)
  const url = `http://127.0.0.1:${fixture.address().port}${fixturePath}`
  await evaluate(`document.querySelector('button[aria-label="Tools"]').click()`)
  await waitFor('the Browser menu action', () => evaluate(`(() => {
    const action = [...document.querySelectorAll('.workbench-tools button')].find(button => button.textContent.trim() === 'Browser')
    if (!action) return false
    action.click()
    return true
  })()`))
  await waitFor('the optional Browser panel', () => evaluate(`Boolean(document.querySelector('input[aria-label="Browser address"]'))`))
  await evaluate(`window.merocosm.browser({ type: 'navigate', url: ${JSON.stringify(url)} })`)
  await waitFor('the native Browser tab response', () => evaluate(`(async () => {
    const state = await window.merocosm.browser()
    return state.tabs.some(tab => tab.title === ${JSON.stringify(fixtureTitle)} && tab.url === ${JSON.stringify(url)} && !tab.loading)
  })()`))
  assert.ok(requests >= 1)
  await evaluate(`document.querySelector('button[aria-label="Dismiss browser panel"]').click()`)
  const { data: screenshot } = await cdp('Page.captureScreenshot', { format: 'png' })
  await writeFile(join(evidence, 'workbench.png'), Buffer.from(screenshot, 'base64'))

  client = new Client({ name: 'merocosm-package-check', version: '1.0.0' })
  const transport = new StdioClientTransport({ command: executable, args: [mcpEntry, 'mcp'],
    env: { ELECTRON_RUN_AS_NODE: '1', MEROCOSM_DATA_DIR: directory } })
  await client.connect(transport, { timeout: 20_000 })
  const shared = await client.callTool({ name: 'observe_swarm', arguments: { id: 'sample' } })
  assert.equal(shared.structuredContent?.id, 'sample')
  const view = await client.readResource({ uri: 'ui://merocosm/swarm.html' })
  assert.ok(view.contents[0]?.text?.includes('<html'))
  const journal = await readFile(new URL('../research/experiments/verified-memory/followup.jsonl', import.meta.url), 'utf8')
  const archive = join(root, 'institution.jsonl')
  const grant = join(root, 'institution-mcp.json')
  const { run: runId, hash: head } = JSON.parse(journal.trim().split('\n').at(-1))
  await writeFile(archive, journal)
  await writeFile(grant, JSON.stringify({ version: 1, runs: [{ id: runId, head, archive }] }))
  await client.close()
  client = new Client({ name: 'merocosm-institution-package-check', version: '1.0.0' })
  await client.connect(new StdioClientTransport({ command: executable, args: [mcpEntry, 'org', 'mcp', '--manifest', grant],
    env: { ELECTRON_RUN_AS_NODE: '1' } }), { timeout: 20_000 })
  const institutionalRead = await client.callTool({ name: 'inspect_institutional_run', arguments: { id: runId, head } })
  assert.equal(institutionalRead.structuredContent.decision.verdict, 'approved')
  const institutionalDenied = await client.callTool({ name: 'inspect_institutional_run', arguments: { id: 'other-run', head } })
  assert.equal(institutionalDenied.isError, true)
  const institution = { journalVerified: true }
  const onlineBackup = new URL('../research/experiments/online-backup-recovery/', import.meta.url)
  const backupSource = join(root, 'source-backup')
  await mkdir(backupSource)
  for (const database of ['ledger.sqlite', 'memory.sqlite']) {
    await writeFile(join(backupSource, database), gunzipSync(await readFile(new URL(database + '.gz', onlineBackup))))
  }
  await writeFile(join(backupSource, 'backup.json'), await readFile(new URL('backup.json', onlineBackup)))
  const recovery = JSON.parse(await readFile(new URL('summary.json', onlineBackup), 'utf8'))
  const packagedCommand = async (...args) => JSON.parse((await exec(executable, [mcpEntry, ...args], {
    timeout: 20_000, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  })).stdout)
  const packagedOrg = (...args) => packagedCommand('org', ...args)
  const restored = await packagedOrg('restore', '--backup', backupSource, '--destination', join(root, 'restored'),
    '--manifest-sha256', recovery.manifestSha256)
  const copied = await packagedOrg('backup', '--ledger', restored.ledger, '--memory', restored.memory,
    '--destination', join(root, 'restored-backup'))
  assert.equal(restored.manifestSha256, recovery.manifestSha256)
  assert.equal(copied.manifest.ledger.journalHeads, restored.manifest.ledger.journalHeads)
  assert.equal(copied.manifest.ledger.events, recovery.captured.sequence)
  assert.equal(copied.manifest.memory.auditHeads, restored.manifest.memory.auditHeads)
  institution.backup = { manifestVerified: true, restoredEvents: copied.manifest.ledger.events, savedJournalHeads: copied.manifest.ledger.journalHeads }

  const sentinelSource = new URL('../research/experiments/ibtracs-memory-sentinel/', import.meta.url)
  const sentinelRegistration = JSON.parse(await readFile(new URL('registration.json', sentinelSource), 'utf8'))
  const windCorpus = JSON.parse(gunzipSync(await readFile(new URL('../ibtracs-memory-history/corpus.json.gz', sentinelSource))))
  const sentinelExpected = JSON.parse(await readFile(new URL('qwen-evidence.json', sentinelSource), 'utf8'))
  const sentinelInput = join(root, 'sentinel-input.json')
  const sentinelReport = join(root, 'sentinel-report.json')
  await Promise.all([
    writeFile(sentinelInput, JSON.stringify(makeMemorySentinelPlans(windCorpus, sentinelRegistration).qwen)),
    writeFile(sentinelReport, gunzipSync(await readFile(new URL('qwen-run.json.gz', sentinelSource)))),
  ])
  const sentinel = await packagedOrg('verify-memory', '--kind', 'memory-sentinel', '--input', sentinelInput,
    '--report', sentinelReport, '--sha256', sentinelExpected.rawSha256)
  assert.equal(sentinel.reportHash, sentinelExpected.reportHash)
  assert.equal(sentinel.measuredCalls, sentinelExpected.measuredCalls)
  assert.equal(sentinel.unresolvedChoiceDigests, 0)
  assert.equal(sentinel.summary.verifiedGate.passed, false)
  institution.memoryReplay = { reportHash: sentinel.reportHash, measuredCalls: sentinel.measuredCalls,
    passedQualification: sentinel.summary.verifiedGate.passed }

  const viabilitySource = new URL('../research/experiments/mirrored-viability/', import.meta.url)
  const [viabilityPlan, savedViability, viabilityProof] = await Promise.all([
    readFile(new URL('plan.json', viabilitySource)), readFile(new URL('run.json.gz', viabilitySource)),
    readFile(new URL('summary.json', viabilitySource), 'utf8').then(JSON.parse),
  ])
  assert.equal(contentHash(viabilityPlan), viabilityProof.planSha256)
  assert.equal(contentHash(savedViability), viabilityProof.reportSha256)
  const viabilityInput = join(root, 'viability-input.json')
  const viabilityReport = join(root, 'viability-report.json')
  await Promise.all([writeFile(viabilityInput, viabilityPlan), writeFile(viabilityReport, gunzipSync(savedViability))])
  const replayedViability = await packagedOrg('verify-viability', '--input', viabilityInput, '--report', viabilityReport)
  assert.equal(replayedViability.reportHash, viabilityProof.reportHash)
  assert.equal(replayedViability.measuredCalls, viabilityProof.inferenceCalls)
  assert.equal(replayedViability.legacyResponses, 0)
  assert.equal(replayedViability.acceptedEnvironments, viabilityProof.acceptedEnvironments)
  institution.viabilityReplay = { reportHash: replayedViability.reportHash, measuredCalls: replayedViability.measuredCalls,
    acceptedEnvironments: replayedViability.acceptedEnvironments }

  const probeSource = new URL('../research/experiments/paired-context-probes/', import.meta.url)
  const probeReplay = await packagedOrg('verify-probe', '--input', fileURLToPath(new URL('plan.json', probeSource)),
    '--report', fileURLToPath(new URL('probe-run.json', probeSource)),
    '--sha256', 'f0bce37a21b564a4762822b19556e3aa1b4c8d3dfae453a74f8b774d443b9967')
  assert.equal(probeReplay.complete, true)
  assert.equal(probeReplay.usable, 220)
  institution.probeReplay = { reportHash: probeReplay.reportHash, usable: probeReplay.usable }

  const handoffSource = new URL('../research/experiments/published-browser-handoff/', import.meta.url)
  const handoffProof = JSON.parse(await readFile(new URL('summary.json', handoffSource), 'utf8'))
  const handoffReport = join(root, 'handoff-report.json')
  await writeFile(handoffReport, gunzipSync(await readFile(new URL('run.json.gz', handoffSource))))
  const handoffReplay = await packagedOrg('verify-handoff', '--input', fileURLToPath(new URL('plan.json', handoffSource)),
    '--report', handoffReport, '--sha256', handoffProof.rawSha256)
  assert.equal(handoffReplay.reportHash, handoffProof.reports[0].reportHash)
  assert.equal(handoffReplay.measuredCalls, handoffProof.measuredCalls)
  assert.equal(handoffReplay.byCoverage.partial.verified.correct, 16)
  institution.handoffReplay = { reportHash: handoffReplay.reportHash, measuredCalls: handoffReplay.measuredCalls,
    partialCoverageCorrect: handoffReplay.byCoverage.partial.verified.correct }

  const checkpointPath = join(root, 'charter-progress.sqlite')
  const checkpointPlan = contentHash('packaged charter checkpoint fixture')
  const checkpoint = openReorganizationCheckpoint(checkpointPath, checkpointPlan)
  try {
    assert.equal(checkpoint.reserve('fixture', { requestHash: contentHash('fixture request'),
      limit: { ...zeroUsage, inputTokens: 20, outputTokens: 10, inferenceCalls: 1 } }), undefined)
    const status = await packagedCommand('bench', '--status', checkpointPath)
    assert.deepEqual(status, { kind: 'live-reorganization-study', planHash: checkpointPlan,
      reserved: 1, settled: 0, unsettled: 1, leaseActive: true, budgetBreached: false })
    institution.benchmarkCheckpoint = status
  } finally { checkpoint.close() }

  const dependencies = JSON.parse((await exec(executable, ['-e', `
    const assert = require('node:assert/strict')
    const { existsSync } = require('node:fs')
    const { createRequire } = require('node:module')
    const { join } = require('node:path')
    const archive = process.argv[1]
    const inside = createRequire(join(archive, 'package.json'))
    const zodManifest = inside.resolve('zod/package.json')
    for (const renderer of ['@a2ui/react', '@a2ui/web_core']) {
      assert.equal(existsSync(join(archive, 'node_modules', renderer, 'node_modules/zod')), false)
      assert.equal(createRequire(inside.resolve(renderer)).resolve('zod/package.json'), zodManifest)
    }
    const { z } = inside('zod/v3')
    let visited = 0
    const bounded = z.array(z.string().transform(value => { visited++; return value })).max(1)
    assert.equal(bounded.safeParse(['a', 'b']).success, false)
    assert.equal(visited, 0)
    assert.deepEqual(bounded.parse(['a']), ['a'])
    assert.equal(inside('@a2ui/web_core/v1_0').CommonSchemas.ComponentId.parse('component-1'), 'component-1')
    console.log(JSON.stringify({ zod: inside('zod/package.json').version, sharedRendererPackage: true, boundedCompatibilityParser: true }))
  `, join(resources, 'app.asar')], { timeout: 20_000, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })).stdout)
  assert.match(dependencies.zod, /^4\./)
  const result = { platform: process.platform, architecture: process.arch, graphics: noWebGL ? 'fallback' : 'webgl', renderingVisibilityEmulated: true, desktop, activityOnly: true, browser: { title: fixtureTitle, requests },
    institution, dependencies, mcp: { sampleId: shared.structuredContent.id, viewerBytes: Buffer.byteLength(view.contents[0].text), institutionalRun: runId } }
  await writeFile(join(evidence, 'evidence.json'), JSON.stringify(result, null, 2) + '\n')
  console.log(result)
  }
} catch (error) {
  if (socket?.readyState === WebSocket.OPEN) await Promise.allSettled([
    evaluate(`({ text: document.body.innerText.slice(0, 32000), stats: document.querySelector('.organization-map')?.dataset.renderStats })`).then(state => writeFile(join(evidence, 'failure-state.json'), JSON.stringify({ error: String(error), state }, null, 2))),
    cdp('Page.captureScreenshot', { format: 'png' }).then(result => writeFile(join(evidence, 'failure.png'), Buffer.from(result.data, 'base64'))),
  ])
  throw error
} finally {
  studioBuildGate?.resolve()
  studioReviewGate?.resolve()
  allowQueuedBuild()
  visibilityPermits = Infinity; for (const resolve of visibilityWaiters.splice(0)) resolve()
  if (client) await client.close()
  socket?.close()
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit')
    try { process.kill(-child.pid, 'SIGTERM') } catch (error) { if (error.code !== 'ESRCH') throw error }
    await Promise.race([exited, delay(3_000)])
  }
  localSetupServer?.closeAllConnections(); localSetupServer?.close()
  fixture.closeAllConnections()
  fixture.close()
  await writeFile(join(evidence, 'electron.log'), log)
  if (evolutionOnly && process.env.MEROCOSM_KEEP_EVOLUTION_PROFILE === '1') console.log('Retained evolution profile at ' + root)
  else if (studioRecheck || studioOnly && process.env.MEROCOSM_KEEP_STUDIO_PROFILE === '1') console.log('Retained studio profile at ' + root)
  else await rm(root, { recursive: true, force: true })
}
