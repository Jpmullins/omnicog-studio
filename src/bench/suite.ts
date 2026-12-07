import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import { z } from 'zod'
import { hashJson } from '../kernel/canonical.js'
import { identifier } from '../kernel/spec.js'
import { compileOrganization, orgCompilationSchema } from '../runtime/org-compiler.js'
import { charterPolicyTrainingSchema, fitCharterPolicy } from '../runtime/org-policy.js'
import { comparisonPlanSchema, runComparison } from './comparison-runner.js'
import { compilerStudySchema, runCompilerStudy } from './compiler-study.js'
import { continuingExperimentSchema, runContinuingExperiment } from './continuing-runner.js'
import { handoffStudySchema, runHandoffStudy } from './handoff-study.js'
import { kernelReorganizationStudySchema, runKernelReorganizationStudy } from './kernel-reorganization-study.js'
import { liveReorganizationStudySchema, runLiveReorganizationStudy } from './live-reorganization-study.js'
import { withMemoryCheckpoint } from './memory-checkpoint.js'
import { memoryExperimentSchema, runMemoryExperiment } from './memory-runner.js'
import { memorySentinelSchema, runMemorySentinels } from './memory-sentinel.js'
import { analyzePanel, panelStudySchema } from './panel-statistics.js'
import { probeExperimentSchema, runProbeExperiment } from './probe-runner.js'
import { analyzeScaling, scalingStudySchema } from './scaling-analysis.js'
import { generateSpecialistCorpus, specialistStudySchema } from './specialist-corpus.js'
import { evaluateSpecialists, specialistEvaluationSchema } from './specialist-evaluation.js'
import { runSpecialistReference, specialistReferenceSchema } from './specialist-reference.js'

const stageKind = z.enum(['probe', 'compare', 'viability', 'compare-memory', 'memory-sentinel', 'panel', 'scaling', 'compile', 'fit-compiler', 'compiler-study',
  'reorganization-study', 'live-reorganization-study', 'specialist-corpus', 'specialist-reference', 'specialist-evaluation', 'handoff-study'])
type StageKind = z.infer<typeof stageKind>
const fileName = z.string().trim().min(1).max(4096).refine(path => !path.includes('\0'))
const checkpointStages = new Set<StageKind>(['probe', 'compare', 'viability', 'compare-memory', 'memory-sentinel', 'live-reorganization-study', 'handoff-study'])
export const suiteManifest = z.strictObject({
  version: z.literal(1),
  stages: z.array(z.strictObject({
    id: identifier, kind: stageKind, input: fileName, report: fileName, checkpoint: fileName.optional(),
  }).refine(stage => !stage.checkpoint || checkpointStages.has(stage.kind), {
    path: ['checkpoint'], message: 'This stage does not support checkpoints.',
  })).min(1).max(24),
})

function prepare(kind: StageKind, input: unknown, credentials: NodeJS.ProcessEnv, signal: AbortSignal, checkpointPath?: string) {
  switch (kind) {
    case 'probe': {
      const plan = probeExperimentSchema.parse(input)
      return () => runProbeExperiment(plan, credentials, signal, checkpointPath)
    }
    case 'compare': {
      const plan = comparisonPlanSchema.parse(input)
      return () => runComparison(plan, credentials, signal, checkpointPath)
    }
    case 'viability': {
      const plan = continuingExperimentSchema.parse(input)
      return () => runContinuingExperiment(plan, credentials, signal, checkpointPath)
    }
    case 'compare-memory': {
      const plan = memoryExperimentSchema.parse(input)
      return () => withMemoryCheckpoint(checkpointPath, kind, hashJson(plan), checkpoint =>
        runMemoryExperiment(plan, credentials, signal, checkpoint))
    }
    case 'memory-sentinel': {
      const plan = memorySentinelSchema.parse(input)
      return () => withMemoryCheckpoint(checkpointPath, kind, hashJson(plan), checkpoint =>
        runMemorySentinels(plan, credentials, signal, checkpoint))
    }
    case 'panel': {
      const plan = panelStudySchema.parse(input)
      return async () => ({ ...analyzePanel(plan), complete: true })
    }
    case 'scaling': {
      const plan = scalingStudySchema.parse(input)
      return async () => ({ ...analyzeScaling(plan), complete: true })
    }
    case 'compile': {
      const plan = orgCompilationSchema.parse(input)
      return async () => ({ ...compileOrganization(plan), complete: true })
    }
    case 'fit-compiler': {
      const training = charterPolicyTrainingSchema.parse(input)
      return async () => {
        const policy = fitCharterPolicy(training)
        return { complete: true, policy, policyHash: hashJson(policy) }
      }
    }
    case 'compiler-study': {
      const plan = compilerStudySchema.parse(input)
      return async () => runCompilerStudy(plan)
    }
    case 'reorganization-study': {
      const plan = kernelReorganizationStudySchema.parse(input)
      return async () => runKernelReorganizationStudy(plan)
    }
    case 'live-reorganization-study': {
      const plan = liveReorganizationStudySchema.parse(input)
      return () => runLiveReorganizationStudy(plan, credentials, signal, checkpointPath)
    }
    case 'specialist-corpus': {
      const plan = specialistStudySchema.parse(input)
      return async () => generateSpecialistCorpus(plan)
    }
    case 'specialist-evaluation': {
      const evaluation = specialistEvaluationSchema.parse(input)
      return async () => evaluateSpecialists(evaluation)
    }
    case 'specialist-reference': {
      const inputPlan = specialistReferenceSchema.parse(input)
      return () => runSpecialistReference(inputPlan, credentials, signal)
    }
    case 'handoff-study': {
      const plan = handoffStudySchema.parse(input)
      return () => runHandoffStudy(plan, credentials, signal, checkpointPath)
    }
  }
}

export async function runBenchSuite(
  manifestPath: string,
  summaryPath: string,
  read: (path: string) => Promise<string>,
  write: (path: string, value: string) => Promise<void>,
  credentials: NodeJS.ProcessEnv,
  signal: AbortSignal,
) {
  const manifest = suiteManifest.parse(JSON.parse(await read(manifestPath)))
  const base = dirname(manifestPath)
  const stages = manifest.stages.map(stage => ({ ...stage, input: resolve(base, stage.input), report: resolve(base, stage.report),
    checkpoint: stage.checkpoint && resolve(base, stage.checkpoint) }))
  const inputs = new Set([manifestPath, ...stages.map(stage => stage.input)])
  const outputs = [summaryPath, ...stages.map(stage => stage.report)]
  if (new Set(stages.map(stage => stage.id)).size !== stages.length || new Set(outputs).size !== outputs.length || outputs.some(path => inputs.has(path))) {
    throw new Error('Use unique stage IDs and separate report and input paths for the entire suite.')
  }
  const destinations = await Promise.all(outputs.map(async output => {
    const existing = await lstat(output).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
    if (existing) throw new Error('Choose new report paths before executing the suite.')
    return resolve(await realpath(dirname(output)), basename(output))
  }))
  if (new Set(destinations).size !== outputs.length) throw new Error('Some reports resolve to the same path.')
  const checkpoints = stages.flatMap(stage => stage.checkpoint ? [stage.checkpoint] : [])
  if (checkpoints.length) {
    const checkpointPaths = await Promise.all(checkpoints.map(async path => resolve(await realpath(dirname(path)), basename(path))))
    const sources = await Promise.all([...inputs].map(path => realpath(path)))
    const reserved = new Set([...destinations, ...sources])
    if (new Set(checkpointPaths).size !== checkpoints.length || checkpointPaths.some(path => reserved.has(path))) {
      throw new Error('Use separate checkpoint, input, and report paths for the entire suite.')
    }
  }
  const prepared = await Promise.all(stages.map(async stage => {
    const input: unknown = JSON.parse(await read(stage.input))
    return { ...stage, inputHash: hashJson(input), execute: prepare(stage.kind, input, credentials, signal, stage.checkpoint) }
  }))
  const reports: { id: string; kind: StageKind; complete: boolean; inputHash: string; reportHash?: string; report: string; error?: string }[] = []
  for (const stage of prepared) {
    if (signal.aborted) break
    const common = { id: stage.id, kind: stage.kind, inputHash: stage.inputHash, report: stage.report }
    try {
      const result = await stage.execute()
      await write(stage.report, JSON.stringify(result, null, 2) + '\n')
      reports.push({ ...common, complete: result.complete, reportHash: hashJson(result) })
      if (!result.complete) break
    } catch (error) {
      reports.push({ ...common, complete: false, error: error instanceof Error ? error.message : 'The stage could not complete.' })
      break
    }
  }
  const summary = { version: 1, manifestHash: hashJson(manifest), complete: reports.length === stages.length && reports.every(stage => stage.complete), reports }
  await write(summaryPath, JSON.stringify(summary, null, 2) + '\n')
  return summary
}
