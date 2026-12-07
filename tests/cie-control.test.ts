import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { copyFile, cp, lstat, mkdir, mkdtemp, open, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { InstitutionControl } from '../src/shared/institution-client.js'
import { contentHash, hashJson } from "@omnicog/core/kernel/canonical"
import { parseRecord, readJournalLines, replayJournal } from "@omnicog/core/kernel/journal"
import { peerView } from "@omnicog/core/kernel/reducer"
import { orgSpecSchema, zeroUsage } from "@omnicog/core/kernel/spec"
import { calibrationRegistrySchema, calibrationWindow, signCalibrationAudit } from "@omnicog/core/runtime/org-calibration"
import { verifyOrganizationCertificate } from "@omnicog/core/runtime/org-certificate"
import { EvidenceMemory } from "@omnicog/core/runtime/evidence-memory"
import { backupInstitution, restoreInstitution } from "@omnicog/core/runtime/org-backup"
import { controlGrantsSchema, controlRoutesSchema, startOrganizationControl } from "@omnicog/core/runtime/org-control"
import { createOrganizationFork, verifyOrganizationFork } from "@omnicog/core/runtime/org-fork"
import { projectOrganization } from "@omnicog/core/runtime/org-observation"
import { exportInstitutionTrace } from "@omnicog/core/runtime/org-trace"
import { observationAt } from "@omnicog/core/shared/observation"

const token = 'control-plane-token-that-is-long-enough-for-tests'
const file = 'name,value\na,17\nb,25\n'
const plan = {
  artifact: { ref: 'fixture.csv', sha256: contentHash(file) },
  artifactText: file, objective: 'Verify the total of 42.', concurrency: 2,
  checks: [{ id: 'sum', kind: 'csv-integer-total', column: 'value', expected: '42' }],
  spec: {
    version: 1, id: 'research', name: 'Research review',
    roles: [{ id: 'author', kind: 'author' }, { id: 'reviewer', kind: 'reviewer' }]
      .map(role => ({ ...role, name: role.id, model: 'fixture', family: 'fixture', route: 'local', instruction: 'Evaluate the CSV.' })),
    phases: [
      { id: 'draft', kind: 'draft', visibility: 'self-only', participants: ['author'] },
      { id: 'review', kind: 'review', visibility: 'evidence-only', participants: ['reviewer'] },
    ],
    budget: { ...zeroUsage, toolCalls: 1, inferenceCalls: 3, inputTokens: 12288, outputTokens: 768 },
    adjudication: { minimumApprovals: 1, minimumFamilies: 1, requireSupportingEvidence: true },
  },
}

test('The institution web app enables same-origin control without exposing the API or other files', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'omnicog-control-web-'))
  const webDirectory = join(directory, 'dist')
  await mkdir(join(webDirectory, 'assets'), { recursive: true })
  await writeFile(join(webDirectory, 'index.html'), '<html><head></head><body>Omnicog</body></html>')
  await writeFile(join(webDirectory, 'assets', 'index.js'), 'export {};')
  await writeFile(join(webDirectory, 'other.txt'), 'Private file')
  const routes = controlRoutesSchema.parse([{ id: 'local', kind: 'compatible', endpoint: 'http://127.0.0.1:1/v1',
    inputMicrosPerMillion: 0, outputMicrosPerMillion: 0, maxInputTokens: 4096, maxOutputTokens: 256 }])
  const settings = { path: ':memory:', token, port: 0, workers: 1, credentials: {}, routes }
  const api = await startOrganizationControl(settings)
  const web = await startOrganizationControl({ ...settings, webDirectory })
  t.after(async () => {
    await Promise.all([api.close(), web.close()])
    await rm(directory, { recursive: true, force: true })
  })

  const home = await fetch(web.url)
  assert.equal(home.status, 200)
  assert.match(await home.text(), /name="omnicog-institution-service" content="same-origin"/)
  assert.equal((await fetch(web.url + '/assets/index.js')).status, 200)
  assert.equal((await fetch(web.url + '/other.txt')).status, 401)
  assert.equal((await fetch(web.url + '/v1/runs')).status, 401)
  const authorization = 'Bearer ' + token
  const request = (url: string, origin: string) => fetch(url + '/v1/runs', { headers: { authorization, origin } })
  assert.equal((await request(web.url, 'https://example.test')).status, 403)
  assert.equal((await request(api.url, api.url)).status, 403)
  assert.equal((await request(web.url, web.url)).status, 200)
  const browser = new InstitutionControl(web.url)
  assert.deepEqual((await browser.command({ type: 'connect', token })).page, { runs: [], next: null })
  await browser.command({ type: 'disconnect' })
  await assert.rejects(browser.command({ type: 'list' }), /Connect to the institution service first/)
})

test('A replacement control plane fences a late inference from its former owner', { timeout: 12_000 }, async t => {
  let releaseOld!: () => void
  let markOld!: () => void
  const oldInFlight = new Promise<void>(resolve => { markOld = resolve })
  const oldReply = new Promise<void>(resolve => { releaseOld = resolve })
  let calls = 0
  const model = createServer(async (request, response) => {
    const parts = []
    for await (const part of request) parts.push(part)
    const input = JSON.parse(Buffer.concat(parts).toString())
    const first = ++calls === 1
    if (first) { markOld(); await oldReply }
    const draft = input.messages[0].content.includes('kind "claim"')
    const submission = draft ? { kind: 'claim', text: first ? 'Late draft' : 'Replacement draft', evidence: ['sum'] }
      : { kind: 'assessment', verdict: 'approve', text: 'The checked sum is correct.', evidence: ['sum'] }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      id: first ? 'old-reply' : 'replacement-' + calls,
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(submission) } }],
      usage: { prompt_tokens: 40, completion_tokens: 25 },
    }))
  })
  await new Promise<void>(resolve => model.listen(0, '127.0.0.1', resolve))
  const bind = model.address()
  assert.ok(bind && typeof bind !== 'string')
  const dir = await mkdtemp(join(tmpdir(), 'omnicog-control-takeover-'))
  const settings = { path: join(dir, 'runs.sqlite'), token, port: 0, workers: 1, credentials: {},
    routes: controlRoutesSchema.parse([{ id: 'local', kind: 'compatible', endpoint: 'http://127.0.0.1:' + bind.port + '/v1',
      inputMicrosPerMillion: 0, outputMicrosPerMillion: 0, maxInputTokens: 4096, maxOutputTokens: 256 }]),
  }
  const services: Awaited<ReturnType<typeof startOrganizationControl>>[] = []
  t.after(async () => {
    releaseOld()
    await Promise.allSettled(services.map(service => service.close()))
    model.closeAllConnections()
    await new Promise<void>(resolve => model.close(() => resolve()))
    await rm(dir, { recursive: true, force: true })
  })
  const first = await startOrganizationControl(settings)
  services.push(first)
  await assert.rejects(startOrganizationControl(settings), /Another control plane/)

  const request = (service: typeof first, route: string, init: RequestInit = {}) => fetch(service.url + route, {
    ...init, headers: { authorization: 'Bearer ' + token, ...init.headers },
  })
  const submit = (service: typeof first) => request(service, '/v1/runs', {
    method: 'POST', body: JSON.stringify(plan), headers: { 'content-type': 'application/json', 'idempotency-key': 'lease-test' },
  })
  const submitted = await submit(first)
  assert.equal(submitted.status, 202)
  const { id } = await submitted.json()
  const route = '/v1/runs/' + id
  await oldInFlight
  const before = await (await request(first, route)).json()
  assert.equal(before.status, 'running')
  assert.match(before.head, /^[0-9a-f]{64}$/)

  const clock = new DatabaseSync(settings.path)
  try {
    // Move the fixture's service lease past expiry while its separate run lease is alive.
    assert.equal(clock.prepare('UPDATE org_executors SET expires_at = 0 WHERE run_id = ?').run('org-control-plane').changes, 1)
  } finally { clock.close() }
  const replacement = await startOrganizationControl(settings)
  services.push(replacement)
  const recovered = await (await request(replacement, route)).json()
  assert.equal(recovered.status, 'paused')
  assert.equal(recovered.head, before.head)
  const same = await submit(replacement)
  assert.equal(same.status, 200)
  assert.equal((await same.json()).id, id)

  releaseOld()
  await first.closed
  const fenced = await (await request(replacement, route)).json()
  assert.equal(fenced.status, 'paused')
  assert.equal(fenced.head, before.head)
  const resumed = await request(replacement, route + '/resume', { method: 'POST' })
  assert.equal(resumed.status, 202)
  let state = await resumed.json()
  for (let attempt = 0; state.status !== 'complete' && attempt < 100; attempt++) {
    await delay(20)
    state = await (await request(replacement, route)).json()
  }
  assert.equal(state.status, 'complete')
  assert.equal(state.decision.verdict, 'approved')
  assert.equal(calls, 3)
  const journalResponse = await request(replacement, route + '/events?head=' + state.head)
  const archive = [...readJournalLines(await journalResponse.text())].map(parseRecord)
  assert.equal(replayJournal(archive, state.head).state.spent.inferenceCalls, 3)
  assert.ok(archive.some(record => record.event.type === 'budget.settled' && record.event.accounting === 'conservative'))
  const completed = archive.flatMap(record => record.event.type === 'inference.completed' ? [record.event.receipt.providerRequestId] : [])
  assert.deepEqual(completed, ['replacement-2', 'replacement-3'])
})

test('Calibration drift uses the upper hypergeometric tail and spends its error budget across looks', () => {
  const policy = { reference: { clean: { count: 3, errors: 0 }, flawed: { count: 60, errors: 0 } },
    windowSize: 2, alphaBasisPoints: 500, minimumIncreaseBasisPoints: 1000 }
  const small = calibrationWindow(policy, 'clean', 1, 1)
  assert.equal(small.pValue, 2 / 5)
  assert.equal(small.alpha, 0.0125)
  assert.equal(small.triggered, false)
  const multiple = calibrationWindow({ ...policy, windowSize: 4, reference: { ...policy.reference, clean: { count: 5, errors: 2 } } }, 'clean', 1, 2)
  assert.ok(Math.abs(multiple.pValue - (60 + 20 + 1) / 126) < 1e-15)
  const first = calibrationWindow({ ...policy, windowSize: 4 }, 'flawed', 1, 4)
  assert.equal(first.triggered, true)
  assert.ok(Math.abs(first.pValue - 1 / 635_376) < 1e-20)
  const late = calibrationWindow({ ...policy, windowSize: 4 }, 'flawed', 1000, 4)
  assert.equal(late.pValue, first.pValue)
  assert.equal(late.triggered, false)
  assert.equal(calibrationWindow(policy, 'clean', 1, 0).pValue, 1)
})

test('Signed cross-run calibration pauses matched admissions and survives a backup restore', { timeout: 20_000 }, async t => {
  let hold: (() => void) | undefined
  let markInFlight: (() => void) | undefined
  const inFlight = new Promise<void>(resolve => { markInFlight = resolve })
  const model = createServer(async (request, reply) => {
    const pieces = []
    for await (const piece of request) pieces.push(piece)
    const input = JSON.parse(Buffer.concat(pieces).toString())
    const author = input.messages[0].content.includes('kind "claim"')
    if (author && JSON.parse(input.messages[1].content).artifact.ref === 'waiting.csv') {
      await new Promise<void>(resolve => { hold = resolve; markInFlight?.() })
    }
    const report = author ? { kind: 'claim', text: 'The check supports the total.', evidence: ['sum'] }
      : { kind: 'assessment', verdict: 'approve', text: 'The checked sum is correct.', evidence: ['sum'] }
    reply.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(report) } }],
      usage: { prompt_tokens: 40, completion_tokens: 25 },
    }))
  })
  await new Promise<void>(resolve => model.listen(0, '127.0.0.1', resolve))
  t.after(() => { hold?.(); model.closeAllConnections(); model.close() })
  const bind = model.address()
  assert.ok(bind && typeof bind !== 'string')
  const routes = controlRoutesSchema.parse([{ id: 'local', kind: 'compatible', endpoint: 'http://127.0.0.1:' + bind.port + '/v1',
    inputMicrosPerMillion: 0, outputMicrosPerMillion: 0, maxInputTokens: 4096, maxOutputTokens: 256 }])
  const dir = await mkdtemp(join(tmpdir(), 'omnicog-control-calibration-'))
  const auditor = generateKeyPairSync('ed25519')
  const decisionSigner = generateKeyPairSync('ed25519')
  const foreignSigner = generateKeyPairSync('ed25519')
  const calibration = calibrationRegistrySchema.parse({ version: 1, profiles: [{ id: 'release-audit', organization: plan.spec.id,
    specHash: hashJson(orgSpecSchema.parse(plan.spec)), routeHash: hashJson(routes), referenceHash: contentHash('independent reference dataset'),
    reference: { clean: { count: 60, errors: 0 }, flawed: { count: 60, errors: 0 } },
    publicKey: auditor.publicKey.export({ format: 'pem', type: 'spki' }), windowSize: 4, alphaBasisPoints: 500,
    minimumIncreaseBasisPoints: 1000, onDrift: 'pause' }] })
  const settings = { path: join(dir, 'service.sqlite'), routes, calibration, signer: decisionSigner.privateKey,
    token, port: 0, workers: 1, credentials: {
      OMNICOG_CIE_OPERATOR_CALIBRATION_READER: 'calibration-reader-credential-for-fixture',
      OMNICOG_CIE_OPERATOR_CALIBRATION_OTHER: 'different-organization-credential-fixture',
    }, grants: controlGrantsSchema.parse({ version: 1, operators: [
      { id: 'local-reader', organization: plan.spec.id, credentialEnv: 'OMNICOG_CIE_OPERATOR_CALIBRATION_READER', permissions: ['read'] },
      { id: 'other-reader', organization: 'other', credentialEnv: 'OMNICOG_CIE_OPERATOR_CALIBRATION_OTHER', permissions: ['read'] },
    ] }) }
  let service = await startOrganizationControl(settings)
  t.after(async () => { await service.close(); await rm(dir, { recursive: true, force: true }) })
  const call = (path: string, init: RequestInit = {}, credential = token) => fetch(service.url + path, {
    ...init, headers: { authorization: 'Bearer ' + credential, ...init.headers },
  })
  const submit = (config: unknown, key: string) => call('/v1/runs', { method: 'POST', body: JSON.stringify(config),
    headers: { 'content-type': 'application/json', 'idempotency-key': key } })
  const get = async (path: string) => (await call(path)).json()
  const wait = async (run: string, state: string) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const current = await get('/v1/runs/' + run)
      if (current.status === state) return current
      assert.notEqual(current.status, 'failed', current.error)
      await delay(20)
    }
    assert.fail('The run did not reach ' + state)
  }
  const path = '/v1/calibration/release-audit'
  const status = await get(path)
  assert.equal(status.state, 'collecting')
  assert.equal((await call(path, {}, settings.credentials.OMNICOG_CIE_OPERATOR_CALIBRATION_READER)).status, 200)
  assert.equal((await call(path, {}, settings.credentials.OMNICOG_CIE_OPERATOR_CALIBRATION_OTHER)).status, 404)
  const audit = (payload: unknown, key = auditor.privateKey, credential = token) => call(path + '/audits', {
    method: 'POST', body: JSON.stringify(signCalibrationAudit(payload, key)), headers: { 'content-type': 'application/json' },
  }, credential)
  const payloads = []
  for (let index = 0; index < 5; index++) {
    // The configured check sees the total, while the independent audit sees duplicate identifiers.
    const artifactText = `name,value\nduplicate-${index},17\nduplicate-${index},25\n`
    const config = { ...plan, artifactText, artifact: { ref: 'review.csv', sha256: contentHash(artifactText) } }
    const { id } = await (await submit(config, 'audit-case-' + index)).json()
    const finished = await wait(id, 'complete')
    assert.equal(finished.decision.verdict, 'approved')
    payloads.push({ version: 1, profile: status.fingerprint, run: id, head: finished.head, artifactHash: config.artifact.sha256,
      case: 'independent-case-' + index, sourceHash: contentHash('fixture-annotation-' + index), truth: 'flawed', issuedAt: Date.now() })
  }
  const [first, second, third, fourth, fifth] = payloads
  assert.equal((await audit(first, foreignSigner.privateKey)).status, 409)
  assert.equal((await audit({ ...first, head: '0'.repeat(64) })).status, 409)
  assert.equal((await audit(first, auditor.privateKey, settings.credentials.OMNICOG_CIE_OPERATOR_CALIBRATION_READER)).status, 403)
  const registered = await (await audit(first)).json()
  assert.equal(registered.audit.ordinal, 1)
  assert.deepEqual(await (await audit(first)).json(), registered)
  assert.equal((await audit({ ...fifth, case: first.case })).status, 409)
  assert.equal((await audit(second)).status, 200)
  assert.equal((await audit(third)).status, 200)

  const waiting = await (await submit({ ...plan, artifact: { ...plan.artifact, ref: 'waiting.csv' } }, 'in-flight')).json()
  await inFlight
  const queued = await (await submit(plan, 'queued-before-alert')).json()
  const desktop = new InstitutionControl()
  t.after(() => desktop.disconnect())
  await desktop.command({ type: 'connect', port: Number(new URL(service.url).port), token })
  const live = await desktop.command({ type: 'read', id: waiting.id })
  assert.equal(live.run?.calibration?.state, 'collecting')
  const alarm = await (await audit(fourth)).json()
  assert.equal(alarm.audit.window.triggered, true)
  assert.equal(alarm.status.state, 'drifted')
  assert.equal(alarm.status.blocked, true)
  assert.equal(alarm.status.groups.clean.received, 0)
  assert.equal((await submit(plan, 'fresh-after-alert')).status, 409)
  assert.equal((await get('/v1/runs/' + waiting.id)).status, 'running')
  const updated = await desktop.command({ type: 'read', id: waiting.id, knownHead: live.run?.head })
  assert.equal(updated.observation, undefined)
  assert.equal(updated.run?.calibration?.blocked, true)
  assert.equal(updated.run?.calibration?.groups.flawed.firstAlert?.current.errors, 4)
  hold?.()
  await wait(waiting.id, 'complete')
  assert.match((await wait(queued.id, 'paused')).error, /calibration monitor/)
  const page = await get(path + '/audits?truth=flawed&limit=2')
  assert.deepEqual(page.audits.map((item: { ordinal: number }) => item.ordinal), [1, 2])
  const finalPage = await get(path + '/audits?truth=flawed&after=' + page.next)
  assert.deepEqual(finalPage.audits.map((item: { ordinal: number }) => item.ordinal), [3, 4])
  assert.deepEqual(finalPage.audits[1].window, alarm.audit.window)
  assert.equal(alarm.audit.window.auditHash, hashJson([...page.audits, ...finalPage.audits].map(item => item.audit)))

  const backup = await backupInstitution(settings.path, join(dir, 'backup'))
  assert.equal(backup.manifest.ledger.calibration?.audits, 4)
  await service.close()
  const restored = await restoreInstitution(backup.path, join(dir, 'restored'), backup.manifestSha256)
  service = await startOrganizationControl({ ...settings, path: restored.ledger })
  assert.deepEqual(await get(path), alarm.status)
  assert.equal((await call('/v1/runs/' + queued.id + '/resume', { method: 'POST' })).status, 409)
  assert.equal((await submit(plan, 'fresh-after-restore')).status, 409)
  await service.close()
  const observe = { ...calibration, profiles: calibration.profiles.map(profile => ({ ...profile, onDrift: 'observe' as const })) }
  service = await startOrganizationControl({ ...settings, path: restored.ledger, calibration: observe })
  assert.equal((await get(path)).fingerprint, status.fingerprint)
  assert.equal((await get(path)).state, 'drifted')
  assert.equal((await get(path)).blocked, false)
  assert.equal((await call('/v1/runs/' + queued.id + '/resume', { method: 'POST' })).status, 202)
  await wait(queued.id, 'complete')
})

test('An online backup restores the in-flight journal and the queued run’s pinned memory', { timeout: 12_000 }, async t => {
  const providerInputs: { artifact: { ref: string }; memory?: { predicate: string; id: string }[] }[] = []
  let onBlocked: (() => void) | undefined
  const model = createServer(async (request, reply) => {
    const body = []
    for await (const chunk of request) body.push(chunk)
    const input = JSON.parse(Buffer.concat(body).toString())
    providerInputs.push(JSON.parse(input.messages[1].content))
    if (onBlocked) {
      onBlocked()
      onBlocked = undefined
      return
    }
    const report = input.messages[0].content.includes('kind "claim"')
      ? { kind: 'claim', text: 'The checked evidence supports the claim.', evidence: ['sum'] }
      : { kind: 'assessment', verdict: 'approve', text: 'The independent check supports the claim.', evidence: ['sum'] }
    reply.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(report) } }],
      usage: { prompt_tokens: 40, completion_tokens: 25 },
    }))
  })
  await new Promise<void>(resolve => model.listen(0, '127.0.0.1', resolve))
  t.after(() => { model.closeAllConnections(); model.close() })
  const bind = model.address()
  assert.ok(bind && typeof bind !== 'string')
  const routes = controlRoutesSchema.parse([{ id: 'local', kind: 'compatible', endpoint: 'http://127.0.0.1:' + bind.port + '/v1',
    inputMicrosPerMillion: 0, outputMicrosPerMillion: 0, maxInputTokens: 4096, maxOutputTokens: 256 }])
  const dir = await mkdtemp(join(tmpdir(), 'omnicog-control-memory-'))
  const memoryPath = join(dir, 'memory.sqlite')
  const submitToken = 'submit-only-token-that-is-long-enough'
  const grants = controlGrantsSchema.parse({ version: 1, operators: [{ id: 'submitter', organization: plan.spec.id,
    credentialEnv: 'OMNICOG_CIE_OPERATOR_SUBMIT', permissions: ['submit'] }] })
  const settings = { path: join(dir, 'service.sqlite'), memoryPath, routes, grants,
    credentials: { OMNICOG_CIE_OPERATOR_SUBMIT: submitToken }, token, workers: 1, port: 0 }
  let service = await startOrganizationControl(settings)
  t.after(async () => { await service.close(); await rm(dir, { recursive: true, force: true }) })
  const authorization = 'Bearer ' + token
  const submit = (configuration: unknown, key: string) => fetch(service.url + '/v1/runs', { method: 'POST',
    headers: { authorization, 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify(configuration) })
  const get = (path: string) => fetch(service.url + path, { headers: { authorization } })
  const completed = async (id: string) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const state = await (await get('/v1/runs/' + id)).json()
      if (state.status === 'complete') return state
      assert.notEqual(state.status, 'failed', state.error)
      await delay(25)
    }
    assert.fail('The run did not complete.')
  }
  const report = '<testsuite><testcase/></testsuite>'
  const artifact = { ref: 'tests.xml', sha256: contentHash(report) }
  const check = { kind: 'junit-tests', id: 'sum', minimumExecuted: 1, maximumFailed: 0 } as const
  const original = await (await submit({ ...plan, artifact, artifactText: report, checks: [check] }, 'verify-report')).json()
  const verified = await completed(original.id)
  const archive = await get('/v1/runs/' + original.id + '/events?head=' + verified.head)
  const scope = { organization: plan.spec.id, subject: 'release-tests' }
  const memory = new EvidenceMemory(memoryPath)
  t.after(() => memory.close())
  const fact = memory.remember(scope, { expectedHead: verified.head, records: readJournalLines(await archive.text()), artifactText: report, check })

  const blocked = new Promise<void>(resolve => { onBlocked = resolve })
  const inFlightResponse = await submit(plan, 'blocking-run')
  assert.equal(inFlightResponse.status, 202)
  const inFlight = await inFlightResponse.json()
  await blocked
  const next = { ...plan, memorySubject: scope.subject }
  const unauthorized = await fetch(service.url + '/v1/runs', { method: 'POST', body: JSON.stringify(next),
    headers: { authorization: 'Bearer ' + submitToken, 'Content-Type': 'application/json', 'Idempotency-Key': 'read-memory' } })
  assert.equal(unauthorized.status, 403)
  const queued = await (await submit(next, 'consume-memory')).json()
  assert.equal(queued.status, 'queued')
  memory.reviseSource(scope.organization, { ...artifact, sha256: contentHash('new test report') }, artifact.sha256)
  assert.deepEqual(memory.current(scope), [])
  assert.equal((await (await submit(next, 'consume-memory')).json()).id, queued.id)

  const active = await (await get('/v1/runs/' + inFlight.id)).json()
  assert.equal(active.status, 'running')
  const backupPath = join(dir, 'backup')
  const backup = await backupInstitution(settings.path, backupPath, memoryPath)
  assert.equal(backup.manifest.ledger.jobs, 3)
  assert.equal(backup.manifest.ledger.runs, 2)
  assert.equal(backup.manifest.memory?.claims, 1)
  assert.equal(backup.manifest.memory?.events, 2)
  const historyHead = memory.history(scope.organization).at(-1)!.hash
  const later = await (await submit(plan, 'received-after-snapshot')).json()
  assert.equal(later.status, 'queued')

  const badPath = join(dir, 'bad-backup')
  await cp(backupPath, badPath, { recursive: true })
  const tampered = await open(join(badPath, 'ledger.sqlite'), 'r+')
  try {
    const value = Buffer.alloc(1)
    await tampered.read(value, 0, 1, 64)
    value[0] ^= 1
    await tampered.write(value, 0, 1, 64)
  } finally { await tampered.close() }
  const rejectedPath = join(dir, 'rejected')
  await assert.rejects(restoreInstitution(badPath, rejectedPath, backup.manifestSha256), /database differs/)
  await assert.rejects(lstat(rejectedPath), { code: 'ENOENT' })
  await assert.rejects(restoreInstitution(backupPath, rejectedPath, '0'.repeat(64)), /manifest does not match/)

  await service.close()
  const restored = await restoreInstitution(backupPath, join(dir, 'restored'), backup.manifestSha256)
  await assert.rejects(restoreInstitution(backupPath, restored.path), { code: 'EEXIST' })
  service = await startOrganizationControl({ ...settings, path: restored.ledger, memoryPath: restored.memory })
  assert.equal((await get('/v1/runs/' + later.id)).status, 404)
  const held = await (await get('/v1/runs/' + inFlight.id)).json()
  assert.equal(held.head, active.head)
  assert.equal(held.status, 'paused')
  const restoredMemory = new EvidenceMemory(restored.memory!)
  try {
    assert.deepEqual(restoredMemory.current(scope), [])
    assert.equal(restoredMemory.history(scope.organization, historyHead).length, 2)
  } finally { restoredMemory.close() }

  const done = await completed(queued.id)
  const recalled = await get('/v1/runs/' + queued.id + '/events?head=' + done.head)
  const records = [...readJournalLines(await recalled.text())].map(parseRecord)
  const snapshot = replayJournal(records, done.head)
  assert.equal(snapshot.state.memory?.[0].id, fact.id)
  assert.equal(projectOrganization(records, done.head).institution?.memory[0].predicate, 'junit-tests')
  assert.ok(providerInputs.slice(-2).every(input => input.memory?.[0].id === fact.id))

  const fresh = await (await submit(next, 'consume-current-memory')).json()
  await completed(fresh.id)
  assert.ok(providerInputs.slice(-2).every(input => input.memory === undefined))

  assert.equal((await fetch(service.url + '/v1/runs/' + inFlight.id + '/resume', { method: 'POST', headers: { authorization } })).status, 202)
  const recovered = await completed(inFlight.id)
  assert.equal(recovered.decision.verdict, 'approved')
  assert.equal(recovered.spent.inferenceCalls, 3)
  const recoveredArchive = await get('/v1/runs/' + inFlight.id + '/events?head=' + recovered.head)
  const recoveredRecords = [...readJournalLines(await recoveredArchive.text())].map(parseRecord)
  assert.ok(recoveredRecords.some(record => record.event.type === 'budget.settled' && record.event.accounting === 'conservative'))
})

test('The control API authenticates, deduplicates, signs decisions, and preserves lifecycle and adjudication across restarts', { timeout: 12_000 }, async t => {
  let inference = 0
  let onBlocked: (() => void) | undefined
  let thirdReview: 'outage' | 'invalid' | 'reject' | 'auth' | undefined
  const providerInputs: { system: string; data: Record<string, unknown> }[] = []
  const model = createServer(async (request, reply) => {
    const body = []
    for await (const chunk of request) body.push(chunk)
    const input = JSON.parse(Buffer.concat(body).toString())
    providerInputs.push({ system: input.messages[0].content, data: JSON.parse(input.messages[1].content) })
    const claim = input.messages[0].content.includes('kind "claim"')
    const report = claim ? { kind: 'claim', text: 'The total is 42.', evidence: ['sum'] }
      : { kind: 'assessment', verdict: 'approve', text: 'The independent check supports the claim.', evidence: ['sum'] }
    inference++
    if (onBlocked) {
      onBlocked()
      onBlocked = undefined
      return
    }
    if (input.model === 'fixture-c' && (thirdReview === 'outage' || thirdReview === 'auth')) {
      reply.writeHead(thirdReview === 'outage' ? 503 : 403).end()
      return
    }
    if (input.model === 'fixture-c' && thirdReview === 'reject' && !claim) {
      report.verdict = 'reject'
      report.evidence = []
    }
    const content = input.model === 'fixture-c' && thirdReview === 'invalid' ? '{}' : JSON.stringify(report)
    reply.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      id: 'fixture-' + inference, choices: [{ finish_reason: 'stop', message: { content } }],
      usage: { prompt_tokens: 40, completion_tokens: 25 },
    }))
  })
  await new Promise<void>(resolve => model.listen(0, '127.0.0.1', resolve))
  t.after(() => { model.closeAllConnections(); model.close() })
  const bind = model.address()
  assert.ok(bind && typeof bind !== 'string')
  const routes = controlRoutesSchema.parse([{ id: 'local', kind: 'compatible', endpoint: 'http://127.0.0.1:' + bind.port + '/v1',
    inputMicrosPerMillion: 0, outputMicrosPerMillion: 0, maxInputTokens: 4096, maxOutputTokens: 256 }])
  const dir = await mkdtemp(join(tmpdir(), 'omnicog-org-service-'))
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const namedTokens = {
    OMNICOG_CIE_OPERATOR_VIEWER: 'viewer-token-with-at-least-thirty-two-characters',
    OMNICOG_CIE_OPERATOR_OTHER: 'other-token-with-at-least-thirty-two-characters',
    OMNICOG_CIE_OPERATOR_JUDGE: 'judge-token-with-at-least-thirty-two-characters',
  }
  const grants = controlGrantsSchema.parse({ version: 1, operators: [
    { id: 'viewer', organization: 'research', credentialEnv: 'OMNICOG_CIE_OPERATOR_VIEWER', permissions: ['read'] },
    { id: 'other-operator', organization: 'other', credentialEnv: 'OMNICOG_CIE_OPERATOR_OTHER', permissions: ['read', 'submit', 'operate'] },
    { id: 'judge', organization: 'research', credentialEnv: 'OMNICOG_CIE_OPERATOR_JUDGE', permissions: ['read', 'rule', 'certify'] },
  ] })
  const settings = { path: join(dir, 'service.sqlite'), routes, credentials: namedTokens, grants, token, workers: 1, port: 0, signer: privateKey }
  await assert.rejects(startOrganizationControl({ ...settings,
    credentials: { ...namedTokens, OMNICOG_CIE_OPERATOR_VIEWER: token },
  }), /distinct credentials/)
  let service = await startOrganizationControl(settings)
  t.after(async () => { await service.close(); await rm(dir, { recursive: true, force: true }) })
  const desktop = new InstitutionControl()
  t.after(() => desktop.disconnect())
  const connectDesktop = () => desktop.command({ type: 'connect', port: Number(new URL(service.url).port), token })
  await assert.rejects(desktop.command({ type: 'connect', port: Number(new URL(service.url).port), token: 'a'.repeat(32) }), /Authentication required/)
  assert.deepEqual((await connectDesktop()).page?.runs, [])
  const auth = { authorization: 'Bearer ' + token }
  const named = (name: keyof typeof namedTokens) => ({ authorization: 'Bearer ' + namedTokens[name] })
  const read = async (id: string) => (await (await fetch(service.url + '/v1/runs/' + id, { headers: auth })).json())
  const action = (id: string, name: string) => fetch(service.url + '/v1/runs/' + id + '/' + name, { method: 'POST', headers: auth })
  const until = async (id: string, status: string) => {
    let state = await read(id)
    for (let attempts = 0; state.status !== status && attempts < 80; attempts++) {
      await delay(25)
      state = await read(id)
    }
    assert.equal(state.status, status)
    return state
  }
  const submit = (configuration: unknown, key = 'one-run') => fetch(service.url + '/v1/runs', {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify(configuration),
  })
  assert.equal((await fetch(service.url + '/v1/runs/missing')).status, 401)
  assert.equal((await fetch(service.url + '/v1/runs/missing', { headers: { ...auth, origin: 'https://example.test' } })).status, 403)
  assert.equal((await submit({ ...plan, artifactText: 'different input' }, 'invalid')).status, 400)
  assert.equal(inference, 0)
  const admission = await submit(plan)
  assert.equal(admission.status, 202)
  const { id } = await admission.json()
  assert.equal((await desktop.command({ type: 'launch', key: 'one-run', configuration: JSON.stringify(plan) })).run?.id, id)
  const repeat = await submit(plan)
  assert.equal(repeat.status, 200)
  assert.equal((await repeat.json()).id, id)
  assert.equal((await submit({ ...plan, objective: 'Do something different.' })).status, 409)
  const state = await until(id, 'complete')
  assert.equal(state.decision.verdict, 'approved')
  const visible = await desktop.command({ type: 'read', id })
  assert.equal(visible.observation?.institution?.journalHead, state.head)
  assert.equal(visible.observation?.institution?.decision?.verdict, 'approved')
  assert.equal((await desktop.command({ type: 'read', id, knownHead: state.head })).observation, undefined)
  assert.equal(inference, 2)
  const events = service.url + '/v1/runs/' + id + '/events?head='
  const archive = await fetch(events + state.head, { headers: auth })
  assert.equal(replayJournal(readJournalLines(await archive.text()), state.head).state.decision?.verdict, 'approved')
  assert.equal((await fetch(events + 'a'.repeat(64), { headers: auth })).status, 409)
  const certificate = await (await fetch(service.url + '/v1/runs/' + id + '/certificate', { headers: auth })).json()
  assert.equal(verifyOrganizationCertificate(certificate, { key: publicKey, now: Date.now(), expectedHead: state.head }).decision.verdict, 'approved')
  await service.close()
  service = await startOrganizationControl(settings)
  await connectDesktop()
  assert.equal((await read(id)).head, state.head)
  assert.equal((await submit(plan)).status, 200)
  assert.equal(inference, 2)

  const blocked = new Promise<void>(resolve => { onBlocked = resolve })
  const pause = await (await submit(plan, 'pause-run')).json()
  await blocked
  const queued = await (await submit(plan, 'queued-run')).json()
  assert.equal(queued.status, 'queued')
  assert.equal((await action(queued.id, 'cancel')).status, 202)
  assert.equal((await desktop.command({ type: 'control', id: pause.id, action: 'pause' })).run?.pendingAction, 'pause')
  const paused = await until(pause.id, 'paused')
  assert.equal(paused.spent.inferenceCalls, 1)
  assert.equal(paused.phase, 'draft')
  assert.deepEqual(paused.futurePhases, ['review'])
  const steering = { head: paused.head, phase: 'review', operator: 'qa-operator', guidance: 'Independently recheck the column heading.' }
  const steer = (input = steering, key = 'steer-review', headers = auth) => fetch(service.url + '/v1/runs/' + pause.id + '/steer', {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify(input),
  })
  assert.equal((await steer(steering, 'steer-review', { authorization: 'Bearer wrong' })).status, 401)
  assert.equal((await steer({ ...steering, head: 'a'.repeat(64) })).status, 409)
  assert.equal((await steer({ ...steering, phase: 'draft' })).status, 409)
  const accepted = await steer()
  assert.equal(accepted.status, 200)
  const steered = await accepted.json()
  assert.equal(steered.steeringHead, steered.head)
  assert.equal(steered.status, 'paused')
  assert.deepEqual(steered.futurePhases, [])
  assert.equal((await steer({ ...steering, head: steered.head })).status, 409)
  assert.equal((await steer({ ...steering, guidance: 'Different guidance.' })).status, 409)
  assert.equal((await steer({ ...steering, head: steered.head }, 'other-key')).status, 409)
  await service.close()
  service = await startOrganizationControl(settings)
  await connectDesktop()
  assert.equal((await read(pause.id)).head, steered.head)
  assert.equal((await (await steer()).json()).steeringHead, steered.head)
  assert.equal((await desktop.command({ type: 'steer', id: pause.id, key: 'steer-review', ...steering })).run?.head, steered.head)
  assert.equal((await desktop.command({ type: 'read', id: pause.id })).observation?.institution?.steering?.[0].guidance, steering.guidance)
  assert.equal((await until(queued.id, 'canceled')).head, undefined)
  assert.equal((await desktop.command({ type: 'control', id: pause.id, action: 'resume' })).run?.id, pause.id)
  const resumed = await until(pause.id, 'complete')
  assert.equal(resumed.spent.inferenceCalls, 3)
  assert.equal(resumed.decision.verdict, 'approved')
  assert.equal((await (await steer()).json()).steeringHead, steered.head)
  assert.equal(providerInputs.at(-2)!.data.operatorGuidance, undefined)
  assert.equal(providerInputs.at(-1)!.data.operatorGuidance, steering.guidance)
  assert.equal(providerInputs.at(-1)!.data.operator, undefined)
  assert.match(providerInputs.at(-1)!.system, /cannot change the objective/)
  const guidedResponse = await fetch(service.url + '/v1/runs/' + pause.id + '/events?head=' + resumed.head, { headers: auth })
  const guidedRecords = [...readJournalLines(await guidedResponse.text())].map(parseRecord)
  const guidedEvent = guidedRecords.find(record => record.hash === steered.head)!
  assert.equal(guidedEvent.event.type, 'run.steered')
  assert.equal(guidedRecords.filter(record => record.event.type === 'run.steered').length, 1)
  assert.equal(replayJournal(guidedRecords, resumed.head).state.steering?.[0].phase, 'review')
  const observation = projectOrganization(guidedRecords, resumed.head)
  assert.equal(observationAt(observation, guidedEvent.at - 1).institution?.steering?.length, 0)
  assert.equal(observationAt(observation, guidedEvent.at).institution?.steering?.[0].guidance, steering.guidance)
  const trace = JSON.stringify(exportInstitutionTrace(guidedRecords, resumed.head))
  assert.match(trace, /omnicog\.run\.steered/)
  assert.ok(!trace.includes(steering.guidance))
  const recoveryPath = '/v1/runs/' + pause.id + '/recovery?withinMs=60000&head='
  const recovered = await fetch(service.url + recoveryPath + resumed.head, { headers: named('OMNICOG_CIE_OPERATOR_VIEWER') })
  assert.equal(recovered.status, 200)
  const recovery = await recovered.json()
  assert.deepEqual(recovery.counts, { met: 1, missed: 0, pending: 0 })
  assert.equal(recovery.interruptions[0].phase, 'draft')
  assert.equal((await fetch(service.url + recoveryPath + resumed.head, { headers: named('OMNICOG_CIE_OPERATOR_OTHER') })).status, 404)
  assert.equal((await fetch(service.url + recoveryPath + paused.head, { headers: auth })).status, 409)
  const boundary = guidedRecords.find(record => record.event.type === 'phase.closed')!
  const captured = replayJournal(guidedRecords.slice(0, boundary.sequence), boundary.hash).state
  const fork = (spec: typeof captured.spec, child: string) => {
    const records = createOrganizationFork(guidedRecords, { parentHead: boundary.hash, child, spec, rationale: 'Compare the future charter.' })
    return verifyOrganizationFork(guidedRecords, records, records.at(-1)!.hash).state
  }
  assert.equal(peerView(fork(captured.spec, 'same-review'), 'reviewer').operatorGuidance, steering.guidance)
  const changed = structuredClone(captured.spec)
  changed.phases[1].visibility = 'anonymized-claims'
  assert.equal(peerView(fork(changed, 'changed-review'), 'reviewer').operatorGuidance, undefined)
  changed.budget.inferenceCalls = 1
  assert.throws(() => fork(changed, 'insufficient-budget'), /cover inherited spend/)

  const nextBlocked = new Promise<void>(resolve => { onBlocked = resolve })
  const cancel = await (await submit(plan, 'cancel-run')).json()
  await nextBlocked
  assert.equal((await action(cancel.id, 'cancel')).status, 202)
  const canceled = await until(cancel.id, 'canceled')
  assert.equal(canceled.spent.inferenceCalls, 1)
  const canceledArchive = await fetch(service.url + '/v1/runs/' + cancel.id + '/events?head=' + canceled.head, { headers: auth })
  assert.equal(replayJournal(readJournalLines(await canceledArchive.text()), canceled.head).state.status, 'canceled')
  assert.equal((await action(cancel.id, 'resume')).status, 409)
  await service.close()
  service = await startOrganizationControl(settings)
  assert.equal((await until(cancel.id, 'canceled')).head, canceled.head)

  const dissent = await (await submit({
    ...plan, objective: 'Check whether the total is 41.', checks: [{ ...plan.checks[0], expected: '41' }],
    spec: { ...plan.spec, adjudication: { ...plan.spec.adjudication, humanReview: 'counterexample' } },
  }, 'dissent-run')).json()
  const awaiting = await until(dissent.id, 'awaiting-adjudication')
  assert.equal(awaiting.docket.proposed.reason, 'counterexample')
  assert.equal(awaiting.decision, undefined)
  const certificateUrl = service.url + '/v1/runs/' + dissent.id + '/certificate'
  assert.equal((await fetch(certificateUrl, { headers: auth })).status, 409)
  await service.close()
  service = await startOrganizationControl(settings)
  await connectDesktop()
  assert.deepEqual((await until(dissent.id, 'awaiting-adjudication')).docket, awaiting.docket)
  const rule = (ruling: string, key: string) => fetch(service.url + '/v1/runs/' + dissent.id + '/ruling', {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify({ head: awaiting.head, docket: awaiting.docket.id, operator: 'qa-operator', ruling, rationale: 'Reviewed the pinned CSV.' }),
  })
  assert.equal((await rule('dismiss-counterexample', 'invalid-ruling')).status, 409)
  assert.equal((await desktop.command({ type: 'rule', id: dissent.id, head: awaiting.head, docket: awaiting.docket.id,
    key: 'valid-ruling', operator: 'qa-operator', ruling: 'uphold', rationale: 'Reviewed the pinned CSV.' })).run?.status, 'complete')
  const resolved = await until(dissent.id, 'complete')
  assert.equal(resolved.decision.verdict, 'rejected')
  assert.equal(resolved.decision.reason, 'human-adjudication')
  assert.equal(resolved.docket.resolution.operator, 'qa-operator')
  assert.equal((await rule('uphold', 'valid-ruling')).status, 200)
  assert.equal((await rule('inconclusive', 'different-ruling')).status, 409)
  const certified = await (await fetch(service.url + '/v1/runs/' + dissent.id + '/certificate', { headers: auth })).json()
  assert.equal(verifyOrganizationCertificate(certified, { key: publicKey, now: Date.now(), expectedHead: resolved.head }).decision.verdict, 'rejected')
  await service.close()
  const restoredPath = join(dir, 'restored.sqlite')
  await copyFile(settings.path, restoredPath)
  service = await startOrganizationControl({ ...settings, path: restoredPath })
  const restored = await until(dissent.id, 'complete')
  assert.equal(restored.head, resolved.head)
  const restoredJournal = await fetch(service.url + '/v1/runs/' + dissent.id + '/events?head=' + restored.head, { headers: auth })
  assert.equal(replayJournal(readJournalLines(await restoredJournal.text()), restored.head).state.decision?.reason, 'human-adjudication')
  const readEndpoint = async (path: string) => (await (await fetch(service.url + path, { headers: auth })).json())
  assert.equal((await fetch(service.url + '/v1/health')).status, 401)
  const health = await readEndpoint('/v1/health')
  assert.equal(health.ready, true)
  assert.equal(health.activeWorkers, 0)
  assert.equal(health.byStatus.complete, 3)
  const firstPage = await readEndpoint('/v1/runs?status=complete&limit=1')
  assert.equal(firstPage.runs[0].id, dissent.id)
  const nextPage = await readEndpoint('/v1/runs?status=complete&limit=2&before=' + firstPage.next)
  assert.deepEqual(nextPage.runs.map((run: { id: string }) => run.id), [pause.id, id])
  assert.equal(nextPage.next, null)
  assert.equal((await fetch(service.url + '/v1/runs?before=-1', { headers: auth })).status, 400)

  const outagePlan = { ...plan, spec: { ...plan.spec,
    roles: [...plan.spec.roles, ...['b', 'c'].map(family => ({ ...plan.spec.roles[1], id: 'reviewer-' + family, family, model: 'fixture-' + family }))],
    phases: [plan.spec.phases[0], { ...plan.spec.phases[1], participants: ['reviewer', 'reviewer-b', 'reviewer-c'] }],
    budget: { ...plan.spec.budget, inferenceCalls: 4, inputTokens: 16_384, outputTokens: 1_024 },
    adjudication: { ...plan.spec.adjudication, minimumApprovals: 3, minimumFamilies: 3, degradedQuorum: { minimumApprovals: 2, minimumFamilies: 2 } },
  } }
  for (const mode of ['outage', 'invalid', 'reject', 'auth'] as const) {
    thirdReview = mode
    const launched = await (await submit(outagePlan, 'third-review-' + mode)).json()
    const adjudicated = await until(launched.id, 'complete')
    assert.equal(adjudicated.spent.inferenceCalls, 4)
    if (mode === 'outage') {
      assert.equal(adjudicated.decision.reason, 'degraded-quorum')
      assert.deepEqual(adjudicated.decision.degradedQuorum, { expectedApprovals: 3, expectedFamilies: 3, unavailableFamilies: ['c'] })
      const signed = await readEndpoint('/v1/runs/' + launched.id + '/certificate')
      const verified = verifyOrganizationCertificate(signed, { key: publicKey, expectedHead: adjudicated.head, now: Date.now() })
      assert.deepEqual(verified.decision.degradedQuorum, adjudicated.decision.degradedQuorum)
      const stored = await fetch(service.url + '/v1/runs/' + launched.id + '/events?head=' + adjudicated.head, { headers: auth })
      const records = [...readJournalLines(await stored.text())].map(parseRecord)
      assert.ok(records.some(({ event }) => event.type === 'inference.completed' && event.result.kind === 'failure'
        && event.result.unavailable === 'provider-status' && event.accounting === 'conservative'))
      assert.equal(projectOrganization(records, adjudicated.head).institution?.decision?.degradedQuorum?.expectedFamilies, 3)
    } else {
      assert.equal(adjudicated.decision.reason, 'insufficient-quorum')
      assert.equal(adjudicated.decision.degradedQuorum, undefined)
    }
  }

  const viewer = named('OMNICOG_CIE_OPERATOR_VIEWER')
  const other = named('OMNICOG_CIE_OPERATOR_OTHER')
  const judge = named('OMNICOG_CIE_OPERATOR_JUDGE')
  const endpoint = (path: string, headers: Record<string, string>, options?: RequestInit) => fetch(service.url + path, { ...options, headers })
  assert.equal((await endpoint('/v1/health', viewer)).status, 403)
  assert.equal((await endpoint('/v1/runs/' + id + '/events', viewer)).status, 200)
  assert.equal((await endpoint('/v1/runs/' + id + '/certificate', viewer)).status, 403)
  assert.equal((await endpoint('/v1/runs/' + id + '/pause', viewer, { method: 'POST' })).status, 403)
  assert.equal((await endpoint('/v1/runs/' + id, other)).status, 404)
  assert.equal((await endpoint('/v1/organizations/research/memory?subject=fixture', other)).status, 404)
  const submitAsOther = (configuration: unknown) => endpoint('/v1/runs', {
    ...other, 'Content-Type': 'application/json', 'Idempotency-Key': 'one-run',
  }, { method: 'POST', body: JSON.stringify(configuration) })
  assert.equal((await submitAsOther(plan)).status, 403)
  const otherPlan = { ...plan, spec: { ...plan.spec, id: 'other' } }
  const permitted = await submitAsOther(otherPlan)
  assert.equal(permitted.status, 202)
  const otherRun = await permitted.json()
  assert.notEqual(otherRun.id, id)
  assert.equal((await (await submitAsOther(otherPlan)).json()).id, otherRun.id)
  await until(otherRun.id, 'complete')
  const allowedList = await (await endpoint('/v1/runs?limit=1', other)).json()
  assert.equal(allowedList.operator, 'other-operator')
  assert.deepEqual(allowedList.runs.map((run: { id: string }) => run.id), [otherRun.id])
  assert.equal(allowedList.next, null)
  const reader = new InstitutionControl()
  t.after(() => reader.disconnect())
  const connection = await reader.command({ type: 'connect', port: Number(new URL(service.url).port), token: namedTokens.OMNICOG_CIE_OPERATOR_VIEWER })
  assert.equal(connection.page?.operator, 'viewer')
  assert.deepEqual(connection.page?.permissions, ['read'])
  assert.ok(connection.page?.runs.every(run => run.id !== otherRun.id))
  assert.equal((await endpoint('/v1/runs/' + otherRun.id, judge)).status, 404)

  const ruled = await (await submit({ ...plan, objective: 'Check whether the total is 41.', checks: [{ ...plan.checks[0], expected: '41' }],
    spec: { ...plan.spec, adjudication: { ...plan.spec.adjudication, humanReview: 'counterexample' } },
  }, 'named-judge')).json()
  const docket = await until(ruled.id, 'awaiting-adjudication')
  const namedRuling = (operator: string, credential = judge) => endpoint('/v1/runs/' + ruled.id + '/ruling', {
    ...credential, 'Content-Type': 'application/json', 'Idempotency-Key': 'same-ruling-key',
  }, { method: 'POST', body: JSON.stringify({ head: docket.head, docket: docket.docket.id, operator, ruling: 'uphold', rationale: 'Verified the total.' }) })
  assert.equal((await namedRuling('judge', viewer)).status, 403)
  assert.equal((await namedRuling('different-operator')).status, 403)
  assert.equal((await namedRuling('judge')).status, 200)
  assert.equal((await namedRuling('judge')).status, 200)
  const binding = await until(ruled.id, 'complete')
  assert.equal(binding.docket.resolution.operator, 'judge')
  assert.equal((await endpoint('/v1/runs/' + ruled.id + '/certificate', judge)).status, 200)
})
