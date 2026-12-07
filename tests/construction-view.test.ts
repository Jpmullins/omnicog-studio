import test from 'node:test'
import assert from 'node:assert/strict'
import { initialSociety, applySocietyOperations } from '../src/shared/society.js'
import { constructionView } from '../src/shared/construction-view.js'

const initial = initialSociety('Community', 'city')
const graph = applySocietyOperations(initial, [{ type: 'instantiate', parentId: 'community', prefix: 'firm', count: 24, start: 1, columns: 6, gap: 22, origin: { x: 0, z: 0, floor: 0 }, families: 'shared', links: [], nodes: [
  { id: 'company', kind: 'company', name: 'Company {n}', purpose: '' },
  { id: 'team', parentId: 'company', kind: 'team', name: 'Team', purpose: '' },
  { id: 'ada', parentId: 'team', kind: 'agent', name: 'Ada', purpose: '', agent: { role: 'author', providerId: 'local', family: 'research', instruction: 'Check evidence.', maxInputTokens: 32000, maxOutputTokens: 2000, inputMicrosPerMillion: 0, outputMicrosPerMillion: 0 } },
] }])
test('Construction framing follows the common neighborhood of an entire nested batch', () => {
  const changed = graph.nodes.filter(node => node.id !== 'community').map(node => node.id)
  assert.deepEqual(constructionView(graph, changed), { scopeId: 'community', selectedId: 'firm-1-company' })
  assert.deepEqual(constructionView(graph, ['firm-1-team', 'firm-1-ada']), { scopeId: 'firm-1-company', selectedId: 'firm-1-team' })
  assert.deepEqual(constructionView(graph, ['firm-1-ada']), { scopeId: 'firm-1-team', selectedId: 'firm-1-ada' })
  assert.deepEqual(constructionView(graph, ['firm-1-ada', 'firm-24-ada']), { scopeId: 'community', selectedId: 'firm-1-company' })
  assert.deepEqual(constructionView(graph, ['community']), { scopeId: 'community', selectedId: 'community' })
  assert.equal(constructionView(graph, ['removed-node']), undefined)
  assert.equal(constructionView(graph, []), undefined)
})
