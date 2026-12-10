import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
export async function verifyConversationConnections({ evaluate, cdp, waitFor, evidence, modelRequests, noWebGL }) {
  const before = modelRequests()
  const previous = await evaluate(`localStorage.getItem('merocosm-assistant-chat')`)
  assert(previous)
  const text = 'Unsent connected-source review', source = 'Captured notes for this conversation only.'
  // Use the native setter so React receives a real controlled input change.
  await evaluate(`(() => { const input = document.querySelector('.assistant-composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${JSON.stringify(text)});input.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  await evaluate(`[...document.querySelectorAll('.assistant-composer button')].find(button => button.textContent === 'Pin source').click()`)
  await waitFor('the draft source form', () => evaluate(`!!document.querySelector('dialog[open] textarea[name="text"]')`))
  await evaluate(`(() => { const form = document.querySelector('dialog[open] textarea[name="text"]').form;form.elements.name.value = 'Connected draft notes';form.elements.text.value = ${JSON.stringify(source)};form.requestSubmit() })()`)
  await waitFor('the source attached to the current draft', () => evaluate(`document.querySelector('.assistant-composer')?.textContent.includes('Connected draft notes')`))
  await evaluate(`[...document.querySelectorAll('.assistant-sidebar button')].find(button => button.textContent.trim() === 'New conversation').click()`)
  await waitFor('the new conversation without the previous source', () => evaluate(`localStorage.getItem('merocosm-assistant-chat') !== ${JSON.stringify(previous)} && !document.querySelector('.assistant-composer')?.textContent.includes('Connected draft notes')`))
  const fresh = await evaluate(`window.merocosm.assistant({ type: 'read', id: localStorage.getItem('merocosm-assistant-chat') })`)
  assert.equal(fresh.session.draftSources, undefined)
  await evaluate(`(async () => { const previous = (await window.merocosm.assistant({type:'read', id:${JSON.stringify(previous)}})).session;[...document.querySelectorAll('.assistant-sidebar .assistant-session')].find(button => button.textContent === previous.title).click() })()`)
  await waitFor('the original draft source and message restored', () => evaluate(`document.querySelector('.assistant-composer')?.textContent.includes('Connected draft notes') && document.querySelector('.assistant-composer textarea')?.value === ${JSON.stringify(text)}`))
  const saved = await evaluate(`window.merocosm.assistant({ type: 'read', id: ${JSON.stringify(previous)} })`)
  assert.equal(saved.session.draftSources[0].text, source)
  const mapStats = description => waitFor(description, () => evaluate(`(() => {
    const stats = document.querySelector('.organization-map')?.dataset.renderStats
    return stats && JSON.parse(stats)
  })()`))
  await evaluate(`document.querySelector('.organization-map').scrollIntoView({ block: 'center' })`)
  const initial = noWebGL ? await evaluate(`(() => {
    const map = document.querySelector('.organization-map')
    window.packageCheckWorldMap = map
    return !!map && map.textContent.includes('3D is unavailable')
  })()`) : await mapStats('the World renderer ready before opening connection dialogs')
  assert.ok(initial)
  await evaluate(`[...document.querySelectorAll('.assistant-composer button')].find(button => button.textContent.includes('Add Google files')).click()`)
  await waitFor('the in-place Google file dialog', () => evaluate(`!!document.querySelector('dialog[aria-label="Add Google files to this conversation"][open]')`))
  await evaluate(`document.querySelector('dialog[aria-label="Add Google files to this conversation"] > .modal-head button').click()`)
  await evaluate(`[...document.querySelectorAll('.assistant-composer button')].find(button => button.textContent === 'Repository').click()`)
  await waitFor('the in-place repository chooser', () => evaluate(`document.querySelector('dialog[aria-label="Repository for this conversation"]')?.textContent.includes('Choose a repository for this conversation')`))
  await evaluate(`document.querySelector('dialog[aria-label="Repository for this conversation"] > .modal-head button').click()`)
  await waitFor('the repository dialog to close', () => evaluate(`!document.querySelector('dialog[aria-label="Repository for this conversation"][open]')`))
  if (noWebGL) assert.equal(await evaluate(`document.querySelector('.organization-map') === window.packageCheckWorldMap`), true)
  else {
    const final = await mapStats('the World renderer after closing connection dialogs')
    assert.equal(final.rendererGeneration, initial.rendererGeneration);assert.equal(final.sceneBuilds, initial.sceneBuilds)
  }
  assert.equal(await evaluate(`document.querySelector('.assistant-composer textarea').value`), text)
  assert.equal(modelRequests(), before)
  await evaluate(`document.querySelector('.assistant-composer').scrollIntoView({ block: 'center' })`)
  await writeFile(join(evidence, 'conversation-connected-draft.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  return { inPlaceGoogleDialog: true, inPlaceRepositoryDialog: true, draftAndSourceRestoredAcrossChatSwitch: true, sourceScopedToConversation: true, worldAndDraftRetained: true, modelCalls: 0, connectedFileReadTested: false }
}
