import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import test from 'node:test'
import { AssistantWorkCard } from '../src/ui/AssistantWork.js'
import type { WorkSummary } from '../src/shared/assistant-work.js'
const base: WorkSummary = { id: '00000000-0000-4000-8000-000000000001', title: 'Configure and run', sessionId: '00000000-0000-4000-8000-000000000002', societyId: 'world', launch: { kind: 'workflow', target: 'lab' }, state: 'constructing', checkpoint: 'build', createdAt: '', updatedAt: '' }
const render = (work: WorkSummary) => renderToStaticMarkup(createElement(AssistantWorkCard, { work, control: async () => {} }))
test('Request cards expose stage controls without displaying internal IDs or claiming execution approval', () => {
  const active = render(base);assert.match(active, /Pause request/);assert.match(active, /Cancel request/);assert.match(active, /not started/);assert(!active.includes(base.id))
  const blocked = render({ ...base, state: 'blocked', checkpoint: 'launch', error: '<script>unsafe</script>' })
  assert.match(blocked, /Continue with current saved rules/);assert(!blocked.includes('<script>'));assert(blocked.includes('&lt;script&gt;'))
  const complete = render({ ...base, state: 'complete', checkpoint: 'execution', execution: { state: 'complete', verdict: 'inconclusive', revision: 1, bindingHash: '0'.repeat(64) } })
  assert.match(complete, /Finished executing/);assert.match(complete, /inconclusive/);assert.match(complete, /does not mean approval/)
  assert.doesNotMatch(complete, /Pause request|Cancel request|Continue request/)
})
