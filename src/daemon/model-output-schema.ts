/** A transport projection for local grammar backends, never an admission validator.
 * Some vLLM grammar backends reject propertyNames. Preserve value/shape constraints
 * and leave record-key checks to the caller's original Zod validation after generation.
 */
export function localGrammarSchema(schema: object): object {
  const result = structuredClone(schema) as Record<string, unknown>
  result.$schema = 'https://json-schema.org/draft/2020-12/schema'
  function visit(value: unknown) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return
    const node = value as Record<string, unknown>; delete node.propertyNames
    // XGrammar expects modern tuple syntax and can crash on draft-7 items arrays.
    if (Array.isArray(node.items)) { node.prefixItems = node.items; node.items = node.additionalItems ?? true; delete node.additionalItems }
    for (const key of ['properties', 'patternProperties', 'definitions', '$defs', 'dependentSchemas']) {
      const map = node[key]; if (map && typeof map === 'object' && !Array.isArray(map)) for (const child of Object.values(map)) visit(child)
    }
    for (const key of ['items', 'additionalItems', 'additionalProperties', 'unevaluatedProperties', 'unevaluatedItems', 'contains', 'not', 'if', 'then', 'else']) {
      const child = node[key]; if (Array.isArray(child)) child.forEach(visit); else visit(child)
    }
    for (const key of ['allOf', 'anyOf', 'oneOf', 'prefixItems']) { const children = node[key]; if (Array.isArray(children)) children.forEach(visit) }
  }
  visit(result); return result
}
