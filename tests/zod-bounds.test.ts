import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
const renderers = ['@a2ui/react', '@a2ui/web_core']
const root = dirname(require.resolve('zod/package.json'))

async function load(path: string, format: 'import' | 'require') {
  return format === 'import' ? import(pathToFileURL(path + '.js').href) : require(path + '.cjs')
}

test('A2UI shares the patched Zod distribution and uses its v3 schema identity', async () => {
  for (const renderer of renderers) {
    const resolver = createRequire(require.resolve(renderer))
    assert.equal(dirname(resolver.resolve('zod/package.json')), root)
  }
  const { CommonSchemas } = await import('@a2ui/web_core/v1_0')
  const { z } = await import('zod/v3')
  assert.ok(CommonSchemas.ComponentId instanceof z.ZodType)
  assert.ok(CommonSchemas.ChildList instanceof z.ZodType)
  assert.equal(CommonSchemas.ComponentId.parse('component-1'), 'component-1')
})

test('Both Zod v3 entry points reject declared upper bounds before visiting items', async () => {
  for (const format of ['import', 'require'] as const) {
    const { z } = await load(join(root, 'v3', 'index'), format) as typeof import('zod/v3')
    let visits = 0
    const item = z.string().transform(value => { visits += 1; return value.toUpperCase() })
    const label = 'via ' + format
    const schemas = [
      { schema: z.array(item).max(1), value: ['a', 'b'] },
      { schema: z.array(item).length(1), value: ['a', 'b'] },
      { schema: z.set(item).size(1), value: new Set(['a', 'b']) },
    ]
    for (const { schema, value } of schemas) {
      const result = schema.safeParse(value)
      assert.deepEqual(result.error?.issues.map(issue => issue.code), ['too_big'], label)
      const asyncResult = await schema.safeParseAsync(value)
      assert.deepEqual(asyncResult.error?.issues.map(issue => issue.code), ['too_big'], label)
      assert.equal(visits, 0, label)
    }
    assert.deepEqual(z.array(item).length(1).parse(['a']), ['A'], label)
    assert.deepEqual(z.set(item).size(1).parse(new Set(['b'])), new Set(['B']), label)
    assert.equal(visits, 2, label)
  }
})

test('Both Zod v4 entry points reject oversized collections and preserve conditional and ordered checks', async () => {
  for (const format of ['import', 'require'] as const) {
    const { z } = await load(join(root, 'v4', 'index'), format) as typeof import('zod/v4')
    let visits = 0
    const item = z.string().transform(value => { visits += 1; return value.toUpperCase() })
    const label = 'via ' + format
    const schemas = [
      { schema: z.array(item).max(1), value: ['a', 'b'] },
      { schema: z.array(item).length(1), value: ['a', 'b'] },
      { schema: z.set(item).size(1), value: new Set(['a', 'b']) },
      { schema: z.map(item, item).check(z.maxSize(1)), value: new Map([['a', 'b'], ['c', 'd']]) },
    ]
    for (const { schema, value } of schemas) {
      assert.deepEqual(schema.safeParse(value).error?.issues.map(issue => issue.code), ['too_big'], label)
      assert.deepEqual((await schema.safeParseAsync(value)).error?.issues.map(issue => issue.code), ['too_big'], label)
      assert.equal(visits, 0, label)
    }
    const conditionalCheck = z.maxLength(1)
    conditionalCheck._zod.def.when = () => false
    const conditional = z.array(item).check(conditionalCheck)
    assert.deepEqual(conditional.parse(['a', 'b']), ['A', 'B'], label)
    const trimThenCheck = z.array(item).check(z.overwrite(values => values.slice(0, 1)), z.maxLength(1))
    assert.deepEqual(trimThenCheck.parse(['a', 'b']), ['A'], label)
    assert.deepEqual(z.map(item, item).check(z.maxSize(1)).parse(new Map([['a', 'b']])), new Map([['A', 'B']]), label)
    assert.equal(visits, 6, label)
  }
})
