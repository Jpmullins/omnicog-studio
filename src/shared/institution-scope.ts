import { ancestry } from './society.js'
import type { Society } from './society.js'
import { hashJson } from "@omnicog/core/kernel/canonical"

/** A project builder may change its own subtree, not its containing world,
 * another project, or a world-level authority/communication edge.
 */
export function assertInstitutionScope(before: Society, after: Society, scopeRoot: string, nodeIds: string[], linkIds: string[]) {
  const root = before.nodes.find(node => node.id === scopeRoot), nextRoot = after.nodes.find(node => node.id === scopeRoot)
  if (!root || root.agent || !nextRoot || nextRoot.agent || root.parentId !== nextRoot.parentId || before.name !== after.name) {
    throw new Error('Keep the project root and its world identity. Request a world-level change to move or remove this project.')
  }
  const inside = (graph: Society, id: string) => ancestry(graph, id).some(node => node.id === scopeRoot)
  const original = new Map(before.nodes.map(node => [node.id, node])), updated = new Map(after.nodes.map(node => [node.id, node]))
  for (const id of nodeIds) {
    if (original.has(id) && !inside(before, id) || updated.has(id) && !inside(after, id)) throw new Error('This construction changes a place outside the project. Keep all changes inside its root.')
  }
  for (const id of linkIds) {
    for (const [graph, link] of [[before, before.links.find(link => link.id === id)], [after, after.links.find(link => link.id === id)]] as const) {
      if (link && (!inside(graph, link.from) || !inside(graph, link.to))) throw new Error('Cross-project governance and communication require an explicit world-level request.')
    }
  }
  // An ancestry edit outside the changed subtree could alter its effective rules.
  const path = (graph: Society) => ancestry(graph, scopeRoot).slice(0, -1)
  if (hashJson(path(before)) !== hashJson(path(after))) throw new Error('The enclosing world rules cannot be changed from a project build.')
}
