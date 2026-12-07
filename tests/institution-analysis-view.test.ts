import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import test from 'node:test'
import { InstitutionAnalysis } from '../src/ui/InstitutionAnalysis.js'
import { inspectAdaptiveCharter } from "@omnicog/core/runtime/adaptive-review"
import { savedAdaptiveReview } from "@omnicog/core/shared/adaptive-charter"
import { adaptiveFixture } from './helpers/adaptive-fixture.js'
import { hashJson } from "@omnicog/core/kernel/canonical"

function report() {
  const fixture = adaptiveFixture(), adaptive = inspectAdaptiveCharter({ initial: fixture.initial, input: fixture.input, nodeId: 'lab', name: 'Calibration lab', revision: 4 }).review
  return { nodeId: 'lab', revision: 4, modelHash: hashJson(fixture.input), summary: 'Checked configuration', details: JSON.stringify({ adaptive }) }
}
test('Chat renders actual frozen work and future phases without inventing review rounds or authenticating counts', () => {
  const markup = renderToStaticMarkup(createElement(InstitutionAnalysis, { report: report(), currentRevision: 4 }))
  assert.match(markup, /Checked by Omnicog/);assert.match(markup, /after overall phase 2 · Review phase 1/)
  assert.match(markup, /Phase 1 · Drafting · 1 participant/);assert.match(markup, /Phase 2 · Review · 2 participants/)
  assert.match(markup, /Phase 3 · Review · 2 participants/)
  assert.match(markup, /not observed experiments authenticated by Omnicog/)
  assert.match(markup, /Up to 1 registered automatic changes/)
  assert.doesNotMatch(markup, /second review|two review rounds|organization has changed/)
})
test('Historical chat results are labeled and opening their place requires a focus handler', () => {
  const markup = renderToStaticMarkup(createElement(InstitutionAnalysis, { report: report(), currentRevision: 5, focus() {} }))
  assert.match(markup, /organization has changed/);assert.match(markup, /historical results/)
  assert.match(markup, /Show this place in the world/)
  assert.doesNotMatch(renderToStaticMarkup(createElement(InstitutionAnalysis, { report: report() })), /<button/)
})
test('Malformed, incompatible and oversized saved results retain raw details without a checked adaptive interpretation', () => {
  for (const details of ['{', 'null', '{}', JSON.stringify({ adaptive: { state: 'valid', rules: [] } }), ' '.repeat(1000001)]) assert.equal(savedAdaptiveReview(details), undefined)
  const value = report(), parsed = JSON.parse(value.details);parsed.adaptive.rules[0].targetBudget.inferenceCalls = 'invented';value.details = JSON.stringify(parsed)
  const markup = renderToStaticMarkup(createElement(InstitutionAnalysis, { report: value }))
  assert.doesNotMatch(markup, /aria-label="Checked adaptive rules"/);assert.match(markup, /Full saved analysis/)
  value.details = '<script>alert("x")</script>'
  const escaped = renderToStaticMarkup(createElement(InstitutionAnalysis, { report: value }))
  assert(!escaped.includes('<script>'));assert(escaped.includes('&lt;script&gt;'))
})
test('Invalid saved calibration is presented as unavailable, never enabled', () => {
  const value = report(), parsed = JSON.parse(value.details);parsed.adaptive.state = 'invalid';parsed.adaptive.rules = [];parsed.adaptive.problem = 'Pinned source does not match';value.details = JSON.stringify(parsed)
  const markup = renderToStaticMarkup(createElement(InstitutionAnalysis, { report: value }))
  assert.match(markup, /adaptive changes unavailable/);assert.match(markup, /Pinned source does not match/)
  assert.doesNotMatch(markup, /registered automatic changes/)
})
