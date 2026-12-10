import { institutionAuditLimit, verifyInstitutionAudit } from './institution-audit.js'
import { createPrivateKey, randomUUID } from 'node:crypto'
import { link, open, realpath, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { z } from 'zod'
import { contentHash, hashJson } from '../kernel/canonical.js'
import { charterPlanSchema, createCharter, listCharters } from '../kernel/charters.js'
import { evidenceSchema } from '../kernel/events.js'
import type { MemoryFact } from '../kernel/events.js'
import { parseRecord, readJournalLines, replayJournal } from '../kernel/journal.js'
import type { JournalRecord } from '../kernel/journal.js'
import { artifactSchema, digest, identifier, orgSpecSchema, summary } from '../kernel/spec.js'
import { recordingBytes, swarmRecording } from '../shared/recording.js'
import { EvidenceMemory } from './evidence-memory.js'
import { docketResolutionSchema, resolveOrganizationDocket } from './org-adjudication.js'
import { checkInput, organizationCheck } from './org-checks.js'
import { compileOrganization, compileRunSpecification, orgCompilationSchema, pinnedCompilationSchema } from './org-compiler.js'
import { createOrganizationFork, verifyOrganizationFork } from './org-fork.js'
import { certificateCommand, memoryCommand } from './org-governance-cli.js'
import { OrgLedger } from './org-ledger.js'
import { modelRouter, orgRouteSchema } from './org-models.js'
import { projectOrganization } from './org-observation.js'
import { charterPolicyTrainingSchema, fitCharterPolicy } from './org-policy.js'
import { compileReorganization, reorganizationInputSchema, reorganizationRegistrySchema } from './org-reorganization.js'
import { measureOrganizationRecovery, recoveryTargetSchema } from './org-recovery.js'
import { runOrganization } from './org-runner.js'
import { steerOrganization, steeringInputSchema } from './org-steering.js'
import { exportInstitutionTrace } from './org-trace.js'

const pinnedRunConfig = z.strictObject({
  spec: orgSpecSchema,
  artifact: artifactSchema,
  objective: summary,
  evidence: z.array(evidenceSchema).max(1024).default([]),
  checks: z.array(organizationCheck).max(128).default([]),
  routes: z.array(orgRouteSchema).min(1).max(1024),
  concurrency: z.number().int().min(1).max(64).default(4),
})
const startupConfig = pinnedRunConfig.extend({ reorganization: reorganizationInputSchema.optional() })
const runConfig = z.union([startupConfig, startupConfig.omit({ spec: true }).extend({ compilation: pinnedCompilationSchema })])
const archiveLimit = 128 * 1024 * 1024
const configLimit = 4 * 1024 * 1024

function resolveRunSpecification(config: z.infer<typeof runConfig>) {
  if ('spec' in config) return { spec: config.spec, compilation: undefined }
  const { plan, planHash } = config.compilation
  const configuredRoutes = new Set(config.routes.map(route => route.id))
  if (plan.availableRoutes.some(route => !configuredRoutes.has(route))) throw new Error('The compilation plan names unavailable routes.')
  return compileRunSpecification(plan, planHash)
}

async function readText(path: string, limit: number) {
  const handle = await open(path, 'r')
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > limit) throw new Error('Choose a regular input file within the size limit.')
    const buffer = Buffer.alloc(stat.size + 1)
    let size = 0
    while (size < buffer.length) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size)
      if (!bytesRead) break
      size += bytesRead
    }
    if (size !== stat.size) throw new Error('An input file changed while it was being read.')
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, size))
  } finally {
    await handle.close()
  }
}

async function saveOutput(path: string, text: string) {
  const temporary = path + '.tmp-' + randomUUID()
  try {
    await writeFile(temporary, text, { flag: 'wx', mode: 0o600, flush: true })
    try {
      await link(temporary, path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      if (await readText(path, Buffer.byteLength(text)) !== text) throw new Error('An output file already exists with different contents.')
    }
  } finally {
    await unlink(temporary).catch(() => undefined)
  }
}

function required(value: string | undefined, option: string) {
  if (!value) throw new Error('Supply --' + option + '.')
  return value
}

async function recording(path: string, records: JournalRecord[], head?: string) {
  const output = JSON.stringify(swarmRecording(projectOrganization(records, head)), null, 2) + '\n'
  if (Buffer.byteLength(output) > recordingBytes) throw new Error('This run is too large for an Observatory recording.')
  await saveOutput(path, output)
}

async function runMeteredExperiment(command: string, data: unknown, signal: AbortSignal, checkpointPath?: string) {
  if (command === 'probe') {
    const { probeExperimentSchema, runProbeExperiment } = await import('../bench/probe-runner.js')
    return runProbeExperiment(probeExperimentSchema.parse(data), process.env, signal, checkpointPath)
  }
  if (command === 'compare') {
    const { comparisonPlanSchema, runComparison } = await import('../bench/comparison-runner.js')
    return runComparison(comparisonPlanSchema.parse(data), process.env, signal, checkpointPath)
  }
  if (command === 'viability') {
    const { continuingExperimentSchema, runContinuingExperiment } = await import('../bench/continuing-runner.js')
    return runContinuingExperiment(continuingExperimentSchema.parse(data), process.env, signal, checkpointPath)
  }
  const { memoryExperimentSchema, runMemoryExperiment } = await import('../bench/memory-runner.js')
  const { withMemoryCheckpoint } = await import('../bench/memory-checkpoint.js')
  const plan = memoryExperimentSchema.parse(data)
  return withMemoryCheckpoint(checkpointPath, 'compare-memory', hashJson(plan), checkpoint =>
    runMemoryExperiment(plan, process.env, signal, checkpoint))
}

async function analyzeStudy(kind: string | undefined, data: unknown, options: { seed: number; resamples: number }) {
  if (kind === 'metrology') {
    const { assessMetrology, metrologyDataset } = await import('../bench/metrology.js')
    return assessMetrology(metrologyDataset.parse(data), options)
  }
  if (kind === 'verification') {
    const { compareVerification, verificationDataset } = await import('../bench/verification.js')
    return compareVerification(verificationDataset.parse(data), { ...options, maxFalseRejection: 0.05 })
  }
  if (kind === 'panel') {
    const { analyzePanel, panelStudySchema } = await import('../bench/panel-statistics.js')
    return analyzePanel(panelStudySchema.parse(data))
  }
  if (kind === 'scaling') {
    const { analyzeScaling, scalingStudySchema } = await import('../bench/scaling-analysis.js')
    return analyzeScaling(scalingStudySchema.parse(data))
  }
  throw new Error('Choose metrology, verification, panel, or scaling analysis.')
}

export async function runOrgCli(args: string[], options: { webDirectory?: string } = {}): Promise<void> {
  const [command, ...flags] = args
  if (command === undefined || command === '--help') {
    console.log([
      'merocosm org run --input config.json --artifact artifact.txt --ledger run.sqlite --run run-id [--resume] [--archive events.jsonl] [--recording run.swarm-recording.json] [--memory memory.sqlite --subject identifier]',
      'merocosm org verify-workflow-bundle --bundle workflow.merocosm-audit.json [--hash trusted-content-hash]',
      'merocosm org verify --archive events.jsonl [--head sha256] [--parent parent.jsonl] [--compilation compilation-plan.json] [--reorganization reorganization.json]',
      'merocosm org trace --archive events.jsonl --head sha256 --report trace.json',
      'merocosm org recovery --archive events.jsonl --head sha256 --within-ms milliseconds',
      'merocosm org backup --ledger runs.sqlite --destination backup-directory [--memory memory.sqlite]',
      'merocosm org restore --backup backup-directory --destination restore-directory [--manifest-sha256 sha256]',
      'merocosm org project --archive events.jsonl --recording run.swarm-recording.json [--head sha256]',
      'merocosm org probe --input probe-plan.json --report probe-run.json [--checkpoint progress.sqlite]',
      'merocosm org verify-probe --input probe-plan.json --report saved-report.json [--sha256 digest]',
      'merocosm org compare --input comparison-plan.json --report comparison-run.json [--checkpoint progress.sqlite]',
      'merocosm org verify-comparison --input comparison-plan.json --report saved-report.json [--sha256 digest]',
      'merocosm org viability --input continuing-plan.json --report continuing-run.json [--checkpoint progress.sqlite]',
      'merocosm org verify-viability --input continuing-plan.json --report saved-report.json [--sha256 digest]',
      'merocosm org verify-handoff --input handoff-plan.json --report saved-report.json [--sha256 digest]',
      'merocosm bench --manifest suite.json --report summary.json',
      'merocosm bench --status progress.sqlite',
      'merocosm org compare-memory --input memory-plan.json --report memory-run.json [--checkpoint progress.sqlite]',
      'merocosm org verify-memory --kind compare-memory|memory-sentinel --input plan.json --report saved-report.json [--sha256 digest]',
      'merocosm org verify-reorganization-study --input plan.json --report saved-report.json [--sha256 digest]',
      'merocosm org compile --input compilation-plan.json --report compilation.json',
      'merocosm org fit-compiler --input training-episodes.json --report routing-policy.json',
      'merocosm org charters [--input charter-plan.json --report spec.json]',
      'merocosm org serve --ledger runs.sqlite --routes routes.json [--port 7450] [--workers 1] [--private-key key.pem] [--memory memory.sqlite] [--reorganization-registry registry.json] [--operators grants.json] [--calibration-registry calibration.json] [--web-directory directory]',
      'merocosm org calibration-binding --input spec.json --routes routes.json [--reorganization-registry registry.json --plan plan-id]',
      'merocosm org sign-calibration-audit --input audit.json --private-key auditor.pem --report signed-audit.json',
      'merocosm org mcp --manifest granted-runs.json',
      'merocosm org rule --ledger runs.sqlite --run run-id --input ruling.json [--archive events.jsonl]',
      'merocosm org steer --ledger runs.sqlite --run run-id --input guidance.json [--archive events.jsonl]',
      'merocosm org fork --parent parent.jsonl --head sha256 --run child-id --input config.json --artifact artifact.txt --ledger runs.sqlite --reason rationale',
      'merocosm org analyze --kind metrology|verification|panel|scaling --input dataset.json --report report.json [--seed integer] [--resamples integer]',
      'merocosm org certify --archive events.jsonl --head sha256 --private-key key.pem --certificate decision.json',
      'merocosm org verify-certificate --certificate decision.json --public-key public.pem [--head sha256] [--artifact-sha256 sha256]',
      'merocosm org memory list|history|remember|challenge|revise-source|resolve --database memory.sqlite --organization identifier',
    ].join('\n'))
    return
  }
  if (command === 'verify-workflow-bundle') {
    const { values } = parseArgs({ args: flags, options: { bundle: { type: 'string' }, hash: { type: 'string' } } })
    const report = verifyInstitutionAudit(await readText(resolve(required(values.bundle, 'bundle')), institutionAuditLimit), values.hash)
    console.log(JSON.stringify(report, null, 2))
    return
  }
  if (command === 'backup') {
    const { backupInstitution } = await import('./org-backup.js')
    const { values } = parseArgs({ args: flags, options: { ledger: { type: 'string' }, destination: { type: 'string' }, memory: { type: 'string' } } })
    console.log(JSON.stringify(await backupInstitution(resolve(required(values.ledger, 'ledger')),
      resolve(required(values.destination, 'destination')), values.memory && resolve(values.memory))))
    return
  }
  if (command === 'restore') {
    const { restoreInstitution } = await import('./org-backup.js')
    const { values } = parseArgs({ args: flags, options: {
      backup: { type: 'string' }, destination: { type: 'string' }, 'manifest-sha256': { type: 'string' },
    } })
    console.log(JSON.stringify(await restoreInstitution(resolve(required(values.backup, 'backup')),
      resolve(required(values.destination, 'destination')), values['manifest-sha256'])))
    return
  }
  if (command === 'charters') {
    const { values } = parseArgs({ args: flags, options: { input: { type: 'string' }, report: { type: 'string' } } })
    if (!values.input && !values.report) console.log(JSON.stringify(listCharters(), null, 2))
    else {
      const input = resolve(required(values.input, 'input'))
      const output = resolve(required(values.report, 'report'))
      if (input === output) throw new Error('Choose a charter output path separate from the input.')
      const spec = createCharter(charterPlanSchema.parse(JSON.parse(await readText(input, configLimit))))
      await saveOutput(output, JSON.stringify(spec, null, 2) + '\n')
      console.log(JSON.stringify({ output, specHash: hashJson(spec) }))
    }
    return
  }
  if (command === 'suite') {
    const { values } = parseArgs({ args: flags, options: {
      manifest: { type: 'string' }, report: { type: 'string' }, status: { type: 'string' }, help: { type: 'boolean' },
    } })
    if (values.help) {
      console.log('merocosm bench --manifest suite.json --report summary.json\nmerocosm bench --status progress.sqlite')
      return
    }
    if (values.status !== undefined) {
      if (values.manifest !== undefined || values.report !== undefined) throw new Error('Use --status on its own to inspect a checkpoint.')
      const { inspectBenchmarkCheckpoint } = await import('../bench/benchmark-checkpoint.js')
      console.log(JSON.stringify(inspectBenchmarkCheckpoint(resolve(required(values.status, 'status')))))
      return
    }
    const manifest = resolve(required(values.manifest, 'manifest'))
    const report = resolve(required(values.report, 'report'))
    const controller = new AbortController()
    const interrupt = () => controller.abort()
    process.on('SIGINT', interrupt)
    process.on('SIGTERM', interrupt)
    try {
      const { runBenchSuite } = await import('../bench/suite.js')
      const result = await runBenchSuite(manifest, report, path => readText(path, configLimit), saveOutput, process.env, controller.signal)
      console.log(JSON.stringify({ output: report, complete: result.complete, stages: result.reports.length }))
      if (!result.complete) process.exitCode = controller.signal.aborted ? 130 : 2
    } finally {
      process.off('SIGINT', interrupt)
      process.off('SIGTERM', interrupt)
    }
    return
  }
  if (command === 'serve') {
    const { controlGrantsSchema, controlRoutesSchema, startOrganizationControl } = await import('./org-control.js')
    const { calibrationRegistrySchema } = await import('./org-calibration.js')
    const { values } = parseArgs({ args: flags, options: {
      ledger: { type: 'string' }, routes: { type: 'string' }, port: { type: 'string' },
      workers: { type: 'string' }, 'private-key': { type: 'string' }, memory: { type: 'string' }, 'reorganization-registry': { type: 'string' },
      operators: { type: 'string' }, 'calibration-registry': { type: 'string' }, web: { type: 'boolean' }, 'web-directory': { type: 'string' },
    } })
    const path = resolve(required(values.ledger, 'ledger'))
    const routesPath = resolve(required(values.routes, 'routes'))
    const signingKey = values['private-key'] && resolve(values['private-key'])
    const memoryPath = values.memory && resolve(values.memory)
    const registryPath = values['reorganization-registry'] && resolve(values['reorganization-registry'])
    const grantsPath = values.operators && resolve(values.operators)
    const calibrationPath = values['calibration-registry'] && resolve(values['calibration-registry'])
    const inputs = [routesPath, signingKey, registryPath, grantsPath, calibrationPath]
    if (inputs.includes(path) || (memoryPath && inputs.includes(memoryPath))) {
      throw new Error('Choose databases separate from the service input files.')
    }
    const port = Number(values.port ?? 7450)
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Choose a valid loopback port.')
    const routes = controlRoutesSchema.parse(JSON.parse(await readText(routesPath, configLimit)))
    const signer = signingKey ? createPrivateKey(await readText(signingKey, 128 * 1024)) : undefined
    const registry = registryPath ? reorganizationRegistrySchema.parse(JSON.parse(await readText(registryPath, configLimit))) : undefined
    const grants = grantsPath ? controlGrantsSchema.parse(JSON.parse(await readText(grantsPath, configLimit))) : undefined
    const calibration = calibrationPath ? calibrationRegistrySchema.parse(JSON.parse(await readText(calibrationPath, configLimit))) : undefined
    const webDirectory = values['web-directory'] ? resolve(values['web-directory']) : values.web ? options.webDirectory : undefined
    if (values.web && !webDirectory) throw new Error('Pass --web-directory with a built Studio web client.')
    const service = await startOrganizationControl({ path, routes, port, workers: Number(values.workers ?? 1), signer, memoryPath, registry, grants, calibration, webDirectory,
      token: process.env.MEROCOSM_CIE_CONTROL_TOKEN ?? '', credentials: process.env })
    const stop = () => { void service.close().catch(() => undefined) }
    process.on('SIGINT', stop)
    process.on('SIGTERM', stop)
    try {
      console.log(JSON.stringify({ url: service.url }))
      await service.closed
    } finally {
      process.off('SIGINT', stop)
      process.off('SIGTERM', stop)
    }
    return
  }
  if (command === 'calibration-binding') {
    const { controlRoutesSchema } = await import('./org-control.js')
    const { values } = parseArgs({ args: flags, options: { input: { type: 'string' }, routes: { type: 'string' },
      'reorganization-registry': { type: 'string' }, plan: { type: 'string' } } })
    const spec = orgSpecSchema.parse(JSON.parse(await readText(resolve(required(values.input, 'input')), configLimit)))
    const routes = controlRoutesSchema.parse(JSON.parse(await readText(resolve(required(values.routes, 'routes')), configLimit)))
    const specHash = hashJson(spec)
    const registryPath = values['reorganization-registry']
    let reorganizationHash: string | undefined
    if (registryPath || values.plan) {
      const registry = reorganizationRegistrySchema.parse(JSON.parse(await readText(resolve(required(registryPath, 'reorganization-registry')), configLimit)))
      const entry = registry.plans.find(item => item.id === values.plan)
      if (!entry || hashJson(entry.initial) !== specHash) throw new Error('The reorganization registration must match the initial charter.')
      const plan = compileReorganization(entry.initial, entry.reorganization, new Set(routes.map(route => route.id)))
      reorganizationHash = hashJson(plan)
    }
    console.log(JSON.stringify({ organization: spec.id, specHash, routeHash: hashJson(routes), reorganizationHash }))
    return
  }
  if (command === 'sign-calibration-audit') {
    const { signCalibrationAudit } = await import('./org-calibration.js')
    const { values } = parseArgs({ args: flags, options: { input: { type: 'string' }, 'private-key': { type: 'string' }, report: { type: 'string' } } })
    const input = resolve(required(values.input, 'input'))
    const key = resolve(required(values['private-key'], 'private-key'))
    const output = resolve(required(values.report, 'report'))
    if (output === input || output === key) throw new Error('Choose a signed audit output separate from its inputs.')
    const payload: unknown = JSON.parse(await readText(input, configLimit))
    const signed = signCalibrationAudit(payload, createPrivateKey(await readText(key, 128 * 1024)))
    await saveOutput(output, JSON.stringify(signed, null, 2) + '\n')
    console.log(JSON.stringify({ output, auditHash: hashJson(signed) }))
    return
  }
  if (command === 'mcp') {
    const { values } = parseArgs({ args: flags, options: { manifest: { type: 'string' } } })
    const { runOrganizationMcp } = await import('./org-mcp.js')
    await runOrganizationMcp(resolve(required(values.manifest, 'manifest')), readText)
    return
  }
  if (command === 'rule' || command === 'steer') {
    const { values } = parseArgs({ args: flags, options: {
      ledger: { type: 'string' }, run: { type: 'string' }, input: { type: 'string' }, archive: { type: 'string' },
    } })
    const database = resolve(required(values.ledger, 'ledger'))
    const input: unknown = JSON.parse(await readText(resolve(required(values.input, 'input')), configLimit))
    const run = identifier.parse(required(values.run, 'run'))
    const archive = values.archive && resolve(values.archive)
    if (database === archive) throw new Error('Choose an archive path separate from the ledger.')
    const ledger = new OrgLedger(database)
    try {
      let result: ReturnType<typeof steerOrganization>
      if (command === 'steer') {
        const steering = steeringInputSchema.parse(input)
        result = steerOrganization(ledger, run, steering, 'steering-' + hashJson(steering))
      } else {
        const ruling = docketResolutionSchema.parse(input)
        result = resolveOrganizationDocket(ledger, run, ruling, 'ruling-' + hashJson(ruling))
      }
      const { record, snapshot } = result
      if (archive) await saveOutput(archive, ledger.export(run, snapshot.head.hash))
      console.log(JSON.stringify({ run, head: snapshot.head.hash, decision: snapshot.state.decision, docket: snapshot.state.docket,
        ...(command === 'steer' && { steeringHead: record.hash }) }))
    } finally { ledger.close() }
    return
  }
  if (command === 'fork') {
    const { values } = parseArgs({ args: flags, options: {
      parent: { type: 'string' }, head: { type: 'string' }, run: { type: 'string' }, input: { type: 'string' },
      artifact: { type: 'string' }, ledger: { type: 'string' }, reason: { type: 'string' },
    } })
    const paths = [required(values.parent, 'parent'), required(values.input, 'input'), required(values.artifact, 'artifact'),
      required(values.ledger, 'ledger')].map(path => resolve(path))
    const [parentPath, configPath, artifactPath, database] = paths
    if (new Set(paths).size !== paths.length) throw new Error('Choose distinct paths for the parent journal, configuration, artifact, and destination ledger.')
    const parentHead = digest.parse(required(values.head, 'head'))
    const parent = [...readJournalLines(await readText(parentPath, archiveLimit))].map(parseRecord)
    const prefixLength = parent.findIndex(record => record.hash === parentHead) + 1
    if (!prefixLength) throw new Error('The parent archive does not contain the captured head.')
    const { state } = replayJournal(parent.slice(0, prefixLength), parentHead)
    const config = pinnedRunConfig.parse(JSON.parse(await readText(configPath, configLimit)))
    const artifactText = await readText(artifactPath, configLimit)
    if (contentHash(artifactText) !== config.artifact.sha256 || hashJson(config.artifact) !== hashJson(state.artifact)
      || config.objective !== state.objective) throw new Error('The artifact, bytes, and objective are fixed at the fork.')
    const checked = checkInput(config.artifact, artifactText, config.checks).map(receipt => [receipt, true] as const)
    const evidence = [...checked, ...config.evidence.map(receipt => [receipt, false] as const)]
    if (new Set(evidence.map(([receipt]) => receipt.id)).size !== evidence.length
      || evidence.length !== [...state.evidence.values()].filter(item => item.role === undefined).length
      || evidence.some(([receipt, independentlyChecked]) => {
        const prior = state.evidence.get(receipt.id)
        return !prior || prior.role !== undefined || Boolean(prior.checked) !== independentlyChecked || hashJson(prior.receipt) !== hashJson(receipt)
      })) throw new Error('The shared evidence and checks are fixed at the fork.')
    modelRouter(config.routes, config.spec.roles, process.env)
    const records = createOrganizationFork(parent, { parentHead, child: required(values.run, 'run'), spec: config.spec,
      configurationHash: hashJson(state.memory === undefined ? config : { config, memory: state.memory }), rationale: required(values.reason, 'reason') })
    const ledger = new OrgLedger(database)
    try {
      const { head, state: saved } = ledger.restore(records, records.at(-1)!.hash)
      console.log(JSON.stringify({ run: head.run, head: head.hash, status: saved.status, forkedFrom: saved.forkedFrom, spent: saved.spent }))
    } finally { ledger.close() }
    return
  }
  if (command === 'certify' || command === 'verify-certificate' || command === 'memory') {
    const files = { read: readText, write: saveOutput }
    if (command === 'memory') await memoryCommand(flags, files)
    else await certificateCommand(command, flags, files)
    return
  }
  if (['verify-probe', 'verify-memory', 'verify-reorganization-study', 'verify-comparison', 'verify-viability', 'verify-handoff'].includes(command)) {
    const { values } = parseArgs({ args: flags, options: {
      ...(command === 'verify-memory' ? { kind: { type: 'string' } as const } : {}),
      input: { type: 'string' }, report: { type: 'string' }, sha256: { type: 'string' },
    } })
    const kind = command === 'verify-memory' ? z.enum(['compare-memory', 'memory-sentinel']).parse(values.kind) : undefined
    const report = await readText(resolve(required(values.report, 'report')), archiveLimit)
    const sha256 = contentHash(report)
    if (values.sha256 && digest.parse(values.sha256) !== sha256) throw new Error('The saved report does not match the supplied SHA-256 digest.')
    const input = JSON.parse(await readText(resolve(required(values.input, 'input')), archiveLimit))
    if (command === 'verify-probe') {
      const { verifyProbeReport } = await import('../bench/probe-report.js')
      console.log(JSON.stringify({ sha256, ...verifyProbeReport(input, JSON.parse(report), { trustedLegacy: Boolean(values.sha256) }) }))
      return
    }
    if (command === 'verify-comparison') {
      const { verifyComparisonReport } = await import('../bench/comparison-report.js')
      console.log(JSON.stringify({ sha256, ...verifyComparisonReport(input, JSON.parse(report), { trustedLegacy: Boolean(values.sha256) }) }))
      return
    }
    if (command === 'verify-viability') {
      const { verifyContinuingReport } = await import('../bench/continuing-report.js')
      console.log(JSON.stringify({ sha256, ...verifyContinuingReport(input, JSON.parse(report), { trustedLegacy: Boolean(values.sha256) }) }))
      return
    }
    if (command === 'verify-handoff') {
      const { verifyHandoffReport } = await import('../bench/handoff-report.js')
      console.log(JSON.stringify({ sha256, ...verifyHandoffReport(input, JSON.parse(report)) }))
      return
    }
    if (command === 'verify-reorganization-study') {
      const { verifyLiveReorganizationStudy } = await import('../bench/live-reorganization-study.js')
      console.log(JSON.stringify({ sha256, ...await verifyLiveReorganizationStudy(input, JSON.parse(report)) }))
      return
    }
    const { verifyMemoryTrajectory, verifyMemorySentinel } = await import('../bench/memory-report.js')
    const verify = kind === 'compare-memory' ? verifyMemoryTrajectory : verifyMemorySentinel
    console.log(JSON.stringify({ sha256, ...verify(input, JSON.parse(report)) }))
    return
  }
  if (['analyze', 'probe', 'compare', 'compile', 'fit-compiler', 'viability', 'compare-memory'].includes(command)) {
    const { values } = parseArgs({ args: flags, options: {
      input: { type: 'string' }, report: { type: 'string' },
      ...(['probe', 'compare-memory', 'compare', 'viability'].includes(command) ? { checkpoint: { type: 'string' } } as const : {}),
      ...(command === 'analyze' ? { kind: { type: 'string' }, seed: { type: 'string' }, resamples: { type: 'string' } } as const : {}),
    } })
    const input = resolve(required(values.input, 'input'))
    const output = resolve(required(values.report, 'report'))
    if (input === output) throw new Error('Choose a report path different from the input.')
    const checkpoint = typeof values.checkpoint === 'string' ? resolve(values.checkpoint) : undefined
    if (checkpoint) {
      const destination = (path: string) => realpath(dirname(path)).then(parent => resolve(parent, basename(path)))
      const [checkpointFile, inputFile, outputFile] = await Promise.all([destination(checkpoint), realpath(input), destination(output)])
      if (checkpointFile === inputFile || checkpointFile === outputFile) throw new Error('Choose a checkpoint path separate from the input and report.')
    }
    const data: unknown = JSON.parse(await readText(input, configLimit))
    if (command === 'fit-compiler') {
      const policy = fitCharterPolicy(charterPolicyTrainingSchema.parse(data))
      const policyHash = hashJson(policy)
      await saveOutput(output, JSON.stringify({ policy, policyHash }, null, 2) + '\n')
      console.log(JSON.stringify({ output, policyHash, supportedContexts: policy.profiles.length }))
    } else if (command === 'compile') {
      const result = compileOrganization(orgCompilationSchema.parse(data))
      await saveOutput(output, JSON.stringify(result, null, 2) + '\n')
      console.log(JSON.stringify({ output, result: result.result, planHash: result.planHash, specHash: result.selection?.specHash }))
    } else if (command !== 'analyze') {
      const controller = new AbortController()
      const interrupt = () => controller.abort()
      process.on('SIGINT', interrupt)
      process.on('SIGTERM', interrupt)
      try {
        const result = await runMeteredExperiment(command, data, controller.signal, checkpoint)
        await saveOutput(output, JSON.stringify(result, null, 2) + '\n')
        const summary = 'usable' in result ? { expected: result.expected, usable: result.usable }
          : 'acceptedEnvironments' in result ? { environments: result.reports.length, qualified: result.acceptedEnvironments }
          : 'holdout' in result ? { episodes: result.holdout.length, qualified: result.eligible }
          : { comparisons: result.reports.length }
        console.log(JSON.stringify({ output, complete: result.complete, ...summary }))
        if (!result.complete) process.exitCode = controller.signal.aborted ? 130 : 2
      } finally {
        process.off('SIGINT', interrupt)
        process.off('SIGTERM', interrupt)
      }
    } else {
      const options = { seed: Number(values.seed ?? 20261202), resamples: Number(values.resamples ?? 5000) }
      const report = await analyzeStudy(typeof values.kind === 'string' ? values.kind : undefined, data, options)
      await saveOutput(output, JSON.stringify(report, null, 2) + '\n')
      console.log(JSON.stringify({ output }))
    }
    return
  }
  const outputOptions = { archive: { type: 'string' }, recording: { type: 'string' } } as const
  if (command === 'recovery') {
    const { values } = parseArgs({ args: flags, options: { archive: { type: 'string' }, head: { type: 'string' }, 'within-ms': { type: 'string' } } })
    const archive = await readText(resolve(required(values.archive, 'archive')), archiveLimit)
    console.log(JSON.stringify(measureOrganizationRecovery(readJournalLines(archive), digest.parse(required(values.head, 'head')),
      recoveryTargetSchema.parse(required(values['within-ms'], 'within-ms')))))
    return
  }
  if (command === 'trace') {
    const { values } = parseArgs({ args: flags, options: { archive: { type: 'string' }, head: { type: 'string' }, report: { type: 'string' } } })
    const input = resolve(required(values.archive, 'archive'))
    const output = resolve(required(values.report, 'report'))
    if (input === output) throw new Error('Choose a trace output separate from the journal.')
    const records = [...readJournalLines(await readText(input, archiveLimit))].map(parseRecord)
    const report = exportInstitutionTrace(records, digest.parse(required(values.head, 'head')))
    await saveOutput(output, JSON.stringify(report, null, 2) + '\n')
    console.log(JSON.stringify({ output, spans: report.resourceSpans[0].scopeSpans[0].spans.length }))
    return
  }
  if (command === 'verify' || command === 'project') {
    const { values } = parseArgs({ args: flags, options: { ...outputOptions, head: { type: 'string' }, parent: { type: 'string' },
      compilation: { type: 'string' }, reorganization: { type: 'string' } } })
    if (command === 'verify' && values.recording) throw new Error('Use org project to create an Observatory recording.')
    if (command === 'project' && (values.compilation || values.reorganization)) throw new Error('Use org verify to verify a compilation or reorganization plan.')
    const path = resolve(required(values.archive, 'archive'))
    const head = values.head === undefined ? undefined : digest.parse(values.head)
    const records = [...readJournalLines(await readText(path, archiveLimit))].map(parseRecord)
    const snapshot = values.parent ? verifyOrganizationFork(
      [...readJournalLines(await readText(resolve(values.parent), archiveLimit))].map(parseRecord), records, digest.parse(required(head, 'head')),
    ) : replayJournal(records, head)
    if (values.compilation) {
      const receipt = snapshot.state.compilation
      if (!receipt) throw new Error('The journal has no compilation receipt.')
      const plan = orgCompilationSchema.parse(JSON.parse(await readText(resolve(values.compilation), configLimit)))
      const { compilation } = compileRunSpecification(plan, receipt.planHash)
      if (hashJson(compilation) !== hashJson(receipt)) throw new Error('The compiler result differs from the receipt recorded in the journal.')
    }
    const opening = records[0].event
    const pinned = opening.type === 'run.opened' ? opening.reorganization : undefined
    if (values.reorganization) {
      if (opening.type !== 'run.opened' || !pinned) throw new Error('The journal has no reorganization plan.')
      const input = reorganizationInputSchema.parse(JSON.parse(await readText(resolve(values.reorganization), configLimit)))
      if (hashJson(input) !== pinned.planHash || hashJson(compileReorganization(opening.spec, input)) !== hashJson(pinned)) {
        throw new Error('The reorganization plan or compiler results differ from the journal.')
      }
    }
    if (command === 'project') {
      const output = resolve(required(values.recording, 'recording'))
      if (output === path) throw new Error('Choose a recording path different from the source journal.')
      await recording(output, records, head)
    }
    console.log(JSON.stringify({ run: snapshot.head.run, head: snapshot.head.hash, status: snapshot.state.status,
      decision: snapshot.state.decision, docket: snapshot.state.docket, forkedFrom: snapshot.state.forkedFrom,
      compilation: snapshot.state.compilation, ...(pinned && { reorganizationPlanHash: pinned.planHash, reorganizations: snapshot.state.reorganizationHistory }) }))
    return
  }
  if (command !== 'run') throw new Error('Choose org run, org verify, or org project.')
  const { values } = parseArgs({ args: flags, options: {
    ...outputOptions, input: { type: 'string' }, artifact: { type: 'string' }, ledger: { type: 'string' },
    run: { type: 'string' }, resume: { type: 'boolean' }, memory: { type: 'string' }, subject: { type: 'string' },
  } })
  const input = resolve(required(values.input, 'input'))
  const artifact = resolve(required(values.artifact, 'artifact'))
  const database = resolve(required(values.ledger, 'ledger'))
  const run = identifier.parse(required(values.run, 'run'))
  const archive = values.archive && resolve(values.archive)
  const recordingOutput = values.recording && resolve(values.recording)
  const paths = [input, artifact, database, archive, recordingOutput].filter(Boolean)
  if (new Set(paths).size !== paths.length) throw new Error('Choose separate paths for each input and output.')
  if (Boolean(values.memory) !== Boolean(values.subject)) throw new Error('Supply --memory and --subject together.')
  const memoryPath = values.memory && resolve(values.memory)
  if (memoryPath && [input, artifact, database, archive, recordingOutput].includes(memoryPath)) throw new Error('Choose a distinct memory database path.')
  const config = runConfig.parse(JSON.parse(await readText(input, configLimit)))
  const { spec, compilation } = resolveRunSpecification(config)
  const reorganization = config.reorganization && compileReorganization(spec, config.reorganization, new Set(config.routes.map(route => route.id)))
  const artifactText = await readText(artifact, configLimit)
  const ids = [...config.evidence, ...config.checks].map(item => item.id)
  if (new Set(ids).size !== ids.length) throw new Error('Receipt and check IDs must be unique.')
  if (config.checks.length > spec.budget.toolCalls) throw new Error('The configuration exceeds its tool-call budget.')
  const checks = checkInput(config.artifact, artifactText, config.checks)
  let memory: readonly MemoryFact[] | undefined
  if (!values.resume && memoryPath && values.subject) {
    const source = new EvidenceMemory(memoryPath)
    try {
      memory = source.snapshot({ organization: spec.id, subject: values.subject }, config.artifact)
    } finally {
      source.close()
    }
  }
  const models = modelRouter(config.routes, [...spec.roles, ...(reorganization?.rules.flatMap(rule => rule.spec.roles) ?? [])], process.env)
  const ledger = new OrgLedger(database)
  const controller = new AbortController()
  const interrupt = () => controller.abort(new Error('Execution was interrupted.'))
  process.on('SIGINT', interrupt)
  process.on('SIGTERM', interrupt)
  try {
    if (values.resume) memory = ledger.load(run)?.state.memory
    const configurationHash = hashJson(memory === undefined ? config : { config, memory })
    const { head, state } = await runOrganization(ledger, { ...config, spec, compilation, reorganization, run, artifactText, checks, memory, configurationHash,
      models, resume: values.resume, signal: controller.signal })
    if (archive) await saveOutput(archive, ledger.export(run, head.hash))
    if (recordingOutput) await recording(recordingOutput, ledger.records(run, head.hash), head.hash)
    console.log(JSON.stringify({ run, head: head.hash, status: state.status, decision: state.decision, docket: state.docket,
      forkedFrom: state.forkedFrom, compilation: state.compilation, spent: state.spent,
      ...(state.viabilityPauses && { viabilityPauses: state.viabilityPauses }),
      ...((reorganization || state.reorganizationHistory.length > 0) && { reorganizations: state.reorganizationHistory }) }))
    if (state.status === 'paused') process.exitCode = 130
    if (state.status === 'budget-breached') process.exitCode = 2
  } finally {
    process.off('SIGINT', interrupt)
    process.off('SIGTERM', interrupt)
    ledger.close()
  }
}
