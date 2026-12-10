import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { verifyInstitutionAudit } from "../build/src/runtime/institution-audit.js"
export async function verifyAssistantWork({ evaluate, cdp, waitFor, evidence, modelRequests, allowBuild }) {
  const before = modelRequests(), source = 'value\n42'
  const budget = { inputTokens: 100000, outputTokens: 20000, inferenceCalls: 16, toolCalls: 4, costMicros: 0 }
  const graph = { version: 1, id: 'packaged-queued-work', name: 'Queued work check', revision: 0, links: [], nodes: [
    { id: 'root', name: 'Research company', kind: 'company', budget, program: { name: 'Pinned research', parallelUnits: 1, callsPerUnit: 1, steps: [{ id: 'research', target: 'lab', objective: 'Check the pinned values', checks: [{ id: 'total', kind: 'csv-integer-total', column: 'value', expected: '42' }] }] } },
    { id: 'lab', parentId: 'root', name: 'Research lab', kind: 'team' }, ...['author', 'reviewer'].map(role => ({ id: role, parentId: 'lab', name: role, kind: 'agent', agent: { role, providerId: 'package-audit', family: role, maxInputTokens: 32000, maxOutputTokens: 512, instruction: '[audit-' + role + '] Check the source independently.' } }))
  ] }
  await evaluate(`window.merocosm.society({ type: 'create', society: ${JSON.stringify(graph)} })`)
  await evaluate(`(async () => { const state = await window.merocosm.assistant({ type: 'list' });await window.merocosm.assistant({ type: 'configure', preferences: { ...state.preferences, providerId: 'package-audit' } }) })()`)
  await evaluate(`[...document.querySelectorAll('.assistant-sidebar button')].find(button => button.textContent.trim() === 'New conversation').click()`)
  await waitFor('the queued-work organization option', () => evaluate(`(() => { const select = [...document.querySelectorAll('select')].find(select => [...select.options].some(option => option.value === 'packaged-queued-work'));if (!select) return false;select.value = 'packaged-queued-work';select.dispatchEvent(new Event('change', { bubbles: true }));return true })()`))
  await waitFor('the queued-work chat', () => evaluate(`document.querySelector('.organization-heading h1')?.textContent === 'Queued work check' && document.querySelector('.assistant-composer select')?.value === 'package-audit'`))
  await evaluate(`(() => {
    const options = document.querySelector('.organization-world-options')
    options.querySelector('summary').click()
    ;[...options.querySelectorAll('button')].find(button => button.textContent.trim() === 'Use world in conversation').click()
  })()`)
  await evaluate(`[...document.querySelectorAll('.assistant-composer button')].find(button => button.textContent === 'Pin source').click()`)
  await waitFor('the source material form', () => evaluate(`!!document.querySelector('dialog[open] textarea[name="text"]')`))
  await evaluate(`document.querySelector('dialog[open] textarea[name="text"]').focus()`);await cdp('Input.insertText', { text: source })
  await evaluate(`document.querySelector('dialog[open] form').requestSubmit()`)
  await waitFor('the attached user source', () => evaluate(`!!document.querySelector('.assistant-attachment') && !document.querySelector('dialog[open]')`))
  await evaluate(`document.querySelector('#assistant-message').focus()`);await cdp('Input.insertText', { text: 'Orchestration trial: set all agent input allowances to 12,000, preserve everything else, then run this company workflow on the pinned source. Do both steps.' })
  await evaluate(`document.querySelector('.assistant-composer').requestSubmit()`)
  await waitFor('the saved two-stage request before construction completes', () => evaluate(`document.querySelector('[aria-label="Saved request progress"]')?.dataset.workState === 'constructing'`))
  const initial = await evaluate(`(async () => { const list = await window.merocosm.assistant({ type: 'list' });const chat = list.sessions.find(item => item.title.startsWith('Orchestration trial'));const state = await window.merocosm.assistant({ type: 'read', id: chat.id });return { chatId: chat.id, work: state.work[0] } })()`)
  const notStarted = await evaluate(`window.merocosm.society({ type: 'read', id: 'packaged-queued-work' })`)
  assert.equal(notStarted.executions.length, 0);assert.equal(notStarted.programs.length, 0)
  await evaluate(`document.querySelector('[aria-label="Saved request progress"]').scrollIntoView({ block: 'center' })`)
  await writeFile(join(evidence, 'assistant-work-configuring.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  await evaluate(`[...document.querySelectorAll('[aria-label="Saved request progress"] button')].find(button => button.textContent === 'Pause request').click()`)
  await waitFor('the saved request paused without launching agents', () => evaluate(`document.querySelector('[aria-label="Saved request progress"]')?.dataset.workState === 'paused'`))
  assert.equal((await evaluate(`window.merocosm.society({ type: 'read', id: 'packaged-queued-work' })`)).executions.length, 0)
  await evaluate(`[...document.querySelectorAll('[aria-label="Saved request progress"] button')].find(button => button.textContent === 'Continue request').click()`)
  await waitFor('the request continuing with a new tracked construction', () => evaluate(`(async () => { const state = await window.merocosm.assistant({ type: 'read', id: ${JSON.stringify(initial.chatId)} });return state.work[0]?.state === 'constructing' && state.work[0].buildId !== ${JSON.stringify(initial.work.buildId)} })()`))
  await evaluate(`(() => { const select = [...document.querySelectorAll('select')].find(select => [...select.options].some(option => option.value === 'packaged-queued-work'));select.value = [...select.options].find(option => option.value && option.value !== 'packaged-queued-work').value;select.dispatchEvent(new Event('change', { bubbles: true })) })()`)
  await waitFor('leaving the queued request view', () => evaluate(`(() => { const title = document.querySelector('.organization-heading h1')?.textContent;return !!title && title !== 'Queued work check' })()`))
  allowBuild()
  const completed = await waitFor('the backend finishing both stages while its conversation is not open', () => evaluate(`(async () => { const state = await window.merocosm.assistant({ type: 'read', id: ${JSON.stringify(initial.chatId)} });const work = state.work[0];if (work.state === 'blocked') throw new Error(work.error);return work.state === 'complete' ? state : null })()`))
  const work = completed.work[0], world = await evaluate(`window.merocosm.society({ type: 'read', id: 'packaged-queued-work' })`)
  assert.equal(world.society.revision, 1);assert(world.society.nodes.filter(node => node.agent).every(node => node.agent.maxInputTokens === 12000 && node.agent.maxOutputTokens === 512))
  assert.equal(world.programs.length, 1);assert.equal(world.executions.length, 1);assert.equal(world.executions[0].spent.inferenceCalls, 2)
  assert.equal(completed.session.messages.filter(message => message.role === 'user').length, 1)
  const audit = await evaluate(`(async () => (await window.merocosm.society({ type: 'exportProgramAudit', id: 'packaged-queued-work', programId: ${JSON.stringify(work.id)} })).auditBundle)()`)
  assert.equal(JSON.parse(audit).payload.workflow.sourceText, source);assert.equal(verifyInstitutionAudit(audit).units.length, 1)
  await writeFile(join(evidence, 'queued-workflow.merocosm-audit.json'), audit)
  await evaluate(`(() => { const select = [...document.querySelectorAll('select')].find(select => [...select.options].some(option => option.value === 'packaged-queued-work'));select.value = 'packaged-queued-work';select.dispatchEvent(new Event('change', { bubbles: true })) })()`)
  await waitFor('the saved complete request reopened in its conversation', () => evaluate(`document.querySelector('[aria-label="Saved request progress"]')?.dataset.workState === 'complete' && document.querySelector('.assistant-transcript')?.textContent.includes('Construction finished.')`))
  const text = await evaluate(`document.querySelector('[aria-label="Saved request progress"]').textContent`)
  assert(text.includes('Finished executing'));assert(text.includes('does not mean approval'));assert(!text.includes(work.id))
  await evaluate(`document.querySelector('[aria-label="Saved request progress"]').scrollIntoView({ block: 'center' })`)
  await writeFile(join(evidence, 'assistant-work-complete.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  await evaluate(`(() => { const card = document.querySelector('[aria-label="Saved request progress"]'), log = card.closest('.assistant-transcript');log.scrollTop += card.getBoundingClientRect().top - log.getBoundingClientRect().top - 8 })()`)
  await writeFile(join(evidence, 'assistant-work-complete-heading.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))

  await evaluate(`(() => { if (!document.querySelector('.organization-advanced-controls').hidden) document.querySelector('button[aria-controls="organization-advanced-controls"]').click() })()`)
  const author = world.society.nodes.find(node => node.agent?.role === 'author')
  assert(author)
  await waitFor('entering the research lab from the restored world', () => evaluate(`(() => {
    const path = [...document.querySelectorAll('[aria-label="Organization path"] button')]
    if (document.querySelector('[aria-label="Organization path"] [aria-current="location"]')?.textContent === 'Research lab') return true
    const enterLab = document.querySelector('button[aria-label="Enter Research lab"]')
    if (enterLab) enterLab.click()
    else path.find(button => button.textContent === 'Research company')?.click()
    return false
  })()`))
  await evaluate(`document.querySelector('.organization-places summary').click()`)
  await evaluate(`[...document.querySelectorAll('.organization-places nav button')].find(button => button.textContent.startsWith(${JSON.stringify(author.name)})).click()`)
  const activity = await waitFor('the selected agent report without opening advanced controls', () => evaluate(`(() => { const card = document.querySelector('[aria-label="Selected agent activity"]');return card?.querySelector('pre')?.textContent ? card.textContent : null })()`))
  assert(activity.includes(author.name));assert(activity.includes('Captured rules from revision 1'))
  assert.equal(await evaluate(`document.querySelector('.organization-advanced-controls').hidden`), true)
  await evaluate(`document.querySelector('[aria-label="Selected agent activity"]').scrollIntoView({ block: 'center' })`)
  await writeFile(join(evidence, 'selected-agent-activity.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))

  const calls = modelRequests() - before;assert.equal(calls, 5)
  return { userRequests: 1, personalPlanningCalls: 1, builderCalls: 2, canceledBuilderCalls: 1, agentCalls: 2, modelCalls: calls, pinnedSource: true, pauseBeforeAdmission: true, resumedConstructionTracked: true, backgroundProgressWithoutOpenChat: true, actualKernelComplete: true, auditVerified: true, reopenedComplete: true, selectedAgentReport: true, simulatedModel: true }
}
