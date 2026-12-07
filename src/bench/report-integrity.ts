import assert from 'node:assert/strict'

export function checkAnalysis(actual: unknown, expected: unknown, path: string) {
  if (typeof expected === 'number' && !Number.isInteger(expected)) {
    assert.ok(typeof actual === 'number' && Math.abs(actual - expected) <= 1e-12, path + ' differs from replay.')
  } else if (expected !== null && typeof expected === 'object') {
    assert.ok(actual !== null && typeof actual === 'object' && Array.isArray(actual) === Array.isArray(expected), path + ' differs from replay.')
    const record = actual as Record<string, unknown>
    const fields = Object.entries(expected).filter(([, value]) => value !== undefined)
    assert.equal(Object.values(record).filter(value => value !== undefined).length, fields.length, path + ' fields differ from replay.')
    for (const [key, value] of fields) {
      assert.ok(Object.hasOwn(record, key), path + ' is missing ' + key + '.')
      checkAnalysis(record[key], value, path + '.' + key)
    }
  } else assert.equal(actual, expected, path + ' differs from replay.')
}
