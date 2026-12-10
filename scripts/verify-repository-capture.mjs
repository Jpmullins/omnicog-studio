import { verifyInstitutionAudit } from "../build/src/runtime/institution-audit.js"
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
export async function verifyRepositoryCapture({ evaluate, cdp, waitFor, evidence, root, modelRequests }) {
  const before = modelRequests(), directory = join(root, 'repository-capture-check')
  await mkdir(directory)
  const git = async (...args) => (await promisify(execFile)('git', ['-C', directory, ...args])).stdout.trim()
  await git('init', '-q');await git('config', 'user.name', 'Merocosm package check');await git('config', 'user.email', 'fixture@example.invalid')
  const committed = '# Launch notes\nThe launch window is Saturday at 08:30 UTC.\n<img src="https://invalid.example/repository-tracker"> is literal source text.\n'
  const dirty = 'Uncommitted draft: Sunday at 17:00 UTC.'
  await writeFile(join(directory, 'README.md'), committed);await git('add', 'README.md');await git('commit', '-qm', 'Pinned source')
  const revision = await git('rev-parse', 'HEAD');await writeFile(join(directory, 'README.md'), dirty)
  const graph = { version: 1, id: 'packaged-repository-capture', name: 'Committed repository review', revision: 0, links: [], nodes: [
    { id: 'lab', name: 'Policy lab', kind: 'team', program: { name: 'Committed source review', parallelUnits: 1, callsPerUnit: 1, steps: [{ id: 'inspect', target: 'lab', objective: 'Does the committed launch policy state Saturday at 08:30 UTC?' }] }, budget: { inputTokens: 100000, outputTokens: 10000, inferenceCalls: 8, costMicros: 0, toolCalls: 0 } },
    ...['author', 'reviewer'].map(role => ({ id: role, name: role, parentId: 'lab', kind: 'agent', agent: { role, providerId: 'package-audit', family: role, maxInputTokens: 12000, maxOutputTokens: 512, instruction: '[audit-' + role + '] Read the actual pinned repository source.' } }))
  ] }
  const chatId = await evaluate(`(async () => { await window.merocosm.society({ type: 'create', society: ${JSON.stringify(graph)} });const chat = (await window.merocosm.assistant({ type: 'create', organization: { id: ${JSON.stringify(graph.id)}, focusId: 'lab' } })).session;await window.merocosm.assistant({ type: 'setRepository', id: chat.id, repository: ${JSON.stringify({ directory, revision })} });localStorage.setItem('merocosm-assistant-chat', chat.id);return chat.id })()`)
  await cdp('Page.reload')
  await waitFor('the selected repository in its conversation', () => evaluate(`document.querySelector('.assistant-composer')?.textContent.includes('repository-capture-check')`))
  await evaluate(`[...document.querySelectorAll('.assistant-header-actions button')].find(button => button.textContent === 'Open world').click()`)
  await waitFor('the repository review organization', () => evaluate(`(() => { const select = [...document.querySelectorAll('select')].find(select => [...select.options].some(option => option.value === ${JSON.stringify(graph.id)}));if (!select) return false;select.value = ${JSON.stringify(graph.id)};select.dispatchEvent(new Event('change', { bubbles: true }));return true })()`))
  const prompt = 'Repository capture trial: read README.md from the selected repository, then run this lab’s configured workflow to decide whether the committed launch window is Saturday at 08:30 UTC. Use the captured file, excluding working-copy changes.'
  await evaluate(`(() => { const input = document.querySelector('.assistant-composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${JSON.stringify(prompt)});input.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  await evaluate(`document.querySelector('.assistant-composer').requestSubmit()`)
  const completed = await waitFor('captured committed source and a completed institutional run', () => evaluate(`(async () => { const chat = (await window.merocosm.assistant({ type: 'read', id: ${JSON.stringify(chatId)} })).session;const world = await window.merocosm.society({ type: 'read', id: ${JSON.stringify(graph.id)} });const execution = world.executions.find(run => run.programId === chat.messages[0]?.id);if (chat.messages.at(-1)?.organizationChange?.status === 'failed') throw new Error(chat.messages.at(-1).organizationChange.message);return execution?.status === 'complete' && chat.messages.length === 2 ? { chat, execution } : null })()`))
  const source = completed.chat.messages[0].sources[0]
  assert.equal(source.provenance.kind, 'repository');assert.equal(source.provenance.revision, revision)
  assert.deepEqual(source.provenance.paths, ['README.md']);assert(source.text.includes(committed));assert(!source.text.includes(dirty))
  assert.equal(completed.execution.spent.inferenceCalls, 2)
  const audit = await evaluate(`(async () => (await window.merocosm.society({ type: 'exportProgramAudit', id: ${JSON.stringify(graph.id)}, programId: ${JSON.stringify(completed.chat.messages[0].id)} })).auditBundle)()`)
  assert.equal(JSON.parse(audit).payload.workflow.sourceText, source.text);assert.equal(verifyInstitutionAudit(audit).units.length, 1)
  await writeFile(join(evidence, 'repository-workflow.merocosm-audit.json'), audit)

  await waitFor('the saved source link in chat', () => evaluate(`!!document.querySelector('.assistant-source-link')`))
  await evaluate(`document.querySelector('.assistant-source-link').click()`)
  await waitFor('the exact captured file displayed as text', () => evaluate(`document.querySelector('.dock-evidence:not([hidden]) pre')?.textContent.includes('repository-tracker')`))
  assert.equal(await evaluate(`document.querySelectorAll('.dock-evidence img, .dock-evidence script').length`), 0)
  await evaluate(`document.querySelector('.dock-evidence:not([hidden])').scrollIntoView({ block: 'center' })`)
  await writeFile(join(evidence, 'repository-capture.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  await evaluate(`[...document.querySelectorAll('.assistant-side-panel [role="tab"]')].find(button => button.textContent === 'World').click()`)
  assert.equal(await readFile(join(directory, 'README.md'), 'utf8'), dirty);assert.equal(await git('rev-parse', 'HEAD'), revision)
  const calls = modelRequests() - before;assert.equal(calls, 4)
  return { modelCalls: calls, planningCalls: 2, kernelCalls: 2, capturedCommittedFiles: true, dirtyCopyExcludedAndUnchanged: true, pinnedSourceUsedForWorkflow: true, workflowAuditVerified: true, savedSourceInspectable: true, unsafeMarkupRemainsText: true, simulatedModel: true }
}
