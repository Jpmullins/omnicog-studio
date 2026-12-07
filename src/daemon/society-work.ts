import type { Societies } from './society.js'
import type { WorkArchitecture } from './assistant-work.js'
import { ancestry } from '../shared/society.js'
export function societyWorkArchitecture(societies: Societies): WorkArchitecture { return {
    canBuild: id => societies.canStartConstruction(id),
    build: async input => { const current = societies.read(input.id);const result = await societies.command({ type: 'build', ...input, revision: current.revision });return { buildId: result.build!.id, initialRevision: result.build!.initialRevision ?? current.revision } },
    construction: (id, buildId) => societies.constructionReceipt(id, buildId), revision: id => societies.read(id).revision,
    controlConstruction: async (id, buildId, action, requestId) => {
      const repeated = action === 'resume' ? societies.constructionReceipt(id, requestId) : undefined
      if (repeated) return { buildId: repeated.id, initialRevision: repeated.initialRevision ?? societies.read(id).revision }
      if (societies.latestBuild(id)?.id !== buildId) throw new Error('Another construction request has replaced this one. Inspect the current world before starting a new request.')
      if (action === 'pause') { await societies.command({ type: 'stopBuild', id });await societies.waitForConstructionStop(id, buildId);return }
      const result = await societies.command({ type: 'resumeBuild', id, requestId });return { buildId: result.build!.id, initialRevision: result.build!.initialRevision ?? societies.read(id).revision }
    },
    launch: async (id, definition, artifactText, requestId, revision, scopeRoot) => {
      if (scopeRoot && !ancestry(societies.read(id), definition.target).some(node => node.id === scopeRoot)) throw new Error('This execution target is outside the saved project scope.')
      await societies.command(definition.kind === 'workflow' ? { type: 'launchProgram', id, target: definition.target, artifactText, requestId, revision } : {
        type: 'launch', id, target: definition.target, objective: definition.objective, artifactText, requestId, revision, concurrency: 4,
        checks: definition.csvTotal ? [{ id: 'assistant-csv-total', kind: 'csv-integer-total', ...definition.csvTotal }] : [] })
    },
    execution: (id, definition, requestId) => societies.executionReceipt(id, definition.kind, requestId),
    controlExecution: async (id, definition, requestId, action) => { await societies.command(definition.kind === 'workflow' ? { type: 'controlProgram', id, programId: requestId, action } : { type: 'control', id, runId: requestId, action }) },
  } }
