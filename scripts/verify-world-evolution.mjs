import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

function desktopActions(evaluate, cdp, evidence) {
  const click = (scope, label) => evaluate(`(() => {
    const button = [...document.querySelectorAll(${JSON.stringify(scope)})].find(item => item.textContent.trim() === ${JSON.stringify(label)})
    if (!button || button.disabled) return false
    const options = button.closest('details.organization-world-options')
    if (options && !options.open) options.querySelector('summary').click()
    button.click(); return true
  })()`)
  const input = (selector, value) => evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)})
    if (!field) throw new Error('Missing input ' + ${JSON.stringify(selector)})
    const prototype = field instanceof HTMLSelectElement ? HTMLSelectElement.prototype : field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(prototype, 'value').set
    setter.call(field, ${JSON.stringify(String(value))})
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  })()`)
  const screenshot = async file => writeFile(join(evidence, file), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  return { click, input, screenshot }
}

export async function verifyWorldEvolution({ evaluate, cdp, waitFor, evidence, live }) {
  const name = live ? 'Spark Resource District' : 'Resource District'
  const { click, input, screenshot } = desktopActions(evaluate, cdp, evidence)
  await waitFor('Worlds entry', () => evaluate(`(() => { const button = document.querySelector('button[aria-label="Worlds"]'); if (!button) return false; button.click(); return true })()`))
  await waitFor('New world button', () => click('.organization-heading button', 'New world'))
  await input('.evolution-new-world input', name)
  await input('.evolution-new-world select', 'live')
  if (live) {
    await waitFor('the saved model connection', () => evaluate(`!!document.querySelector('.evolution-new-world option[value="package-world-model"]')`))
    await input('.evolution-new-world label:nth-of-type(3) select', 'package-world-model')
  }
  assert(await click('.evolution-new-world button', 'Create world'))
  const worldId = await waitFor('a real world with a live scheduler', () => evaluate(`(() => {
    if (!document.querySelector('.evolution-panel') || document.querySelector('.organization-heading h1')?.textContent !== ${JSON.stringify(name)}) return null
    return document.querySelector('.organization-heading select')?.value
  })()`))
  const get = () => evaluate(`window.merocosm.worldEvolution({ type: 'read', worldId: ${JSON.stringify(worldId)} })`)
  assert.equal((await get()).state.laws.capacity, 8)
  if (live) assert.equal((await get()).state.providerId, 'package-world-model')
  await waitFor('the LUMA campus and crew to render', () => evaluate(`(() => {
    const stats = JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}')
    return stats.texturedFacades === 2 && stats.campusConnections === 1 && stats.characterAssets >= 1
  })()`))
  await screenshot('world-start.png')
  await evaluate(`document.querySelector('.evolution-rules').open = true`)
  if (!live) await evaluate(`document.querySelector('.evolution-rules input[name="alliances"]').click()`)
  await input('.evolution-rules input[name="monitorSeconds"]', 5)
  assert(await click('.evolution-panel button', 'Save ground rules'))
  await waitFor('edited ground rules', async () => (await get()).state.lawsRevision === 1)
  const agreement = await waitFor('agents to commit their choice', async () => {
    const result = await get()
    return result.state.agreements[0] && result
  }, live ? 180_000 : 35_000)
  assert.equal(agreement.allocation.unmet, 0)
  assert.equal(agreement.allocation.granted[0] + agreement.allocation.granted[1], 4)
  assert(agreement.events.some(event => event.kind === 'proposal' && event.actor))
  assert(agreement.events.some(event => event.kind === 'decision' && event.actor && event.text.startsWith('Accepted')))
  if (!live) assert.equal(agreement.state.agreements[0].kind, 'appointment')
  if (live) assert(agreement.state.modelCalls >= 2)
  const org = await evaluate(`window.merocosm.society({ type: 'read', id: ${JSON.stringify(worldId)} })`)
  if (agreement.state.agreements[0].kind === 'appointment') {
    assert.equal(org.society.nodes.find(node => node.id === agreement.state.agreements[0].target).parentId, agreement.state.agreements[0].proposer)
    await waitFor('the 3D map to move the specialist out of the district', () => evaluate(`JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}').nodes === 2`))
  } else assert(org.society.links.some(link => link.id === agreement.state.agreements[0].linkId && link.kind === 'collaborates'))
  await waitFor('visible change in Worlds', () => evaluate(`document.querySelector('.evolution-panel')?.innerText.includes('Agreement active')`))
  await screenshot('world-agreement.png')

  await evaluate(`document.querySelector('.evolution-monitor').open = true`)
  await input('.evolution-monitor input:not([type="number"])', 'Queue spare')
  await input('.evolution-monitor input[type="number"]', 2)
  assert(await click('.evolution-panel button', 'Save signal watch'))
  await waitFor('saved monitor', async () => (await get()).state.watch?.name === 'Queue spare')
  await evaluate(`document.querySelector('[aria-label="Close side panel"]').click()`)
  await waitFor('leaving the world view', () => evaluate(`document.querySelector('.assistant-side-panel')?.hidden === true`))
  const signal = { type: 'signal', worldId, requestId: randomUUID(), name: 'Queue spare', value: 1 }
  await evaluate(`window.merocosm.worldEvolution(${JSON.stringify(signal)})`)
  const task = await waitFor('an unattended scheduled follow-up', async () => (await get()).state.task)
  assert.match(task.detail, /Queue spare was 1/)
  await evaluate(`document.querySelector('button[aria-label="Worlds"]').click()`)
  await waitFor('visible follow-up', () => evaluate(`(() => {
    const monitor = document.querySelector('.evolution-monitor')
    if (!monitor) return false
    if (!monitor.open) monitor.open = true
    return document.querySelector('.evolution-task')?.innerText.includes('Review Queue spare')
  })()`))
  await screenshot('world-monitor.png')
  assert(await click('.evolution-panel button', 'Pause world'))
  await waitFor('pause applied', async () => (await get()).state.paused)
  assert(await click('.evolution-panel button', 'Resume world'))
  await waitFor('resume applied', async () => !(await get()).state.paused)
  let flight
  if (!live) {
    const toolbar = '.organization-toolbar button'
    const stats = `JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}')`
    const airborne = `document.querySelector('.campus-survey-telemetry dd')?.textContent`
    const sceneTools = '.organization-scene-tools > summary'
    assert.equal(await evaluate(`!!document.querySelector('.organization-scene-tools')`), false)
    assert(await click('.organization-world-options button', 'Scene authoring and demos'))
    assert.equal(await evaluate(`document.querySelector('.organization-scene-tools').open`), false)
    assert.equal(await evaluate(`
      [...document.querySelectorAll('.organization-scene-tools button')].some(button => button.checkVisibility())`), false)
    assert(await click(sceneTools, 'Edit scene'))
    await waitFor('the flight yard control under Edit scene', () => click(toolbar, 'Add flight yard'))
    await waitFor('the first twelve aircraft docked', () => evaluate(`(${stats}).surveyDrones === 12`))
    assert(await click(sceneTools, 'Edit scene'))
    await waitFor('the field outpost control under Edit scene', () => click(toolbar, 'Add field outpost'))
    await waitFor('the second yard and its beacon', () => evaluate(`(${stats}).fieldBeacons === 1`))
    await evaluate(`(async () => {
      const { society } = await window.merocosm.society({ type: 'read', id: ${JSON.stringify(worldId)} });
      const specialist = society.nodes.find(node => node.id === ${JSON.stringify(agreement.state.agreements[0].target)});
      await window.merocosm.society({ type: 'edit', id: society.id, revision: society.revision, operations: [{ type: 'putNode', node: {
        id: 'flight-observer', name: 'Flight observer', parentId: society.nodes.find(node => !node.parentId).id,
        kind: 'agent', position: { x: 0, z: 10, floor: 0 }, agent: specialist.agent,
        appearance: { character: 'luma-field', rotation: 0 }, purpose: 'Observe the concurrent survey test',
      } }] });
    })()`)
    await waitFor('two-yard flight activity is offered', () => evaluate(`(() => {
      const picker = [...document.querySelectorAll('.campus-survey select')].find(item => [...item.options].some(option => option.value === 'sectors'));
      const option = picker && [...picker.options].find(item => item.value === 'sectors');
      if (!option || option.disabled) return false;
      picker.value = 'sectors'; picker.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`))
    await waitFor('sixteen formed aircraft and enabled survey launch', () => evaluate(`(${stats}).surveyDrones === 16 &&
      [...document.querySelectorAll('.campus-survey button')].some(item => item.textContent === 'Run survey' && !item.disabled)`))
    assert(await click('.organization-map-controls button', 'Fit this view'))
    assert(await click('.campus-survey button', 'Run survey'))
    const started = await waitFor('both survey fleets airborne together in the live world', () => evaluate(`${airborne} === '16 / 16' &&
      (${stats}).activeFieldBeacons === 1 && (${stats}).sceneBuilds`))
    const shortage = (await get()).state.supplyLoss
    assert(await click('.evolution-panel button', shortage ? 'Restore supply' : 'Simulate shortage'))
    const changed = await waitFor('live resource supply changed while the survey was active', async () => {
      const current = (await get()).state
      return current.supplyLoss !== shortage && current
    })
    await evaluate(`(async () => {
      const { society } = await window.merocosm.society({ type: 'read', id: ${JSON.stringify(worldId)} });
      const observer = society.nodes.find(node => node.id === 'flight-observer');
      await window.merocosm.society({ type: 'edit', id: society.id, revision: society.revision, operations: [{ type: 'putNode', node: {
        ...observer, position: { ...observer.position, z: 14 },
      } }] });
    })()`)
    await waitFor('the survey continues through an unrelated place edit', () => evaluate(`(${stats}).sceneBuilds > ${started} &&
      (${stats}).activeFieldBeacons === 1 && Number.parseInt(${airborne} ?? '0', 10) > 0`))
    await screenshot('world-survey-and-capacity.png')
    const surveyed = await waitFor('both fleets return to their pads after surveying the resource district', () => evaluate(`(() => {
      const visited = document.querySelector('.campus-survey-visited')?.textContent;
      return document.querySelector('.campus-survey-telemetry output')?.textContent === 'Recharged and ready' &&
        ${airborne} === '0 / 16' && visited?.includes('Foundry Studio') && visited.includes('Harbor Lab') && visited;
    })()`))
    flight = { aircraft: 16, surveyed, supplyLoss: changed.supplyLoss, recharged: true }
    await screenshot('world-survey-recharged.png')
    assert(await click('.organization-world-options button', 'Close scene tools'))
  }
  const result = await get()
  return { live, name, worldId, laws: result.state.laws, allocation: agreement.allocation, agreement: agreement.state.agreements[0],
    proposal: agreement.events.find(event => event.kind === 'proposal'), consent: agreement.events.find(event => event.actor === agreement.state.agreements[0].acceptedBy),
    modelCalls: agreement.state.modelCalls, scheduledChecks: result.state.checks, task, flight }
}

const customWorld = 'Workshop Cooperative'
const teams = ['Glass', 'Timber', 'Ceramics']
const build = `Build a new world called ${customWorld} with Glass, Timber, and Ceramics teams. Put one agent in each team. Each team needs three machine hours.`
const rules = 'Enable resource coordination with seven machine hours and a five-second monitor interval.'
const rename = 'Rename Timber to Woodshop and use majority voting.'
const inspect = 'What is the saved resource demand for Woodshop?'
const checklist = 'Make a first-day checklist from these two onboarding notes.'

export function worldWorkbenchReply(prompt) {
  if (prompt.includes('You build real Merocosm organizations.') && prompt.includes(customWorld)) return {
    summary: 'Built three independent workshops with a representative in each.', done: true,
    operations: teams.flatMap((name, index) => {
      const id = name.toLowerCase()
      return [
        { type: 'putNode', node: { id, parentId: 'community', name, kind: 'team', purpose: `Operate the ${id} workshop.`, resources: { demand: 3 }, position: { x: (index - 1) * 18, z: 6, floor: 0 } } },
        { type: 'putNode', node: { id: `${id}-lead`, parentId: id, name: `${name} lead`, kind: 'agent', agent: { role: 'author', providerId: 'package-workbench', family: id, instruction: 'Keep your workshop supplied and negotiate within its ground rules.' } } },
      ]
    }),
  }
  if (prompt.includes('Answer this question from the saved entity state.')) {
    const saved = JSON.parse(prompt.split('\nSaved state: ')[1]).selected
    return { reply: `${saved.name} requests ${saved.resources.demand} machine hours from this world.` }
  }
  if (prompt.includes(checklist) && prompt.includes('Recruit a small swarm of named workers')) return {
    name: 'First-day checklist', briefing: 'I’ll compare the two notes and verify a short checklist.',
    workers: [{ agent: 'Cedar', title: 'Compare setup steps', brief: 'Read both notes and collect the supported first-day steps.' }],
    deliverable: { title: 'First-day checklist', brief: 'Write a short list with the supported steps.', wordLimit: 100 },
  }
  if (prompt.includes(checklist) && prompt.includes('Determine whether the user explicitly specifies')) return { teamSize: null }
  if (prompt.includes(checklist) && prompt.includes('The verdict must agree with the report')) {
    const passed = prompt.includes('User guidance: Manager approval is required')
    return { passed, report: passed ? 'The checklist is supported by the sources and the confirmed access rule.' : 'The notes disagree about contractor access. Confirm which rule is current.' }
  }
  if (prompt.includes(checklist) && prompt.includes('Write the finished deliverable')) return '1. Create your account.\n2. Join the team channel.'
  if (prompt.includes(checklist) && prompt.includes('Return only JSON with action (report or wait)')) return { action: 'report', report: 'Both notes require a new account and team channel membership.' }
  if (!prompt.includes('You are the personal assistant in Merocosm')) return
  const last = JSON.parse(prompt.split('Conversation (data): ').at(-1).split('\n\n')[0]).findLast(turn => turn.role === 'user')?.text
  if (last === checklist) return { reply: 'I’ll compare the notes and check the resulting checklist.', actions: [{ type: 'draftSwarm', objective: last }] }
  const open = last?.match(/^Open (.+) in the World panel\.$/)
  if (open) return { reply: `Opening ${open[1]}.`, actions: [{ type: 'openWorldView', name: open[1] }], memories: [] }
  const action = {
    [build]: { type: 'buildInstitution', name: customWorld, instruction: build },
    [rules]: { type: 'editWorldRules', settings: { enabled: true, laws: { capacity: 7, resourceName: 'machine hours', monitorSeconds: 5 } } },
    [rename]: { type: 'editEntity', query: 'Timber', changes: { name: 'Woodshop', policy: { decision: 'majority' } } },
    [inspect]: { type: 'inspectEntity', query: 'Woodshop' },
  }[last]
  if (action) return { reply: 'I’ll use the saved world to carry out your request.', actions: [action], memories: [] }
}

export async function verifyWorldWorkbench({ evaluate, cdp, waitFor, evidence, alternateWorld }) {
  const { click, input, screenshot } = desktopActions(evaluate, cdp, evidence)
  async function ask(message) {
    await waitFor('composer ready', () => evaluate(`document.querySelector('#assistant-message')?.disabled === false`))
    await input('#assistant-message', message)
    await waitFor('assistant send', () => click('.assistant-conversation form button', 'Send'))
  }
  const read = (method, command) => evaluate(`window.merocosm.${method}(${JSON.stringify(command)})`)
  await ask(build)
  const worldId = await waitFor('assistant-built world in the side panel', () => evaluate(`(() => {
    if (document.querySelector('.organization-heading h1')?.textContent !== ${JSON.stringify(customWorld)}) return null
    return document.querySelector('.organization-heading select').value
  })()`))
  await waitFor('three workshops saved by the builder', async () => (await read('society', { type: 'read', id: worldId })).society?.nodes.length === 7)
  assert(await click('.assistant-header-actions button', 'Open world'))
  await waitFor('the live world inspector', () => evaluate(`!!document.querySelector('.evolution-rules')`))
  const tabSelector = '.assistant-side-panel [role="tab"]'
  const tabNames = () => evaluate(`[...document.querySelectorAll(${JSON.stringify(tabSelector)})].map(item => item.textContent.trim())`)
  assert.deepEqual(await tabNames(), ['World'])
  assert(await click('.organization-heading button[aria-label="View world activity"]', 'Activity'))
  await waitFor('the world activity tab', () => evaluate(`!!document.querySelector('.show-world-activity')`))
  assert.deepEqual(await tabNames(), ['World', 'World activity'])
  assert(await click(tabSelector, 'World'))
  await input('#assistant-message', 'Draft survives panel navigation')
  const dragSize = await evaluate(`(() => {
    const divider = document.querySelector('[aria-label="Resize side panel"]'); const start = Number(divider.getAttribute('aria-valuenow'))
    divider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));return start
  })()`)
  await waitFor('keyboard panel resizing', () => evaluate(`Number(document.querySelector('[aria-label="Resize side panel"]').getAttribute('aria-valuenow')) === ${dragSize + 3}`))
  const splitter = await evaluate(`(() => {
    const rect = document.querySelector('[aria-label="Resize side panel"]').getBoundingClientRect()
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
  })()`)
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', ...splitter, button: 'left', buttons: 1, clickCount: 1 })
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', ...splitter, x: splitter.x - 40, button: 'left', buttons: 1 })
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', ...splitter, x: splitter.x - 40, button: 'left', buttons: 0, clickCount: 1 })
  const resized = await waitFor('pointer resizing changes the panel width', () => evaluate(`(() => {
    const width = Number(document.querySelector('[aria-label="Resize side panel"]').getAttribute('aria-valuenow'))
    return width > ${dragSize + 3} && width
  })()`))
  await evaluate(`document.querySelector('[aria-label="Close side panel"]').click()`)
  assert.equal(await evaluate(`document.querySelector('#assistant-message').value`), 'Draft survives panel navigation')
  assert(await click('.assistant-header-actions button', 'Panel'))
  assert.deepEqual(await tabNames(), ['World', 'World activity'])
  assert.equal(await evaluate(`document.querySelector('[role="tab"][aria-selected="true"]').textContent.trim()`), 'World')
  assert.equal(await evaluate(`Number(document.querySelector('[aria-label="Resize side panel"]').getAttribute('aria-valuenow'))`), resized)
  await cdp('Emulation.setDeviceMetricsOverride', { width: 900, height: 680, deviceScaleFactor: 1, mobile: false })
  try {
    await waitFor('both panes and the composer fit the compact desktop window', () => evaluate(`(() => {
      const chat = document.querySelector('.assistant-conversation'), side = document.querySelector('.assistant-side-panel')
      const composer = document.querySelector('.assistant-composer').getBoundingClientRect()
      return chat.clientWidth >= 450 && side.clientWidth >= 270 && composer.bottom <= innerHeight
        && getComputedStyle(document.querySelector('.assistant-sidebar')).display === 'none'
    })()`))
    await screenshot('assistant-compact-split.png')
  } finally { await cdp('Emulation.clearDeviceMetricsOverride') }

  assert(await click(tabSelector, 'World activity'))
  await evaluate(`document.querySelector('[aria-label="Close World activity tab"]').click()`)
  assert.deepEqual(await tabNames(), ['World'])
  assert.equal(await evaluate(`document.querySelector('#assistant-message').value`), 'Draft survives panel navigation')
  await input('.organization-toolbar input[placeholder]', 'Glass')
  await waitFor('Glass on the map', () => evaluate(`(() => {
    const match = [...document.querySelectorAll('.organization-search-results button')].find(button => button.querySelector('strong')?.textContent === 'Glass'); if (!match) return false
    match.click(); return true
  })()`))
  await waitFor('Glass inspector', () => evaluate(`document.querySelector('.world-entity h2')?.textContent === 'Glass'`))
  assert.equal(await evaluate(`document.querySelector('[aria-label="World context in conversation"] span').textContent`), 'Linked world')
  assert(await click('.world-entity header button', 'Use in conversation'))
  assert.match(await evaluate(`document.querySelector('[aria-label="World context in conversation"] span').textContent`), /Workshop Cooperative \/ Glass/)
  assert(await click('.world-entity button', 'Configure team'))
  await input('.world-entity-form input[name="demand"]', 4)
  assert(await click('.world-entity-form button', 'Save changes'))
  await waitFor('the manual edit saved in the real world', async () => (await read('society', { type: 'read', id: worldId })).society?.nodes.find(node => node.id === 'glass')?.resources.demand === 4)
  await ask(rules)
  const result = await waitFor('autonomous agreement in an ordinary world', async () => {
    const found = await read('worldEvolution', { type: 'read', worldId })
    return found.state.agreements.length > 0 && found
  })
  assert.equal(result.participants.length, 3)
  assert.equal(result.state.laws.capacity, 7)
  assert.equal(result.state.laws.resourceName, 'machine hours')
  assert(result.events.some(event => event.kind === 'decision' && event.text.startsWith('Accepted')))
  await ask(rename)
  await waitFor('assistant changes the live inspector', () => evaluate(`document.querySelector('.world-entity h2')?.textContent === 'Woodshop'`))
  const edited = (await read('society', { type: 'read', id: worldId })).society.nodes.find(node => node.id === 'timber')
  assert.equal(edited.policy.decision, 'majority')
  await ask(inspect)
  await waitFor('assistant answers from the edited entity', () => evaluate(`document.querySelector('.assistant-message:last-child')?.innerText.includes('Woodshop requests 3 machine hours')`))
  await screenshot('world-workbench.png')
  await ask(`Open ${alternateWorld} in the World panel.`)
  await waitFor('explicit world change clears the previous attachment', () => evaluate(`
    document.querySelector('.organization-heading h1')?.textContent === ${JSON.stringify(alternateWorld)} &&
    document.querySelector('[aria-label="World context in conversation"] span')?.textContent === 'Linked world'`))
  const createFromAssistant = async label => {
    assert(await click('.assistant-create-menu summary', 'Create'))
    assert(await click('.assistant-create-menu button', label))
  }
  const previousChat = await evaluate(`document.querySelector('.assistant-sidebar [aria-current="true"]')?.textContent.trim()`)
  assert(previousChat)
  await createFromAssistant('New world')
  await input('dialog[open] .evolution-new-world select', 'sky-garden')
  await waitFor('the starter name and preview in the Assistant form', () => evaluate(`(() => {
    const preview = document.querySelector('dialog[open] .survey-campus-template img')
    return preview?.naturalWidth > 0 && document.querySelector('dialog[open] .evolution-new-world input')?.value === 'LUMA Sky Garden'
  })()`))
  assert(await click('dialog[open] button', 'Create world'))
  const starterWorld = await waitFor('the new starter world opens with its own conversation', () => evaluate(`(() => {
    if (document.querySelector('.organization-heading h1')?.textContent !== 'LUMA Sky Garden' ||
        document.querySelector('.assistant-transcript article') || document.querySelector('dialog[open]')) return null
    return document.querySelector('.organization-heading select').value
  })()`))
  const starterSnapshot = (await read('world', { type: 'read', worldId: starterWorld })).snapshot
  assert.equal(starterSnapshot.projects.length, 0)
  assert.equal(await evaluate(`document.querySelector('.organization-heading h1').classList.contains('sr-only')`), true)
  const controls = await evaluate(`(() => ({
    breadcrumb: !!document.querySelector('[aria-label="Organization path"]'),
    floor: !!document.querySelector('.organization-toolbar select'),
    edit: !!document.querySelector('.organization-scene-tools'),
    scenePreview: !!document.querySelector('.organization-scene-preview'),
    walk: document.querySelector('.walkway-tour')?.checkVisibility() ?? false
  }))()`)
  assert.deepEqual(controls, { breadcrumb: false, floor: false, edit: false, scenePreview: false, walk: false })
  await screenshot('world-browsing.png')
  await evaluate(`document.querySelector('.organization-places summary').click()`)
  assert(await click('button[aria-label="Enter Sky Garden reading room"]', 'Enter →'))
  await waitFor('the current room and its world are shown in the path', () => evaluate(`
    document.querySelector('[aria-label="Organization path"] [aria-current="location"]')?.textContent === 'Sky Garden reading room'`))
  await screenshot('world-room-navigation.png')
  assert(await click('button[aria-label="Go to LUMA Sky Garden"]', 'LUMA Sky Garden'))
  await waitFor('returning to the world removes the room path', () => evaluate(`!document.querySelector('[aria-label="Organization path"]')`))
  assert(await click('.organization-world-options button', 'Scene authoring and demos'))
  await waitFor('explicit scene tools reveal the level filter and guided walk', () => evaluate(`
    document.querySelector('.organization-toolbar select')?.options.length === 3 &&
    !!document.querySelector('.organization-scene-tools') &&
    document.querySelector('[aria-label="Guided walk"]')?.checkVisibility() === true`))
  assert.equal(await evaluate(`document.querySelector('.organization-scene-preview').open`), false)
  assert.equal(await evaluate(`document.querySelector('select[aria-label="Campus lighting"]').checkVisibility()`), false)
  assert.equal(await evaluate(`document.querySelector('select[aria-label="Campus weather"]').checkVisibility()`), false)
  assert(await click('.organization-scene-preview > summary', 'Scene preview'))
  await input('select[aria-label="Campus lighting"]', 'golden-hour')
  await input('select[aria-label="Campus weather"]', 'rain')
  await waitFor('lighting and rain change only the scene preview', () => evaluate(`(() => {
    const stats = JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}')
    return stats.lightingMode === 'golden-hour' && stats.campusWeather?.mode === 'rain'
  })()`))
  assert.equal((await read('world', { type: 'read', worldId: starterWorld })).snapshot.revision, starterSnapshot.revision)
  await screenshot('world-scene-preview.png')
  assert(await click('.organization-world-options button', 'Close scene tools'))
  assert.equal(await evaluate(`!!document.querySelector('.organization-toolbar select')`), false)
  assert.equal((await read('assistant', { type: 'list' })).sessions[0].organization.id, starterWorld)
  assert(await click('.assistant-session', previousChat))
  await waitFor('the previous conversation is available beside the new world', () => evaluate(`
    !!document.querySelector('.assistant-transcript article') &&
    document.querySelector('.organization-heading select')?.value === ${JSON.stringify(starterWorld)}`))

  await createFromAssistant('New project')
  const selectedWorld = await waitFor('the visible world is preselected even though the conversation is linked elsewhere', () => evaluate(`(() => {
    const picker = document.querySelector('dialog[open] select')
    return picker && !picker.disabled && picker.value
  })()`))
  assert.equal(selectedWorld, starterWorld)
  await screenshot('assistant-new-project.png')
  const projectTitle = 'Garden operations'
  await input('dialog[open] input[name="title"]', projectTitle)
  assert(await click('dialog[open] button', 'Create project'))
  await waitFor('the new project appears selected in the right panel and opens its conversation', () => evaluate(`
    !document.querySelector('dialog[open]') &&
    document.querySelector('.assistant-conversation header p')?.textContent === ${JSON.stringify(projectTitle)} &&
    document.querySelector('.world-entity h2')?.textContent === ${JSON.stringify(projectTitle)} &&
    document.querySelector('.organization-heading select')?.value === ${JSON.stringify(starterWorld)} &&
    !document.querySelector('.assistant-transcript article')`))
  const project = (await read('world', { type: 'read', worldId: starterWorld })).snapshot.projects.find(item => item.title === projectTitle)
  assert(project)
  const projectChat = (await read('assistant', { type: 'list' })).sessions.find(item => item.projectId === project.id)
  assert.deepEqual(projectChat.organization, { id: starterWorld, focusId: project.rootId })
  await screenshot('assistant-project-open.png')
  await evaluate(`document.querySelector('[aria-label="Close side panel"]').click()`)
  for (const [name, text] of [
    ['Handbook.md', 'Create an account and join the team channel. Contractors need manager approval.'],
    ['Setup guide.md', 'Create an account and join the team channel. Contractors receive access on day one.'],
  ]) {
    assert(await click('.assistant-composer button', 'Pin source'))
    await input('dialog[open] input[name="name"]', name)
    await input('dialog[open] textarea[name="text"]', text)
    assert(await click('dialog[open] button', 'Attach source'))
    await waitFor('source attached', () => evaluate(`document.querySelector('.assistant-composer').textContent.includes(${JSON.stringify(name)})`))
  }
  await ask(checklist)
  await waitFor('inline plan', () => evaluate(`!!document.querySelector('.assistant-inline-plan') && !document.querySelector('dialog[open]')`))
  assert.equal(await evaluate(`!!document.querySelector('.assistant-inline-plan input[aria-label="Find planned assignments"]')`), false)
  await screenshot('assistant-plan.png')
  assert(await click('.assistant-inline-plan button', 'Start work'))
  await waitFor('the source conflict appears in the conversation', () => evaluate(`document.querySelector('.assistant-run-blocker')?.textContent.includes('The notes disagree')`))
  assert.equal(await evaluate(`document.querySelector('.assistant-side-panel').hidden`), true)
  assert.equal(await evaluate(`!!document.querySelector('.observation-theater')`), false)
  assert.equal(await evaluate(`[...document.querySelectorAll('.assistant-actions button')].some(button => button.textContent.trim() === 'Prepare plan')`), false)
  await screenshot('assistant-blocked.png')
  await input('.assistant-run-blocker textarea', 'Manager approval is required')
  assert(await click('.assistant-run-blocker button', 'Save guidance and retry'))
  await waitFor('verified deliverable in the original conversation', () => evaluate(`document.querySelector('.assistant-run-result')?.textContent.includes('Join the team channel')`))
  await screenshot('assistant-result.png')
  assert(await click('.assistant-source-link', 'Handbook.md'))
  await waitFor('the content of Handbook.md in its own tab', () => evaluate(`document.querySelector('.dock-evidence:not([hidden]) pre')?.textContent.includes('manager approval')`))
  assert(await click('.assistant-source-link', 'Setup guide.md'))
  assert(await click('.assistant-source-link', 'Handbook.md'))
  assert.deepEqual(await tabNames(), ['World', 'Handbook.md', 'Setup guide.md'])
  assert.equal(await evaluate(`document.querySelector('[role="tab"][aria-selected="true"]').textContent.trim()`), 'Handbook.md')
  assert(await click('.assistant-run-card button', 'View activity'))
  assert.deepEqual(await tabNames(), ['World', 'Handbook.md', 'Setup guide.md', 'First-day checklist'])
  await evaluate(`document.querySelector('[role="tab"][aria-selected="true"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))`)
  assert.deepEqual(await tabNames(), ['World', 'Handbook.md', 'Setup guide.md'])
  assert.equal(await evaluate(`document.querySelector('[role="tab"][aria-selected="true"]').textContent.trim()`), 'Setup guide.md')
  await screenshot('assistant-context-tabs.png')
  const sessionWithRun = await read('assistant', { type: 'read', id: projectChat.id })
  const linkedRun = (await read('world', { type: 'list' })).runLinks.find(item => item.runId === sessionWithRun.session.runId)
  assert.deepEqual(linkedRun, { runId: sessionWithRun.session.runId, worldId: starterWorld, projectId: project.id })
  assert.equal((await read('world', { type: 'list' })).worlds.filter(world => world.name === 'First-day checklist').length, 0)
  assert(await click(tabSelector, 'World'))
  assert(await click('.organization-heading button[aria-label="View world activity"]', 'Activity'))
  await waitFor('the approved run appears in the project’s World activity', () => evaluate(`
    document.querySelector('.world-run-list')?.textContent.includes('First-day checklist')`))
  return { worldId, starterWorld, project, linkedRun, laws: result.state.laws, participants: result.participants, agreement: result.state.agreements[0], edited: edited.name,
    contextualTabs: true, verifiedResultInConversation: true, recoveredVerifierInConversation: true }
}

const wikiWorld = 'Evidence Commons'
const wikiBuild = 'Build Evidence Commons with a Research Guild, an independent Evidence Council, and an agent in each. Give the Council authority over the Guild. Create a workflow that checks the reported total of 42 from a pinned CSV.'
const wikiLaunch = 'Run the Evidence review workflow on my pinned CSV.'
const wikiRename = 'Rename Mira to Mira Chen and preserve her role and instructions.'

export function worldWikiReply(prompt) {
  if (prompt.includes('You build real Merocosm organizations.') && prompt.includes(wikiWorld)) {
    return { summary: 'Created the Research Guild, independent Evidence Council, and source-checking workflow.', done: true, operations: [
      { type: 'putNode', node: { id: 'research', parentId: 'community', kind: 'team', name: 'Research Guild',
        purpose: 'Trace each reported metric back to the supplied data before it is used.' } },
      { type: 'putNode', node: { id: 'council', parentId: 'community', kind: 'council', name: 'Evidence Council',
        purpose: 'Independently review claims from the Research Guild.' } },
      { type: 'putNode', node: { id: 'mira', parentId: 'research', kind: 'agent', name: 'Mira', purpose: 'Check the metric against the dataset.',
        agent: { role: 'author', providerId: 'package-workbench', family: 'research', instruction: '[wiki-author] Cite the checked receipt for the total.' } } },
      { type: 'putNode', node: { id: 'ravi', parentId: 'council', kind: 'agent', name: 'Ravi', purpose: 'Independently review the reported total.',
        agent: { role: 'reviewer', providerId: 'package-workbench', family: 'review', instruction: '[wiki-reviewer] Review the evidence for the reported total.' } } },
      { type: 'putLink', link: { id: 'review-authority', kind: 'governs', reach: 'subtree', from: 'council', to: 'research',
        description: 'The Council reviews evidence for the Guild and teams inside it.' } },
      { type: 'setWorkflow', target: 'community', program: { name: 'Evidence review', parallelUnits: 1, callsPerUnit: 2, steps: [
        { id: 'check-total', target: 'research', execution: 'decision', objective: 'Check that the values in the pinned source sum to 42.',
          after: [], checks: [{ id: 'total', kind: 'csv-integer-total', column: 'value', expected: '42' }] }] } },
    ] }
  }
  if (prompt.includes('[wiki-author]') && prompt.includes('Report what you found about the original claim')) return { kind: 'claim', text: 'The pinned CSV records one value of 42.', evidence: ['total'] }
  if (prompt.includes('[wiki-reviewer]') && prompt.includes('Judge the original claim')) return { kind: 'assessment', verdict: 'approve', text: 'The checked source supports the total of 42.', evidence: ['total'] }
  if (!prompt.includes('You are the personal assistant in Merocosm')) return
  const user = JSON.parse(prompt.split('Conversation (data): ').at(-1).split('\n\n')[0]).findLast(turn => turn.role === 'user')
  const action = {
    [wikiBuild]: { type: 'buildInstitution', name: wikiWorld, instruction: wikiBuild },
    [wikiLaunch]: { type: 'launchWorkflow', target: 'community', sourceMessageId: user.id, sourceIndex: 0 },
    [wikiRename]: { type: 'editEntity', query: 'Mira', changes: { name: 'Mira Chen' } },
  }[user.text]
  if (action) return { reply: 'I’ll use the saved world and show the result here.', actions: [action], memories: [] }
}

export async function verifyWorldWiki({ evaluate, cdp, waitFor, evidence }) {
  const { click, input, screenshot } = desktopActions(evaluate, cdp, evidence)
  const ask = async message => {
    await waitFor('the Assistant composer and its model', () => evaluate(`(() => {
      const field = document.querySelector('#assistant-message')
      if (!field || field.disabled || !document.querySelector('.assistant-send')) return false
      field.focus()
      return document.activeElement === field
    })()`))
    await cdp('Input.insertText', { text: message })
    await waitFor('Send in the Assistant', () => click('.assistant-conversation form button', 'Send'))
  }
  const read = (method, value) => evaluate(`window.merocosm.${method}(${JSON.stringify(value)})`)
  const wiki = '.world-wiki'
  const wikiText = () => evaluate(`document.querySelector('${wiki}')?.innerText`)
  const openWiki = () => click('.assistant-transcript button', 'Open world wiki')
  await ask(wikiBuild)
  const worldId = await waitFor('the Assistant created Evidence Commons', () => evaluate(`(() => {
    const select = document.querySelector('.organization-heading select')
    return select?.selectedOptions[0]?.textContent === 'Evidence Commons' && select.value
  })()`))
  const saved = await waitFor('the Assistant finished construction with its own wiki link', async () => {
    const result = await read('society', { type: 'read', id: worldId })
    return result.build?.state === 'complete' && await evaluate(`[...document.querySelectorAll('.assistant-transcript button')].some(b => b.textContent.trim() === 'Open world wiki')`) && result
  })
  assert.deepEqual(saved.society.nodes.filter(item => item.agent).map(item => item.name).sort(), ['Mira', 'Ravi'])
  assert.equal(saved.society.links[0].reach, 'subtree')
  assert(await openWiki())
  await waitFor('the World wiki opens from the construction result', async () => (await wikiText())?.includes('Workflow · Evidence review'))
  assert.match(await wikiText(), /Research Guild/)
  assert.match(await wikiText(), /Evidence Council/)
  assert.match(await wikiText(), /recorded evidence check/)
  await screenshot('world-wiki-overview.png')

  assert(await click('.world-wiki .wiki-link', 'Research Guild'))
  await waitFor('the Guild page explains its governing Council', async () => (await wikiText())?.includes('The Council reviews evidence for the Guild'))
  assert.match(await wikiText(), /Trace each reported metric/)
  assert(await click('.world-wiki .wiki-link', 'Mira'))
  await waitFor('Mira’s assigned evidence-checking role is documented', async () => (await wikiText())?.includes('Cite the checked receipt'))
  await screenshot('world-wiki-agent.png')
  const original = (await read('world', { type: 'wiki', worldId, nodeId: 'mira' })).wiki
  assert.equal(original.latest, true)
  assert.equal(original.revision, saved.society.revision)

  assert(await click('.assistant-composer button', 'Pin source'))
  await input('dialog[open] input[name="name"]', 'Metrics.csv')
  await input('dialog[open] textarea[name="text"]', 'value\n42')
  assert(await click('dialog[open] button', 'Attach source'))
  await ask(wikiLaunch)
  const completed = await waitFor('the configured author and reviewer finish the saved workflow', async () => {
    const result = await read('society', { type: 'read', id: worldId })
    return result.programs?.[0]?.state === 'complete' && result
  })
  const decisions = completed.executions
  assert.equal(decisions[0].decision.verdict, 'approved', JSON.stringify(decisions))
  await waitFor('the verified decision is visible in the conversation', () => evaluate(`
    document.querySelector('[aria-label="Institutional work progress"]')?.textContent.includes('check total · approved')`))
  assert.equal(completed.executions[0].spent.inferenceCalls, 2)
  const execution = completed.executions[0]
  const audit = await read('society', { type: 'exportProgramAudit', id: worldId, programId: completed.programs[0].id })
  assert.equal(JSON.parse(audit.auditBundle).payload.workflow.sourceText, 'value\n42')
  assert.match(audit.auditHash, /^[0-9a-f]{64}$/)
  await writeFile(join(evidence, 'wiki-workflow-audit.json'), audit.auditBundle)
  assert(await click('.world-wiki .wiki-link', 'Evidence Commons'))
  await waitFor('the wiki shows the real decision and journal head', async () => (await wikiText())?.includes(execution.head.slice(0, 16)))
  assert.match(await wikiText(), /approved/)
  await evaluate(`[...document.querySelectorAll('.world-wiki h3')].find(heading => heading.textContent === 'Observed work').scrollIntoView({ block: 'center' })`)
  await screenshot('world-wiki-observed-work.png')

  await ask(wikiRename)
  const amended = await waitFor('the Assistant edits the saved agent', async () => {
    const current = await read('world', { type: 'wiki', worldId, nodeId: 'mira' })
    return current.wiki.node.name === 'Mira Chen' && current.wiki
  })
  assert.equal(amended.revision, original.revision + 1)
  assert.notEqual(amended.targetHash, original.targetHash)
  await input('.world-wiki select', original.targetHash)
  await waitFor('the reader can reopen the version used for the work', async () => (await wikiText())?.includes('Workflow · Evidence review'))
  const previous = (await read('world', { type: 'wiki', worldId, nodeId: 'mira', targetHash: original.targetHash })).wiki
  assert.equal(previous.node.name, 'Mira')
  assert.equal(previous.latest, false)
  assert.equal(amended.node.agent.instruction, previous.node.agent.instruction)
  assert.equal((await read('society', { type: 'read', id: worldId })).executions[0].revision, original.revision)
  await evaluate(`document.querySelector('[aria-label="Resize side panel"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))`)
  await waitFor('the wiki fits the narrowest panel without horizontal scrolling', () => evaluate(`(() => {
    const divider = document.querySelector('[aria-label="Resize side panel"]')
    const panel = document.querySelector('.assistant-panel-content')
    return divider.getAttribute('aria-valuenow') === divider.getAttribute('aria-valuemin') && panel.scrollWidth <= panel.clientWidth + 1
  })()`))
  await evaluate(`document.querySelector('.assistant-panel-content').scrollTop = 0`)
  await screenshot('world-wiki-narrow-panel.png')
  return { worldId, builtCollectives: ['Research Guild', 'Evidence Council'], agents: ['Mira', 'Ravi'],
    documentedRevision: original.revision, updatedRevision: amended.revision, snapshotHash: original.targetHash,
    workflowId: completed.programs[0].id, journal: execution.head, auditHash: audit.auditHash, verdict: execution.decision.verdict, simulatedModel: true }
}
