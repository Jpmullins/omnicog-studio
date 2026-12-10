import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function verifyConcurrentActivity({ evaluate, cdp, waitFor, evidence, modelRequests }) {
  const before = modelRequests()
  const society = { version: 1, id: 'concurrent-activity', name: 'Concurrent teams', revision: 0, links: [], nodes: [
    { id: 'company', name: 'Two-team company', kind: 'company', budget: { inputTokens: 200000, outputTokens: 20000, inferenceCalls: 20, toolCalls: 0, costMicros: 0 } },
    ...['east', 'west'].flatMap(side => [{ id: side, parentId: 'company', name: side + ' lab', kind: 'team' },
      ...['author', 'reviewer'].map(role => ({ id: side + '-' + role, parentId: side, name: side + ' ' + role, kind: 'agent', agent: { role, providerId: 'package-audit', family: side + '-' + role, maxInputTokens: 12000, maxOutputTokens: 512, instruction: '[concurrent-map] Wait for the supplied source.' } }))])
  ] }
  await evaluate(`window.merocosm.society({ type: 'create', society: ${JSON.stringify(society)} })`)
  const runs = await evaluate(`(async () => { const runs = [];for (const target of ['east', 'west']) { const result = await window.merocosm.society({ type: 'launch', id: 'concurrent-activity', revision: 0, target, objective: 'Inspect the source', artifactText: 'value\\n42', checks: [], concurrency: 1, budget: { inputTokens: 50000, outputTokens: 5000, inferenceCalls: 4, toolCalls: 0, costMicros: 0 } });runs.push(result.executions[0].id) }return runs })()`)
  try {
    await waitFor('both actual kernels waiting on independent model requests', () => evaluate(`(async () => { const result = await window.merocosm.society({ type: 'read', id: 'concurrent-activity' });return ${JSON.stringify(runs)}.every(id => result.executions.find(run => run.id === id)?.agents.some(agent => agent.state === 'running')) })()`))
    await waitFor('the concurrent institution becoming available in the UI', () => evaluate(`(() => { const select = [...document.querySelectorAll('select')].find(select => [...select.options].some(option => option.value === 'concurrent-activity'));if (!select) return false;select.value = 'concurrent-activity';select.dispatchEvent(new Event('change', { bubbles: true }));return true })()`))
    await waitFor('both team statuses in the world place list', () => evaluate(`(() => { const menu = document.querySelector('.organization-places');if (!menu) return false;menu.open = true;return ['east lab', 'west lab'].every(name => [...menu.querySelectorAll('nav button')].some(button => button.textContent.includes(name) && button.textContent.includes('running'))) })()`))
    await writeFile(join(evidence, 'concurrent-team-activity.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
    await evaluate(`document.querySelector('[aria-label="Enter east lab"]').click()`)
    await waitFor('the first live agent status', () => evaluate(`(() => { const menu = document.querySelector('.organization-places');menu.open = true;return [...menu.querySelectorAll('nav button')].some(button => button.textContent.includes('east author') && button.textContent.includes('running')) })()`))
    await evaluate(`[...document.querySelectorAll('.organization-places nav button')].find(button => button.textContent.startsWith('east author')).click()`)
    await waitFor('selected agent following its own captured run', () => evaluate(`document.querySelector('[aria-label="Selected agent activity"]')?.textContent.includes('running · east lab')`))
    await evaluate(`document.querySelector('[aria-label="Selected agent activity"]').scrollIntoView({ block: 'center' })`)
    await writeFile(join(evidence, 'concurrent-agent-activity.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
    assert.equal(modelRequests() - before, 2)
  } finally {
    for (const runId of runs) await evaluate(`window.merocosm.society({ type: 'control', id: 'concurrent-activity', runId: ${JSON.stringify(runId)}, action: 'pause' })`)
  }
  return { activeKernels: 2, actualAdmissions: true, simulatedHeldModelRequests: 2, parentAndAgentStatuses: true, selectedAgentFollowsCapturedRun: true, modelCalls: modelRequests() - before }
}
