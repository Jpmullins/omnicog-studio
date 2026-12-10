import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { verifyInstitutionAudit } from "../build/src/runtime/institution-audit.js"

export async function verifyInstitutionRecovery({ evaluate, cdp, waitFor, evidence, modelRequests }) {
  const before = modelRequests(), source = 'value\n42'
  const budget = { inputTokens: 100000, outputTokens: 20000, inferenceCalls: 16, toolCalls: 8, costMicros: 0 }
  const graph = { version: 1, id: 'packaged-recovery', name: 'Recovery check', revision: 0, links: [], nodes: [
    { id: 'root', kind: 'company', name: 'Recovery company', budget: { ...budget, inferenceCalls: 48 }, program: { name: 'Research check', parallelUnits: 1, callsPerUnit: 1, steps: [{ id: 'research', target: 'lab', objective: 'Check the source', checks: [{ id: 'total', kind: 'csv-integer-total', column: 'value', expected: '42' }] }] } },
    { id: 'lab', parentId: 'root', kind: 'team', name: 'Recovery lab', budget },
    ...['author', 'reviewer'].map(role => ({ id: role, parentId: 'lab', kind: 'agent', name: role, agent: { role, providerId: 'package-audit', family: role, maxInputTokens: 32000, maxOutputTokens: 512, instruction: '[audit-' + role + '] Original instruction' } }))
  ] }
  await evaluate(`window.merocosm.society({ type: 'create', society: ${JSON.stringify(graph)} })`)
  const original = await evaluate(`(async () => { const result = await window.merocosm.society({ type: 'launch', id: 'packaged-recovery', target: 'lab', revision: 0, objective: 'Check the total', artifactText: ${JSON.stringify(source)}, checks: [{ id: 'total', kind: 'csv-integer-total', column: 'value', expected: '42' }], concurrency: 1 });return result.executions[0].id })()`)
  await waitFor('the original decision completed before recovery', () => evaluate(`(async () => (await window.merocosm.society({ type: 'read', id: 'packaged-recovery' })).executions.find(run => run.id === ${JSON.stringify(original)})?.status === 'complete')()`))
  const journal = await evaluate(`(async () => (await window.merocosm.society({ type: 'journal', id: 'packaged-recovery', runId: ${JSON.stringify(original)} })).journal)()`)
  await evaluate(`(async () => { const world = (await window.merocosm.society({ type: 'read', id: 'packaged-recovery' })).society;const author = world.nodes.find(node => node.id === 'author');author.agent.instruction = '[audit-author] Repaired instruction';await window.merocosm.society({ type: 'edit', id: world.id, revision: world.revision, operations: [{ type: 'putNode', node: author }] }); })()`)
  await waitFor('the recovery world option', () => evaluate(`(() => { const select = [...document.querySelectorAll('select')].find(select => [...select.options].some(option => option.value === 'packaged-recovery'));if (!select) return false;select.value = 'packaged-recovery';select.dispatchEvent(new Event('change', { bubbles: true }));return true })()`))
  await waitFor('the recovery organization', () => evaluate(`document.querySelector('.organization-heading h1')?.textContent === 'Recovery check'`))
  await evaluate(`document.querySelector('.organization-toolbar input').focus()`);await cdp('Input.insertText', { text: 'Recovery lab' })
  await waitFor('the recovery lab search result', () => evaluate(`(() => { const button = [...document.querySelectorAll('.organization-search-results button')].find(button => button.textContent.includes('Recovery lab'));if (!button) return false;button.click();return true })()`))
  await evaluate(`(() => { const button = document.querySelector('button[aria-controls="organization-advanced-controls"]');if (button.getAttribute('aria-expanded') !== 'true') button.click() })()`)
  await waitFor('the explicit current-rule decision rerun control', () => evaluate(`(() => { const button = [...document.querySelectorAll('button')].find(button => button.textContent === 'Run decision again with current rules');return button && !button.disabled && button.title === 'Uses saved revision 1' })()`))
  await evaluate(`[...document.querySelectorAll('button')].find(button => button.textContent === 'Run decision again with current rules').click()`)
  const rerun = await waitFor('the new completed decision linked to the original', () => evaluate(`(async () => (await window.merocosm.society({ type: 'read', id: 'packaged-recovery' })).executions.find(run => run.previousRunId === ${JSON.stringify(original)} && run.status === 'complete'))()`))
  assert.equal(rerun.revision, 1);assert.equal(rerun.spent.inferenceCalls, 2)
  assert.equal(await evaluate(`(async () => (await window.merocosm.society({ type: 'journal', id: 'packaged-recovery', runId: ${JSON.stringify(original)} })).journal)()`), journal)
  const newJournal = await evaluate(`(async () => (await window.merocosm.society({ type: 'journal', id: 'packaged-recovery', runId: ${JSON.stringify(rerun.id)} })).journal)()`)
  assert(newJournal.includes('Repaired instruction'));assert(newJournal.includes('input.checked'))
  const initialWorkflow = randomUUID()
  await evaluate(`window.merocosm.society({ type: 'launchProgram', id: 'packaged-recovery', target: 'root', revision: 1, artifactText: ${JSON.stringify(source)}, requestId: ${JSON.stringify(initialWorkflow)} })`)
  await waitFor('the initial workflow completed', () => evaluate(`(async () => (await window.merocosm.society({ type: 'read', id: 'packaged-recovery' })).programs.find(program => program.id === ${JSON.stringify(initialWorkflow)})?.state === 'complete')()`))
  const oldAudit = await evaluate(`(async () => (await window.merocosm.society({ type: 'exportProgramAudit', id: 'packaged-recovery', programId: ${JSON.stringify(initialWorkflow)} })).auditBundle)()`)
  await evaluate(`(async () => { const world = (await window.merocosm.society({ type: 'read', id: 'packaged-recovery' })).society;const root = world.nodes.find(node => node.id === 'root');root.program.name = 'Repaired research workflow';await window.merocosm.society({ type: 'edit', id: world.id, revision: world.revision, operations: [{ type: 'putNode', node: root }] }); })()`)
  const chat = await evaluate(`(async () => { const chat = (await window.merocosm.assistant({ type: 'create', organization: { id: 'packaged-recovery', focusId: 'root' } })).session;const result = await window.merocosm.assistant({ type: 'send', id: chat.id, providerId: 'package-audit', text: 'Recovery workflow trial: run the completed workflow again with current rules and its original pinned source. Preserve earlier results.' });return result.session.messages.at(-1).organizationChange })()`)
  assert.equal(chat.status, 'launched')
  const fresh = await waitFor('the assistant rerun completed using changed saved workflow', () => evaluate(`(async () => (await window.merocosm.society({ type: 'read', id: 'packaged-recovery' })).programs.find(program => program.previousRunId === ${JSON.stringify(initialWorkflow)} && program.state === 'complete'))()`))
  assert.equal(fresh.revision, 2);assert.equal(fresh.definition.name, 'Repaired research workflow')
  const audit = await evaluate(`(async () => (await window.merocosm.society({ type: 'exportProgramAudit', id: 'packaged-recovery', programId: ${JSON.stringify(fresh.id)} })).auditBundle)()`)
  assert.equal(verifyInstitutionAudit(audit).units.length, 1);assert.equal(JSON.parse(audit).payload.workflow.sourceText, source)
  assert.equal(await evaluate(`(async () => (await window.merocosm.society({ type: 'exportProgramAudit', id: 'packaged-recovery', programId: ${JSON.stringify(initialWorkflow)} })).auditBundle)()`), oldAudit)
  await writeFile(join(evidence, 'recovered-workflow.merocosm-audit.json'), audit)
  await waitFor('the visible workflow recovery relationship', () => evaluate(`document.querySelector('[aria-label="Institutional workflows"]')?.textContent.includes('Earlier workflow: Research check')`))
  await evaluate(`document.querySelector('[aria-label="Institutional workflows"]').scrollIntoView({ block: 'center' })`)
  await writeFile(join(evidence, 'institution-recovery.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  const calls = modelRequests() - before;assert.equal(calls, 9)
  return { currentRuleDecisionButton: true, assistantWorkflowRerun: true, originalJournalsAndAuditsUnchanged: true, inputChecksRetained: true, originalSourcePinned: true, newRevisionCaptured: true, distinctRuns: true, newAuditVerified: true, agentCalls: 8, planningCalls: 1, modelCalls: calls, simulatedModel: true }
}
