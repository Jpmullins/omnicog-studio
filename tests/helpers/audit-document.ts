import assert from 'node:assert/strict'
import { Store } from '../../src/daemon/store.js'
import { Societies } from '../../src/daemon/society.js'
import { societySchema } from '../../src/shared/society.js'
import { hashJson } from "@omnicog/core/kernel/canonical"
import { zeroUsage } from "@omnicog/core/kernel/spec"
import type { ModelRouter } from "@omnicog/core/runtime/org-runner"
export async function makeAuditDocument(authors = 23) {
  const store = new Store(':memory:');store.saveProvider({ id: 'fixture', kind: 'compatible', name: 'Fixture', model: 'fixture', baseUrl: 'http://127.0.0.1:1' })
  const models: ModelRouter = (role, input) => ({ requestHash: hashJson({ role, input }), limit: { ...zeroUsage, inferenceCalls: 1, inputTokens: 100, outputTokens: 100 }, execute: async () => ({ complete: true,
    usage: { ...zeroUsage, inferenceCalls: 1, inputTokens: 10, outputTokens: 10 }, text: JSON.stringify(role.kind === 'author' ? { kind: 'claim', text: role.id === 'author-0' ? '<img src="https://invalid.example/tracker">needle report' : 'Fixture report ' + role.id, evidence: [] }
      : { kind: 'assessment', verdict: 'abstain', text: 'Requires a human ruling.', evidence: [] }) }) })
  const worlds = new Societies(store, { models: () => models, reply: async () => { throw new Error('No planning call expected') } })
  const programId = '00000000-0000-4000-8000-000000000088'
  try {
    const agent = (id: string, role: 'author' | 'reviewer') => ({ id, parentId: 'team', name: role === 'author' ? 'Researcher ' + id : 'Reviewer', kind: 'agent', agent: { role, providerId: 'fixture', family: role, instruction: 'Review the fixture source.' } })
    const society = societySchema.parse({ version: 1, id: 'audit-reader-fixture', name: 'Reader fixture', revision: 0, nodes: [
      { id: 'root', kind: 'company', name: 'Fixture company', budget: { inputTokens: 1000000, outputTokens: 1000000, inferenceCalls: 100, toolCalls: 0, costMicros: 0 }, program: { name: 'Reader workflow', callsPerUnit: 4, steps: [{ id: 'review', target: 'team', objective: 'Review fixture evidence.' }] } },
      { id: 'team', parentId: 'root', kind: 'team', name: 'Research team', policy: { humanReview: 'nonapproval' } },
      ...Array.from({ length: authors }, (_, index) => agent('author-' + index, 'author')), agent('reviewer', 'reviewer')], links: [] })
    await worlds.command({ type: 'create', society })
    await worlds.command({ type: 'launchProgram', id: society.id, target: 'root', revision: 0, requestId: programId, artifactText: 'Fixture source <script>must stay text</script>' })
    let state
    for (let attempt = 0; attempt < 400; attempt++) { state = await worlds.command({ type: 'read', id: society.id });if (state.executions![0]?.status === 'awaiting-adjudication') break;await new Promise(resolve => setTimeout(resolve, 5)) }
    assert.equal(state!.executions![0].status, 'awaiting-adjudication')
    const run = state!.executions![0]
    await worlds.command({ type: 'rule', id: society.id, runId: run.id, head: run.head!, operator: 'fixture-human', rationale: 'A recorded human ruling for the audit reader.', ruling: 'inconclusive' })
    for (let attempt = 0; attempt < 400; attempt++) { state = await worlds.command({ type: 'read', id: society.id });if (state.programs![0].state === 'complete') break;await new Promise(resolve => setTimeout(resolve, 5)) }
    assert.equal(state!.programs![0].state, 'complete')
    const result = await worlds.command({ type: 'exportProgramAudit', id: society.id, programId })
    return { text: result.auditBundle!, hash: result.auditHash! }
  } finally { await worlds.close();store.db.close() }
}
