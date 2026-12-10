import assert from 'node:assert/strict'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { hashJson } from "../build/src/kernel/canonical.js"
import { adaptiveFixture } from '../build/tests/helpers/adaptive-fixture.js'

export async function verifyAdaptiveConfiguration({ evaluate, cdp, waitFor, evidence, root, downloads, modelRequests }) {
  const fixture = adaptiveFixture('package-adaptive', 40, true), beforeCalls = modelRequests()
  const text = JSON.stringify(fixture.input), path = join(root, 'synthetic-adaptive-input.json')
  assert(Buffer.byteLength(text) > 600000, 'This fixture must exercise the bounded adaptive endpoint rather than the ordinary request limit')
  await writeFile(path, text)
  const corrupt = structuredClone(fixture.input);corrupt.rules[0].compilation.planHash = '0'.repeat(64)
  const corruptPath = join(root, 'invalid-adaptive-input.json');await writeFile(corruptPath, JSON.stringify(corrupt))
  await evaluate(`window.merocosm.society({ type: 'create', society: ${JSON.stringify(fixture.society)} })`)
  await waitFor('the adaptive organization option', () => evaluate(`[...document.querySelectorAll('select')].some(select => [...select.options].some(option => option.value === 'adaptive-fixture'))`))
  await evaluate(`(() => { const select = [...document.querySelectorAll('select')].find(select => [...select.options].some(option => option.value === 'adaptive-fixture'));select.value = 'adaptive-fixture';select.dispatchEvent(new Event('change', { bubbles: true })) })()`)
  await waitFor('the saved adaptive world', () => evaluate(`document.querySelector('.organization-heading h1')?.textContent === 'Synthetic adaptive fixture'`))
  await evaluate(`document.querySelector('.organization-toolbar input').focus()`);await cdp('Input.insertText', { text: 'Calibration lab' })
  await waitFor('the calibration lab search result', () => evaluate(`(() => { const button = [...document.querySelectorAll('.organization-search-results button')].find(button => button.textContent.includes('Calibration lab'));if (!button) return false;button.click();return true })()`))
  await evaluate(`(() => { const button = document.querySelector('button[aria-controls="organization-advanced-controls"]');if (button.getAttribute('aria-expanded') !== 'true') button.click() })()`)
  await waitFor('the inspected adaptive controls', () => evaluate(`(() => { const section = document.querySelector('[aria-label="Adaptive decision rules"]');if (!section) return false;section.open = true;return section.textContent.includes('Adaptive changes are off') })()`))
  await evaluate(`[...document.querySelectorAll('[aria-label="Adaptive decision rules"] button')].find(button => button.textContent === 'Export this unit’s charter').click()`)
  const charter = await waitFor('the exported actual unit charter', async () => (await readdir(downloads)).find(name => name.endsWith('.merocosm-charter.json')))
  assert.equal(hashJson(JSON.parse(await readFile(join(downloads, charter), 'utf8'))), hashJson(fixture.initial))
  async function chooseFile(value) {
    const document = await cdp('DOM.getDocument'), input = await cdp('DOM.querySelector', { nodeId: document.root.nodeId, selector: 'input[aria-label="Adaptive calibration file"]' })
    assert(input.nodeId);await cdp('DOM.setFileInputFiles', { nodeId: input.nodeId, files: [value] })
  }
  await chooseFile(path)
  await waitFor('a valid large adaptive file checked in the packaged worker', () => evaluate(`document.querySelector('[data-adaptive-plan]')?.dataset.adaptivePlan === ${JSON.stringify(hashJson(fixture.input))}`))
  const untouched = await evaluate(`window.merocosm.society({ type: 'read', id: 'adaptive-fixture' })`)
  assert.equal(untouched.society.revision, 0);assert.equal(untouched.society.nodes.find(node => node.id === 'lab').kernel.reorganization, undefined);assert.equal(untouched.executions.length, 0)
  const previewText = await evaluate(`document.querySelector('[aria-label="Adaptive decision rules"]').textContent`)
  assert(previewText.includes('1 approve and 1 reject'));assert(previewText.includes('40 candidate charters'))
  assert(previewText.includes('does not authenticate an experiment'));assert(previewText.includes('10000'))
  await chooseFile(corruptPath)
  await waitFor('a rejected file with no stale valid plan', () => evaluate(`document.querySelector('[aria-label="Adaptive decision rules"]')?.textContent.includes('This plan cannot be enabled here') && !document.querySelector('[data-adaptive-plan]')`))
  assert.equal(await evaluate(`[...document.querySelectorAll('[aria-label="Adaptive decision rules"] button')].find(button => button.textContent === 'Use this plan for new unit decisions').disabled`), true)
  async function applyFile() {
    await chooseFile(path)
    await waitFor('the inspected adaptive input ready to apply', () => evaluate(`(() => { const button = [...document.querySelectorAll('[aria-label="Adaptive decision rules"] button')].find(button => button.textContent === 'Use this plan for new unit decisions');return button && !button.disabled })()`))
    await evaluate(`[...document.querySelectorAll('[aria-label="Adaptive decision rules"] button')].find(button => button.textContent === 'Use this plan for new unit decisions').click()`)
    return waitFor('the adaptive input saved with the safety gate intact', () => evaluate(`(async () => { const result = await window.merocosm.society({ type: 'read', id: 'adaptive-fixture' }), node = result.society.nodes.find(node => node.id === 'lab');return node.kernel?.reorganization && node.kernel.safetyGate ? result.society.revision : null })()`))
  }
  assert.equal(await applyFile(), 1)
  await waitFor('the saved plan checked after applying', () => evaluate(`document.querySelector('[data-adaptive-plan]') && [...document.querySelectorAll('[aria-label="Adaptive decision rules"] button')].some(button => button.textContent === 'Turn off adaptive changes' && !button.disabled)`))
  await evaluate(`[...document.querySelectorAll('[aria-label="Adaptive decision rules"] button')].find(button => button.textContent === 'Download saved adaptive input').click()`)
  const saved = await waitFor('the saved adaptive input download', async () => (await readdir(downloads)).find(name => name.endsWith('.merocosm-adaptive.json')))
  assert.equal(hashJson(JSON.parse(await readFile(join(downloads, saved), 'utf8'))), hashJson(fixture.input))
  await evaluate(`document.querySelector('[aria-label="Adaptive decision rules"] details').open = true;document.querySelector('[data-adaptive-plan]').scrollIntoView({ block: 'center' })`)
  await writeFile(join(evidence, 'adaptive-plan-review.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  await evaluate(`[...document.querySelectorAll('[aria-label="Adaptive decision rules"] button')].find(button => button.textContent === 'Turn off adaptive changes').click()`)
  await waitFor('the saved adaptive plan disabled through its actual control', () => evaluate(`(async () => { const result = await window.merocosm.society({ type: 'read', id: 'adaptive-fixture' });return result.society.revision === 2 && !result.society.nodes.find(node => node.id === 'lab').kernel.reorganization })()`))
  assert.equal(await applyFile(), 3)
  const analysis = await evaluate(`(async () => {
    const chat = (await window.merocosm.assistant({ type: 'create', organization: { id: 'adaptive-fixture', focusId: 'lab' } })).session
    const result = await window.merocosm.assistant({ type: 'send', id: chat.id, providerId: 'package-adaptive', text: 'Adaptive inspection trial: inspect the saved adaptive rules and their limits without editing or running agents.' })
    const change = result.session.messages.findLast(message => message.organizationChange)?.organizationChange
    return { chatId: chat.id, status: change.status, summary: change.message, adaptive: JSON.parse(change.analysis.details).adaptive }
  })()`)
  assert.equal(analysis.status, 'analyzed');assert.equal(analysis.adaptive.state, 'valid');assert.equal(analysis.adaptive.maximumChanges, 1)
  assert(analysis.summary.includes('not authenticated'))
  await evaluate(`localStorage.setItem('merocosm-assistant-chat', ${JSON.stringify(analysis.chatId)})`)
  await cdp('Page.reload')
  await waitFor('checked adaptive results rendered in the saved conversation', () => evaluate(`document.querySelector('[aria-label="Checked adaptive rules"]')?.textContent.includes('Phase 1 · Drafting')`))
  const card = await evaluate(`document.querySelector('[aria-label="Checked institutional results"]').textContent`)
  assert(card.includes('Phase 2 · Review'));assert(card.includes('Phase 3 · Review'));assert(card.includes('Up to 1 registered automatic changes'))
  assert(card.includes('not observed experiments authenticated by Merocosm'))
  assert(!card.includes('organization has changed'))
  await evaluate(`document.querySelector('[aria-label="Checked institutional results"]').scrollIntoView({ block: 'center' })`)
  await writeFile(join(evidence, 'assistant-checked-rules.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  await evaluate(`(() => { const card = document.querySelector('[aria-label="Checked institutional results"]'), log = card.closest('.assistant-transcript');log.scrollTop += card.getBoundingClientRect().top - log.getBoundingClientRect().top - 8 })()`)
  await writeFile(join(evidence, 'assistant-checked-rules-heading.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  await evaluate(`[...document.querySelectorAll('[aria-label="Checked institutional results"] button')].find(button => button.textContent === 'Show this place in the world').click()`)
  await waitFor('checked result navigation to its actual place', () => evaluate(`document.querySelector('.world-entity h2')?.textContent === 'Calibration lab'`))

  await evaluate(`(async () => {
    const chat = (await window.merocosm.assistant({ type: 'create', organization: { id: 'adaptive-fixture', focusId: 'lab' } })).session
    await window.merocosm.assistant({ type: 'send', id: chat.id, providerId: 'package-adaptive', text: 'Adaptive disable trial: turn off adaptive changes for this lab while preserving its safety gate, people, rules and budgets. Do not start work.' })
  })()`)
  const final = await waitFor('the assistant disabling only adaptive changes', () => evaluate(`(async () => { const result = await window.merocosm.society({ type: 'read', id: 'adaptive-fixture' });return !result.building && result.society.revision === 4 ? result : null })()`))
  assert.equal(final.society.nodes.find(node => node.id === 'lab').kernel.reorganization, undefined)
  assert.equal(final.society.nodes.find(node => node.id === 'lab').kernel.safetyGate, true)
  assert.deepEqual(final.society.nodes, fixture.society.nodes)
  assert.equal(final.executions.length, 0)
  await waitFor('the saved analysis marked historical after an edit', () => evaluate(`document.querySelector('[aria-label="Checked institutional results"]')?.textContent.includes('organization has changed')`))
  const calls = modelRequests() - beforeCalls;assert.equal(calls, 3)
  return { fileBytes: Buffer.byteLength(text), realFileInput: true, boundedWorkerInSignedApp: true, charterExport: true, savedInputExport: true, reviewReadOnly: true, corruptFileClearsPreview: true,
    applyPreservesOtherSettings: true, manualDisable: true, assistantAnalysis: true, readableChatResults: true, historicalResultsLabeled: true, resultNavigation: true, assistantDisable: true, agentExecutions: 0, planningCalls: calls, syntheticCalibration: true }
}
