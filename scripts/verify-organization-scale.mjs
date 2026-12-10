import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

/** Optional sustained scenario in the packaged desktop integration runner.
 * Uses its existing isolated profile, bridge and browser test connection.
 */
export async function verifyOrganizationScale({ evaluate, cdp, waitFor, evidence }) {
  async function chooseWorld(id, count) {
    await waitFor('the scale organization option', () => evaluate(`[...document.querySelectorAll('select')].some(select => [...select.options].some(option => option.value === ${JSON.stringify(id)}))`))
    await evaluate(`(() => { const select = [...document.querySelectorAll('select')].find(select => [...select.options].some(option => option.value === ${JSON.stringify(id)}));if (!select) throw new Error('Organization selector missing');select.value = ${JSON.stringify(id)};select.dispatchEvent(new Event('change', { bubbles: true })) })()`)
    const stats = await waitFor('the sustained scale world', () => evaluate(`(() => { const value = JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats || '{}');return value.nodes === ${count} && value.samples >= 30 ? value : null })()`))
    await evaluate(`document.querySelector('.organization-map').scrollIntoView({ block: 'center' })`)
    return stats
  }
  async function sample(name, change) {
    await evaluate(`(() => {
      const probe = { started: performance.now(), last: performance.now(), frames: [], stats: [], longTasks: [], hiddenFrames: 0 }
      window.__merocosmScaleProbe = probe
      const tick = now => { probe.frames.push(now - probe.last);probe.last = now;if (document.hidden) probe.hiddenFrames++;probe.frame = requestAnimationFrame(tick) }
      probe.frame = requestAnimationFrame(tick)
      probe.timer = setInterval(() => { const value = document.querySelector('.organization-map')?.dataset.renderStats;if (value) probe.stats.push(JSON.parse(value)) }, 500)
      try { probe.observer = new PerformanceObserver(list => probe.longTasks.push(...list.getEntries().map(entry => entry.duration)));probe.observer.observe({ type: 'longtask', buffered: false }) } catch {}
    })()`)
    const start = Date.now(), changes = []
    for (const index of [1, 2, 3]) {
      const remaining = start + index * 5000 - Date.now();if (remaining > 0) await delay(remaining)
      const at = Date.now();await change(index);changes.push({ index, elapsedMs: Date.now() - start, durationMs: Date.now() - at })
    }
    const remaining = start + 20000 - Date.now();if (remaining > 0) await delay(remaining)
    const raw = await evaluate(`(() => { const probe = window.__merocosmScaleProbe;cancelAnimationFrame(probe.frame);clearInterval(probe.timer);probe.observer?.disconnect();const value = { durationMs: performance.now() - probe.started, frames: probe.frames, stats: probe.stats, longTasks: probe.longTasks, hiddenFrames: probe.hiddenFrames, longTasksSupported: !!probe.observer };delete window.__merocosmScaleProbe;return value })()`)
    await writeFile(join(evidence, 'scale-' + name + '-observations.json'), JSON.stringify(raw, null, 2))
    const frames = [...raw.frames].sort((a, b) => a - b), resources = key => raw.stats.map(stat => stat[key])
    assert(raw.stats.length >= 20 && frames.length >= 60, 'The sustained scenario must actually render and sample')
    assert.equal(raw.hiddenFrames, 0, 'A hidden page cannot establish foreground rendering performance')
    assert(raw.stats.every(stat => stat.detailedAgents <= 24 && stat.detailedPlaces <= 48 && stat.labels <= 16 && stat.textures <= 80))
    const result = { name, durationMs: Math.round(raw.durationMs), frames: frames.length, p50Ms: Math.round(frames[Math.floor(frames.length * .5)]),
      p95Ms: Math.round(frames[Math.floor(frames.length * .95)]), p99Ms: Math.round(frames[Math.floor(frames.length * .99)]), maxFrameMs: Math.round(frames.at(-1)),
      over50Ms: frames.filter(value => value > 50).length, longTasksSupported: raw.longTasksSupported, longTasks: raw.longTasks.length,
      longestTaskMs: Math.round(Math.max(0, ...raw.longTasks)), hiddenFrames: raw.hiddenFrames, changes,
      sceneBuilds: resources('sceneBuilds').at(-1) - resources('sceneBuilds')[0], rendererGenerations: [...new Set(resources('rendererGeneration'))],
      drawCalls: [Math.min(...resources('drawCalls')), Math.max(...resources('drawCalls'))], geometries: [Math.min(...resources('geometries')), Math.max(...resources('geometries'))],
      textures: [Math.min(...resources('textures')), Math.max(...resources('textures'))], first: raw.stats[0], last: raw.stats.at(-1) }
    assert.equal(result.rendererGenerations.length, 1)
    await writeFile(join(evidence, 'scale-' + name + '.json'), JSON.stringify({ summary: result, observations: raw }, null, 2))
    return result
  }
  const phases = []
  await chooseWorld('packaged-large-community', 1000)
  phases.push(await sample('city-metadata', index => evaluate(`(async () => { const state = await window.merocosm.society({ type: 'read', id: 'packaged-large-community' });await window.merocosm.society({ type: 'edit', id: state.society.id, revision: state.society.revision, operations: [{ type: 'setAgentLimits', target: 'unit-1000-company', scope: 'subtree', limits: { maxOutputTokens: ${2048} + ${index} } }] }) })()`)))
  const created = await evaluate(`(async () => {
    const started = performance.now(), id = 'packaged-scale-agents'
    let result = await window.merocosm.society({ type: 'create', society: { version: 1, id, name: 'Sustained agent scale', revision: 0, links: [], nodes: [
      { id: 'root', name: 'Community', kind: 'community', appearance: { landscape: 'bare' }, budget: { inputTokens: 1000000000, outputTokens: 1000000000, inferenceCalls: 100000, toolCalls: 0, costMicros: 0 } }
    ] } })
    // Exercise ordinary bounded authoring requests rather than bypassing the
    // daemon's request-size limit to seed a large definition directly in SQL.
    for (let start = 0; start < 9999; start += 750) result = await window.merocosm.society({ type: 'edit', id, revision: result.society.revision,
      operations: Array.from({ length: Math.min(750, 9999 - start) }, (_, offset) => { const index = start + offset;return { type: 'putNode', node: {
        id: 'scale-' + index, name: 'Scale agent ' + index, parentId: 'root', kind: 'agent', agent: { role: index % 10 === 0 ? 'reviewer' : 'author', providerId: 'package-audit', family: index % 10 === 0 ? 'review' : 'work', instruction: 'Evaluate supplied evidence.' }
      } } }) })
    return { durationMs: Math.round(performance.now() - started), batches: 14, definitions: result.society.nodes.length, executions: result.executions.length }
  })()`)
  assert.equal(created.definitions, 10000);assert.equal(created.executions, 0)
  await chooseWorld('packaged-scale-agents', 9999)
  const metadata = index => evaluate(`(async () => { const state = await window.merocosm.society({ type: 'read', id: 'packaged-scale-agents' });await window.merocosm.society({ type: 'edit', id: state.society.id, revision: state.society.revision, operations: [{ type: 'setAgentLimits', target: 'scale-9998', scope: 'self', limits: { maxInputTokens: 32000 + ${index} } }] }) })()`)
  phases.push(await sample('agent-overview-metadata', metadata))
  await evaluate(`(() => { const input = document.querySelector('.organization-toolbar input');input.focus();input.select() })()`)
  await cdp('Input.insertText', { text: 'Scale agent 9998' })
  await waitFor('the final actual agent search result', () => evaluate(`(() => { const button = [...document.querySelectorAll('.organization-search-results button')].find(button => button.textContent.includes('Scale agent 9998'));if (!button) return false;button.click();return true })()`))
  await waitFor('close detail for the final saved agent', () => evaluate(`(() => { const value = JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats || '{}');return value.selected === 'scale-9998' && value.characterAssets > 0 })()`))
  phases.push(await sample('agent-focus-metadata', index => metadata(index + 3)))
  phases.push(await sample('agent-visual-edits', index => evaluate(`(async () => {
    const state = await window.merocosm.society({ type: 'read', id: 'packaged-scale-agents' }), node = state.society.nodes.find(node => node.id === 'scale-9998')
    const changed = ${index} === 1 ? { ...node, name: 'Scale agent 9998 revised' } : ${index} === 2 ? { ...node, position: { x: 922.5, z: 941.5, floor: 0 } } : { ...node, appearance: { ...node.appearance, character: 'lab-c', skinTone: 'brown' } }
    await window.merocosm.society({ type: 'edit', id: state.society.id, revision: state.society.revision, operations: [{ type: 'putNode', node: changed }] })
  })()`)))
  const saved = await evaluate(`(async () => { const result = await window.merocosm.society({ type: 'read', id: 'packaged-scale-agents' });return { agent: result.society.nodes.find(node => node.id === 'scale-9998'), executions: result.executions.length } })()`)
  assert.equal(saved.agent.name, 'Scale agent 9998 revised');assert.equal(saved.agent.agent.maxInputTokens, 32006);assert.equal(saved.agent.appearance.skinTone, 'brown');assert.equal(saved.executions, 0)
  const beforeDrag = await evaluate(`JSON.parse(document.querySelector('.organization-map').dataset.renderStats)`)
  await evaluate(`(() => {
    const options = document.querySelector('.organization-world-options')
    const scene = [...options.querySelectorAll('button')].find(button => button.textContent.trim() === 'Scene authoring and demos')
    if (scene) { options.querySelector('summary').click(); scene.click() }
  })()`)
  await evaluate(`document.querySelector('.organization-scene-tools > summary').click()`)
  await evaluate(`document.querySelector('.organization-toolbar input[type="checkbox"]').click()`)
  const canvas = await evaluate(`(() => { const rect = document.querySelector('.organization-map canvas').getBoundingClientRect();return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, left: rect.left, top: rect.top, width: rect.width, height: rect.height } })()`)
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: canvas.x, y: canvas.y, button: 'left', buttons: 1, clickCount: 1 })
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: canvas.x + 8, y: canvas.y + 4, buttons: 1 })
  await evaluate(`(async () => { const state = await window.merocosm.society({ type: 'read', id: 'packaged-scale-agents' });await window.merocosm.society({ type: 'edit', id: state.society.id, revision: state.society.revision, operations: [{ type: 'setAgentLimits', target: 'scale-9998', scope: 'self', limits: { maxOutputTokens: 2123 } }] }) })()`)
  await waitFor('the concurrent limit edit visible during the drag', () => evaluate(`document.querySelector('.organization-focus-context')?.textContent.includes('2,123 output tokens')`))
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: canvas.x + 35, y: canvas.y + 16, buttons: 1 })
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: canvas.x + 35, y: canvas.y + 16, button: 'left', buttons: 0, clickCount: 1 })
  const moved = await waitFor('a real moved agent preserving the concurrent limit change', () => evaluate(`(async () => {
    const state = await window.merocosm.society({ type: 'read', id: 'packaged-scale-agents' }), node = state.society.nodes.find(node => node.id === 'scale-9998')
    return node.position && (Math.abs(node.position.x - 922.5) > .1 || Math.abs(node.position.z - 941.5) > .1) && node.agent.maxOutputTokens === 2123 ? { position: node.position, outputLimit: node.agent.maxOutputTokens } : null
  })()`))
  const afterDrag = await waitFor('the moved agent scene without context replacement', () => evaluate(`(() => { const value = JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats || '{}');return value.sceneBuilds > ${beforeDrag.sceneBuilds} ? value : null })()`))
  assert.equal(afterDrag.sceneBuilds, beforeDrag.sceneBuilds + 1);assert.equal(afterDrag.rendererGeneration, beforeDrag.rendererGeneration)
  await evaluate(`document.querySelector('.organization-toolbar input[type="checkbox"]').click()`)
  const orbit = { x: canvas.left + canvas.width * .15, y: canvas.top + canvas.height * .12 }
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', ...orbit, button: 'left', buttons: 1, clickCount: 1 })
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: orbit.x + 40, y: orbit.y + 10, buttons: 1 })
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: orbit.x + 40, y: orbit.y + 10, button: 'left', buttons: 0, clickCount: 1 })
  await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: canvas.x, y: canvas.y, deltaX: 0, deltaY: 80 })
  await evaluate(`[...document.querySelectorAll('.organization-map-controls button')].find(button => button.textContent === 'Focus selected').click()`)
  await waitFor('focus restored after real orbit and zoom gestures', () => evaluate(`(() => { const value = JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats || '{}');return value.selected === 'scale-9998' && value.characterAssets > 0 && value.samples >= 60 })()`))
  const finalView = await evaluate(`JSON.parse(document.querySelector('.organization-map').dataset.renderStats)`)
  assert.equal(finalView.rendererGeneration, beforeDrag.rendererGeneration);assert.equal(finalView.sceneBuilds, afterDrag.sceneBuilds)
  await writeFile(join(evidence, 'scale-focused-agent.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  const result = { sampledSeconds: 80, created, phases, interaction: { actualMouseDrag: true, concurrentLimitPreserved: true, moved, retainedRenderer: true, orbitZoomAndFocus: true }, actualDefinitions: true, actualSavedEdits: true, agentExecutions: 0 }
  await writeFile(join(evidence, 'sustained-scale.json'), JSON.stringify(result, null, 2))
  await chooseWorld('packaged-audit-workflow', 2)
  return result
}
