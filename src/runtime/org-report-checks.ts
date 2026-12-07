import { SaxesParser } from 'saxes'
import { z } from 'zod'
import { junitPolicySchema, sarifPolicySchema } from '../kernel/events.js'
import { identifier } from '../kernel/spec.js'

export const junitCheck = junitPolicySchema.extend({
  id: identifier, kind: z.literal('junit-tests'), maximumFailed: junitPolicySchema.shape.maximumFailed.default(0),
})
export const sarifCheck = sarifPolicySchema.extend({
  id: identifier, kind: z.literal('sarif-findings'), maximumErrors: sarifPolicySchema.shape.maximumErrors.default(0),
  maximumWarnings: sarifPolicySchema.shape.maximumWarnings.default(0),
})

const sarifReport = z.object({
  version: z.literal('2.1.0'),
  runs: z.array(z.object({
    tool: z.object({ driver: z.object({ name: z.string().trim().min(1).max(256), rules: z.array(z.object({ id: z.string().min(1), defaultConfiguration: z.object({ level: z.enum(['none', 'note', 'warning', 'error']).optional() }).optional() })).max(100000).default([]) }), extensions: z.array(z.unknown()).optional() }),
    invocations: z.array(z.object({ executionSuccessful: z.boolean() })).max(1024).default([]),
    results: z.array(z.object({ level: z.enum(['none', 'note', 'warning', 'error']).optional(), ruleId: z.string().optional(), ruleIndex: z.number().int().min(0).optional(), rule: z.unknown().optional() })).max(100_000).default([]),
  })).min(1).max(1024),
})

/** Inspect actual testcase outcomes rather than trusting reported aggregate counters. */
export function readJUnit(text: string) {
  const parser = new SaxesParser({ xmlns: false })
  const totals = { tests: 0, failures: 0, errors: 0, skipped: 0 }
  const tags: { name: string; before?: typeof totals }[] = []
  let active: { failed: boolean; errored: boolean; skipped: boolean } | undefined
  parser.on('doctype', () => { throw new Error('JUnit evidence cannot contain a document type.') })
  parser.on('opentag', tag => {
    if (tags.length >= 128) throw new Error('The JUnit report exceeds the nesting limit.')
    const parent = tags.at(-1)?.name
    if (!parent && tag.name !== 'testsuite' && tag.name !== 'testsuites') throw new Error('Expected a JUnit report root.')
    if ((tag.name === 'testsuites' && parent) || (tag.name === 'testsuite' && parent && parent !== 'testsuite' && parent !== 'testsuites')) {
      throw new Error('Unexpected JUnit suite nesting.')
    }
    if (tag.name === 'testcase') {
      if (active || (parent !== 'testsuite' && parent !== 'testsuites')) throw new Error('A JUnit testcase must belong to a report suite.')
      active = { failed: false, errored: false, skipped: false }
    } else if (parent === 'testcase' && active) {
      if (tag.name === 'failure') active.failed = true
      if (tag.name === 'error') active.errored = true
      if (tag.name === 'skipped') active.skipped = true
    }
    tags.push({ name: tag.name, before: tag.name === 'testsuites' || tag.name === 'testsuite' ? { ...totals } : undefined })
  })
  parser.on('closetag', tag => {
    const frame = tags.pop()
    if (tag.name === 'testcase' && active) {
      totals.tests++
      if (Number(active.failed) + Number(active.errored) + Number(active.skipped) > 1) throw new Error('A JUnit testcase has incompatible outcomes.')
      totals.failures += Number(active.failed)
      totals.errors += Number(active.errored)
      totals.skipped += Number(active.skipped)
      active = undefined
      if (totals.tests > 100_000) throw new Error('The JUnit report exceeds the testcase limit.')
    }
    if (frame?.before) for (const key of Object.keys(totals) as (keyof typeof totals)[]) {
      const declared = tag.attributes[key]
      if (declared !== undefined && (!/^\d+$/.test(declared) || Number(declared) !== totals[key] - frame.before[key])) {
        throw new Error('JUnit suite counters disagree with its testcase records.')
      }
    }
  })
  parser.write(text).close()
  return { ...totals, executed: totals.tests - totals.skipped, failed: totals.failures + totals.errors }
}

export function readSarif(text: string) {
  const report = sarifReport.parse(JSON.parse(text))
  let warnings = 0
  let errors = 0
  let failedInvocations = 0
  for (const run of report.runs) {
    failedInvocations += run.invocations.filter(invocation => !invocation.executionSuccessful).length
    const rules = run.tool.driver.rules
    if (new Set(rules.map(rule => rule.id)).size !== rules.length) throw new Error('SARIF driver rule IDs must be unique.')
    for (const result of run.results) {
      if (!result.level && (run.tool.extensions?.length || result.rule)) throw new Error('Implicit severity from SARIF extension rules is not supported. Supply explicit result levels.')
      const rule = result.ruleIndex !== undefined ? rules[result.ruleIndex] : rules.find(rule => rule.id === result.ruleId)
      if (result.ruleIndex !== undefined && (!rule || result.ruleId && rule.id !== result.ruleId)) throw new Error('The SARIF result references an inconsistent rule.')
      const level = result.level ?? rule?.defaultConfiguration?.level ?? 'warning'
      errors += Number(level === 'error')
      warnings += Number(level === 'warning')
    }
  }
  return { runs: report.runs.length, errors, warnings, failedInvocations }
}
