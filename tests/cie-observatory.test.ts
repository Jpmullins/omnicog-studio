import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { WorkbenchSession } from '../src/desktop/workbench-session.js'
import { makeRecord, parseRecord, readJournalLines } from "@omnicog/core/kernel/journal"
import { projectOrganization } from "@omnicog/core/runtime/org-observation"
import { observationAt } from "@omnicog/core/shared/observation"
import type { Observation } from "@omnicog/core/shared/observation"
import { readSwarmRecording } from "@omnicog/core/shared/recording"
import { Institution } from '../src/ui/Institution.js'

const followup = readFileSync(new URL('../../tests/fixtures-cie-followup.jsonl', import.meta.url), 'utf8')

test('The desktop validates and persists institutional journal imports with replay-safe governance state', t => {
  const session = new WorkbenchSession()
  t.after(() => session.close())
  const imported = session.command({ type: 'importJournal', text: followup })
  assert.ok(imported.recording && imported.text)
  const recording = readSwarmRecording(session.command({ type: 'read', id: imported.recording.id }).text!)
  const completed = recording.observation.institution!
  assert.equal(completed.decision?.verdict, 'approved')
  assert.ok(completed.memory[0]?.predicate === 'csv-integer-total')
  assert.equal(completed.memory[0].value, '42')
  assert.equal(completed.evidence[0].finding, 'supports')
  assert.deepEqual(completed.citations?.map(citation => [citation.sequence, citation.disposition, citation.evidence]), [
    [4, 'claim', ['independent-total']], [8, 'approve', ['independent-total']], [9, 'approve', ['independent-total']],
  ])
  assert.equal(completed.spending.at(-1)?.total.inferenceCalls, 3)
  assert.ok(completed.phases.every(phase => phase.closedAt !== undefined))
  const earlier = observationAt(recording.observation, completed.startedAt).institution!
  assert.equal(earlier.decision, undefined)
  assert.equal(earlier.phases[1].openedAt, undefined)
  assert.equal(earlier.spending.at(-1)?.total.inferenceCalls, 0)
  assert.deepEqual(earlier.citations, [])
  assert.ok(earlier.memory[0]?.predicate === 'csv-integer-total')
  assert.equal(earlier.memory[0].value, '42')
  const afterDraft = observationAt(recording.observation, completed.citations![0].at)
  assert.deepEqual(afterDraft.institution?.citations?.map(item => item.phase), ['draft'])
  const render = (displayed: Observation) => renderToStaticMarkup(createElement(Institution, {
    history: recording.observation, displayed, position: { cursor: null, seek() {} },
  }))
  const markup = render(recording.observation)
  const link = /href="#([^"]+-receipt-independent-total)"/.exec(markup)
  assert.ok(link && markup.includes(`id="${link[1]}"`))
  assert.match(markup, /aria-label="Submissions citing this receipt"/)
  assert.doesNotMatch(render(afterDraft), /event 8|event 9|Decision evidence/)
  const withBrowserMemory = structuredClone(recording.observation)
  const priorFact = completed.memory[0]
  const browserRun = '4734480846422016'
  withBrowserMemory.institution!.memory = [{
    id: priorFact.id, subject: priorFact.subject, artifact: priorFact.artifact, journalHead: priorFact.journalHead,
    sourceHash: priorFact.sourceHash, predicate: 'wpt-handoff-citation',
    scope: { browser: 'safari', path: '/css/css-grid/layout.html', revision: 'a'.repeat(40), run: browserRun }, nonpassing: 2,
  }]
  const browserMarkup = render(withBrowserMemory)
  assert.match(browserMarkup, /safari · 2 nonpassing/)
  assert.ok(browserMarkup.includes(browserRun) && browserMarkup.includes('/css/css-grid/layout.html'))
  session.command({ type: 'location', location: {
    page: 'swarms', selected: imported.recording.id, tab: 'institution', cursor: completed.startedAt,
    lane: '', board: false, conversation: false, browser: false,
  } })
  assert.equal(session.command({ type: 'status' }).session?.location?.tab, 'institution')
})

test('The desktop refuses to import an altered institutional journal', t => {
  const session = new WorkbenchSession()
  t.after(() => session.close())
  const tampered = followup.replace('the total of value is 43', 'the total of value is 44')
  assert.notEqual(tampered, followup)
  assert.throws(() => session.command({ type: 'importJournal', text: tampered }), /hash does not match/)
  assert.equal(session.command({ type: 'status' }).session?.recordings.length, 0)
})

test('Institution replay shows a canceled docket only from the cancellation cursor onward', () => {
  const source = readFileSync(new URL('../../tests/fixtures-cie-flawed.jsonl', import.meta.url), 'utf8')
  let previous: string | null = null
  const records = [...readJournalLines(source)].map(input => {
    const { event, hash: _hash, ...rest } = parseRecord(input)
    if (event.type === 'run.opened') event.spec.adjudication.humanReview = 'counterexample'
    const record = makeRecord({ ...rest, previous, event })
    previous = record.hash
    return record
  })
  const last = records.at(-1)!
  const canceled = makeRecord({ version: 1, id: 'cancel-docket', run: last.run, sequence: last.sequence + 1, at: last.at + 1,
    previous: last.hash, event: { type: 'run.canceled', reason: 'The review request was withdrawn.' } })
  const projection = projectOrganization([...records, canceled], canceled.hash)
  assert.equal(projection.institution?.docket?.canceledAt, canceled.at)
  assert.equal(projection.institution?.decision, undefined)
  const earlier = observationAt(projection, last.at).institution
  assert.ok(earlier?.docket)
  assert.equal(earlier.docket.canceledAt, undefined)
  assert.equal(observationAt(projection, canceled.at).institution?.docket?.canceledAt, canceled.at)
})
