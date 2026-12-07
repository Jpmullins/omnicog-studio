import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import test from 'node:test'
import { Engine } from '../src/daemon/engine.js'
import { researchTurn } from '../src/daemon/research-turn.js'
import { Store } from '../src/daemon/store.js'
import { fetchResearchPage, permittedResearchAddress } from '../src/desktop/research-fetch.js'
import { interactiveResearchNetwork } from '../src/desktop/research-network.js'
import { researchCookieHeader } from '../src/desktop/research-session.js'
import type { ResearchSession } from '../src/desktop/research-session.js'
import { researchConfigSchema, ResearchSessionEnded } from "@omnicog/core/shared/research"
import type { ResearchControl, ResearchStep } from "@omnicog/core/shared/research"

test('Research retrieval permits explicit loopback previews and checks every redirect against the site grant', async () => {
  assert.equal(permittedResearchAddress('169.254.169.254', false), false)
  assert.equal(permittedResearchAddress('::ffff:10.1.2.3', false), false)
  assert.equal(permittedResearchAddress('127.0.0.1', false), false)
  assert.equal(permittedResearchAddress('127.0.0.1', true), true)
  assert.equal(permittedResearchAddress('1.1.1.1', false), true)

  const requests: string[] = []
  let startPending!: () => void
  const pending = new Promise<void>(resolve => { startPending = resolve })
  let closePending!: () => void
  const disconnected = new Promise<void>(resolve => { closePending = resolve })
  const site = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`)
    if (request.url === '/start') { response.writeHead(302, { location: '/article' }).end(); return }
    if (request.url === '/outside') { response.writeHead(302, { location: `http://localhost:${port}/article` }).end(); return }
    if (request.url === '/download') { response.writeHead(200, { 'content-type': 'application/zip' }).end('Zip data'); return }
    if (request.url === '/large') { response.writeHead(200, { 'content-type': 'text/html' }).end('a'.repeat(1_200_001)); return }
    if (request.url === '/pending') { response.once('close', closePending); startPending(); return }
    response.writeHead(200, { 'content-type': 'text/html' }).end('<article>Actual source material</article>')
  })
  await new Promise<void>(resolve => site.listen(0, '127.0.0.1', resolve))
  const socket = site.address()
  assert.ok(socket && typeof socket !== 'string')
  const { port } = socket
  const origin = `http://127.0.0.1:${port}`
  const permitted = { seeds: [origin + '/start'] }
  const signal = AbortSignal.timeout(5000)
  try {
    assert.deepEqual(await fetchResearchPage(origin + '/start', permitted, signal), {
      url: origin + '/article', media: 'text/html', body: '<article>Actual source material</article>',
    })
    await assert.rejects(fetchResearchPage(origin + '/outside', permitted, signal), /outside the selected research sites/)
    await assert.rejects(fetchResearchPage(origin + '/download', permitted, signal), /HTML or text/)
    await assert.rejects(fetchResearchPage(origin + '/large', permitted, signal), /1.2 MB/)
    const loopback = `http://localhost:${port}/article`
    assert.equal((await fetchResearchPage(loopback, { seeds: [loopback] }, signal)).url, loopback)
    const cancel = new AbortController()
    const reading = fetchResearchPage(origin + '/pending', permitted, cancel.signal)
    await pending
    cancel.abort(new Error('Stopped the page read.'))
    await assert.rejects(reading, /Stopped the page read/)
    await disconnected
    assert.deepEqual(requests, ['GET /start', 'GET /article', 'GET /outside', 'GET /download', 'GET /large', 'GET /article', 'GET /pending'])
  } finally {
    site.closeAllConnections()
    await new Promise<void>(resolve => site.close(() => resolve()))
  }
})

test('The interactive browser transport drops credentials and blocks writes and redirects outside the approved origins', async () => {
  const requests: { method?: string; url?: string; cookie?: string; authorization?: string }[] = []
  const server = createServer((request, response) => {
    requests.push({ method: request.method, url: request.url, cookie: request.headers.cookie, authorization: request.headers.authorization })
    if (request.url === '/same') { response.writeHead(303, { location: '/data?region=north' }).end(); return }
    if (request.url === '/different') { response.writeHead(302, { location: origin.replace('127.0.0.1', 'localhost') + '/outside' }).end(); return }
    response.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'upstream=hidden' }).end(JSON.stringify({ found: true }))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const origin = 'http://127.0.0.1:' + address.port
  const network = interactiveResearchNetwork({ seeds: [origin], interactive: true }, AbortSignal.timeout(5000))
  const request = (path: string, init?: RequestInit) => network.respond(new Request(origin + path, init))
  try {
    assert.equal((await request('/save', { method: 'POST', body: 'changed' })).status, 403)
    assert.equal((await network.respond(new Request(origin.replace('127.0.0.1', 'localhost') + '/outside'))).status, 403)
    assert.equal((await request('/different')).status, 403)
    const next = await request('/same')
    assert.equal(next.status, 303)
    assert.equal(next.headers.get('location'), origin + '/data?region=north')
    const result = await request('/data?region=north', { headers: { cookie: 'user-session=hidden', authorization: 'Bearer hidden' } })
    assert.deepEqual(await result.json(), { found: true })
    assert.equal(result.headers.get('set-cookie'), null)
    assert.match(result.headers.get('content-security-policy') ?? '', /form-action 'none'/)
    assert.deepEqual(requests.map(item => [item.method, item.url]), [['GET', '/different'], ['GET', '/same'], ['GET', '/data?region=north']])
    assert.ok(requests.every(item => !item.cookie && !item.authorization))
    assert.equal(network.pending, 0)
  } finally {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

test('Reviewed forms send captured bytes once and stop unsafe redirects', async () => {
  const requests: { method?: string; url?: string; body: string; origin?: string; cookie?: string }[] = []
  const site = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    requests.push({ method: request.method, url: request.url, body: Buffer.concat(chunks).toString(), origin: request.headers.origin, cookie: request.headers.cookie })
    const redirect = request.url === '/repeat' ? [307, '/write'] as const
      : request.url === '/leave' ? [303, other + '/write'] as const : [303, '/receipt'] as const
    response.writeHead(redirect[0], { location: redirect[1] }).end()
  })
  await new Promise<void>(resolve => site.listen(0, '127.0.0.1', resolve))
  const origin = 'http://127.0.0.1:' + (site.address() as { port: number }).port
  const other = origin.replace('127.0.0.1', 'localhost')
  const signal = AbortSignal.timeout(5000)
  const scope = { seeds: [origin, other], interactive: true, submitForms: true }
  const approved = ['deny', 'send', 'send', 'send']
  const captured = Buffer.from('note=North+%26+ready&note=also&csrf_token=hidden-value')
  let reviews = 0
  const network = interactiveResearchNetwork(scope, signal, undefined, async request => {
    assert.equal(request.signedIn, false)
    assert.deepEqual(request.fields, ['"note" = "North & ready"', '"note" = "also"', '"csrf_token" = [protected field]'])
    assert.equal(request.url.startsWith(origin), true)
    assert.equal(requests.length, Math.max(0, reviews - 1), 'the write must wait for approval')
    return approved[reviews++] === 'send'
  })
  const post = (path: string) => network.respond(new Request(origin + path, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: 'forged=yes' }, body: 'forged=body',
  }))
  async function submit(path: string) {
    const intent = network.armForm(origin + path, origin, signal)
    try {
      assert.equal(network.captureForm(other + path, [{ bytes: captured }]), false)
      assert.equal(network.captureForm(origin + path, [{ bytes: captured }]), true)
      assert.equal(network.captureForm(origin + path, [{ bytes: Buffer.from('duplicate') }]), false)
      const response = await post(path)
      assert.equal(await intent.started, true)
      assert.equal((await post(path)).status, 403)
      return { response, outcome: await intent.result }
    } finally { intent.cancel() }
  }
  try {
    assert.equal(researchConfigSchema.safeParse({ seeds: [origin], submitForms: true }).success, false)
    assert.throws(() => network.armForm(other + '/write', origin, signal), /cannot be submitted/)
    assert.equal((await post('/write')).status, 403)
    const denied = await submit('/write')
    assert.equal(denied.response.status, 204)
    assert.deepEqual(denied.outcome, { error: 'The form request was canceled during review.' })
    assert.deepEqual(requests, [])
    const sent = await submit('/write?from=form')
    assert.equal(sent.response.status, 303)
    assert.equal(sent.response.headers.get('location'), origin + '/receipt')
    assert.deepEqual(sent.outcome, { receipt: { destination: origin + '/write', status: 303 } })
    for (const [path, status] of [['/repeat', 307], ['/leave', 303]] as const) {
      const stopped = await submit(path)
      assert.equal(stopped.response.status, 204)
      assert.deepEqual(stopped.outcome, { receipt: { destination: origin + path, status, note: 'The browser stopped at the redirect.' } })
    }
    assert.deepEqual(requests, ['/write?from=form', '/repeat', '/leave'].map(url => ({ method: 'POST', url, body: captured.toString(), origin, cookie: undefined })))
    assert.equal(reviews, 4)
  } finally {
    site.closeAllConnections()
    await new Promise<void>(resolve => site.close(() => resolve()))
  }
})

test('Signed-in research uses only approved origin and path cookies and ends with its grant', async () => {
  const requests: { path?: string; cookie?: string; method?: string; authorization?: string }[] = []
  const site = createServer((request, response) => {
    requests.push({ path: request.url, cookie: request.headers.cookie, method: request.method, authorization: request.headers.authorization })
    if (request.url === '/start') { response.writeHead(302, { location: '/private/record' }).end(); return }
    if (request.url === '/outside') { response.writeHead(302, { location: new URL('/private/record', other).href }).end(); return }
    response.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'rotation=ignored' }).end('<main>Signed-in result</main>')
  })
  const decoy = createServer((_, response) => {
    requests.push({ path: 'outside origin contacted' })
    response.writeHead(200).end()
  })
  await new Promise<void>(resolve => site.listen(0, '127.0.0.1', resolve))
  await new Promise<void>(resolve => decoy.listen(0, '127.0.0.1', resolve))
  const origin = 'http://127.0.0.1:' + (site.address() as { port: number }).port
  const other = 'http://127.0.0.1:' + (decoy.address() as { port: number }).port
  const scope = { seeds: [origin + '/start'], signedIn: true }
  const lifetime = new AbortController()
  const signal = AbortSignal.timeout(6000)
  const jar = [
    { name: 'account', value: 'fixture-session', domain: '127.0.0.1', path: '/', hostOnly: true, httpOnly: true },
    { name: 'private', value: 'path-only', domain: '127.0.0.1', path: '/private', hostOnly: true },
    { name: 'different', value: 'host-only', domain: 'localhost', path: '/', hostOnly: true },
    { name: 'secure', value: 'tls-only', domain: '127.0.0.1', secure: true },
    { name: 'expired', value: 'old', domain: '127.0.0.1', expirationDate: 1 },
  ]
  const access: ResearchSession = {
    origin, signal: lifetime.signal,
    async cookies(url) {
      assert.equal(url.origin, origin)
      lifetime.signal.throwIfAborted()
      return researchCookieHeader(jar, url)
    },
  }
  try {
    assert.equal(researchConfigSchema.safeParse({ ...scope, seeds: [origin, other] }).success, false)
    assert.equal(researchConfigSchema.safeParse({ ...scope, seeds: ['http://public.example.com'] }).success, false)
    assert.equal(researchCookieHeader(jar, new URL(origin + '/privateer')), 'account=fixture-session')
    await assert.rejects(fetchResearchPage(origin + '/start', scope, signal), ResearchSessionEnded)
    const page = await fetchResearchPage(origin + '/start', scope, signal, access)
    assert.equal(page.url, origin + '/private/record')
    assert.match(page.body, /Signed-in result/)
    const network = interactiveResearchNetwork({ ...scope, interactive: true }, signal, access)
    assert.equal((await network.respond(new Request(other + '/private/record'))).status, 403)
    assert.equal((await network.respond(new Request(origin + '/private/update', { method: 'POST' }))).status, 403)
    assert.equal((await network.respond(new Request(origin + '/outside'))).status, 403)
    const response = await network.respond(new Request(origin + '/private/record', {
      headers: { cookie: 'forged=discarded', authorization: 'Bearer discarded' },
    }))
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('set-cookie'), null)
    assert.deepEqual(requests, [
      { path: '/start', cookie: 'account=fixture-session', method: 'GET', authorization: undefined },
      { path: '/private/record', cookie: 'private=path-only; account=fixture-session', method: 'GET', authorization: undefined },
      { path: '/outside', cookie: 'account=fixture-session', method: 'GET', authorization: undefined },
      { path: '/private/record', cookie: 'private=path-only; account=fixture-session', method: 'GET', authorization: undefined },
    ])
    lifetime.abort(new ResearchSessionEnded())
    await assert.rejects(fetchResearchPage(origin + '/start', scope, signal, access), ResearchSessionEnded)
    assert.equal((await network.respond(new Request(origin + '/private/record'))).status, 502)
    assert.equal(requests.length, 4)
  } finally {
    site.closeAllConnections()
    decoy.closeAllConnections()
    await Promise.all([new Promise<void>(resolve => site.close(() => resolve())), new Promise<void>(resolve => decoy.close(() => resolve()))])
  }
})

test('An interactive research turn accepts only current control IDs, kinds, and listed options', async () => {
  const url = 'https://docs.example.test/catalog'
  const calls: { step?: ResearchStep; label?: string }[] = []
  const options: ResearchControl[] = [
    { id: 'control-1', kind: 'click', label: 'Open records' },
    { id: 'control-2', kind: 'select', label: 'Region', options: ['North', 'South'] },
  ]
  const prompts: string[] = []
  const reply = { action: 'report', report: 'The selected result was checked.', messages: [] }
  const suggestions = [
    { interact: { type: 'click', target: 'control-1' } },
    { browse: 'source-1' },
    { browse: 'source-1' },
    { interact: { type: 'click', target: 'control-2' } },
    { interact: { type: 'click', target: 'control-1' } },
    { interact: { type: 'select', target: 'control-2', value: 'Unknown option' } },
    { interact: { type: 'select', target: 'control-2', value: 'North' } },
    { interact: { type: 'select', target: 'control-2', value: 'North' } },
    reply,
  ]
  const response = await researchTurn({
    research: { seeds: [url], visits: [], interactive: true },
    prompt: 'Find a catalog item.',
    verifier: false,
    signal: AbortSignal.timeout(5000),
    generate: async prompt => {
      prompts.push(prompt)
      return JSON.stringify(suggestions.shift())
    },
    read: async (address, step, label) => {
      assert.equal(address, url)
      calls.push({ step, label })
      const controls = options.slice(0, step ? 2 : 1)
      if (step?.type === 'select') controls[1] = { ...controls[1], value: step.value }
      return { url, title: 'Catalog', text: 'Catalog inspection ' + calls.length, controls, links: [] }
    },
  })
  assert.deepEqual(JSON.parse(response), reply)
  assert.deepEqual(calls, [
    { step: undefined, label: undefined },
    { step: { type: 'click', target: 'control-1' }, label: 'Open records' },
    { step: { type: 'select', target: 'control-2', value: 'North' }, label: 'Region' },
  ])
  assert.ok(prompts.at(-1)?.includes('Catalog inspection 3'))
})

test('Swarm research follows observed links and gives the verifier recorded page evidence', async () => {
  const welcome = 'https://docs.example.test/start'
  const article = 'https://docs.example.test/article'
  const canonical = 'https://docs.example.test/versions/v1/article'
  const secret = 'citrus ledger 581730'
  const requests: string[] = []
  const prompts: string[] = []
  let browserCalls = 0
  let verificationCalls = 0
  const provider = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    const { messages } = JSON.parse(Buffer.concat(chunks).toString())
    const prompt = String(messages[0].content)
    prompts.push(prompt)
    let body: object
    if (prompt.startsWith('Determine whether the user explicitly specifies')) {
      body = { teamSize: null }
    } else if (prompt.startsWith('Recruit a small swarm')) {
      body = { name: 'Source review', briefing: 'I recruited a researcher.', workers: [{ agent: 'Scout', title: 'Review the bulletin', brief: 'Find the value in the linked bulletin.' }] }
    } else if (prompt.includes('You are a verifier')) {
      verificationCalls += 1
      const receipt = JSON.stringify({ requestedUrl: article, finalUrl: canonical })
      body = verificationCalls === 1 ? { result: 'A malformed verification' } : { passed: prompt.includes(secret) && prompt.includes(receipt), report: 'Checked the recorded bulletin for ' + secret + '.' }
    } else if (prompt.includes(secret)) {
      body = { action: 'report', report: 'The bulletin records ' + secret + '.', messages: [] }
    } else if (prompt.includes('The browser read ' + welcome)) {
      body = { browse: 'source-2' }
    } else {
      browserCalls += 1
      body = { browse: browserCalls === 1 ? 'source-99' : 'source-1' }
    }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(body) } }] }))
  })
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve))
  const address = provider.address()
  assert.ok(address && typeof address !== 'string')
  const store = new Store(':memory:')
  const engine = new Engine(store, undefined, async (url, scope) => {
    assert.deepEqual(scope, { seeds: [welcome] })
    requests.push(url)
    return url === welcome ? {
      url, title: 'Index', text: 'The value is in the bulletin.', links: [{ url: article, title: 'Bulletin' }, { url: 'https://outside.example.test/', title: 'Other site' }],
    } : { url: canonical, title: 'Bulletin', text: 'Value: ' + secret, links: [] }
  })
  try {
    store.saveProvider({ id: 'fixture', kind: 'compatible', name: 'Local fixture', model: 'fixture', baseUrl: `http://127.0.0.1:${address.port}/v1` })
    const { runId } = await engine.command({ type: 'launchSwarm', objective: 'Find the recorded value.', providerId: 'fixture', research: { seeds: [welcome] } })
    assert.ok(runId)
    const deadline = Date.now() + 4500
    while (store.getRun(runId)?.status === 'running' && Date.now() < deadline) await sleep(20)
    const run = store.getRun(runId)!
    assert.equal(run.status, 'complete', JSON.stringify(run.tasks))
    assert.equal(run.tasks.verifier.verified, true)
    assert.equal(verificationCalls, 2)
    assert.deepEqual(requests, [welcome, article])
    assert.ok(prompts.some(prompt => prompt.includes('source-2') && prompt.includes(article)))
    assert.ok(prompts.every(prompt => !prompt.includes('outside.example.test')))
    assert.deepEqual(run.research?.visits.map(visit => [visit.agent, visit.address, visit.page?.url]), [['agent-1', welcome, welcome], ['agent-1', article, canonical]])
    assert.ok(run.research?.visits.every(visit => visit.inference?.model === 'fixture' && !visit.inference.executor))
    assert.ok(run.messages.some(message => message.text === 'Read Bulletin · ' + canonical))
  } finally {
    await engine.close()
    provider.closeAllConnections()
    await new Promise<void>(resolve => provider.close(() => resolve()))
    store.db.close()
  }
})
