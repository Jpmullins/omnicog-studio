import assert from 'node:assert/strict'
import { makeRecord } from "@omnicog/core/kernel/journal"
import { hashJson } from "@omnicog/core/kernel/canonical"
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { AuditDocument } from "@omnicog/core/runtime/audit-document"
import { AuditReviews } from '../src/desktop/audit-review.js'
import { auditPageSize, auditReviewCommand } from "@omnicog/core/shared/audit-review"
import { makeAuditDocument } from './helpers/audit-document.js'

test('Readable audit history preserves actual agent reports, human rulings and exact sources with bounded pages and search', async () => {
  const saved = await makeAuditDocument(), document = new AuditDocument(saved.text, saved.hash)
  const summary = document.summary();assert.equal(summary.units.length, 1);assert.equal(summary.units[0].decision, 'inconclusive')
  const first = document.detail('review', 0, '')
  assert.equal(first.entries.length, auditPageSize);assert(first.pages > 1);assert.match(first.sourceText, /<script>/)
  const all = Array.from({ length: first.pages }, (_, page) => document.detail('review', page, '').entries).flat()
  assert.equal(new Set(all.map(entry => entry.sequence)).size, all.length)
  assert.equal(all.filter(entry => entry.kind === 'report').length, 24)
  const ruling = all.find(entry => entry.kind === 'ruling')!
  assert.equal(ruling.person, 'fixture-human');assert.match(ruling.text, /recorded human ruling/)
  const filtered = document.detail('review', 999, 'needle')
  assert.equal(filtered.page, 0);assert.equal(filtered.matched, 1);assert.match(filtered.entries[0].text, /<img/)
  assert.equal(document.detail('review', 0, 'not-in-this-document').matched, 0)
  assert.throws(() => document.detail('another-document', 0, ''), /Choose a step/)
})
test('The desktop review worker validates before returning summaries and releases replaced or closed documents', async () => {
  const saved = await makeAuditDocument(2), reviews = new AuditReviews()
  try {
    const firstId = randomUUID(), secondId = randomUUID()
    const pending = reviews.command({ type: 'open', id: firstId, text: saved.text })
    const current = reviews.command({ type: 'open', id: secondId, text: saved.text, expectedHash: saved.hash })
    assert.equal((await pending).canceled, true)
    assert.equal((await current).summary!.hash, saved.hash)
    await reviews.command({ type: 'close', id: firstId })
    const detail = await reviews.command({ type: 'detail', id: secondId, stepId: 'review', page: 0, query: 'fixture-human' })
    assert.equal(detail.detail!.entries.length, 1);assert.equal(detail.detail!.entries[0].kind, 'ruling')
    await reviews.command({ type: 'close', id: secondId })
    await assert.rejects(reviews.command({ type: 'detail', id: secondId, stepId: 'review' }), /closed/)
    const wrongId = randomUUID()
    await assert.rejects(reviews.command({ type: 'open', id: wrongId, text: saved.text, expectedHash: '0'.repeat(64) }), /separately pinned/)
    await assert.rejects(reviews.command({ type: 'detail', id: wrongId, stepId: 'review' }), /closed/)
  } finally { reviews.close() }
})
test('Malformed or altered audit files never acquire a readable verified summary or expose a previous document', async () => {
  const saved = await makeAuditDocument(1), reviews = new AuditReviews()
  try {
    const id = randomUUID();await reviews.command({ type: 'open', id, text: saved.text })
    const altered = JSON.parse(saved.text);altered.payload.units[0].artifactText = 'Altered source'
    await assert.rejects(reviews.command({ type: 'open', id: randomUUID(), text: JSON.stringify(altered) }), /hash does not match/)
    await assert.rejects(reviews.command({ type: 'detail', id, stepId: 'review' }), /closed/)
    await assert.rejects(reviews.command({ type: 'open', id: randomUUID(), text: 'not json' }), /not valid JSON/)
    assert.equal(auditReviewCommand.safeParse({ type: 'open', id: randomUUID(), path: '/private/file' }).success, false)
  } finally { reviews.close() }
})
test('Legacy submitted-report events and metered completion events produce the same readable reports and rulings', async () => {
  const saved = await makeAuditDocument(2), legacy = JSON.parse(saved.text), unit = legacy.payload.units[0]
  const reservations = new Map<string, string>(), expanded: any[] = []
  for (const record of unit.records) {
    const event = record.event
    if (event.type === 'budget.reserved') reservations.set(event.id, event.role)
    if (event.type === 'inference.completed' && event.result.kind === 'report') {
      expanded.push({ ...record, id: record.id + '-settlement', event: { type: 'budget.settled', id: event.id, usage: event.usage, accounting: event.accounting } })
      expanded.push({ ...record, event: { type: 'role.submitted', role: reservations.get(event.id), submission: event.result.submission } })
    } else expanded.push(record)
  }
  let previous: string | null = null
  unit.records = expanded.map((record, index) => { const { hash: _hash, ...payload } = record;const result = makeRecord({ ...payload, sequence: index + 1, previous });previous = result.hash;return result })
  unit.head = previous;legacy.hash = hashJson(legacy.payload)
  const current = new AuditDocument(saved.text).detail('review', 0, ''), old = new AuditDocument(JSON.stringify(legacy)).detail('review', 0, '')
  assert.deepEqual(old.entries.map(entry => [entry.kind, entry.person, entry.text]), current.entries.map(entry => [entry.kind, entry.person, entry.text]))
})
