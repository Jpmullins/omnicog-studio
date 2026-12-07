import type { Society } from './society.js'

/** Frame the actual common neighborhood of a saved batch, including nested template expansion. */
export function constructionView(society: Society, changedIds: readonly string[]) {
  const byId = new Map(society.nodes.map(node => [node.id, node]))
  const changed = [...new Set(changedIds)].flatMap(id => byId.has(id) ? [byId.get(id)!] : [])
  if (!changed.length) return undefined
  function path(id: string) {
    const result: string[] = [];const seen = new Set<string>();let node = byId.get(id)
    while (node && !seen.has(node.id) && result.length < 33) { seen.add(node.id);result.unshift(node.id);node = node.parentId ? byId.get(node.parentId) : undefined }
    return result
  }
  const paths = changed.map(node => path(node.parentId ?? node.id))
  let shared = paths[0].length
  for (const next of paths.slice(1)) { let index = 0;while (index < shared && next[index] === paths[0][index]) index++;shared = index }
  const scopeId = paths[0][Math.max(0, shared - 1)]
  if (!scopeId) return undefined
  // Select a visible changed branch, so the assistant's context agrees with the framed neighborhood.
  const branches = changed.map(node => { const ancestors = path(node.id);return ancestors[ancestors.indexOf(scopeId) + 1] }).filter(Boolean)
  return { scopeId, selectedId: branches[0] ?? scopeId }
}
