import { plantLandscape } from "@merocosm/worlds/ui/luma-meadow-planting"
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { contentHash } from "../build/src/kernel/canonical.js"
import { replayJournal } from "../build/src/kernel/journal.js"
import { sitePresetIds, sitePresets } from "@merocosm/worlds/shared/luma-site-presets"
import { arcadeFacadeIds, facadeSlots, forumFacadeIds, marketFacadeIds } from "@merocosm/worlds/shared/luma-architecture-kit"
import { siteLayoutBounds } from "@merocosm/worlds/ui/luma-site-layout"
import { fitOrganizationCamera } from "@merocosm/worlds/ui/organization-map-layout"
import { PerspectiveCamera, Vector3 } from 'three'

const exec = promisify(execFile)

const sceneControl = locator => `(() => {
  const control = (${locator})
  const section = control?.closest('details.organization-scene-tools, details.organization-scene-preview, details.organization-world-options')
  if (section && !section.open) section.querySelector('summary').click()
  return control
})()`

export async function enableSceneTools({ evaluate, waitFor }) {
  await waitFor('the World options menu', () => evaluate(`!!document.querySelector('.organization-world-options > summary')`))
  await evaluate(`(() => {
    const options = document.querySelector('.organization-world-options')
    const button = [...options.querySelectorAll('button')].find(item => item.textContent.trim() === 'Scene authoring and demos')
    if (!button) return
    if (!options.open) options.querySelector('summary').click()
    button.click()
  })()`)
}

export function studioFixture(prompt, candidate) {
  if (prompt.includes('You are the personal assistant in Merocosm') && prompt.includes('Arcade District')) return {
    reply: 'I will open the world and start the request.', memories: [],
    actions: [{ type: 'startProjectWork', deliverable: 'playable-browser', world: 'Arcade District',
      requester: 'Play Research', builder: 'Lantern Game Studio',
      brief: 'Build an original, playable offline strategy game about distributing scarce supplies. Show the goal, the choices, and an outcome.' }],
  }
  if (prompt.includes('Develop an original, actionable small web strategy game concept')) return {
    title: 'Harbor Lights',
    findings: 'Balance sending cargo into the harbor against a finite fuel budget. A complete run should earn three cargo before running short. The game should explain every move and let a player start again.',
    request: 'Build Harbor Lights as a playable offline turn-based game. Start with three units of fuel, gain one cargo on a delivery, and lose if the player spends fuel without collecting enough cargo.',
  }
  if (prompt.includes('You are the studio game developer')) return {
    title: 'Harbor Lights',
    notes: 'Send three deliveries before running out of fuel. Exploring the harbor uses fuel without delivering cargo.',
    markup: '<main><h1>Harbor Lights</h1><p>Deliver three cargo before your fuel runs out.</p><p id="status" data-outcome="playing">Ready</p><div id="game"></div><button id="restart">Restart</button></main>',
    css: 'body{color:#effdff;background:#113742;font:18px system-ui;margin:8vh auto;max-width:38rem} button{padding:12px;margin-right:10px}',
    script: `const board=document.querySelector('#game'), status=document.querySelector('#status'); let fuel,cargo;
function draw(){const won=cargo===3,lost=!won&&fuel===0; status.dataset.outcome=won?'won':lost?'lost':'playing';status.textContent=won?'Harbor supplied':lost?'Out of fuel':'Plan your route'; board.innerHTML='<p>Fuel '+fuel+' · Cargo '+cargo+'</p><button data-move="deliver">Deliver</button><button data-move="explore">Explore</button>';for(const button of board.querySelectorAll('button')){button.disabled=won||lost;button.onclick=()=>{fuel--;if(button.dataset.move==='deliver')cargo++;draw()}}}
function restart(){fuel=3;cargo=0;draw()}document.querySelector('#restart').onclick=restart;restart();`,
    win: ['deliver', 'deliver', 'deliver'],
    lose: candidate === 1 ? ['deliver'] : ['explore', 'explore', 'explore'],
  }
  if (prompt.includes('Review delivery of ') && prompt.includes('played-in-browser')) {
    return prompt.includes('with kind "assessment"') ? { kind: 'assessment', verdict: 'approve', text: 'Four required browser interactions passed for the pinned commit.', evidence: ['played-in-browser'] }
      : { kind: 'claim', text: 'The browser verified this exact game build.', evidence: ['played-in-browser'] }
  }
}

export async function verifyWorldWork({ evaluate, cdp, waitFor, evidence, debugOrigin, directory, live, resumeBuild, resumeReview }) {
  await waitFor('the desktop assistant', () => evaluate(`!!window.merocosm?.worldWork && !!document.querySelector('#assistant-message')`))
  assert.deepEqual(await evaluate(`(async () => (await window.merocosm.world({type:'list'})).worlds)()`), [])
  await evaluate(`document.querySelector('button[aria-label="Worlds"]').click()`)
  await waitFor('the clean Worlds page', () => evaluate(`document.querySelector('.organization-heading h1')?.textContent === 'Worlds'`))
  assert.equal(await evaluate(`document.body.innerText.includes('Lantern Game Studio') || document.body.innerText.includes('Commission a game') || !!document.querySelector('input[aria-label*="replay" i]')`), false)
  await evaluate(`document.querySelector('[aria-label="Close side panel"]').click()`)
  await waitFor('returning to the assistant from Worlds', () => evaluate(`!!document.querySelector('#assistant-message')`))

  await evaluate(`(async () => { const state = await window.merocosm.assistant({ type:'list' });await window.merocosm.assistant({ type:'configure',preferences:{ ...state.preferences,providerId:'package-studio' } }) })()`)
  await evaluate(`document.querySelector('#assistant-message').focus()`)
  await cdp('Input.insertText', { text: 'Create a fresh world called Arcade District with Play Research and Lantern Game Studio. Have Play Research write the brief and ask Lantern Game Studio to build and deliver Frostlight Dispatch, an original polished offline strategy game. The village starts with 5 heat and 2 wood. At each of four turns you can burn 1 wood for 6 heat or gather 2 wood. Then the storm takes 2, 3, 4, or 5 heat respectively. Survive all four turns to win. Burn, gather, burn, burn wins. Gathering twice loses when heat reaches zero. Test both paths and restart before release. Open the world so I can follow it.' })
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })
  await evaluate(`(() => {
    const flights = new Set();
    const rover = new Set();
    window.testCourierFlights = flights;
    window.testRoverStages = rover;
    new MutationObserver(records => {
      for (const record of records) {
        if (record.target.dataset.courier) flights.add(record.target.dataset.courier);
        if (record.target.dataset.rover) rover.add(record.target.dataset.rover);
      }
    }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-courier','data-rover'] });
  })()`)
  await evaluate(`document.querySelector('.assistant-composer').requestSubmit()`)
  const world = await waitFor('the fresh world with two projects', () => evaluate(`(async () => {
    const worlds = await window.merocosm.world({type:'list'})
    const world = worlds.worlds.find(world => world.name === 'Arcade District')
    if (!world) return null
    const snapshot = (await window.merocosm.world({type:'read',worldId:world.id})).snapshot
    return snapshot.projects.length === 2 && snapshot
  })()`))
  assert.equal(world.projects[0].title, 'Play Research')
  assert.equal(world.projects[1].title, 'Lantern Game Studio')
  assert(world.projects.every(project => project.access === 'isolated'))
  const commission = await waitFor('the saved commission', () => evaluate(`(async () => (await window.merocosm.worldWork({type:'list',worldId:${JSON.stringify(world.worldId)}})).commissions[0])()`))
  if (resumeBuild) {
    await waitFor('the brief courier to depart before entering the studio', () => evaluate(`window.testCourierFlights.has('brief')`))
    const styleStudio = async asset => evaluate(`(async () => {
      const data = await window.merocosm.society({ type: 'read', id: ${JSON.stringify(world.worldId)} });
      const place = data.society.nodes.find(node => node.id === ${JSON.stringify(commission.to.rootId)});
      await window.merocosm.society({ type: 'edit', id: data.society.id, revision: data.society.revision, operations: [{
        type: 'putNode', node: { ...place, appearance: { ...place.appearance, asset: ${JSON.stringify(asset)}, roomStyle: undefined } }
      }] });
    })()`)
    await styleStudio('luma/flight-hangar')
    await waitFor('the studio shortcut to open', () => evaluate(`(() => {
      const studio = [...document.querySelectorAll('[aria-label="Participating projects"] button')]
        .find(button => button.textContent === 'Lantern Game Studio');
      if (!studio) return false;
      studio.click(); return true;
    })()`))
    const stats = `JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}')`
    await waitFor('the live crew operating the hangar inspection gantry', () => evaluate(`${stats}.roomStyle === 'habitat-airframe' &&
      ${stats}.consoleCrew === 1 && ${stats}.activeEquipment === 1 && ${stats}.crewMotion?.includes('Operate')`))
    await writeFile(join(evidence, 'drone-workshop-working.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
    await styleStudio('luma/supply-depot')
    await waitFor('the assigned developer to walk to the dispatch station', () => evaluate(`${stats}.roomStyle === 'habitat-logistics' && ${stats}.walkingCrew === 1`))
    await waitFor('the developer activating the parcel conveyor while the commission is building', () => evaluate(`${stats}.roomStyle === 'habitat-logistics' &&
      ${stats}.consoleCrew === 1 && ${stats}.activeEquipment === 1 && ${stats}.crewMotion?.includes('Operate')`))
    await writeFile(join(evidence, 'console-working.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
    resumeBuild()
    await waitFor('the developer returning and acknowledging their work at the saved place', () => evaluate(`${stats}.crewMotion?.includes('Acknowledge')`))
    await evaluate(`[...document.querySelectorAll('[aria-label="Organization path"] button')]
      .find(button => button.textContent === 'Arcade District').click()`)
    await waitFor('the campus ready to show the approved delivery', () => evaluate(`${stats}.campusConnections === 1`))
    resumeReview?.()
  }
  return verifyWorkDelivery({ evaluate, cdp, waitFor, evidence, debugOrigin, directory, live, world, commission, roverDelivery: !!resumeBuild })
}

export async function verifySavedCandidate({ evaluate, cdp, waitFor, evidence, debugOrigin, directory }) {
  await waitFor('the workbench and its bridge', () => evaluate(`!!window.merocosm?.worldWork && !!document.querySelector('button[aria-label="Worlds"]')`))
  const world = await evaluate(`(async () => {
    const worlds = await window.merocosm.world({type:'list'})
    const entry = worlds.worlds.find(world => world.name === 'Arcade District')
    return (await window.merocosm.world({type:'read',worldId:entry.id})).snapshot
  })()`)
  const commission = await evaluate(`(async () => (await window.merocosm.worldWork({type:'list',worldId:${JSON.stringify(world.worldId)}})).commissions[0])()`)
  const existing = commission.commits.find(commit => commit.id.startsWith('550e1d640'))
  assert(existing, 'The exact previously committed Spark build is required.')
  if (commission.status === 'interrupted') {
    await evaluate(`window.merocosm.worldWork({type:'continue',id:${JSON.stringify(commission.id)}})`)
    await waitFor('reconciling the interrupted attempt', () => evaluate(`(async () => (await window.merocosm.worldWork({type:'read',id:${JSON.stringify(commission.id)}})).commission.status === 'failed')()`))
  }
  await evaluate(`document.querySelector('button[aria-label="Worlds"]').click()`)
  await waitFor('the retained real-model world', () => evaluate(`document.querySelector('.organization-heading h1')?.textContent === 'Arcade District' && !!document.querySelector('[aria-label="Project work"]')`))
  await evaluate(`window.merocosm.worldWork({type:'recheck',id:${JSON.stringify(commission.id)},commit:${JSON.stringify(existing.id)},win:['burn','gather','burn','burn'],lose:['gather','gather']})`)
  await waitFor('the new playtest entering the world journal', () => evaluate(`(async () => {const result=await window.merocosm.worldWork({type:'read',id:${JSON.stringify(commission.id)}});return result.commission.status !== 'failed'})()`))
  return verifyWorkDelivery({ evaluate, cdp, waitFor, evidence, debugOrigin, directory, live: true, world, commission, reviewedCommit: existing.id })
}

async function verifyWorkDelivery({ evaluate, cdp, waitFor, evidence, debugOrigin, directory, live, world, commission, reviewedCommit, roverDelivery = false }) {
  const read = `window.merocosm.worldWork({type:'read',id:${JSON.stringify(commission.id)}})`
  await waitFor('the game commission visible next to the world map', () => evaluate(`!!document.querySelector('.organization-map canvas') && !!document.querySelector('[aria-label="Project work"]')`))
  const screenshot = async name => writeFile(join(evidence, name), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  assert.equal(await evaluate(`document.body.innerText.includes('Commission a game') || !!document.querySelector('input[aria-label*="replay" i]')`), false)
  await screenshot('studio-working.png')
  const saved = await waitFor('the commission to reach a delivery or stop', () => evaluate(`(async () => { const result = await ${read};return ['delivered','declined','failed','interrupted'].includes(result.commission.status) && result })()`), live ? 960000 : 60000)
  await writeFile(join(evidence, 'activity.json'), JSON.stringify(saved, null, 2) + '\n')
  assert.equal(saved.commission.status, 'delivered', saved.commission.error ?? JSON.stringify(saved.events.slice(-5)))
  const released = saved.commission
  assert(saved.events.every(event => event.worldSequence > 0 && /^[0-9a-f]{64}$/.test(event.worldHash)))
  if (!live) {
    assert.equal(released.attempts, 2)
    assert(saved.events.some(event => event.body?.includes('Failed: Play to a loss')))
  }
  assert.equal(released.checks.length, 4)
  assert(released.checks.every(check => check.passed))
  const messages = saved.events.filter(event => event.kernel === 'communication')
  assert.deepEqual(messages.map(message => [message.from, message.to]), [['Play Research', 'Lantern Game Studio'], ['Lantern Game Studio', 'Play Research']])
  if (!reviewedCommit) {
    assert.deepEqual(messages.map(message => message.handoff), [
      { fromPlaceId: released.from.rootId, toPlaceId: released.to.rootId, kind: 'brief' },
      { fromPlaceId: released.to.rootId, toPlaceId: released.from.rootId, kind: 'delivery' },
    ])
    await waitFor('textured facades, animated foliage, and the commissioning brief in flight', () => evaluate(`(() => {
      const stats = JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}');
      return stats.texturedFacades === 2 && stats.campusConnections === 1 && stats.campusDecorations > 0 && stats.windFinishes > 0 &&
        window.testCourierFlights.has('brief');
    })()`))
    if (roverDelivery) {
      await waitFor('the approved depot delivery yielding at the marked crossing', () => evaluate(`document.querySelector('.organization-map')?.dataset.rover === 'yielding'`))
      await screenshot('rover-crossing.png')
      await waitFor('the ground delivery arriving at its destination', () => evaluate(`window.testRoverStages.has('driving') && window.testRoverStages.has('arrived')`))
    } else await waitFor('the courier delivery in flight', () => evaluate(`window.testCourierFlights.has('delivery')`))
  }
  assert(released.briefCommit)
  assert(released.commits.length >= 2)

  await waitFor('the delivered activity card', () => evaluate(`[...document.querySelectorAll('.world-commission button')].some(b => b.textContent.includes('Play game'))`))
  assert.equal(await evaluate(`document.querySelectorAll('[aria-label="Project work"]').length`), 1)
  await evaluate(`[...document.querySelectorAll('.world-commission button')].find(b => b.textContent === 'Messages').click()`)
  await evaluate(`document.querySelectorAll('.world-commission-log details').forEach(details => { details.open = true })`)
  await screenshot('studio-delivered.png')
  const other = await evaluate(`window.merocosm.world({ type:'createWorld', requestId:crypto.randomUUID(), name:'Separate world check' })`)
  const switchWorld = async (id, title) => {
    await waitFor('switching Worlds to ' + title, () => evaluate(`(() => {
      const picker = document.querySelector('.organization-heading select')
      if (!picker || ![...picker.options].some(option => option.value === ${JSON.stringify(id)})) return false
      if (picker.value !== ${JSON.stringify(id)}) {
        picker.value = ${JSON.stringify(id)}
        picker.dispatchEvent(new Event('change',{bubbles:true}))
      }
      return document.querySelector('.organization-heading h1')?.textContent === ${JSON.stringify(title)}
    })()`))
  }
  await switchWorld(other.snapshot.worldId, 'Separate world check')
  assert.equal(await evaluate(`!!document.querySelector('[aria-label="Project work"]')`), false)
  if (!live && !reviewedCommit) {
    await enableSceneTools({ evaluate, waitFor })
    const addYard = `[...document.querySelectorAll('.organization-toolbar button')].find(button => button.textContent === 'Add flight yard')`
    await waitFor('the flight-yard authoring control', () => evaluate(`(${addYard})?.disabled === false`))
    await evaluate(`(${sceneControl(addYard)}).click()`)
    await waitFor('the bundled hangar and charger meshes in the native world', () => evaluate(`(() => {
      const stats = JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}');
      return stats.nodes === 1 && stats.architectureAssets === 9 && stats.campusDecorations >= 14 && stats.surveyDrones === 12 && stats.weatherStations === 1 &&
        stats.drawCalls > 0 && !document.querySelector('.organization-map [role="status"]');
    })()`))
    await evaluate(`[...document.querySelectorAll('.organization-map-controls button')].find(button => button.textContent === 'Fit this view').click()`)
    await screenshot('flight-yard.png')
    await evaluate(`(async () => {
      const { society } = await window.merocosm.society({ type: 'read', id: ${JSON.stringify(other.snapshot.worldId)} });
      await window.merocosm.society({ type: 'edit', id: society.id, revision: society.revision, operations: [{
        type: 'putNode', node: { id: 'survey-field-lab', parentId: society.nodes.find(node => !node.parentId).id,
          name: 'Field lab', kind: 'team', appearance: { asset: 'luma/research-hall' }, position: { x: -23, z: -5, floor: 0 } }
      }] });
    })()`)
    const runSurvey = `[...document.querySelectorAll('.campus-survey button')].find(button => button.textContent === 'Run survey')`
    const recallFleet = `[...document.querySelectorAll('.campus-survey button')].find(button => button.textContent === 'Recall fleet')`
    const flightStatus = `document.querySelector('.campus-survey output')?.textContent`
    const countAirborne = `document.querySelector('.campus-survey-telemetry dd')?.textContent`
    await waitFor('the saved Field lab as a survey destination', () => evaluate(`(${runSurvey})?.disabled === false && [...document.querySelectorAll('.campus-survey option')].some(option => option.textContent === 'Field lab')`))
    const weatherStats = `JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}')`
    const rotor = await waitFor('the native weather station and west breeze', () => evaluate(`(() => {
      const state = ${weatherStats};
      return state.nodes === 2 && Number.isFinite(state.weatherRotorAngle) && document.querySelector('.campus-survey-weather small')?.textContent === '3.2 m/s from W' && state;
    })()`))
    await waitFor('the cups turning under the west breeze', () => evaluate(`Math.abs((${weatherStats}).weatherRotorAngle - ${rotor.weatherRotorAngle}) > 0.05`))
    const setWind = async setting => evaluate(`(() => {
      const picker = document.querySelector('.campus-survey-weather select');
      picker.value = ${JSON.stringify(setting)};
      picker.dispatchEvent(new Event('change', { bubbles: true }));
    })()`)
    await setWind('strong')
    await waitFor('the shared wind field preventing launch', () => evaluate(`(${runSurvey})?.disabled === true &&
      document.querySelector('.campus-survey p[role="status"]')?.textContent === 'Wind hold. Choose calmer conditions to launch.' &&
      document.querySelector('.campus-survey-weather small')?.textContent === '10.6 m/s from NE'`))
    await screenshot('weather-wind-hold.png')
    await setWind('breeze')
    await waitFor('the west breeze reopening the route without rebuilding the 3D scene', () => evaluate(`(${runSurvey})?.disabled === false &&
      (${weatherStats}).sceneBuilds === ${rotor.sceneBuilds}`))
    await evaluate(`[...document.querySelectorAll('.organization-map-controls button')].find(button => button.textContent === 'Fit this view').click()`)
    await evaluate(`(${runSurvey}).click()`)
    await waitFor('all twelve aircraft surveying the saved lab', () => evaluate(`${flightStatus} === 'Surveying · Field lab' && ${countAirborne} === '12 / 12'`))
    await screenshot('flight-survey.png')
    await waitFor('the aircraft charging on the apron after surveying the site', () => evaluate(`${flightStatus} === 'Recharging on the pads' && ${countAirborne} === '0 / 12' && document.querySelector('.campus-survey-visited')?.textContent === 'Surveyed Field lab'`))
    await waitFor('the completed fleet back at one hundred percent charge', () => evaluate(`${flightStatus} === 'Recharged and ready' && document.querySelector('.campus-survey progress')?.value === 100`))
    await evaluate(`(() => {
      const aircraft = document.querySelector('.campus-survey-settings select');
      aircraft.value = '4';
      aircraft.dispatchEvent(new Event('change', { bubbles: true }));
    })()`)
    await waitFor('the four-aircraft sortie configuration', () => evaluate(`${countAirborne} === '0 / 4'`))
    await evaluate(`(${runSurvey}).click()`)
    await waitFor('the four selected aircraft airborne', () => evaluate(`${countAirborne} === '4 / 4' && ${flightStatus} === 'Surveying · Field lab'`))
    await evaluate(`(${recallFleet}).click()`)
    await waitFor('the recalled fleet returns without logging an unfinished scan', () => evaluate(`${flightStatus} === 'Recharged and ready' && ${countAirborne} === '0 / 4' && !document.querySelector('.campus-survey-visited')`))
    await evaluate(`(async () => {
      const { society } = await window.merocosm.society({ type: 'read', id: ${JSON.stringify(other.snapshot.worldId)} });
      await window.merocosm.society({ type: 'edit', id: society.id, revision: society.revision, operations: [{
        type: 'putNode', node: { id: 'survey-growing-house', parentId: society.nodes.find(node => !node.parentId).id,
          name: 'Growing house', kind: 'team', appearance: { asset: 'luma/greenhouse' }, position: { x: 23, z: -6, floor: 0 } }
      }] });
    })()`)
    await waitFor('the next site in the saved campus', () => evaluate(`[...document.querySelectorAll('.campus-survey option')].some(option => option.textContent === 'Growing house')`))
    const setPattern = value => evaluate(`(() => {
      const pattern = [...document.querySelectorAll('.campus-survey select')].find(item => [...item.options].some(option => option.value === 'teams'));
      pattern.value = ${JSON.stringify(value)};
      pattern.dispatchEvent(new Event('change', { bubbles: true }));
    })()`)
    await setPattern('teams')
    const team = airframe => `document.querySelector('.survey-team-status li[data-airframe="${airframe}"]')`
    await waitFor('the mixed mesh fleet docked on all twelve pads', () => evaluate(`(() => {
      const stats = ${weatherStats};
      return stats.nodes === 3 && stats.surveyDrones === 12 && stats.surveyScouts === 4 && (${runSurvey})?.disabled === false;
    })()`))
    await evaluate(`[...document.querySelectorAll('.organization-map-controls button')].find(button => button.textContent === 'Fit this view').click()`)
    await evaluate(`(${runSurvey}).click()`)
    await waitFor('independent survey and scout teams flying toward two different saved places', () => evaluate(`${countAirborne} === '12 / 12' &&
      (${team('survey')})?.dataset.stage === 'survey' && (${team('scout')})?.dataset.stage === 'survey' &&
      (${team('survey')}).textContent.includes('Growing house') && (${team('scout')}).textContent.includes('Field lab')`))
    await screenshot('survey-and-scout-teams.png')
    await waitFor('both teams have surveyed their sites and recharged at the apron', () => evaluate(`${flightStatus} === 'Recharged and ready' &&
      [...document.querySelectorAll('.survey-team-status li')].every(item => item.dataset.stage === 'complete' && item.textContent.includes('100% charge')) &&
      document.querySelector('.campus-survey-visited')?.textContent.includes('Growing house') &&
      document.querySelector('.campus-survey-visited')?.textContent.includes('Field lab')`))
    const relayStatus = `document.querySelector('.survey-relay-status')`
    const interruptRelay = `(${relayStatus})?.querySelector('button')`
    await setPattern('relay')
    await waitFor('the three native airframes docked on the twelve pads', () => evaluate(`(() => {
      const stats = ${weatherStats};
      return stats.surveyRelays === 1 && stats.surveyScouts === 3 && stats.surveyDrones === 12 &&
        (${runSurvey})?.disabled === false && (${relayStatus})?.dataset.phase === 'ready';
    })()`))
    await evaluate(`(${runSurvey}).click()`)
    await waitFor('the relay establishing coverage before the other airframes leave', () => evaluate(`(${relayStatus})?.dataset.phase === 'positioning' && ${countAirborne} === '1 / 12'`))
    await waitFor('survey traffic using the live relay links', () => evaluate(`(${relayStatus})?.dataset.phase === 'online' &&
      Number((${relayStatus}).dataset.viaRelay) > 0 && (${interruptRelay})?.disabled === false && (${weatherStats}).surveySignals > 1`))
    await screenshot('luma-link-online.png')
    await evaluate(`(${interruptRelay}).click()`)
    await waitFor('a lost relay link triggers recovery', () => evaluate(`(${relayStatus})?.dataset.phase === 'interrupted' &&
      (${relayStatus}).dataset.viaRelay === '0' && (${relayStatus}).textContent.includes('Fleet returning')`))
    await screenshot('luma-link-recovery.png')
    await waitFor('all aircraft recovered and recharged after loss of the relay', () => evaluate(`(${relayStatus})?.dataset.phase === 'complete' &&
      (${relayStatus}).textContent.includes('Fleet recovered after link loss') && ${countAirborne} === '0 / 12' && (${weatherStats}).surveySignals === 0`))
    await setPattern('teams')
    const addTram = `[...document.querySelectorAll('.organization-toolbar button')].find(button => button.textContent === 'Add tram line')`
    const tramAction = text => `[...document.querySelectorAll('.campus-tram button')].find(button => button.textContent === ${JSON.stringify(text)})`
    const tramState = `(${weatherStats}).trams?.[0]`
    const tramOutput = `document.querySelector('.campus-tram output')?.textContent`
    await waitFor('the tram line authoring control', () => evaluate(`(${addTram})?.disabled === false`))
    await evaluate(`(${sceneControl(addTram)}).click()`)
    const parkedTram = await waitFor('both saved tram stops and their native 3D car and rails', () => evaluate(`(() => {
      const stats = ${weatherStats}, tram = ${tramState};
      return stats.nodes === 5 && stats.tramTracks === 10 && stats.surveyDrones === 12 &&
        (${tramAction('Run tram')})?.disabled === false && tram?.status.phase === 'parked' && tram;
    })()`))
    const savedStops = await evaluate(`(async () => {
      const { society } = await window.merocosm.society({ type: 'read', id: ${JSON.stringify(other.snapshot.worldId)} });
      return society.nodes.filter(node => node.appearance?.asset === 'luma/tram-station').map(node => node.name).sort();
    })()`)
    assert.deepEqual(savedStops, ['Tram stop 1', 'Tram stop 2'])
    await evaluate(`[...document.querySelectorAll('.organization-map-controls button')].find(button => button.textContent === 'Fit this view').click()`)
    await evaluate(`(${runSurvey}).click()`)
    await evaluate(`(${tramAction('Run tram')}).click()`)
    await waitFor('the car rolling away from the first platform with its doors shut while the drones are airborne', () => evaluate(`(() => {
      const tram = ${tramState};
      return tram?.status.phase === 'travelling' && tram.pose.doorOpening === 0 &&
        Math.abs(tram.pose.wheelDistance - ${parkedTram.pose.wheelDistance}) > 1 && ${countAirborne} === '12 / 12';
    })()`))
    await screenshot('campus-tram-travelling.png')
    await evaluate(`(${tramAction('Park at next stop')}).click()`)
    await waitFor('the tram parked at the second stop with the doors open', () => evaluate(`(() => {
      const tram = ${tramState};
      return ${tramOutput} === 'Doors open at Tram stop 2' && tram?.status.phase === 'parked' &&
        tram.status.arrivals === 1 && tram.pose.doorOpening === 1;
    })()`))
    await screenshot('campus-tram-boarding.png')
    const addOutpost = `[...document.querySelectorAll('.organization-toolbar button')].find(button => button.textContent === 'Add field outpost')`
    await waitFor('the field outpost authoring control after the first flight lands', () => evaluate(`(${addOutpost})?.disabled === false`))
    await evaluate(`(${sceneControl(addOutpost)}).click()`)
    await waitFor('the saved field outpost and its roof beacon', () => evaluate(`(() => {
      const stats = ${weatherStats};
      return stats.nodes === 6 && stats.fieldBeacons === 1 && stats.weatherStations === 2;
    })()`))
    const savedOutposts = await evaluate(`(async () => {
      const { society } = await window.merocosm.society({ type: 'read', id: ${JSON.stringify(other.snapshot.worldId)} });
      return society.nodes.filter(node => node.appearance?.asset === 'luma/field-outpost').map(node => node.name);
    })()`)
    assert.deepEqual(savedOutposts, ['Field outpost'])
    await setPattern('sectors')
    await waitFor('sixteen drones docked across both yards', () => evaluate(`(() => {
      const stats = ${weatherStats};
      return stats.surveyDrones === 16 && stats.surveyScouts === 4 && (${runSurvey})?.disabled === false;
    })()`))
    await evaluate(`[...document.querySelectorAll('.organization-map-controls button')].find(button => button.textContent === 'Fit this view').click()`)
    await evaluate(`(${runSurvey}).click()`)
    const airborne = await waitFor('sixteen aircraft in simultaneous sectors with the outpost beacon running', () => evaluate(`(() => {
      const stats = ${weatherStats};
      return ${countAirborne} === '16 / 16' && stats.activeFieldBeacons === 1 && stats.fieldBeaconAngles[0] > .05 && stats;
    })()`))
    await waitFor('the native roof beacon keeps rotating', () => evaluate(`Math.abs((${weatherStats}).fieldBeaconAngles[0] - ${airborne.fieldBeaconAngles[0]}) > .1`))
    await screenshot('dual-yard-survey.png')
    await waitFor('both yards log their own sites and recharge their separate fleets', () => evaluate(`${flightStatus} === 'Recharged and ready' && ${countAirborne} === '0 / 16' &&
      [...document.querySelectorAll('.survey-team-status li[data-yard]')].filter(item => item.dataset.stage === 'complete' && item.textContent.includes('100% charge')).length === 2 &&
      document.querySelector('.campus-survey-visited')?.textContent.includes('Growing house') && document.querySelector('.campus-survey-visited')?.textContent.includes('Field lab') &&
      (${weatherStats}).activeFieldBeacons === 0`))
    await screenshot('dual-yard-recharged.png')
  }
  await switchWorld(world.worldId, 'Arcade District')
  await waitFor('the saved work after returning to its world', () => evaluate(`!!document.querySelector('[aria-label="Project work"]')`))

  if (!reviewedCommit) {
    await evaluate(`[...document.querySelectorAll('[aria-label="Participating projects"] button')]
      .find(button => button.textContent === 'Lantern Game Studio').click()`)
    await waitFor('the studio operator and review facilitator in their furnished room', () => evaluate(`(() => {
      const stats = JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}');
      return stats.furnishedWorkplaces === 2 && stats.crewMotion?.length === 2 && stats.crewConsoles === 2;
    })()`))
    await screenshot('studio-crew.png')
    await evaluate(`[...document.querySelectorAll('[aria-label="Organization path"] button')]
      .find(button => button.textContent === 'Arcade District').click()`)
    await waitFor('the campus after leaving the studio', () => evaluate(`(() => {
      const stats = JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}');
      return stats.campusConnections === 1;
    })()`))
  }
  await evaluate(`[...document.querySelectorAll('.world-commission button')].find(b => b.textContent.includes('Game source')).click()`)
  await waitFor('the exact committed game source in the Files panel', () => evaluate(`document.querySelector('.assistant-side-panel .dock-evidence pre')?.textContent.startsWith('<!doctype html>')`))
  await screenshot('studio-source.png')
  await evaluate(`[...document.querySelectorAll('.assistant-side-panel [role="tab"]')].find(button => button.textContent.trim() === 'World').click()`)
  await evaluate(`[...document.querySelectorAll('.world-commission button')].find(b => b.textContent.includes('Release decision')).click()`)
  await waitFor('the approved release and pinned evidence visible', () => evaluate(`(() => { const panel = document.querySelector('dialog[aria-label="Studio release decision"]');return panel?.querySelector('[role="status"]')?.textContent.includes('approved') && panel.textContent.includes('played-in-browser') })()`))
  await screenshot('studio-governance.png')
  await evaluate(`document.querySelector('dialog[open] button[aria-label="Close dialog"]').click()`)

  const review = await evaluate(`window.merocosm.society({type:'read',id:${JSON.stringify(world.worldId)},runId:${JSON.stringify(released.runId)}})`)
  const run = review.executions.find(run => run.id === released.runId)
  assert.equal(run.decision.verdict, 'approved')
  assert.equal(run.spent.inferenceCalls, 2)
  const journal = await evaluate(`(async () => (await window.merocosm.society({ type:'journal', id:${JSON.stringify(world.worldId)}, runId:${JSON.stringify(released.runId)} })).journal)()`)
  const replayed = replayJournal(journal.trim().split('\n').map(line => JSON.parse(line)), run.head)
  assert.equal(replayed.state.decision.verdict, 'approved')
  assert.equal(replayed.state.evidence.get('played-in-browser').checked, true)
  await writeFile(join(evidence, 'release-decision.jsonl'), journal)
  const gameCommit = released.deliveredCommit ?? released.commits.findLast(commit => commit.files.includes('index.html')).id
  if (reviewedCommit) assert.equal(gameCommit, reviewedCommit)
  for (const project of [released.from, released.to]) {
    const page = (await evaluate(`window.merocosm.world(${JSON.stringify({ type: 'wiki', worldId: world.worldId, nodeId: project.rootId })})`)).wiki
    assert.equal(page.project.id, project.id)
    const documented = page.commissions.find(item => item.id === released.id)
    assert.equal(documented.status, 'delivered')
    assert.equal(documented.deliveredCommit, gameCommit)
    assert.equal(documented.runId, released.runId)
    assert(documented.checks.length > 0 && documented.checks.every(check => check.passed))
    await writeFile(join(evidence, 'project-wiki-' + (project.id === released.from.id ? 'requester' : 'studio') + '.json'), JSON.stringify(page, null, 2) + '\n')
  }
  const gameRepo = join(directory, 'world-repositories', released.to.id)
  const briefRepo = join(directory, 'world-repositories', released.from.id)
  const git = async (repo, ...args) => (await exec('git', ['-C', repo, ...args])).stdout
  const source = await git(gameRepo, 'show', gameCommit + ':index.html')
  const report = await git(gameRepo, 'show', 'HEAD:review.xml')
  assert(report.includes(gameCommit) && report.includes(contentHash(source)))
  assert.equal(replayed.state.artifact.sha256, contentHash(report))
  await writeFile(join(evidence, 'index.html'), source)
  await writeFile(join(evidence, 'review.xml'), report)
  await writeFile(join(evidence, 'brief.md'), await git(briefRepo, 'show', 'HEAD:brief.md'))
  await git(gameRepo, 'bundle', 'create', join(evidence, 'studio.bundle'), '--all')

  await evaluate(`[...document.querySelectorAll('.world-commission button')].find(b => b.textContent.includes('Play game')).click()`)
  const gameTarget = await waitFor('the isolated playable game window', async () => {
    const targets = await (await fetch(debugOrigin + '/json/list')).json()
    return targets.find(target => target.type === 'page' && target.url.startsWith('data:text/html;base64,'))
  })
  const game = new WebSocket(gameTarget.webSocketDebuggerUrl)
  try {
    await once(game, 'open', { signal: AbortSignal.timeout(5000) })
    await waitFor('the released game has an available move', async () => {
      const result = await cdp('Runtime.evaluate', { returnByValue: true, expression: `!!document.querySelector('#game button[data-move]:enabled')` }, game)
      return result.result.value === true
    })
    const result = await cdp('Runtime.evaluate', { returnByValue: true, expression: `(() => { const board = document.querySelector('#game');const before = board.innerHTML;board.querySelector('button[data-move]:enabled').click();return {changed: before !== board.innerHTML, outcome: document.querySelector('#status').dataset.outcome, bridge: !!window.merocosm, node: typeof require } })()` }, game)
    assert.equal(result.result.value.changed, true)
    assert.equal(result.result.value.bridge, false)
    assert.equal(result.result.value.node, 'undefined')
    await cdp('Page.bringToFront', {}, game)
    await writeFile(join(evidence, 'studio-game-playing.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' }, game)).data, 'base64'))
  } finally { game.close() }
  return { live, ...(reviewedCommit && { operatorRetest: true }), worldId: world.worldId, commissionId: released.id, reviewId: run.id, title: released.title,
    attempts: released.attempts, modelCallsAfterPlanning: released.calls + run.spent.inferenceCalls, checks: released.checks, gameCommit, reviewedSource: contentHash(source) }
}


export async function verifyCampusFreight({ evaluate, cdp, waitFor, evidence }) {
  const button = (selector, label) => `[...document.querySelectorAll(${JSON.stringify(selector)})].find(item => item.textContent === ${JSON.stringify(label)})`
  const click = locator => evaluate(`(${locator}).click()`)
  const stats = `JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}')`
  const state = (description, criteria, timeout = 60_000) => waitFor(description, () => evaluate(`(() => {
    const map = ${stats}, freight = map.freight;
    return (${criteria}) && freight;
  })()`), timeout)
  const newWorld = button('.organization-heading button', 'New world')
  const create = `document.querySelector('form[aria-label="Create a world"]')`
  const action = label => button('.campus-freight button', label)
  const capture = async name => writeFile(join(evidence, name), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  await waitFor('the desktop Worlds tab', () => evaluate(`!!window.merocosm?.world && !!document.querySelector('button[aria-label="Worlds"]')`))
  await click(`document.querySelector('button[aria-label="Worlds"]')`)
  await waitFor('the new world action', () => evaluate(`!!(${newWorld})`))
  await click(newWorld)
  await waitFor('the Living Campus starter', () => evaluate(`!!(${create})?.querySelector('option[value="living-campus"]')`))
  await evaluate(`(() => {
    const form = (${create}), select = form.querySelector('select');
    select.value = 'living-campus'; select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  await waitFor('the Living Campus name has been filled in', () => evaluate(`(${create})?.querySelector('input')?.value === 'LUMA Living Campus'`))
  await click(`(${create}).querySelector('button[type="submit"]')`)
  const staged = await state('the two authored depots load a staged tote and an open-bed rover', `map.siteProps === 96 &&
    map.nodes === 12 && freight?.stage === 'ready' && !freight.cargoOnRover && (${action('Deliver field kit')})?.disabled === false`)
  const id = await evaluate(`document.querySelector('.organization-heading select').value`)
  const read = `(async () => (await window.merocosm.society({ type: 'read', id: ${JSON.stringify(id)} })).society)()`
  const saved = await evaluate(read)
  assert.equal(saved.revision, 0)
  assert.equal(saved.nodes.filter(node => node.appearance?.asset === 'luma/supply-depot').length, 2)

  await click(action('Focus loading bay'))
  await state('the camera targets the loading depot', 'map.selected === "supply-west"')
  await capture('freight-loading-bay.png')
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await click(action('Deliver field kit'))
  const held = await state('Reduce Motion holds a queued delivery', `freight?.stage === 'loading' &&
    document.querySelector('.campus-freight output')?.textContent.includes('Reduce Motion')`)
  assert.deepEqual(held.cargo, staged.cargo)
  await evaluate('new Promise(resolve => setTimeout(resolve, 650))')
  assert.deepEqual(await evaluate(`(${stats}).freight`), held)
  const recording = process.env.MEROCOSM_FREIGHT_MOVIE
  if (recording) await evaluate(`(() => {
    const stream = document.querySelector('.organization-map canvas').captureStream(30);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 3900000 });
    const chunks = [];
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    window.merocosmFreightRecording = { stream, recorder, chunks };
    recorder.start(200);
  })()`)
  await cdp('Emulation.setEmulatedMedia', { features: [] })
  await state('the carriage raises the tote from its cradle', 'freight?.stage === "loading" && freight.cargo.y > 1')
  await capture('freight-loading.png')
  const outbound = await state('the rover departs with the removable tote', 'freight?.stage === "driving" && freight.cargoOnRover && freight.rover.distance > .25')
  await capture('freight-with-cargo.png')
  await click(button('.organization-map-controls button', 'Fit this view'))
  const yieldPose = await state('the loaded rover stops as the technician crosses',
    'freight?.stage === "yielding" && freight.cargoOnRover && freight.crossing > .15 && freight.crossing < .7')
  const waiting = await state('the wheels stay stopped through the crossing',
    `freight?.stage === "yielding" && freight.crossing > ${yieldPose.crossing} + .14`)
  assert.equal(yieldPose.rover.distance, waiting.rover.distance)
  await click(action('Focus receiving bay'))
  const unload = await state('the receiving lift takes the tote from the rover',
    'map.selected === "supply-east" && freight?.stage === "unloading" && freight.lifting?.id === "supply-east" && freight.cargo.y > .98')
  await capture('freight-unloading.png')
  const returning = await state('the tote stays behind as the rover returns empty', 'freight?.stage === "returning" && freight.destinationStocked && !freight.cargoOnRover')
  if (recording) {
    const video = await evaluate(`new Promise((resolve, reject) => {
      const { stream, recorder, chunks } = window.merocosmFreightRecording;
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        delete window.merocosmFreightRecording;
        const file = new FileReader();
        file.onload = () => resolve(file.result.split(',')[1]);
        file.onerror = () => reject(file.error);
        file.readAsDataURL(new Blob(chunks, { type: recorder.mimeType }));
      };
      recorder.stop();
    })`)
    await writeFile(recording, Buffer.from(video, 'base64'))
  }
  const complete = await state('the empty rover returns to its loading bay', 'freight?.stage === "complete" && freight.destinationStocked')
  assert.deepEqual(complete.cargo, returning.cargo)
  assert.ok(Math.hypot(complete.rover.x - staged.rover.x, complete.rover.z - staged.rover.z) < .3)
  assert.deepEqual(await evaluate(read), saved)
  return { depots: 2, stoodForReduceMotion: true, carried: outbound.cargoOnRover,
    yieldedAtDistance: yieldPose.rover.distance, unloadingAt: unload.lifting.id, returnedEmpty: !complete.cargoOnRover, destinationStocked: true }
}

export async function verifyWoodland({ evaluate, cdp, waitFor, evidence }) {
  const button = (scope, label) => `[...document.querySelectorAll(${JSON.stringify(scope)})].find(item => item.textContent === ${JSON.stringify(label)})`
  const click = locator => evaluate(`(${sceneControl(locator)}).click()`)
  const stats = `JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}')`
  const state = (description, condition) => waitFor(description, () => evaluate(`(() => {
    const map = ${stats}; return (${condition}) && map;
  })()`), 50_000)
  const outdoor = button('.organization-toolbar button', 'Outdoor kit')
  const save = button('.site-kit-editor footer button', 'Save outdoor layout')
  const place = button('.site-coordinates button', 'Place here')
  const brush = button('.site-kit-library-toggle button', 'Woodland brush')
  const worldSelect = `document.querySelector('.organization-heading select')`
  const options = `[...document.querySelectorAll('.site-kit-editor label')].find(label=>label.firstChild?.textContent==='Placed props')?.querySelector('select')`
  const snapshot = async (name, mapOnly = true) => {
    const clip = mapOnly ? await evaluate(`(() => {
      const box = document.querySelector('.organization-map canvas').getBoundingClientRect();
      const x = Math.ceil(box.left), y = Math.ceil(Math.max(0,box.top));
      return { x,y,width:Math.floor(box.width),height:Math.floor(Math.min(innerHeight,box.bottom)-y),scale:1 };
    })()`) : undefined
    const frame = await cdp('Page.captureScreenshot', { format:'png', ...(clip && { clip }) })
    await writeFile(join(evidence,name),Buffer.from(frame.data,'base64'))
  }
  const choose = (locator, value) => evaluate(`(() => {
    const input = (${locator}); input.value = ${JSON.stringify(value)}; input.dispatchEvent(new Event('change', { bubbles:true }));
  })()`)
  const coordinates = (x, z) => evaluate(`(() => {
    document.querySelectorAll('.site-coordinates input').forEach((input,index) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,[${x},${z}][index]);
      input.dispatchEvent(new Event('input',{bubbles:true}));
    });
  })()`)

  await waitFor('Worlds is available', () => evaluate(`!!window.merocosm?.world && !!document.querySelector('button[aria-label="Worlds"]')`))
  await click(`document.querySelector('button[aria-label="Worlds"]')`)
  const { snapshot: created } = await evaluate(`window.merocosm.world({ type:'createWorld',requestId:crypto.randomUUID(),name:'Woodland workshop' })`)
  const id = created.worldId
  const fixture = await evaluate(`(async () => {
    const id = ${JSON.stringify(id)};
    const {society} = await window.merocosm.society({type:'read',id});
    const root=society.nodes[0];
    return (await window.merocosm.society({type:'edit',id,revision:society.revision,operations:[
      {type:'putNode',node:{...root,appearance:{landscape:'garden',layout:'district',sites:[{floor:0,items:[
        {id:'existing-walk',asset:'luma/walkway-straight',x:0,z:13.2,rotation:1}
      ]}]}}},
      {type:'putNode',node:{id:'trail-studio',parentId:root.id,kind:'team',name:'Trail studio',purpose:'',
        position:{x:0,z:0,floor:0},appearance:{asset:'luma/studio-hall',rotation:0}}}
    ]})).society;
  })()`)
  const read = `(async () => (await window.merocosm.society({type:'read',id:${JSON.stringify(id)}})).society)()`
  const showWorld = async (world, name) => {
    await waitFor('the garden district can open', () => evaluate(`!!(${worldSelect})?.querySelector('option[value="${world}"]')`))
    await choose(worldSelect,world)
    await waitFor('the district shows the Outdoor Kit', () => evaluate(`document.querySelector('.organization-heading h1')?.textContent === ${JSON.stringify(name)} && (${outdoor})?.disabled === false`))
  }
  await showWorld(id, 'Woodland workshop')
  await click(outdoor)
  await waitFor('the Woodland brush control is ready', () => evaluate(`(${brush})?.disabled === false`))
  await click(brush)
  await choose("document.querySelector('.site-placement-status select')", '64')
  await evaluate(`document.querySelector('.site-placement-status details').open = true`)
  await coordinates(9994, 0)
  await click(place)
  await waitFor('the brush stays inside map limits', () => evaluate(`document.querySelector('.site-placement-status [role=alert]')?.textContent.includes('map boundary')`))
  await coordinates(0, 7)
  await click(place)
  const painted = await state('the brush renders the canopy and understory with shared geometry',
    'map.siteProps > 90 && map.woodlandOverview + map.woodlandDetailed === map.siteProps - 1 && map.sitePlantFinishes > 10 && map.pollinators > 0')
  assert.equal((await evaluate(read)).revision,fixture.revision)
  await click(button('.organization-map-controls button', 'Fit this view'))
  await click(button('.site-placement-status button', 'Stop placing'))
  const lupine = await evaluate(`[...(${options}).options].find(option=>option.textContent.startsWith('Violet woodland lupines'))?.value`)
  assert.ok(lupine, 'The placed flower remains independently selectable')
  await choose(options,lupine)
  const editedX = await evaluate(`(() => {
    const input = [...document.querySelectorAll('.site-kit-editor label')].find(label=>label.firstChild?.textContent==='Prop position X').querySelector('input');
    const position = Number((input.valueAsNumber + .25).toFixed(2)); input.focus(); input.value = position; input.blur(); return position;
  })()`)
  await state('there is detailed geometry for the chosen plant', 'map.woodlandDetailed > 0 && map.woodlandDetailed <= 28')
  await snapshot('woodland-brush-edit.png',false)
  await click(save)
  await waitFor('the outdoor layout is saved', () => evaluate(`!document.querySelector('.site-kit-editor') && (${stats}).siteProps === ${painted.siteProps}`))
  const saved = await evaluate(read)
  const items = saved.nodes[0].appearance.sites[0].items
  assert.equal(items.length,painted.siteProps)
  assert.equal(items.find(item=>item.id===lupine).x,editedX)
  assert.deepEqual(items[0],fixture.nodes[0].appearance.sites[0].items[0])
  for (const asset of ['luma/silver-alder', 'luma/alder-coppice', 'luma/woodland-lady-fern']) {
    assert.ok(items.some(item => item.asset === asset))
  }
  assert.equal(new Set(items.map(item=>item.id)).size,items.length)
  await snapshot('woodland-brush-worlds.png')

  const dense = 'woodland-density-proof'
  const recipe = { kind:'woodland', width:64 }
  const population = Array.from({length:16},(_,index) => plantLandscape({ x:index%5*96, z:Math.floor(index/5)*96, floor:0 },
    recipe,'grove-'+index,240,[],[])).flat().slice(0,1200)
  assert.equal(population.length,1200)
  await evaluate(`window.merocosm.society({type:'create',society:{version:1,id:${JSON.stringify(dense)},name:'Woodland density',revision:0,
    nodes:[{id:'root',kind:'community',name:'Woodland density',budget:${JSON.stringify(saved.nodes[0].budget)},
      appearance:{landscape:'garden',layout:'district',sites:[{floor:0,items:${JSON.stringify(population)}}]} }],links:[]}})`)
  await showWorld(dense, 'Woodland density')
  const scale = await state('1,200 plants render with bounded batches in the wide view',
    'map.siteProps === 1200 && map.woodlandOverview > 1150 && map.woodlandDetailed <= 28 && map.sitePropDraws < 100 && map.samples >= 90')
  await snapshot('woodland-density.png')
  await click(outdoor)
  const pick = await waitFor('an individual distant plant can be picked in the editor', () => evaluate(`(${options})?.options[1]?.value`))
  await choose(options,pick)
  const detail = await state('the selected distant plant can be edited at full detail', `map.woodlandDetailed > ${scale.woodlandDetailed} && map.siteProps === 1200`)
  assert.equal(detail.woodlandOverview + detail.woodlandDetailed,1200)
  return { brushPlaced: painted.siteProps-1, savedPropMove: true, butterflies: painted.pollinators,
    densePlantings: scale.siteProps, denseOverview: scale.woodlandOverview, denseMeshBatches: scale.sitePropDraws,
    selectedDetail: detail.woodlandDetailed, denseFrameP95Ms: scale.frameP95Ms }
}

export async function verifyMeadowBrush({ evaluate, cdp, waitFor, evidence }) {
  const button = (selector, label) => `[...document.querySelectorAll(${JSON.stringify(selector)})].find(item => item.textContent === ${JSON.stringify(label)})`
  const click = locator => evaluate(`(${sceneControl(locator)}).click()`)
  const stats = `JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}')`
  const outdoor = button('.organization-toolbar button', 'Outdoor kit')
  const save = button('.site-kit-editor footer button', 'Save outdoor layout')
  const place = button('.site-coordinates button', 'Place here')
  await waitFor('Worlds is available', () => evaluate(`!!window.merocosm?.world && !!document.querySelector('button[aria-label="Worlds"]')`))
  await click(`document.querySelector('button[aria-label="Worlds"]')`)
  const created = await evaluate(`window.merocosm.world({ type: 'createWorld', requestId: crypto.randomUUID(), name: 'Meadow workshop' })`)
  const id = created.snapshot.worldId
  const fixture = await evaluate(`(async () => {
    const id = ${JSON.stringify(id)};
    const { society } = await window.merocosm.society({ type: 'read', id });
    const [root] = society.nodes;
    return (await window.merocosm.society({ type: 'edit', id, revision: society.revision, operations: [
      { type: 'putNode', node: { ...root, appearance: { landscape: 'garden', layout: 'district' } } },
      { type: 'putNode', node: { id: 'meadow-studio', parentId: root.id, kind: 'team', name: 'Meadow Studio', purpose: '',
        position: { x: 0, z: 0, floor: 0 }, appearance: { asset: 'luma/studio-hall', rotation: 0 } } }
    ] })).society;
  })()`)
  assert.equal(fixture.nodes.length, 2)
  await waitFor('the workshop appears in the world list', () => evaluate(`!!document.querySelector(${JSON.stringify('.organization-heading option[value="' + id + '"]')})`))
  await evaluate(`(() => {
    const select = document.querySelector('.organization-heading select');
    select.value = ${JSON.stringify(id)}; select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  await waitFor('the garden district opens its Outdoor Kit', () => evaluate(`document.querySelector('.organization-heading h1')?.textContent === 'Meadow workshop' &&
    (${outdoor})?.disabled === false`))
  await click(outdoor)
  const brush = button('.site-kit-library-toggle button', 'Meadow brush')
  await waitFor('the Meadow brush control', () => evaluate(`(${brush})?.disabled === false`))
  await click(brush)
  await evaluate(`(() => {
    const editor = document.querySelector('.site-placement-status');
    const resize = editor.querySelector('select');
    resize.value = '40'; resize.dispatchEvent(new Event('change', { bubbles: true }));
    editor.querySelector('details').open = true;
  })()`)
  const coordinates = (x, z) => evaluate(`(() => {
    document.querySelectorAll('.site-coordinates input').forEach((input, index) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, [${x}, ${z}][index]);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  })()`)
  await coordinates(9995, 0)
  await click(place)
  await waitFor('a patch crossing the map boundary is refused', () => evaluate(`document.querySelector('.site-placement-status [role="alert"]')?.textContent.includes('map boundary')`))
  await coordinates(0, 0)
  await click(place)
  const count = await waitFor('six meadow models populate the open ground via shared batches', () => evaluate(`(() => {
    const map = ${stats};
    return map.siteProps > 50 && map.sitePropDraws > 0 && map.sitePropDraws < 50 && map.sitePlantFinishes > 10 &&
      map.pollinators > 0 && map.siteProps;
  })()`))
  await click(save)
  await waitFor('the brush placement remains rendered after saving', () => evaluate(`!document.querySelector('.site-kit-editor') && (${stats}).siteProps === ${count}`))
  const read = `(async () => (await window.merocosm.society({ type: 'read', id: ${JSON.stringify(id)} })).society.nodes[0].appearance.sites[0])()`
  const layout = await evaluate(read)
  assert.equal(layout.items.length, count)
  assert.equal(new Set(layout.items.map(item => item.id)).size, count)
  const kinds = [...new Set(layout.items.map(item => item.asset))]
  assert.equal(kinds.length, 6)
  assert.ok(layout.items.every(item => Math.abs(item.x) > 4.58 || Math.abs(item.z) > 3.28), 'the studio footprint stays clear')
  const fit = button('.organization-map-controls button', 'Fit this view')
  await click(fit)
  const clip = await evaluate(`(() => {
    const box = document.querySelector('.organization-map canvas').getBoundingClientRect();
    const x = Math.ceil(box.left), y = Math.ceil(Math.max(0,box.top));
    return { x,y,width:Math.floor(box.width),height:Math.floor(Math.min(innerHeight,box.bottom)-y),scale:1 };
  })()`)
  const capture = async () => Buffer.from((await cdp('Page.captureScreenshot', { format: 'png', clip })).data, 'base64')
  const first = await capture()
  const time = await evaluate(`(${stats}).siteMotion`)
  await waitFor('the meadow vegetation animates in Worlds', () => evaluate(`(${stats}).siteMotion > ${time} + .45`))
  assert.ok(!(await capture()).equals(first))
  await writeFile(join(evidence, 'meadow-brush-worlds.png'), first)
  const recording = process.env.MEROCOSM_MEADOW_BRUSH_MOVIE
  if (recording) {
    const video = await evaluate(`new Promise((resolve, reject) => {
      const stream = document.querySelector('.organization-map canvas').captureStream(30);
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 2800000 });
      const chunks = [];
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        const file = new FileReader();
        file.onload = () => resolve(file.result.split(',')[1]);
        file.onerror = () => reject(file.error);
        file.readAsDataURL(new Blob(chunks, { type: recorder.mimeType }));
      };
      recorder.start(200);
      setTimeout(() => recorder.stop(), 4800);
    })`)
    await writeFile(recording, Buffer.from(video, 'base64'))
  }
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  const frozen = await evaluate(`new Promise(resolve => setTimeout(() => resolve((${stats}).siteMotion), 620))`)
  const still = await capture()
  assert.equal(await evaluate(`new Promise(resolve => setTimeout(() => resolve((${stats}).siteMotion), 640))`), frozen)
  assert.ok((await capture()).equals(still))
  await cdp('Emulation.setEmulatedMedia', { features: [] })
  await click(outdoor)
  const remove = button('.site-kit-editor .room-furnishing-placement button', 'Remove prop')
  await waitFor('individual meadow plants are editable', () => evaluate(`(${remove})?.disabled === false`))
  await click(remove)
  await waitFor('removing one meadow unit updates the editable draft', () => evaluate(`(${stats}).siteProps === ${count - 1}`))
  await click(button('.site-kit-editor footer button', 'Cancel'))
  await waitFor('cancel restores the saved meadow', () => evaluate(`!document.querySelector('.site-kit-editor') && (${stats}).siteProps === ${count}`))
  assert.deepEqual(await evaluate(read), layout)
  const sharedBatches = (await evaluate(stats)).sitePropDraws
  await click(outdoor)
  await waitFor('the brush is ready for a larger planting', () => evaluate(`(${brush})?.disabled === false`))
  await click(brush)
  await evaluate(`(() => {
    const editor = document.querySelector('.site-placement-status');
    const resize = editor.querySelector('select');
    resize.value = '40'; resize.dispatchEvent(new Event('change', { bubbles: true }));
    editor.querySelector('details').open = true;
  })()`)
  let planted = count
  const patches = Array.from({ length: 16 }, (_, index) => [index % 4 * 46, Math.floor(index / 4) * 46]).slice(1)
  for (const [x, z] of patches) {
    await coordinates(x, z)
    await click(place)
    planted = await waitFor('the next patch is drawn', () => evaluate(`(${stats}).siteProps > ${planted} && (${stats}).siteProps`))
    if (planted >= 1000) break
  }
  assert.ok(planted >= 1000)
  await click(fit)
  const scaled = await waitFor('the large planting draws through the same mesh batches', () => evaluate(`(() => {
    const map = ${stats};
    return map.siteProps === ${planted} && map.sitePropDraws === ${sharedBatches} && map;
  })()`))
  await writeFile(join(evidence, 'meadow-many-patches.png'), await capture())
  await click(button('.site-kit-editor footer button', 'Cancel'))
  await waitFor('the scale check leaves the saved planting intact', () => evaluate(`(${stats}).siteProps === ${count}`))
  assert.deepEqual(await evaluate(read), layout)
  return { placed: count, models: kinds, drawBatches: sharedBatches, stressPlaced: scaled.siteProps,
    stressDrawBatches: scaled.sitePropDraws, reducedMotion: true, editable: true }
}

export async function verifyLivingCampus({ evaluate, cdp, waitFor, evidence }) {
  const button = (selector, label) => `[...document.querySelectorAll(${JSON.stringify(selector)})].find(item => item.textContent === ${JSON.stringify(label)})`
  const click = locator => evaluate(`(${locator}).click()`)
  const stats = `JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}')`
  const state = (description, criteria, timeout = 50_000) => waitFor(description, () => evaluate(`(() => {
    const state = ${stats};
    return (${criteria}) && state;
  })()`), timeout)
  const newWorld = button('.organization-heading button', 'New world')
  const create = `document.querySelector('form[aria-label="Create a world"]')`
  const start = button('[aria-label="Campus preview"] button', 'Start campus preview')
  const stop = button('[aria-label="Campus preview"] button', 'End campus preview')
  const fit = button('.organization-map-controls button', 'Fit this view')
  const follow = `document.querySelector('.walkway-follow input')`
  const focusStop = button('.campus-tram button', 'Focus tram stop')
  const focusSelected = button('.organization-map-controls button', 'Focus selected')
  const runTram = button('.campus-tram button', 'Run tram')
  const parkTram = button('.campus-tram button', 'Park at next stop')
  const screenshot = async name => writeFile(join(evidence, name), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))

  await waitFor('the packaged Worlds tab', () => evaluate(`!!window.merocosm?.world && !!document.querySelector('button[aria-label="Worlds"]')`))
  await click(`document.querySelector('button[aria-label="Worlds"]')`)
  await waitFor('the new world action', () => evaluate(`!!(${newWorld})`))
  await click(newWorld)
  await waitFor('the living campus starter is available', () => evaluate(`!!(${create})?.querySelector('option[value="living-campus"]')`))
  await evaluate(`(() => {
    const select = (${create}).querySelector('select');
    select.value = 'living-campus';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  await waitFor('the authored gate preview and default world name', () => evaluate(`(${create})?.querySelector('img')?.naturalWidth === 360 &&
    (${create}).querySelector('input').value === 'LUMA Living Campus'`))
  await click(`(${create}).querySelector('button[type="submit"]')`)
  await state('the completed campus opens with runnable systems and ambient models', `state.siteProps === 96 &&
    state.surveyDrones === 48 && state.surveyDocks === 48 && state.surveyDockModes?.ready === 48 && state.tramTracks > 0 &&
    state.tramPlatforms?.length === 2 && state.tramPlatforms.filter(platform => platform.indication === 'board' && platform.opening === 1).length === 1 &&
    state.tramPlatforms.filter(platform => platform.indication === 'wait' && platform.opening === 0).length === 1 &&
    state.renewables?.windCount === 1 && state.renewables?.solarCount === 1 && state.samplingStations === 2 &&
    state.pollinators >= 6 && state.siteWaterFinishes === 1 && (${start})?.disabled === false`)
  const id = await evaluate(`document.querySelector('.organization-heading select').value`)
  const readWorld = `(async () => (await window.merocosm.society({ type: 'read', id: ${JSON.stringify(id)} })).society)()`
  const saved = await evaluate(readWorld)
  assert.equal(saved.revision, 0)
  assert.equal(saved.nodes.length, 13)
  assert.equal(saved.nodes[0].appearance.sites[0].items.length, 96)
  assert.ok(saved.nodes[0].appearance.sites[0].items.some(item => item.asset === 'luma/promenade-gate'))
  await click(fit)
  await screenshot('living-campus-overview.png')
  const movie = process.env.MEROCOSM_LIVING_CAMPUS_MOVIE
  if (movie) await evaluate(`(() => {
    const stream = document.querySelector('.organization-map canvas').captureStream(30);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 4000000 });
    const chunks = [];
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    window.merocosmCampusFilm = { stream, recorder, chunks };
    recorder.start(200);
  })()`)
  await click(start)
  const together = await state('one click moves the full survey fleet, tram, walking technician, and loaded rover',
    `state.surveyDockModes?.away === 48 && state.trams?.[0].status.phase === 'travelling' &&
    state.tramPlatforms.every(platform => platform.opening === 0) &&
    state.pedestrian?.motion === 'Walk' && state.freight?.cargoOnRover`)
  await screenshot('living-campus-in-motion.png')
  await state('the western sample is recorded while the eastern optics are active', 'state.sampling?.recorded === 1 && state.sampling.active === 1')
  await click(follow)
  await state('the follow camera stays with a progressing walk', `state.pedestrian?.motion === 'Walk' &&
    state.pedestrian.metres > ${together.pedestrian.metres} + 4`)
  await screenshot('living-campus-promenade.png')
  if (movie) {
    const video = await evaluate(`new Promise((resolve, reject) => {
      const { stream, recorder, chunks } = window.merocosmCampusFilm;
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        delete window.merocosmCampusFilm;
        const file = new FileReader();
        file.onload = () => resolve(file.result.split(',')[1]);
        file.onerror = () => reject(file.error);
        file.readAsDataURL(new Blob(chunks, { type: recorder.mimeType }));
      };
      recorder.stop();
    })`)
    await writeFile(movie, Buffer.from(video, 'base64'))
  }
  const chargingPower = await state('the microgrid reads the load from the returning fleets', `
    state.surveyDockModes?.charge > 0 &&
    state.microgrid?.floors[0]?.chargingPads === state.surveyDockModes.charge &&
    state.microgrid.floors[0].load > .19`, 75_000)
  const completed = await state('both fleets recharge after recording two field samples and the walker arrives', `state.surveyDockModes?.ready === 48 &&
    state.sampling?.recorded === 2 && state.trams?.[0].status.arrivals >= 1 &&
    state.microgrid?.floors[0]?.chargingPads === 0 &&
    document.querySelectorAll('.survey-team-status [data-stage="complete"]').length === 2 &&
    document.querySelector('.walkway-tour output')?.textContent === 'Walk complete'`, 75_000)
  await state('the freight rover finishes its delivery during the campus preview', `state.freight?.stage === 'complete' && state.freight.destinationStocked`)
  const report = await evaluate(`document.querySelector('.campus-survey-visited').textContent`)
  await click(stop)
  const parked = await state('ending the preview clears the walker, parks the tram, and resets the delivery', `!state.pedestrian &&
    state.trams?.[0].status.phase === 'parked' && state.freight?.stage === 'ready' && (${start})?.disabled === false`)
  const boardingId = parked.tramPlatforms.find(platform => platform.indication === 'board').id
  const arrivalId = parked.tramPlatforms.find(platform => platform.id !== boardingId).id
  await click(focusStop)
  await state('the parked platform is selected for a close view', `state.selected === ${JSON.stringify(boardingId)}`)
  await click(focusSelected)
  await state('the selected platform fills the camera near the open doors', `Math.abs(state.orbitCamera?.target[1] - 1.13) < .001 &&
    state.tramPlatforms.some(platform => platform.id === ${JSON.stringify(boardingId)} && platform.opening === 1)`)
  await screenshot('tram-platform-boarding.png')
  const platformMovie = process.env.MEROCOSM_TRAM_PLATFORM_MOVIE
  if (platformMovie) await evaluate(`(() => {
    const stream = document.querySelector('.organization-map canvas').captureStream(24);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 4200000 });
    const chunks = [];
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    window.merocosmPlatformFilm = { stream, recorder, chunks };
    recorder.start(200);
  })()`)
  await click(runTram)
  await waitFor('the tram reports closing doors before departure', () =>
    evaluate(`document.querySelector('.campus-tram output')?.textContent.startsWith('Closing doors')`))
  await state('the tram leaves and both gates stay closed while it travels', `state.trams?.[0].status.phase === 'travelling' &&
    state.tramPlatforms.every(platform => platform.opening === 0)`)
  await click(focusStop)
  await state('the destination platform is in focus as its sign turns to Arriving',
    `state.selected === ${JSON.stringify(arrivalId)} && state.trams?.[0].status.phase === 'travelling' &&
    state.tramPlatforms.some(platform => platform.id === ${JSON.stringify(arrivalId)} && platform.indication === 'arriving' && platform.opening === 0)`)
  await screenshot('tram-platform-arriving.png')
  await click(parkTram)
  const arrival = await state('only the reached platform opens and shows Board', `state.trams?.[0].status.phase === 'parked' &&
    state.tramPlatforms.some(platform => platform.id === ${JSON.stringify(arrivalId)} && platform.indication === 'board' && platform.opening === 1 && !platform.turning) &&
    state.tramPlatforms.some(platform => platform.id === ${JSON.stringify(boardingId)} && platform.indication === 'wait' && platform.opening === 0)`)
  await screenshot('tram-platform-parked.png')
  if (platformMovie) {
    const video = await evaluate(`new Promise((resolve, reject) => {
      const { stream, recorder, chunks } = window.merocosmPlatformFilm;
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        delete window.merocosmPlatformFilm;
        const file = new FileReader();
        file.onload = () => resolve(file.result.split(',')[1]);
        file.onerror = () => reject(file.error);
        file.readAsDataURL(new Blob(chunks,{ type:recorder.mimeType }));
      };
      setTimeout(() => recorder.stop(), 1250);
    })`)
    await writeFile(platformMovie, Buffer.from(video, 'base64'))
  }
  const unchanged = await evaluate(readWorld)
  assert.deepEqual(unchanged, saved)
  const gallery = await openAssetGallery({ evaluate, waitFor, button })
  await gallery.filter('prop')
  for (const [name, asset] of [['Tram boarding gate', 'luma/tram-boarding-gate'], ['Tram platform arrival sign', 'luma/tram-platform-signal']]) {
    await gallery.choose(name, asset)
    const play = button('.luma-preview-controls button', 'Play motion')
    await waitFor(name + ' has an authored motion', () => evaluate(`!!(${play})`))
    await click(play)
    await waitFor(name + ' moves in the gallery', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > 2.35`))
    await screenshot(asset.split('/')[1] + '-gallery.png')
  }
  return { places: saved.nodes.length - 1, props: completed.siteProps, aircraft: together.surveyDrones, peakFrameP95Ms: together.frameP95Ms,
    chargingPower: chargingPower.microgrid.floors[0],
    samples: completed.sampling.recorded, tramArrivals: completed.trams[0].status.arrivals, freightDelivered: true,
    tramPlatforms: arrival.tramPlatforms.length, boardedAt: arrivalId, gateAlignedToDoors: true,
    savedRevision: unchanged.revision, surveyReport: report }
}

export async function verifyRenewables({ evaluate, cdp, waitFor, evidence }) {
  const button = (selector, label) => `[...document.querySelectorAll(${JSON.stringify(selector)})].find(item => item.textContent === ${JSON.stringify(label)})`
  const click = locator => evaluate(`(${locator}).click()`)
  const stats = `JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}')`
  const mechanism = `(${stats}).renewables`
  const microgrid = `(${stats}).microgrid`
  const budget = `(${microgrid})?.floors[0]`
  await waitFor('the desktop Worlds tab', () => evaluate(`!!window.merocosm?.world && !!document.querySelector('button[aria-label="Worlds"]')`))
  await click(`document.querySelector('button[aria-label="Worlds"]')`)
  const created = await evaluate(`window.merocosm.world({ type: 'createWorld', requestId: crypto.randomUUID(), name: 'Renewables study' })`)
  const id = created.snapshot.worldId
  await waitFor('the renewables study appears', () => evaluate(`!!document.querySelector(${JSON.stringify('.organization-heading option[value="' + id + '"]')})`))
  await evaluate(`(() => {
    const select = document.querySelector('.organization-heading select');
    select.value = ${JSON.stringify(id)}; select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  await waitFor('the empty study opens', () => evaluate(`document.querySelector('.organization-heading h1')?.textContent === 'Renewables study'`))
  const gallery = await openAssetGallery({ evaluate, waitFor, button })
  for (const [name, asset] of [['Helical wind rotor', 'luma/wind-rotor'], ['Tracking solar canopy', 'luma/solar-canopy'],
    ['Microgrid flywheel store', 'luma/microgrid-flywheel'], ['Microgrid power console', 'luma/microgrid-console']]) {
    await gallery.choose(name, asset)
    const play = button('.luma-preview-controls button', 'Play motion')
    await waitFor(name + ' offers a mechanism preview', () => evaluate(`!!(${play})`))
    await click(play)
    await waitFor(name + ' plays its preview', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > .3`))
  }
  await gallery.choose('Renewables courtyard', 'renewables-courtyard')
  await gallery.use('Place outdoors')
  await waitFor('the layout placement form opens', () => evaluate(`(() => {
    const coordinates = document.querySelector('.site-placement-status details');
    if (!coordinates) return false;
    coordinates.open = true;
    return true;
  })()`))
  await click(button('.site-coordinates button', 'Place here'))
  await waitFor('all nine pieces and both renewable mechanisms render in the draft', () => evaluate(`(${stats}).siteProps === 9 &&
    (${mechanism})?.windCount === 1 && (${mechanism})?.solarCount === 1`))
  await click(button('.site-kit-editor footer button', 'Save outdoor layout'))
  const ready = await waitFor('the courtyard remains saved with a daylight tracking angle', () => evaluate(`!document.querySelector('.site-kit-editor') &&
    (${mechanism})?.solarTilt > .4 && (${mechanism})`))
  const daytimePower = await waitFor('the flywheel stores a surplus from the solar canopy and rotor', () => evaluate(
    `(${microgrid})?.stores === 1 && (${microgrid})?.consoles === 1 && (${budget}).solar > .45 &&
      (${budget}).wind > 0 && (${budget}).reserve > .45 && (${budget}).flow === 'storing' && (${budget})`))
  const saved = await evaluate(`(async () => (await window.merocosm.society({ type: 'read', id: ${JSON.stringify(id)} })).society.nodes[0].appearance.sites[0])()`)
  assert.deepEqual(saved.items.map(item => item.asset), sitePresets['renewables-courtyard'].items.map(item => item.asset))
  await click(button('.organization-map-controls button', 'Fit this view'))
  const clip = await evaluate(`(() => {
    const box = document.querySelector('.organization-map canvas').getBoundingClientRect();
    const x = Math.ceil(box.left), y = Math.ceil(Math.max(0, box.top));
    return { x, y, width: Math.floor(box.width), height: Math.floor(Math.min(innerHeight, box.bottom) - y), scale: 1 };
  })()`)
  const capture = async () => Buffer.from((await cdp('Page.captureScreenshot', { format: 'png', clip })).data, 'base64')
  const first = await capture()
  await writeFile(join(evidence, 'renewables-worlds.png'), first)
  await waitFor('the roof stays on its daylight angle as the rotor turns', () => evaluate(`Math.abs((${mechanism}).rotorAngle - ${ready.rotorAngle}) > .5 &&
    (${mechanism}).solarTilt === ${ready.solarTilt}`))
  assert.ok(!(await capture()).equals(first))
  await click(button('.organization-map-controls button', 'Focus microgrid'))
  await waitFor('the orbit camera moves to the microgrid', () => evaluate(`Math.abs((${stats}).orbitCamera?.target[1] - .93) < .001`))
  await writeFile(join(evidence, 'microgrid-daylight.png'), await capture())
  const look = mode => evaluate(`(() => {
    const select = ${sceneControl(`document.querySelector('.organization-map [aria-label="Campus lighting"]')`)};
    select.value = ${JSON.stringify(mode)}; select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  const recording = process.env.MEROCOSM_RENEWABLES_MOVIE
  if (recording) await evaluate(`(() => {
    const stream = document.querySelector('.organization-map canvas').captureStream(30);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 3100000 });
    const chunks = [];
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    window.merocosmRenewablesClip = { stream, recorder, chunks };
    recorder.start(200);
  })()`)
  if (recording) await evaluate('new Promise(resolve => setTimeout(resolve, 2400))')
  await look('golden-hour')
  const setting = await waitFor('the solar deck tilts toward the low afternoon light', () => evaluate(`(${mechanism})?.solarTilt > .61 && (${mechanism})`))
  await look('blue-hour')
  const dusk = await waitFor('the solar deck follows the change in direction', () => evaluate(`(${mechanism})?.solarTilt < -.35 && (${mechanism})`))
  const discharging = await waitFor('at blue hour the reserve supplies the campus', () => evaluate(
    `(${budget}).solar < .002 && (${budget}).wind > 0 && (${budget}).flow === 'supplying' && (${budget})`))
  const nighttimePower = await waitFor('the stored energy declines as the flywheel supplies power', () => evaluate(
    `(${budget}).reserve < ${discharging.reserve} - .008 && (${budget})`))
  if (recording) await evaluate('new Promise(resolve => setTimeout(resolve, 1600))')
  await writeFile(join(evidence, 'microgrid-blue-hour.png'), await capture())
  await look('daylight')
  await waitFor('the daylight pose returns', () => evaluate(`Math.abs((${mechanism}).solarTilt - ${ready.solarTilt}) < .01`))
  if (recording) {
    const video = await evaluate(`new Promise((resolve, reject) => {
      const { stream, recorder, chunks } = window.merocosmRenewablesClip;
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        delete window.merocosmRenewablesClip;
        const file = new FileReader();
        file.onload = () => resolve(file.result.split(',')[1]);
        file.onerror = () => reject(file.error);
        file.readAsDataURL(new Blob(chunks, { type: recorder.mimeType }));
      };
      recorder.stop();
    })`)
    await writeFile(recording, Buffer.from(video, 'base64'))
  }
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  const atRest = await evaluate(`new Promise(resolve => setTimeout(() => resolve({ rotor: ${mechanism}, power: ${microgrid} }), 600))`)
  const still = await capture()
  const after = await evaluate(`new Promise(resolve => setTimeout(() => resolve({ rotor: ${mechanism}, power: ${microgrid} }), 650))`)
  assert.deepEqual(after, atRest)
  assert.ok((await capture()).equals(still), 'the mechanisms and surrounding garden hold still with reduced motion')
  await cdp('Emulation.setEmulatedMedia', { features: [] })
  await waitFor('the rotor and flywheel resume in Worlds', () => evaluate(
    `Math.abs((${mechanism}).rotorAngle - ${atRest.rotor.rotorAngle}) > .4 &&
      Math.abs((${budget}).spin - ${atRest.power.floors[0].spin}) > .1`))
  return { props: saved.items.length, daylight: ready, goldenHour: setting, blueHour: dusk,
    microgrid: { daytime: daytimePower, nighttime: nighttimePower }, holdsForReducedMotion: true }
}

export async function verifyGreenbelt({ evaluate, cdp, waitFor, evidence }) {
  const button = (scope, label) => `[...document.querySelectorAll(${JSON.stringify(scope)})].find(item => item.textContent === ${JSON.stringify(label)})`
  const click = locator => evaluate(`(${locator}).click()`)
  const select = (locator, value) => evaluate(`(() => {
    const input = (${sceneControl(locator)}); input.value = ${JSON.stringify(value)}; input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  const form = `document.querySelector('form[aria-label="Create a world"]')`
  const create = button('.organization-heading button', 'New world')
  const stats = `JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}')`
  const state = (description, condition) => waitFor(description, () => evaluate(`(() => {
    const map = ${stats}; return (${condition}) && map;
  })()`), 50_000)
  const screenshot = async (name, mapOnly = true) => {
    const clip = mapOnly ? await evaluate(`(() => {
      const rect = document.querySelector('.organization-map canvas').getBoundingClientRect();
      return { x:rect.left, y:rect.top, width:Math.min(rect.right,innerWidth)-rect.left,
        height:Math.min(rect.bottom,innerHeight)-rect.top, scale:1 };
    })()`) : undefined
    await writeFile(join(evidence,name),Buffer.from((await cdp('Page.captureScreenshot', { format:'png', ...(clip && { clip }) })).data,'base64'))
  }
  await waitFor('Worlds is available', () => evaluate(`!!window.merocosm?.world && !!document.querySelector('button[aria-label="Worlds"]')`))
  await click(`document.querySelector('button[aria-label="Worlds"]')`)
  await waitFor('the new world form can be opened', () => evaluate(`!!(${create})`))
  await click(create)
  await waitFor('the Estuary starter appears', () => evaluate(`!!(${form})?.querySelector('option[value="estuary"]')`))
  await select(`(${form}).querySelector('select')`, 'estuary')
  await waitFor('the starter shows the chosen district', () => evaluate(`(${form}).querySelector('input').value === 'LUMA Estuary'`))
  await click(`(${form}).querySelector('button[type="submit"]')`)
  await cdp('Emulation.setEmulatedMedia', { features:[{name:'prefers-reduced-motion',value:'no-preference'}] })
  const garden = await state('Estuary finishes load with continuous terrain and instanced distant woodland',
    'map.greenbeltTriangles >= 4600 && map.greenbeltInstances >= 36 && map.siteWaterFinishes > 0 && map.surveyDrones === 48 && map.cloudSeconds > .5 && map.samples >= 60')
  await click(button('.organization-map-controls button', 'Fit this view'))
  await screenshot('estuary-greenbelt-daylight.png')
  const center = await evaluate(`(() => {
    const rect = document.querySelector('.organization-map canvas').getBoundingClientRect();
    return { x:(rect.left+rect.right)*.5, y:(rect.top+Math.min(rect.bottom,innerHeight))*.57 };
  })()`)
  await cdp('Input.dispatchMouseEvent', { type:'mousePressed', ...center, button:'left', buttons:1, clickCount:1 })
  await cdp('Input.dispatchMouseEvent', { type:'mouseMoved', x:center.x+45, y:center.y-96, button:'left', buttons:1 })
  await cdp('Input.dispatchMouseEvent', { type:'mouseReleased', x:center.x+45, y:center.y-96, button:'left', clickCount:1 })
  const day = await state('the horizon clouds drift when motion is enabled', `map.cloudSeconds > ${garden.cloudSeconds}+.3`)
  await screenshot('estuary-greenbelt-horizon.png')
  await cdp('Emulation.setEmulatedMedia', { features:[{name:'prefers-reduced-motion',value:'reduce'}] })
  await waitFor('the renderer observes reduced motion', () => evaluate(`matchMedia('(prefers-reduced-motion: reduce)').matches`))
  const nextRendererSample = () => evaluate(`new Promise(resolve => {
    const observer = new MutationObserver(() => { observer.disconnect(); resolve((${stats}).cloudSeconds) });
    observer.observe(document.querySelector('.organization-map'), { attributes:true, attributeFilter:['data-render-stats'] });
  })`)
  const held = await nextRendererSample()
  assert.equal(await nextRendererSample(), held)
  await select(`document.querySelector('select[aria-label="Campus lighting"]')`, 'golden-hour')
  await state('manual light changes the outdoor palette without resuming cloud motion', `map.lightingPhase === 1 && map.cloudSeconds === ${held}`)
  await screenshot('estuary-greenbelt-golden-hour.png')
  await cdp('Emulation.setEmulatedMedia', { features:[{name:'prefers-reduced-motion',value:'no-preference'}] })
  const run = button('.campus-survey button', 'Run survey')
  await waitFor('the landscaped district can run the survey', () => evaluate(`(${run})?.disabled === false`))
  await click(run)
  const fleet = await state('all 48 aircraft fly through the district with the landscape visible',
    'map.surveyDockModes?.away === 48 && map.surveyKingfishers === 24 && map.greenbeltInstances >= 36')
  await screenshot('estuary-greenbelt-in-flight.png', false)
  return { terrainTriangles: garden.greenbeltTriangles, landscapeInstances: garden.greenbeltInstances,
    cloudsHeldWithReducedMotion: true, aircraft: fleet.surveyDrones, daylightFrameP95Ms: day.frameP95Ms,
    inFlightFrameP95Ms: fleet.frameP95Ms }
}

export async function verifyEstuary({ evaluate, cdp, waitFor, evidence }) {
  const button = (scope, label) => `[...document.querySelectorAll(${JSON.stringify(scope)})].find(item => item.textContent === ${JSON.stringify(label)})`
  const click = locator => evaluate(`(${locator}).click()`)
  const screenshot = async name => writeFile(join(evidence, name), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  const form = `document.querySelector('form[aria-label="Create a world"]')`
  const create = button('.organization-heading button', 'New world')
  const run = button('.campus-survey button', 'Run survey')
  const state = (description, condition) => waitFor(description, () => evaluate(`(() => {
    const map = JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}');
    const crews = [...document.querySelectorAll('.survey-team-status li')];
    return (${condition}) && map;
  })()`), 55_000)
  await waitFor('the packaged Worlds tab', () => evaluate(`!!window.merocosm?.world && !!document.querySelector('button[aria-label="Worlds"]')`))
  await click(`document.querySelector('button[aria-label="Worlds"]')`)
  await waitFor('the new world control', () => evaluate(`!!(${create})`))
  await click(create)
  await waitFor('the Estuary is a starter world', () => evaluate(`!!(${form})?.querySelector('option[value="estuary"]')`))
  await evaluate(`(() => {
    const select = (${form}).querySelector('select');
    select.value = 'estuary';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  await waitFor('the starter has a rendered observation bank preview', () => evaluate(`(${form}).querySelector('img').naturalWidth === 360 &&
    (${form}).querySelector('input').value === 'LUMA Estuary'`))
  await click(`(${form}).querySelector('button[type="submit"]')`)
  const idle = await state('two fleets, both stations, moving water, and floating instruments are ready', `
    map.surveyDrones === 48 && map.surveyKingfishers === 24 && map.surveyDockModes?.ready === 48 && map.samplingStations === 2 &&
    map.siteWaterFinishes > 0 && map.tideSamplers?.floating === 3 && map.sitePlantFinishes > 0 &&
    map.siteSurfaces?.includes('limestone') && map.siteSurfaces?.includes('porcelain') &&
    crews.map(crew => crew.dataset.airframe).join(',') === 'kingfisher,survey' && (${run})?.disabled === false`)
  const id = await evaluate(`document.querySelector('.organization-heading select').value`)
  const read = `(async () => (await window.merocosm.society({ type: 'read', id: ${JSON.stringify(id)} })).society)()`
  const saved = await evaluate(read)
  assert.equal(saved.revision, 0)
  const props = saved.nodes[0].appearance.sites[0].items
  assert.equal(props.filter(item => item.asset === 'luma/waterline-profiler').length, 1)
  assert.equal(props.filter(item => item.asset === 'luma/estuary-reed-bank').length, 2)
  await click(button('.organization-map-controls button', 'Fit this view'))
  await screenshot('estuary-overview.png')
  await click(`document.querySelector('button[aria-label="Focus Kingfisher survey hub"]')`)
  await state('the Kingfisher yard has detailed aircraft', 'map.selected === "kingfisher-yard" && map.detailedDrones >= 24')
  await screenshot('kingfisher-charging-apron.png')
  await click(run)
  await state('the shoreline formation is lifting under rotor power', 'map.surveyDockModes?.launch > 0 && crews[0].dataset.stage === "launch"')
  await screenshot('kingfisher-launch.png')
  const airborne = await state('24 Kingfishers and 24 survey aircraft are airborne together',
    'map.surveyDockModes?.away === 48 && map.surveyKingfishers === 24 && map.droneDraws < 48 && crews.every(crew => crew.textContent.includes("24/24 airborne"))')
  await click(button('.organization-map-controls button', 'Fit this view'))
  await screenshot('estuary-both-crews-airborne.png')
  await state('the shoreline crew triggers the waterline sweep',
    'map.sampling?.active > 0 && crews[0].textContent.includes("Waterline profiler")')
  const finished = await state('both readings are recorded and the two fleets fully recharge',
    'map.sampling?.recorded === 2 && map.surveyDockModes?.ready === 48 && crews.every(crew => crew.dataset.stage === "complete" && crew.textContent.includes("100% charge"))')
  assert.deepEqual(await evaluate(read), saved)

  const gallery = await openAssetGallery({ evaluate, waitFor, button })
  await gallery.filter('vehicle')
  await gallery.choose('LUMA Kingfisher shoreline drone', 'survey-kingfisher')
  const play = button('.luma-preview-controls button', 'Play motion')
  const elapsed = `Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds)`
  await waitFor('the Kingfisher has a hover preview', () => evaluate(`!!(${play})`))
  await click(play)
  await waitFor('the Kingfisher rotors render during hover', () => evaluate(`${elapsed} > .6`))
  await screenshot('kingfisher-gallery.png')
  await gallery.filter('prop')
  await gallery.choose('Waterline profiler', 'luma/waterline-profiler')
  await waitFor('the authored profiler sweep is available', () => evaluate(`!!(${play})`))
  await click(play)
  await waitFor('the authored sweep plays in the gallery', () => evaluate(`${elapsed} > .7`))
  await screenshot('waterline-profiler-gallery.png')
  return { aircraft: airborne.surveyDrones, kingfishers: airborne.surveyKingfishers, aircraftDraws: airborne.droneDraws,
    floatingInstruments: idle.tideSamplers.floating, readings: finished.sampling.recorded,
    recharged: finished.surveyDockModes.ready, savedRevision: saved.revision }
}

export async function verifyOrchard({ evaluate, cdp, waitFor, evidence }) {
  const button = (scope, label) => `[...document.querySelectorAll(${JSON.stringify(scope)})].find(item => item.textContent === ${JSON.stringify(label)})`
  const click = locator => evaluate(`(${locator}).click()`)
  const screenshot = async name => writeFile(join(evidence, name), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  const form = `document.querySelector('form[aria-label="Create a world"]')`
  const create = button('.organization-heading button', 'New world')
  const run = button('.campus-survey button', 'Run survey')
  const stats = `JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}')`
  const state = (description, condition) => waitFor(description, () => evaluate(`(() => {
    const map = ${stats};
    const teams = [...document.querySelectorAll('.survey-team-status li')];
    return (${condition}) && map;
  })()`), 55_000)

  await waitFor('the packaged Worlds tab', () => evaluate(`!!window.merocosm?.world && !!document.querySelector('button[aria-label="Worlds"]')`))
  await click(`document.querySelector('button[aria-label="Worlds"]')`)
  await waitFor('the new world control', () => evaluate(`!!(${create})`))
  await click(create)
  await waitFor('the orchard is a starter world', () => evaluate(`!!(${form})?.querySelector('option[value="orchard"]')`))
  await evaluate(`(() => {
    const input = (${form}).querySelector('select');
    input.value = 'orchard';
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  await waitFor('the orchard has a bundled preview', () => evaluate(`(${form}).querySelector('img').naturalWidth === 360 &&
    (${form}).querySelector('input').value === 'LUMA Orchard'`))
  await click(`(${form}).querySelector('button[type="submit"]')`)
  const idle = await state('the orchard opens with both yards, moving foliage, irrigation, and both scanners',
    `map.surveyDrones === 48 && map.surveySkylarks === 48 && map.surveyDocks === 48 && map.surveyDockModes?.ready === 48 &&
    map.samplingStations === 2 && map.siteProps === 61 && map.packingLines?.lines === 1 && map.packingLines.visible === 1 && map.sitePlantFinishes >= 12 && map.siteWaterFinishes === 1 &&
    teams.length === 2 && teams.every(team => team.dataset.airframe === 'skylark') && (${run})?.disabled === false`)
  const id = await evaluate(`document.querySelector('.organization-heading select').value`)
  const read = `(async () => (await window.merocosm.society({ type: 'read', id: ${JSON.stringify(id)} })).society)()`
  const saved = await evaluate(read)
  assert.equal(saved.revision, 0)
  assert.equal(saved.nodes[0].appearance.sites[0].items.filter(item => item.asset === 'luma/orchard-scanner').length, 2)
  await click(button('.organization-map-controls button', 'Fit this view'))
  await screenshot('orchard-overview.png')
  const packingCycle = await state('an apricot tray completes the connected packing line', 'map.packingLines?.completed >= 1')
  await screenshot('orchard-packing-yard.png')
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await waitFor('reduced motion applies to the orchard preview', () => evaluate(`matchMedia('(prefers-reduced-motion: reduce)').matches`))
  const [held, heldOnNextFrame] = await evaluate(`new Promise((resolve, reject) => {
    const map = document.querySelector('.organization-map'), frames = [];
    const timeout = setTimeout(() => { observer.disconnect(); reject(Error('The orchard stopped rendering')); }, 10000);
    const observer = new MutationObserver(() => {
      frames.push((${stats}).siteMotion);
      if (frames.length === 2) { clearTimeout(timeout); observer.disconnect(); resolve(frames); }
    });
    observer.observe(map, { attributes: true, attributeFilter: ['data-render-stats'] });
  })`)
  assert.equal(heldOnNextFrame, held)
  await cdp('Emulation.setEmulatedMedia', { features: [] })
  await state('orchard water and plant movement resume', `map.siteMotion > ${held} + .25`)
  await click(`document.querySelector('button[aria-label="Focus Blossom survey hub"]')`)
  await state('the Skylarks are visible on the blossom pads', 'map.selected === "blossom-yard" && map.detailedDrones >= 24 && map.sweepingOptics === 0')
  await screenshot('skylark-flight-yard.png')

  const movie = process.env.MEROCOSM_ORCHARD_MOVIE
  if (movie) await evaluate(`(() => {
    const stream = document.querySelector('.organization-map canvas').captureStream(30);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 4200000 });
    const chunks = [];
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    window.merocosmOrchardFilm = { stream, recorder, chunks };
    recorder.start(200);
  })()`)
  await click(run)
  await state('the first rows lift from the blossom pads',
    'map.surveyDockModes?.launch > 0 && map.surveyDockModes?.away >= 4')
  await screenshot('skylark-launch.png')
  await click(button('.organization-map-controls button', 'Fit this view'))
  const airborne = await state('both 24-aircraft crews are airborne and instanced',
    'map.surveyDockModes?.away === 48 && map.droneDraws < 48 && teams.every(team => team.textContent.includes("24/24 airborne"))')
  await screenshot('orchard-airborne.png')
  await click(`document.querySelector('button[aria-label="Focus Blossom survey hub"]')`)
  await click(button('.organization-map-controls button', 'Focus selected'))
  const observing = await state('the aircraft and the ground scanner both sweep the canopy',
    'map.sweepingOptics > 0 && map.sampling?.active > 0 && teams.some(team => team.textContent.includes("Orchard canopy scanner"))')
  await state('both orchard samples are recorded', 'map.sampling?.recorded === 2')
  const landed = await state('both crews return to their own docks and recharge', `map.sampling?.recorded === 2 && map.sweepingOptics === 0 &&
    map.surveyDockModes?.ready === 48 && teams.every(team => team.dataset.stage === 'complete' && team.textContent.includes('100% charge'))`)
  if (movie) {
    const video = await evaluate(`new Promise((resolve, reject) => {
      const { stream, recorder, chunks } = window.merocosmOrchardFilm;
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        delete window.merocosmOrchardFilm;
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(new Blob(chunks, { type: 'video/webm' }));
      };
      recorder.onerror = event => reject(event.error);
      recorder.stop();
    })`)
    await writeFile(movie, Buffer.from(video, 'base64'))
  }
  assert.deepEqual(await evaluate(read), saved)

  const gallery = await openAssetGallery({ evaluate, waitFor, button })
  const play = button('.luma-preview-controls button', 'Play motion')
  await gallery.filter('vehicle')
  await gallery.choose('LUMA Skylark canopy drone', 'survey-skylark')
  const clip = `document.querySelector('[aria-label="Animation clip"]')`
  await waitFor('the Skylark exposes both live movements', () => evaluate(`Array.from((${clip})?.options ?? []).map(option => option.value).join(',') === 'Hover,Canopy sweep'`))
  await evaluate(`(() => {
    const select = ${clip}; select.value = 'Canopy sweep'; select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  await click(play)
  await waitFor('the gallery plays the new gimbal animation', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > .8`))
  await screenshot('skylark-gallery.png')
  await gallery.filter('prop')
  await gallery.choose('Orchard canopy scanner', 'luma/orchard-scanner')
  await waitFor('the scanner offers the Blender motion', () => evaluate(`!!(${play})`))
  await click(play)
  await waitFor('the scanner plays the authored sweep', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > .6`))
  await screenshot('orchard-scanner.png')
  await gallery.filter('layout')
  await gallery.choose('Orchard survey plot', 'orchard-survey-plot')
  await screenshot('orchard-plot-gallery.png')
  await gallery.choose('Orchard wash and grading line', 'orchard-packing-line')
  const packingMotion = button('.luma-preview-controls button', 'Play motion')
  await waitFor('the assembled orchard line can play its transfer cycle', () => evaluate(`!!(${packingMotion}) && document.querySelector('.luma-preview-canvas canvas')?.width > 300`))
  await evaluate(`document.querySelector('.luma-preview-canvas').dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }))`)
  await click(packingMotion)
  await waitFor('the tray rises in the gallery', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > 1.6`))
  await screenshot('orchard-packing-gallery.png')
  if (process.env.MEROCOSM_ORCHARD_PACKING_MOVIE) {
    await evaluate(`(() => {
      const stream = document.querySelector('.luma-preview-canvas canvas').captureStream(24);
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 3400000 });
      const chunks = [];
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = event => { window.orchardPackingRecordingError = event.error.message; };
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        const reader = new FileReader();
        reader.onload = () => { window.orchardPackingRecording = reader.result.split(',')[1]; };
        reader.onerror = () => { window.orchardPackingRecordingError = reader.error.message; };
        reader.readAsDataURL(new Blob(chunks, { type: recorder.mimeType }));
      };
      recorder.start(200);
      setTimeout(() => recorder.stop(), 17300);
      return true;
    })()`)
    await waitFor('the complete packing video is recorded', () => evaluate(`(() => {
      if (window.orchardPackingRecordingError) throw new Error(window.orchardPackingRecordingError);
      return !!window.orchardPackingRecording;
    })()`))
    const recording = await evaluate('window.orchardPackingRecording')
    await writeFile(process.env.MEROCOSM_ORCHARD_PACKING_MOVIE, Buffer.from(recording, 'base64'))
  }
  return { packingLines: packingCycle.packingLines.lines, completedTrays: packingCycle.packingLines.completed, props: idle.siteProps, aircraft: airborne.surveySkylarks, aircraftDraws: airborne.droneDraws, sweepingOptics: observing.sweepingOptics,
    plantMaterials: idle.sitePlantFinishes, rillMaterials: idle.siteWaterFinishes,
    readyDocks: landed.surveyDockModes.ready, recordedPlots: landed.sampling.recorded, reducedMotionHeld: true, savedRevision: saved.revision }
}

export async function verifySurveyRange({ evaluate, cdp, waitFor, evidence }) {
  const button = (selector, label) => `[...document.querySelectorAll(${JSON.stringify(selector)})].find(item => item.textContent === ${JSON.stringify(label)})`
  const click = locator => evaluate(`(${locator}).click()`)
  const screenshot = async name => writeFile(join(evidence, name), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  async function recordGalleryMotion(path, milliseconds, selector = '.luma-preview-canvas canvas') {
    if (!path) return
    const movie = await evaluate(`new Promise((resolve, reject) => {
      const stream = document.querySelector(${JSON.stringify(selector)}).captureStream(24);
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 3600000 });
      const chunks = [];
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = event => reject(event.error);
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(new Blob(chunks, { type: 'video/webm' }));
      };
      recorder.start(200);
      setTimeout(() => recorder.stop(), ${milliseconds});
    })`)
    await writeFile(path, Buffer.from(movie, 'base64'))
  }
  const form = `document.querySelector('form[aria-label="Create a world"]')`
  const newWorld = button('.organization-heading button', 'New world')
  const run = button('.campus-survey button', 'Run survey')
  const recall = button('.campus-survey button', 'Recall fleet')
  const fit = button('.organization-map-controls button', 'Fit this view')
  const watch = button('.campus-survey button', 'Watch formation')
  const focusTable = button('.organization-map-controls button', 'Focus formation table')
  const watchRun = button('.formation-watch-controls button', 'Run survey')
  const watchRecall = button('.formation-watch-controls button', 'Recall fleet')
  const pattern = `document.querySelector('.campus-survey select:has(option[value="grid"])')`
  const view = `document.querySelector('.formation-watch-controls select:has(option[value="lead"])')`
  const crew = `document.querySelector('.formation-watch-controls select:has(option[value="northwest-yard"])')`
  const select = (locator, value) => evaluate(`(() => {
    const input = (${locator}); input.value = ${JSON.stringify(value)}; input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  const weather = `document.querySelector('.campus-survey-weather select')`
  const state = (description, condition) => waitFor(description, () => evaluate(`(() => {
    const map = JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}');
    const modes = map.surveyDockModes ?? {};
    const teams = [...document.querySelectorAll('.survey-team-status li')];
    return (${condition}) && map;
  })()`), 45_000)

  await waitFor('the desktop Worlds tab', () => evaluate(`!!window.merocosm?.world && !!document.querySelector('button[aria-label="Worlds"]')`))
  await click(`document.querySelector('button[aria-label="Worlds"]')`)
  await waitFor('the new world control', () => evaluate(`!!(${newWorld})`))
  await click(newWorld)
  await waitFor('the range starter is bundled', () => evaluate(`!!(${form})?.querySelector('option[value="survey-range"]')`))
  await select(`(${form}).querySelector('select')`, 'survey-range')
  await waitFor('the starter preview and name', () => evaluate(`(${form}).querySelector('input').value === 'LUMA Survey Range' &&
    (${form}).querySelector('img').naturalWidth === 360`))
  await click(`(${form}).querySelector('button[type="submit"]')`)
  const ready = await state('four launch yards, their turnaround bays, and the flight atlas load in the range',
    `map.surveyDrones === 96 && map.surveyDocks === 96 && modes.ready === 96 && map.airfieldWind?.masts === 4 && map.samplingStations === 4 && teams.length === 4 &&
    map.outdoorAmbient?.count === 6 && map.outdoorAmbient.mixers === 2 && map.outdoorAmbient.seconds > .3 &&
    map.flightAtlas?.tables === 1 && map.flightAtlas.markers === 4 && map.flightAtlas.aircraft === 96 && map.flightAtlas.lifted === 0 &&
    map.formationTable?.tables === 1 && map.formationTable.glyphs === 96 && map.formationTable.airborne === 0 && map.formationTable.guides === 0 &&
    map.turnaround?.linked === 4 && map.turnaround.ready === 96 &&
    map.surveyReceiving?.linked === 4 && map.surveyReceiving.active === 0 &&
    map.dispatch?.linked === 4 && map.dispatch.ready === 96 && map.dispatch.draws <= 8 &&
    Object.keys(map.surveyLiveries ?? {}).length === 4 && Object.values(map.surveyLiveries).every(count => count === 24) &&
    new Set(teams.map(team => team.dataset.livery)).size === 4 &&
    teams.every(team => team.textContent.includes('0/24 airborne')) && (${run})?.disabled === false`)
  const id = await evaluate(`document.querySelector('.organization-heading select').value`)
  const read = `(async () => (await window.merocosm.society({ type: 'read', id: ${JSON.stringify(id)} })).society)()`
  const saved = await evaluate(read)
  assert.equal(saved.revision, 0)
  assert.equal(saved.nodes.filter(node => node.appearance?.asset === 'luma/survey-hub').length, 4)
  assert.equal(saved.nodes[0].appearance.sites[0].items.filter(item => item.asset === 'luma/aerial-survey-station').length, 4)
  assert.equal(saved.nodes[0].appearance.sites[0].items.filter(item => item.asset === 'luma/flight-observation-station').length, 2)
  assert.equal(saved.nodes[0].appearance.sites[0].items.filter(item => item.asset === 'luma/power-pack-locker').length, 4)
  assert.equal(saved.nodes[0].appearance.sites[0].items.filter(item => item.asset === 'luma/survey-return-scanner').length, 4)
  assert.equal(saved.nodes[0].appearance.sites[0].items.filter(item => item.asset === 'luma/survey-dispatch-board').length, 4)
  assert.equal(saved.nodes[0].appearance.sites[0].items.filter(item => item.asset === 'luma/range-flight-atlas').length, 1)
  assert.equal(saved.nodes[0].appearance.sites[0].items.filter(item => item.asset === 'luma/formation-rehearsal-table').length, 1)

  await click(fit)
  await screenshot('range-overview.png')
  const walk = button('.walkway-tour button', 'Walk at eye level')
  await waitFor('the central gallery offers a walk', () => evaluate(`!!(${walk})`))
  await click(walk)
  await state('the viewer reaches the ash canopy with the atlas visible',
    'map.walkCamera?.position[0] > -3.9 && map.walkCamera.position[0] < -2.6 && map.flightAtlas?.markers === 4')
  await screenshot('range-gallery-eye-level.png')
  const crossed = await state('the visitor crosses the complete gallery route',
    `document.querySelector('.walkway-eye-controls output')?.textContent === 'Walk complete' && map.walkCamera?.metres > 22.4`)
  await click(button('.walkway-eye-controls button', 'Back to map'))
  await select(weather, 'strong')
  await state('strong wind holds all four flights at their docks', `modes.ready === 96 && (${run})?.disabled === true &&
    document.querySelector('.campus-survey').textContent.includes('Wind hold')`)
  await select(weather, 'breeze')
  const focus = `document.querySelector('button[aria-label="Focus Sunrise survey hub"]')`
  await click(focus)
  const initial = await state('the Sunrise yard can be viewed at close range', 'modes.ready === 96 && map.selected === "northeast-yard" && map.detailedDrones >= 24')
  await screenshot('range-yard-ready.png')
  await click(watch)
  const sunrise = await state('the expanded camera frames the Sunrise formation', `map.flightCamera?.formation === 'northeast-yard' &&
    map.flightCamera.perspective === 'formation' && map.flightCamera.aircraft === 24 && map.labels === 0 &&
    document.querySelector('.formation-watch-status')?.dataset.livery === 'apricot' &&
    document.activeElement.textContent === 'Back to map' && !!document.querySelector('.organization-studio.formation-watch')`)
  await select(crew, 'northwest-yard')
  await select(view, 'lead')
  const parked = await state('the lead camera moves to the Birch airframe', `map.flightCamera?.formation === 'northwest-yard' &&
    map.flightCamera.perspective === 'lead' && document.querySelector('.formation-watch-status')?.dataset.livery === 'celadon' &&
    Math.abs(map.flightCamera.target[0] - ${sunrise.flightCamera.target[0]}) > 20`)
  const movie = process.env.MEROCOSM_SURVEY_RANGE_MOVIE
  if (movie) await evaluate(`(() => {
    const stream = document.querySelector('.organization-map canvas').captureStream(30);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 3800000 });
    const chunks = [];
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    window.merocosmRangeFilm = { stream, recorder, chunks };
    recorder.start(200);
  })()`)
  await click(watchRun)
  const climbing = await state('the camera climbs with the lead aircraft after launch', `map.flightCamera?.perspective === 'lead' &&
    map.flightCamera.target[1] > ${parked.flightCamera.target[1]} + 3 && modes.ready === 0`)
  await screenshot('range-lead-aircraft.png')
  await select(view, 'formation')
  const airborne = await state('all 96 drones are airborne and the four atlas markers lift',
    `modes.away === 96 && map.surveyDrones === 96 && map.droneDraws < 30 && map.detailedDrones <= 48 && map.flightCamera?.perspective === 'formation' &&
    Object.values(map.surveyLiveries ?? {}).reduce((total, count) => total + count, 0) === 96 &&
    map.flightAtlas?.lifted === 4 && map.flightAtlas.maxLift > 8 && map.flightAtlas.aircraft === 96 &&
    map.formationTable?.glyphs === 96 && map.formationTable.airborne === 96 && map.formationTable.guides === 96 && map.formationTable.draws <= 4 &&
    map.turnaround?.flight === 96 && map.dispatch?.away === 96 && map.dispatch.turning === 0 &&
    map.surveyReceiving.active === 0 &&
    teams.every(team => team.textContent.includes('24/24 airborne'))`)
  await screenshot('range-follow-formation.png')
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
  const restored = await state('Escape returns to the previous map and Watch formation button while the survey continues',
    `!map.flightCamera && map.orbitCamera && modes.away === 96 && map.rendererGeneration === ${JSON.stringify(initial.rendererGeneration)} &&
    document.activeElement === (${watch})`)
  for (const key of ['position', 'target']) {
    assert.ok(restored.orbitCamera[key].every((value, index) => Math.abs(value - initial.orbitCamera[key][index]) < 1e-5))
  }
  await click(focusTable)
  await state('the orbit controls frame the live projections above the rehearsal table',
    'Math.abs(map.orbitCamera?.target[0] - 5.3) < .001 && Math.abs(map.orbitCamera.target[2] - 4.45) < .001 && map.formationTable?.airborne === 96')
  await screenshot('range-formation-table-live.png')
  await click(fit)
  await state('the four sectors remain active in the fitted overview', `modes.away === 96 && !map.flightCamera && !!map.orbitCamera`)
  await screenshot('range-in-flight.png')
  await state('the crews reach the calibration plots and move on the live atlas',
    `map.sampling?.active > 0 && JSON.stringify(map.flightAtlas?.formationPoints) !== ${JSON.stringify(JSON.stringify(ready.flightAtlas.formationPoints))}`)
  await state('the dispatch boards turn to the return face when the first crews head home',
    'modes.return > 0 && map.dispatch?.return === modes.return')
  const charging = await state('the turnaround lenses report recharging after the four samples were recorded',
    'map.sampling?.recorded === 4 && modes.charge > 0 && map.turnaround?.charge === modes.charge && map.dispatch?.charge === modes.charge')
  await state('the four receiving stations inspect their crews’ cassettes on return',
    'map.surveyReceiving.active === 4 && map.surveyReceiving.latestSeconds > 2.2')
  await screenshot('survey-receiving-in-range.png')
  const complete = await state('all 96 pads and the turnaround bays are ready after recharging',
    'modes.ready === 96 && map.turnaround?.ready === 96 && map.dispatch?.ready === 96 && map.dispatch.turning === 0 && map.flightAtlas?.lifted === 0 && map.formationTable?.guides === 0 && map.surveyReceiving.completed === 4 && teams.every(team => team.dataset.stage === "complete" && team.textContent.includes("100% charge"))')
  assert.deepEqual(complete.flightAtlas.formationPoints, ready.flightAtlas.formationPoints)
  if (movie) {
    const video = await evaluate(`new Promise((resolve, reject) => {
      const { stream, recorder, chunks } = window.merocosmRangeFilm;
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        delete window.merocosmRangeFilm;
        const file = new FileReader();
        file.onload = () => resolve(file.result.split(',')[1]);
        file.onerror = () => reject(file.error);
        file.readAsDataURL(new Blob(chunks, { type: 'video/webm' }));
      };
      recorder.stop();
    })`)
    await writeFile(movie, Buffer.from(video, 'base64'))
  }
  await click(watch)
  await state('the camera can observe a second survey', `map.flightCamera?.formation === 'northeast-yard'`)
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await waitFor('the formation camera shows its Reduce Motion status', () => evaluate(`document.querySelector('.formation-watch-status')?.textContent.includes('holds the camera still')`))
  // The renderer can publish one older camera sample after the DOM reports Reduce Motion.
  const held = await state('the renderer holds the formation camera before the second flight',
    `map.flightCamera?.perspective === 'formation' && modes.ready === 96 && map.airfieldWind?.flutter === 0`)
  await click(watchRun)
  const moving = await state('the second survey resets the plots and the world moves under the fixed camera',
    `modes.away > 0 && map.sampling?.recorded === 0 && (${watchRecall})?.disabled === false`)
  assert.deepEqual(moving.flightCamera, held.flightCamera)
  assert.deepEqual(moving.formationTable, held.formationTable)
  await cdp('Emulation.setEmulatedMedia', { features: [] })
  await state('the camera and table resume following the live aircraft',
    `map.flightCamera?.target[1] > ${held.flightCamera.target[1]} + 2 && map.formationTable?.airborne > 0`)
  if (process.env.MEROCOSM_FORMATION_LIVE_MOVIE) {
    await click(button('.formation-watch-controls button', 'Back to map'))
    await state('the map camera is restored before framing the table', '!!map.orbitCamera && !map.flightCamera')
    await click(focusTable)
    await state('the live table is framed for the recording',
      'Math.abs(map.orbitCamera?.target[0] - 5.3) < .001 && map.formationTable?.airborne > 0')
    await recordGalleryMotion(process.env.MEROCOSM_FORMATION_LIVE_MOVIE, 7500, '.organization-map canvas')
    await click(watch)
    await waitFor('the formation flight controls return', () => evaluate(`!!(${watchRecall})`))
  }
  await click(watchRecall)
  await state('recall lands and recharges all four formations', `modes.ready === 96 && teams.every(team => team.dataset.stage === 'complete')`)
  await click(button('.formation-watch-controls button', 'Back to map'))
  await waitFor('the watch controls close', () => evaluate(`!document.querySelector('.formation-watch-controls') && (${recall})?.disabled === true`))
  assert.deepEqual(await evaluate(read), saved)
  await select(pattern, 'grid')
  const focusField = `document.querySelector('button[aria-label="Focus coverage field for Sunrise survey hub"]')`
  await state('the four survey fields show 96 unrecorded tiles',
    `(${pattern}).value === 'grid' && map.coverageGrid?.fields === 4 && map.coverageGrid.cells === 96 &&
      map.coverageGrid.recorded === 0 && map.coverageGrid.draws <= 9 && !!(${focusField}) && (${run})?.disabled === false`)
  await click(focusField)
  await state('the Sunrise coverage field is in view',
    'Math.abs(map.orbitCamera?.target[0] - 23) < .001 && Math.abs(map.orbitCamera.target[2] + 50) < .001')
  await screenshot('grid-coverage-ready.png')
  await click(run)
  const partial = await state('individual tiles record while all 96 aircraft remain airborne',
    'map.coverageGrid?.recorded > 0 && map.coverageGrid.recorded < 70 && map.coverageGrid.turning > 0 && modes.away === 96')
  await click(recall)
  const recalled = await state('all 96 aircraft return with their partial grid readings',
    'modes.ready === 96 && teams.every(team => team.dataset.stage === "complete") && map.coverageGrid?.recorded > 0 && map.coverageGrid.recorded < 96')
  assert(recalled.coverageGrid.recorded >= partial.coverageGrid.recorded)
  await screenshot('grid-coverage-interrupted.png')
  await click(run)
  await state('a new run clears the previous grid readings', 'map.coverageGrid?.recorded === 0 && modes.away > 0')
  const coverageMovie = process.env.MEROCOSM_COVERAGE_GRID_MOVIE
  if (coverageMovie) {
    await state('the aircraft approach the field before any tiles record', 'modes.away === 96 && map.coverageGrid?.recorded === 0')
    await recordGalleryMotion(coverageMovie, 14800, '.organization-map canvas')
  }
  const grid = await state('all four crews record all 96 tiles',
    'map.coverageGrid?.recorded === 96 && map.coverageGrid.turning === 0 && teams.every(team => team.textContent.includes("24/24 tiles"))')
  await screenshot('grid-coverage-recorded.png')
  await state('the full grid survey ends with all aircraft back on their pads',
    'modes.ready === 96 && teams.every(team => team.dataset.stage === "complete")')
  assert.deepEqual(await evaluate(read), saved)
  const gallery = await openAssetGallery({ evaluate, waitFor, button })
  await gallery.filter('prop')
  await gallery.choose('Survey coverage field', 'luma/survey-coverage-field')
  const coveragePlay = button('.luma-preview-controls button', 'Play motion')
  await waitFor('the coverage field has an authored tile flip sequence', () => evaluate(`!!(${coveragePlay})`))
  await click(coveragePlay)
  await waitFor('the library plays the calibration sequence', () =>
    evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > 2.4`))
  await screenshot('grid-coverage-gallery.png')
  await gallery.choose('Flight observation station', 'luma/flight-observation-station')
  const play = button('.luma-preview-controls button', 'Play motion')
  await waitFor('the observation station has an authored animation', () => evaluate(`!!(${play})`))
  await click(play)
  await waitFor('the observation station plays its sweep in the asset library', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > .9`))
  await screenshot('flight-observation-gallery.png')
  await gallery.choose('Survey dispatch board', 'luma/survey-dispatch-board')
  await waitFor('the board has the authored 24-drum rehearsal', () => evaluate(`!!(${play})`))
  const dispatchMovie = process.env.MEROCOSM_SURVEY_DISPATCH_MOVIE
  if (dispatchMovie) await evaluate(`(() => {
    const canvas = document.querySelector('.luma-preview-canvas canvas') ?? document.querySelector('canvas.luma-preview-canvas');
    const stream = canvas.captureStream(24);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 2800000 });
    const chunks = [];
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    window.merocosmDispatchFilm = { stream, recorder, chunks };
    recorder.start(100);
  })()`)
  await click(play)
  await waitFor('the gallery plays the board rehearsal', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > 4.8`))
  await screenshot('survey-dispatch-gallery.png')
  if (dispatchMovie) {
    await waitFor('the board records a full rehearsal', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > 8.05`))
    const video = await evaluate(`new Promise((resolve, reject) => {
      const { stream, recorder, chunks } = window.merocosmDispatchFilm;
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        delete window.merocosmDispatchFilm;
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(new Blob(chunks,{ type:recorder.mimeType }));
      };
      recorder.stop();
    })`)
    await writeFile(dispatchMovie, Buffer.from(video, 'base64'))
  }
  await gallery.filter('layout')
  await gallery.choose('Skylark turnaround bay', 'skylark-turnaround')
  await waitFor('the turnaround bay has a moving drawer', () => evaluate(`!!(${play})`))
  await click(play)
  await waitFor('the exchange tray extends in the asset library', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > 2.8`))
  await screenshot('skylark-turnaround-gallery.png')
  await gallery.filter('prop')
  await gallery.choose('Range flight atlas', 'luma/range-flight-atlas')
  await waitFor('the atlas exposes its Blender flyover', () => evaluate(`!!(${play})`))
  await click(play)
  await waitFor('the atlas rehearsal lifts the formation markers', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > 1.8`))
  await screenshot('range-flight-atlas-gallery.png')
  await recordGalleryMotion(process.env.MEROCOSM_RANGE_ATLAS_MOVIE, 8000)
  await gallery.choose('Formation rehearsal table', 'luma/formation-rehearsal-table')
  await waitFor('the table offers an authored rehearsal in the asset library', () => evaluate(`!!(${play})`))
  await click(play)
  await waitFor('all four miniature crews are above the table', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > 3.6`))
  await screenshot('formation-rehearsal-gallery.png')
  await recordGalleryMotion(process.env.MEROCOSM_FORMATION_REHEARSAL_MOVIE, 9400)
  await gallery.choose('Survey return scanner', 'luma/survey-return-scanner')
  await waitFor('the receiving scanner exposes the inspection clip', () => evaluate(`!!(${play})`))
  await click(play)
  await waitFor('the scanning head passes over the received cassette', () =>
    evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > 3.8`))
  await screenshot('survey-return-scanner-gallery.png')
  await recordGalleryMotion(process.env.MEROCOSM_RECEIVING_MOVIE, 8500)
  return { crews: 4, aircraft: airborne.surveyDrones, aircraftDraws: airborne.droneDraws, liveries: airborne.surveyLiveries,
    frameP95Ms: airborne.frameP95Ms, leadClimb: climbing.flightCamera.target[1] - parked.flightCamera.target[1],
    watched: airborne.flightCamera.aircraft, restoredMap: true, reducedMotionHeld: true,
    samples: charging.sampling.recorded, linkedServiceBays: complete.turnaround.linked,
    linkedDispatchBoards: complete.dispatch.linked, dispatchDraws: complete.dispatch.draws,
    linkedReceivingStations: complete.surveyReceiving.linked, completedInspections: complete.surveyReceiving.completed,
    readyPads: complete.surveyDockModes.ready, recalled: true, savedRevision: saved.revision,
    atlasMarkers: airborne.flightAtlas.markers, atlasMaxLift: airborne.flightAtlas.maxLift, galleryWalkMetres: crossed.walkCamera.metres,
    projectedAircraft: airborne.formationTable.glyphs, altitudeGuides: airborne.formationTable.guides, projectionDraws: airborne.formationTable.draws,
    coverageFields: grid.coverageGrid.fields, coverageRecorded: grid.coverageGrid.recorded, coverageDraws: grid.coverageGrid.draws,
    coverageAfterRecall: recalled.coverageGrid.recorded }
}

export async function verifySurveyHubs({ evaluate, cdp, waitFor, evidence }) {
  const button = (selector, label) => `[...document.querySelectorAll(${JSON.stringify(selector)})].find(item => item.textContent === ${JSON.stringify(label)})`
  const click = locator => evaluate(`(${sceneControl(locator)}).click()`)
  const stats = `JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}')`
  const screenshot = async name => writeFile(join(evidence, name), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  const newWorld = button('.organization-heading button', 'New world')
  const addHub = button('.organization-toolbar button', 'Add survey hub')
  const run = button('.campus-survey button', 'Run survey')
  const fit = button('.organization-map-controls button', 'Fit this view')
  const focus = button('.campus-survey button', 'Focus yard')
  const form = `document.querySelector('form[aria-label="Create a world"]')`
  const choose = (root, value, contains = value, label) => evaluate(`(() => {
    const select = [...document.querySelectorAll(${JSON.stringify(root + ' select')})].find(item =>
      [...item.options].some(option => option.value === ${JSON.stringify(contains)}) &&
      (${!label} || item.parentElement.firstChild.textContent === ${JSON.stringify(label)}));
    select.value = ${JSON.stringify(value)};
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  const flightState = (description, criteria) => waitFor(description, () => evaluate(`(() => {
    const state = ${stats}, modes = state.surveyDockModes ?? {};
    return (${criteria}) && state;
  })()`), 70_000)
  await waitFor('Worlds opens in the packaged app', () => evaluate(`!!document.querySelector('button[aria-label="Worlds"]')`))
  await click(`document.querySelector('button[aria-label="Worlds"]')`)
  await waitFor('the new world button', () => evaluate(`!!(${newWorld})`))
  await click(newWorld)
  await waitFor('the saved campus template', () => evaluate(`!!(${form})?.querySelector('option[value="survey-campus"]')`))
  await choose('form[aria-label="Create a world"]', 'survey-campus')
  await click(`(${form}).querySelector('button[type="submit"]')`)
  const worldId = await waitFor('the original campus is ready', () => evaluate(`(${stats}).surveyDocks === 16 && document.querySelector('.organization-heading select').value`))
  await click(addHub)
  await flightState('the first hub adds 24 active docks to the campus', 'state.surveyDocks === 40 && modes.ready === 24 && modes.standby === 16 && state.surveyDrones === 24')
  await click(focus)
  await flightState('the new hub is in the detailed map', 'state.detailedDrones > 0 && state.texturedFacades > 0')
  await screenshot('survey-hub-ready.png')
  await choose('.campus-survey', '8', '24')
  await flightState('the hub can dispatch a smaller flight', 'modes.ready === 8 && modes.standby === 32')
  await choose('.campus-survey', '24')
  await click(addHub)
  await flightState('the second hub and legacy yards can coexist', 'state.surveyDocks === 64 && modes.ready === 24')
  const saved = await evaluate(`(async () => (await window.merocosm.society({ type: 'read', id: ${JSON.stringify(worldId)} })).society)()`)
  const hubs = saved.nodes.filter(node => node.appearance?.asset === 'luma/survey-hub')
  assert.deepEqual(hubs.map(node => node.name).sort(), ['Survey hub', 'Survey hub 2'])
  await choose('.campus-survey', 'sectors')
  await choose('.campus-survey', hubs.find(hub => hub.name === 'Survey hub').id, undefined, 'Second yard')
  await flightState('48 survey aircraft are ready in two sectors', `state.surveyDrones === 48 && modes.ready === 48 && modes.standby === 16 && (${run})?.disabled === false`)
  await click(fit)
  const record = process.env.MEROCOSM_HUB_MOVIE
  if (record) await evaluate(`(() => {
    const stream = document.querySelector('.organization-map canvas').captureStream(30);
    const recorder = new MediaRecorder(stream,{ mimeType:'video/webm',videoBitsPerSecond:3000000 });
    const chunks = [];
    recorder.addEventListener('dataavailable', event => { if (event.data.size) chunks.push(event.data); });
    window.merocosmHubClip = { stream, recorder, chunks };
    recorder.start(200);
  })()`)
  await click(run)
  await flightState('the apron lights show staggered launch', 'modes.launch > 0')
  const flight = await flightState('all 48 are simultaneously away, with two active survey routes',
    'modes.away === 48 && document.querySelectorAll(\'.survey-team-status [data-stage="survey"]\').length === 2 && [...document.querySelectorAll(\'.survey-team-status small\')].every(label => label.textContent.includes("24/24 airborne"))')
  await screenshot('survey-hubs-in-flight.png')
  if (record) {
    await flightState('the airborne fleets reach a survey site', '!!document.querySelector(\'.campus-survey-visited\')?.textContent')
    const video = await evaluate(`new Promise((resolve,reject) => {
      const { stream, recorder, chunks } = window.merocosmHubClip;
      recorder.addEventListener('stop', () => {
        stream.getTracks().forEach(track => track.stop());
        delete window.merocosmHubClip;
        const file = new FileReader();
        file.onload = () => resolve(file.result.split(',')[1]);
        file.onerror = () => reject(file.error);
        file.readAsDataURL(new Blob(chunks,{ type:recorder.mimeType }));
      },{ once:true });
      recorder.stop();
    })`)
    await writeFile(record, Buffer.from(video, 'base64'))
  }
  const charging = await flightState('returning aircraft begin recharging', 'modes.charge > 0')
  const complete = await flightState('both fleets finish charging', `modes.ready === 48 && modes.standby === 16 &&
    document.querySelectorAll('.survey-team-status [data-stage="complete"]').length === 2 &&
    [...document.querySelectorAll('.survey-team-status small')].every(label => label.textContent.includes('100% charge'))`)
  await screenshot('survey-hubs-recharged.png')
  const surveyed = await evaluate(`document.querySelector('.campus-survey-visited')?.textContent`)
  assert.match(surveyed, /East instruments lab|Campus supply|Yard tram stop/)
  assert.match(surveyed, /West growing house|Meadow observatory|Meadow tram stop/)
  return { hubs, renderedDrones: flight.surveyDrones, airborneDockModes: flight.surveyDockModes, frameP95Ms: flight.frameP95Ms,
    chargingDockModes: charging.surveyDockModes, restoredDockModes: complete.surveyDockModes, surveyed }
}

export async function verifySurveyDocks({ evaluate, cdp, waitFor, evidence }) {
  await waitFor('the desktop workbench', () => evaluate(`!!window.merocosm?.world && !!document.querySelector('button[aria-label="Worlds"]')`))
  await evaluate(`document.querySelector('button[aria-label="Worlds"]').click()`)
  const button = (selector, caption) => `[...document.querySelectorAll(${JSON.stringify(selector)})].find(button => button.textContent === ${JSON.stringify(caption)})`
  const newWorld = button('.organization-heading button', 'New world')
  await waitFor('the Worlds creation control', () => evaluate(`!!(${newWorld})`))
  await evaluate(`(${newWorld}).click()`)
  const form = `document.querySelector('form[aria-label="Create a world"]')`
  await waitFor('the survey campus template in the new world form', () => evaluate(`!!(${form})?.querySelector('option[value="survey-campus"]')`))
  await evaluate(`(() => {
    const selector = (${form}).querySelector('select');
    selector.value = 'survey-campus'; selector.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  await waitFor('the proposed campus name and the original pavilion thumbnail', () => evaluate(`(${form})?.querySelector('input').value === 'LUMA Survey Campus' &&
    (${form})?.querySelector('img').naturalWidth === 360`))
  const screenshot = async name => writeFile(join(evidence, name), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  await screenshot('survey-campus-creation.png')
  await evaluate(`(${form}).querySelector('button[type="submit"]').click()`)
  const stats = `JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}')`
  const waitModes = (name, check) => waitFor(name, () => evaluate(`(() => {
    const state = ${stats}, modes = state.surveyDockModes ?? {};
    return state.surveyDocks === 16 && (${check}) && modes;
  })()`), 55_000)
  const worldId = await waitFor('the saved campus opens with both yards, tram and outdoor layouts', () => evaluate(`document.querySelector('.organization-heading h1')?.textContent === 'LUMA Survey Campus' &&
    (${stats}).surveyDocks === 16 && (${stats}).siteProps === 44 && (${stats}).pollinators === 6 && (${stats}).samplingStations === 1 && (${stats}).tramTracks > 0 && document.querySelector('.organization-heading select').value`))
  const readCampus = `window.merocosm.society({ type: 'read', id: ${JSON.stringify(worldId)} })`
  const saved = await evaluate(`(async () => (await ${readCampus}).society)()`)
  assert.equal(saved.revision, 0)
  assert.equal(saved.nodes.length, 10)
  const pavilion = `document.querySelector('[aria-label="Enter Field operations"]')`
  await waitFor('the pavilion can be entered', () => evaluate(`!!(${pavilion})`))
  await evaluate(`(${pavilion}).click()`)
  const furnish = button('.organization-toolbar button', 'Furnish room')
  await waitFor('the pavilion opens its authored interiors', () => evaluate(`!!(${furnish}) && (${stats}).architectureAssets >= 4`))
  await evaluate(`(${sceneControl(furnish)}).click()`)
  await waitFor('the saved operations furniture is editable', () => evaluate(`[...document.querySelectorAll('.room-furnishing-editor select option')].some(option => option.textContent.includes('Standing console'))`))
  await screenshot('survey-campus-pavilion-interior.png')
  const gallery = await openAssetGallery({ evaluate, waitFor, button })
  await gallery.choose('Task chair', 'luma/task-chair')
  await gallery.use('Add to room')
  await waitFor('the asset library adds the chair to the existing furnishing draft', () => evaluate(`[...document.querySelectorAll('.room-furnishing-editor select option')].some(option => option.textContent.includes('Task chair'))`))
  const cancel = button('.room-furnishing-editor footer button', 'Cancel')
  await evaluate(`(${cancel}).click()`)
  const root = button('[aria-label="Organization path"] button', 'LUMA Survey Campus')
  await evaluate(`(${root}).click()`)
  await waitFor('the campus reopens with the sampling station available as a route', () => evaluate(`(${stats}).siteProps === 44 &&
    [...document.querySelectorAll('.campus-survey option')].some(option => option.textContent === 'Field sampling station 1')`))
  const firstFlow = await waitFor('the garden water and the two reed finishes are animated', () => evaluate(`(() => {
    const state = ${stats};
    return state.siteWaterFinishes === 1 && state.sitePlantFinishes > 2 && state.siteMotion > 0 && state;
  })()`))
  await waitFor('the water shader clock advances', () => evaluate(`(${stats}).siteMotion > ${firstFlow.siteMotion} + .35`))
  const fit = button('.organization-map-controls button', 'Fit this view')
  await evaluate(`(${fit}).click()`)
  const lighting = await verifyCampusLighting({ evaluate, cdp, waitFor, screenshot, stats })
  const setSurveyOption = (criterion, value) => evaluate(`(() => {
    const picker = [...document.querySelectorAll('.campus-survey select')].find(select => [...select.options].some(option => option.value === ${JSON.stringify(criterion)}));
    picker.value = ${JSON.stringify(value)}; picker.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  await setSurveyOption('flight-yard', 'flight-yard')
  const standby = await waitModes('one active yard and one standby yard', 'modes.ready === 12 && modes.standby === 4')
  await setSurveyOption('sectors', 'sectors')
  const run = `[...document.querySelectorAll('.campus-survey button')].find(button => button.textContent === 'Run survey')`
  await waitFor('the two-yard survey can start', () => evaluate(`(${run})?.disabled === false && ${stats}.surveyDrones === 16`))
  const ready = await waitModes('sixteen dock lights in the ready state', 'modes.ready === 16')
  await evaluate(`(${fit}).click()`)
  await screenshot('survey-docks-ready.png')
  const runTram = button('.campus-tram button', 'Run tram')
  await waitFor('the authored tram route can run', () => evaluate(`(${runTram})?.disabled === false`))
  await evaluate(`(${run}).click()`)
  await evaluate(`(${runTram}).click()`)
  const clearance = await waitModes('guide lights during staggered takeoff', 'modes.launch > 0')
  const scanning = await waitFor('the sampling station responds during the observation leg', () => evaluate(`(() => {
    const state = (${stats}).sampling;
    return state?.active === 1 && state;
  })()`))
  const flying = await waitModes('all aircraft away while the tram is travelling', 'modes.away === 16 && state.trams?.[0].status.phase === "travelling"')
  await screenshot('survey-docks-away.png')
  const mixed = await waitModes('one yard charges while the other yard is returning', 'modes.charge > 0 && modes.return > 0')
  await screenshot('survey-docks-charging.png')
  const complete = await waitModes('both yards finish charging and reset their indicators', `modes.ready === 16 &&
    [...document.querySelectorAll('.survey-team-status [data-stage="complete"]')].length === 2`)
  await waitFor('both native fleets report full charge', () => evaluate(`[...document.querySelectorAll('.survey-team-status li')].every(item => item.textContent.includes('100% charge'))`))
  const visited = await evaluate(`document.querySelector('.campus-survey-visited')?.textContent`)
  assert.ok(visited.includes('East instruments lab') && visited.includes('West growing house') && visited.includes('Field sampling station 1'))
  const recorded = await waitFor('the station shows a recorded sample after landing', () => evaluate(`(() => {
    const state = (${stats}).sampling;
    return state?.active === 0 && state.recorded === 1 && state;
  })()`))
  assert.deepEqual(await evaluate(`(async () => (await ${readCampus}).society)()`), saved)
  assert.equal(await evaluate(`!!document.querySelector('.organization-map [role="status"]')`), false)
  const garden = await verifyRainwaterGarden({ evaluate, cdp, waitFor, evidence, stats, button })
  const meadow = await verifyPollinatorGarden({ evaluate, cdp, waitFor, evidence, stats, button })
  const walkway = await verifyWalkwayKit({ evaluate, cdp, waitFor, evidence, stats, button })
  return { worldId, revision: saved.revision, places: 9, props: 44, docks: 16, standby, ready, clearance, flying, mixed, complete, visited,
    garden, meadow, walkway, lighting, sampling: { scanning, recorded } }
}

async function openAssetGallery({ evaluate, waitFor, button }) {
  const open = button('.organization-heading button', 'Asset library')
  await waitFor('the asset library control', () => evaluate(`(${open})?.disabled === false`))
  await evaluate(`(${open}).click()`)
  const dialog = '.modal[aria-label="LUMA asset library"][open]'
  await waitFor('the native asset library opens', () => evaluate(`!!document.querySelector('${dialog}')`))
  const search = name => evaluate(`(() => {
    const input = document.querySelector('${dialog} input[type="search"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(name)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`)
  return {
    search,
    filter(group) {
      return evaluate(`(() => {
        const select = document.querySelector('${dialog} .luma-gallery-filters select');
        select.value = ${JSON.stringify(group)};
        select.dispatchEvent(new Event('change', { bubbles: true }));
      })()`)
    },
    async choose(name, id) {
      await search(name)
      const target = `document.querySelector(${JSON.stringify(dialog + ' [aria-label="Preview ' + name + '"]')})`
      await waitFor(name + ' is available to preview', () => evaluate(`(${target})?.querySelector('img').naturalWidth === 360`))
      await evaluate(`(${target}).click()`)
      await waitFor(name + ' renders in the interactive preview', () => evaluate(`document.querySelector('.luma-preview-canvas')?.dataset.asset === ${JSON.stringify(id)}`))
    },
    async use(label) {
      const use = button(dialog + ' .luma-gallery-apply button', label)
      await waitFor(label + ' is available', () => evaluate(`(${use})?.disabled === false`))
      await evaluate(`(${use}).click()`)
      await waitFor('the library closes after applying the asset', () => evaluate(`!document.querySelector('${dialog}')`))
    },
  }
}

async function verifyCampusLighting({ evaluate, cdp, waitFor, screenshot, stats }) {
  const select = `document.querySelector('.organization-map [aria-label="Campus lighting"]')`
  const setLook = mode => evaluate(`(() => {
    const input = ${select};
    input.value = ${JSON.stringify(mode)}; input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  const before = await waitFor('the daylight campus has its shadow map', () => evaluate(`(() => {
    const map = ${stats}; return map.lightingPhase === 0 && map.shadows && map.shadowUpdates > 0 && map;
  })()`))
  const settled = (label, phase) => waitFor(label, () => evaluate(`(() => {
    const map = ${stats};
    return map.lightingPhase === ${phase} && map.rendererGeneration === ${JSON.stringify(before.rendererGeneration)}
      && map.sceneBuilds === ${before.sceneBuilds} && map;
  })()`))
  await screenshot('campus-daylight.png')
  await setLook('golden-hour')
  const golden = await settled('golden hour settles without rebuilding the campus', 1)
  assert.ok(golden.shadowUpdates > before.shadowUpdates)
  await screenshot('campus-golden-hour.png')
  await setLook('blue-hour')
  const blue = await settled('blue hour settles without rebuilding the campus', 2)
  assert.ok(blue.shadowUpdates > golden.shadowUpdates)
  await screenshot('campus-blue-hour.png')
  await setLook('cycle')
  await waitFor('lighting cycles automatically', () => evaluate(`(${stats}).lightingMode === 'cycle' && (${stats}).lightingPhase > 2.06`))
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await waitFor('the media preference pauses the lighting cycle', () => evaluate(`matchMedia('(prefers-reduced-motion: reduce)').matches`))
  const paused = await evaluate(`new Promise(resolve => setTimeout(() => resolve((${stats}).lightingPhase), 650))`)
  assert.equal(await evaluate(`new Promise(resolve => setTimeout(() => resolve((${stats}).lightingPhase), 650))`), paused)
  await setLook('golden-hour')
  await settled('a manual lighting choice works with reduced motion', 1)
  await cdp('Emulation.setEmulatedMedia', { features: [] })
  return { looks: ['daylight', 'golden-hour', 'blue-hour'], animatedCycle: true, animatedShadows: true, honorsReducedMotion: true }
}

async function verifyRainwaterGarden({ evaluate, cdp, waitFor, evidence, stats, button }) {
  const created = await evaluate(`window.merocosm.world({ type: 'createWorld', requestId: crypto.randomUUID(), name: 'Rainwater study' })`)
  const id = created.snapshot.worldId
  await waitFor('the new rainwater study appears in Worlds', () => evaluate(`!!document.querySelector(${JSON.stringify('.organization-heading option[value="' + id + '"]')})`))
  await evaluate(`(() => {
    const select = document.querySelector('.organization-heading select');
    select.value = ${JSON.stringify(id)}; select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  const open = button('.organization-toolbar button', 'Outdoor kit')
  await waitFor('the empty rainwater study opens its Outdoor Kit', () => evaluate(`document.querySelector('.organization-heading h1')?.textContent === 'Rainwater study' && (${open})?.disabled === false`))
  const gallery = await openAssetGallery({ evaluate, waitFor, button })
  const readMotion = `Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds ?? 0)`
  const play = button('.luma-preview-controls button', 'Play motion')
  const pause = button('.luma-preview-controls button', 'Pause motion')
  const previewFrame = async () => {
    const clip = await evaluate(`(() => {
      const { left, top, width, height } = document.querySelector('.luma-preview-canvas').getBoundingClientRect();
      return { x: Math.ceil(left), y: Math.ceil(top), width: Math.floor(width), height: Math.floor(height), scale: 1 };
    })()`)
    return Buffer.from((await cdp('Page.captureScreenshot', { format: 'png', clip })).data, 'base64')
  }
  const checkAnimation = async (name, elapsed = .35) => {
    const first = await previewFrame()
    await evaluate(`(${play}).click()`)
    await waitFor(name + ' advances its animation', () => evaluate(`${readMotion} > ${elapsed}`))
    assert.ok(!(await previewFrame()).equals(first), name + ' visibly moves in the 3D preview')
    await evaluate(`(${pause}).click()`)
    await waitFor(name + ' pauses', () => evaluate(`!!(${play})`))
    const paused = await evaluate(readMotion)
    assert.equal(await evaluate(`new Promise(resolve => setTimeout(() => resolve(${readMotion}), 280))`), paused)
  }
  await gallery.choose('LUMA Scout', 'survey-scout')
  await checkAnimation('The scout drone')
  await gallery.filter('vehicle')
  await gallery.search('')
  await waitFor('the six vehicles have thumbnails in the category browser', () => evaluate(`(() => {
    const images = [...document.querySelectorAll('.luma-gallery-grid img')];
    return images.length === 6 && images.every(image => image.naturalWidth === 360);
  })()`))
  await writeFile(join(evidence, 'asset-library-scout.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  await gallery.filter('all')
  await gallery.choose('Studio operator', 'luma-studio')
  await waitFor('the crew model offers its Blender motion clips', () => evaluate(`[...document.querySelectorAll('[aria-label="Animation clip"] option')].some(option => option.value === 'Walk')`))
  await checkAnimation('The crew operator')
  await gallery.choose('Campus tram', 'luma/campus-tram')
  await checkAnimation('The tram doors')
  await gallery.choose('Biodiversity survey plot', 'biodiversity-plot')
  await checkAnimation('The sampling station', .8)
  await writeFile(join(evidence, 'asset-library-biodiversity.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  const samplingFrames = process.env.MEROCOSM_SAMPLING_FRAMES
  if (samplingFrames) {
    await mkdir(samplingFrames, { recursive: true })
    await evaluate(`(${play}).click()`)
    for (let index = 0; index < 45; index++) {
      await writeFile(join(samplingFrames, `scan-${String(index).padStart(3, '0')}.png`), await previewFrame())
      await evaluate('new Promise(resolve => setTimeout(resolve, 75))')
    }
  }
  await gallery.choose('Rainwater garden', 'rainwater-garden')
  await writeFile(join(evidence, 'asset-library-layout.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  await gallery.use('Place outdoors')
  await waitFor('the garden placement coordinates open', () => evaluate(`(() => {
    const details = document.querySelector('.site-placement-status details');
    if (!details) return false;
    details.open = true;
    return true;
  })()`))
  const place = button('.site-coordinates button', 'Place here')
  await evaluate(`(${place}).click()`)
  await waitFor('the complete garden appears in the local draft', () => evaluate(`(${stats}).siteProps === 8 && (${stats}).siteWaterFinishes === 1`))
  const save = button('.site-kit-editor footer button', 'Save outdoor layout')
  await evaluate(`(${save}).click()`)
  await waitFor('the saved garden renders in the closed editor', () => evaluate(`!document.querySelector('.site-kit-editor') && (${stats}).siteProps === 8`))
  const surfaces = await waitFor('the garden renders all three shared surface finishes', () => evaluate(`(() => {
    const { siteSurfaces } = ${stats};
    return siteSurfaces?.join(',') === 'ash-timber,limestone,porcelain' && siteSurfaces;
  })()`))
  const fit = button('.organization-map-controls button', 'Fit this view')
  await evaluate(`(${fit}).click()`)
  const clip = await evaluate(`(() => {
    const rect = document.querySelector('.organization-map canvas').getBoundingClientRect();
    const y = Math.ceil(Math.max(0,rect.top)), x = Math.ceil(rect.left);
    return { x, y, width: Math.floor(rect.width), height: Math.floor(Math.min(innerHeight,rect.bottom) - y), scale: 1 };
  })()`)
  const capture = async () => Buffer.from((await cdp('Page.captureScreenshot', { format: 'png', clip })).data, 'base64')
  const frame = await capture()
  const firstFlow = await evaluate(`(${stats}).siteMotion`)
  await waitFor('the flowing surface advances in the isolated garden', () => evaluate(`(${stats}).siteMotion > ${firstFlow} + .35`))
  assert.ok(!(await capture()).equals(frame), 'the live garden pixels change across frames')
  await writeFile(join(evidence, 'rainwater-garden-worlds.png'), frame)
  const frameDir = process.env.MEROCOSM_GARDEN_FRAMES
  if (frameDir) {
    await mkdir(frameDir, { recursive: true })
    for (let index = 0; index < 24; index++) {
      await writeFile(join(frameDir, `garden-${String(index).padStart(3, '0')}.png`), await capture())
      await evaluate('new Promise(resolve => setTimeout(resolve, 100))')
    }
  }
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await waitFor('reduced motion reaches the renderer media query', () => evaluate(`matchMedia('(prefers-reduced-motion: reduce)').matches`))
  const steady = await evaluate(`new Promise(resolve => setTimeout(() => resolve((${stats}).siteMotion), 650))`)
  const stillFrame = await capture()
  assert.equal(await evaluate(`new Promise(resolve => setTimeout(() => resolve((${stats}).siteMotion), 650))`), steady)
  assert.ok((await capture()).equals(stillFrame), 'the isolated canvas remains still with reduced motion')
  await cdp('Emulation.setEmulatedMedia', { features: [] })
  await waitFor('normal motion resumes after changing the preference', () => evaluate(`(${stats}).siteMotion > ${steady} + .35`))
  const saved = await evaluate(`(async () => (await window.merocosm.society({ type: 'read', id: ${JSON.stringify(id)} })).society.nodes[0].appearance.sites[0])()`)
  assert.equal(saved.items.length, 8)
  assert.equal(saved.items.filter(item => item.asset === 'luma/wetland-planter').length, 4)
  return { parts: saved.items.length, surfaces, waterFinishes: 1, plantFinishes: 2, visibleMotion: true, honorsReducedMotion: true,
    library: { played: ['scout', 'crew', 'tram'], placedLayout: true, addedFurnishing: true } }
}

async function verifyPollinatorGarden({ evaluate, cdp, waitFor, evidence, stats, button }) {
  const created = await evaluate(`window.merocosm.world({ type: 'createWorld', requestId: crypto.randomUUID(), name: 'Pollinator study' })`)
  const id = created.snapshot.worldId
  await waitFor('the pollinator study appears in Worlds', () => evaluate(`!!document.querySelector(${JSON.stringify('.organization-heading option[value="' + id + '"]')})`))
  await evaluate(`(() => {
    const select = document.querySelector('.organization-heading select');
    select.value = ${JSON.stringify(id)}; select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  await waitFor('the isolated pollinator study opens', () => evaluate(`document.querySelector('.organization-heading h1')?.textContent === 'Pollinator study'`))
  const gallery = await openAssetGallery({ evaluate, waitFor, button })
  await gallery.choose('Meadow butterfly', 'luma/meadow-butterfly')
  const play = button('.luma-preview-controls button', 'Play motion')
  await waitFor('the Blender wingbeat is available in the preview', () => evaluate(`!!(${play})`))
  await evaluate(`(${play}).click()`)
  await waitFor('the original butterfly wingbeat advances', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > .35`))
  await gallery.choose('Pollinator garden', 'pollinator-garden')
  await gallery.use('Place outdoors')
  await waitFor('the pollinator garden is armed for placement', () => evaluate(`(() => {
    const coordinates = document.querySelector('.site-placement-status details');
    if (!coordinates) return false;
    coordinates.open = true;
    return true;
  })()`))
  const place = button('.site-coordinates button', 'Place here')
  await evaluate(`(${place}).click()`)
  await waitFor('all six flower beds attract butterflies in the draft', () => evaluate(`(${stats}).siteProps === 9 && (${stats}).pollinators === 6`))
  const save = button('.site-kit-editor footer button', 'Save outdoor layout')
  await evaluate(`(${save}).click()`)
  await waitFor('the butterflies remain after saving the placed garden', () => evaluate(`!document.querySelector('.site-kit-editor') && (${stats}).pollinators === 6`))
  const fit = button('.organization-map-controls button', 'Fit this view')
  await evaluate(`(${fit}).click()`)
  const clip = await evaluate(`(() => {
    const box = document.querySelector('.organization-map canvas').getBoundingClientRect();
    const x = Math.ceil(box.left), y = Math.ceil(Math.max(0, box.top));
    return { x, y, width: Math.floor(box.width), height: Math.floor(Math.min(innerHeight, box.bottom)-y), scale: 1 };
  })()`)
  const capture = async () => Buffer.from((await cdp('Page.captureScreenshot', { format: 'png', clip })).data, 'base64')
  const first = await capture()
  const time = await evaluate(`(${stats}).siteMotion`)
  await waitFor('the meadow motion advances in the isolated garden', () => evaluate(`(${stats}).siteMotion > ${time} + .4`))
  assert.ok(!(await capture()).equals(first), 'the live meadow pixels change across frames')
  await writeFile(join(evidence, 'pollinator-garden-worlds.png'), first)
  const frames = process.env.MEROCOSM_MEADOW_FRAMES
  if (frames) {
    await mkdir(frames, { recursive: true })
    for (let index = 0; index < 60; index++) {
      await writeFile(join(frames, `meadow-${String(index).padStart(3, '0')}.png`), await capture())
      await evaluate('new Promise(resolve => setTimeout(resolve, 65))')
    }
  }
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await evaluate('new Promise(resolve => setTimeout(resolve, 700))')
  const still = await capture()
  await evaluate('new Promise(resolve => setTimeout(resolve, 700))')
  assert.ok((await capture()).equals(still), 'the meadow holds its exact pose with reduced motion')
  await cdp('Emulation.setEmulatedMedia', { features: [] })
  await waitFor('the placed meadow resumes motion', async () => !(await capture()).equals(still))
  const saved = await evaluate(`(async () => (await window.merocosm.society({ type: 'read', id: ${JSON.stringify(id)} })).society.nodes[0].appearance.sites[0])()`)
  assert.equal(saved.items.length, 9)
  return { props: saved.items.length, butterflies: 6, visibleMotion: true, honorsReducedMotion: true }
}

export async function verifyPebbleCourt({ evaluate, cdp, waitFor, evidence }) {
  const button = (scope, name) => `[...document.querySelectorAll(${JSON.stringify(scope)})].find(item => item.textContent === ${JSON.stringify(name)})`
  const click = locator => evaluate(`(${locator}).click()`)
  const state = (description, condition) => waitFor(description, () => evaluate(`(() => {
    const map = JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}');
    const robot = map.sweepers?.robots[0];
    return (${condition}) && map;
  })()`), 45_000)
  const screenshot = async file => writeFile(join(evidence,file), Buffer.from((await cdp('Page.captureScreenshot',{ format:'png' })).data,'base64'))
  const form = `document.querySelector('form[aria-label="Create a world"]')`
  const media = reduced => cdp('Emulation.setEmulatedMedia',
    { features: reduced ? [{ name: 'prefers-reduced-motion', value: 'reduce' }] : [] })
  await waitFor('Worlds is ready for the maintenance court', () => evaluate(`!!window.merocosm?.world && !!document.querySelector('button[aria-label="Worlds"]')`))
  await click(`document.querySelector('button[aria-label="Worlds"]')`)
  await media(true)
  const create = button('.organization-heading button', 'New world')
  await waitFor('the new world action is available', () => evaluate(`!!(${create})`))
  await click(create)
  await waitFor('the Pebble Court starter is available', () => evaluate(`!!(${form})?.querySelector('option[value="pebble-court"]')`))
  await evaluate(`(() => {
    const control = (${form}).querySelector('select');
    control.value = 'pebble-court'; control.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  await waitFor('the starter displays its new court thumbnail', () => evaluate(
    `(${form}).querySelector('img')?.naturalWidth === 360 && (${form}).querySelector('input').value === 'LUMA Pebble Court'`))
  await click(`(${form}).querySelector('button[type="submit"]')`)
  const parked = await state('the complete starter opens with one parked service robot',
    `map.sweepers?.count === 1 && robot.stage === 'charging' && robot.progress === 0 && map.nodes === 2`)
  const select = `document.querySelector('.walkway-tour-points select')`
  await evaluate(`(() => {
    const origin = ${select};
    const north = [...origin.options].find(option => option.textContent.includes(', -8.'));
    if (!north) throw Error('The north landing is unavailable.');
    origin.value = north.value; origin.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  const start = button('.walkway-tour button', 'Preview walk')
  await click(start)
  await state('the technician is queued at the north landing', 'map.pedestrian?.z < -8 && map.pedestrian.metres === 0')
  await click(button('.organization-map-controls button', 'Focus sweep court'))
  await state('the court is framed in the orbit view', 'Math.abs(map.orbitCamera?.target[1] - .42) < .001')
  await screenshot('pebble-at-dock.png')
  const movie = process.env.MEROCOSM_PEBBLE_MOVIE
  if (movie) await evaluate(`(() => {
    const stream = document.querySelector('.organization-map canvas').captureStream(24);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 2900000 });
    const chunks = [];
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    window.merocosmPebbleClip = { stream, recorder, chunks };
    recorder.start(200);
  })()`)
  await media(false)
  await state('the sweeper leaves the charger and rotates its brushes', `robot.stage === 'sweeping' && robot.progress > .28 && robot.brush > .01`)
  await state('the technician reaches the painted crossing', 'map.pedestrian?.z > -3.43 && map.pedestrian.z < -1.7')
  await click(button('.walkway-tour button','Pause walk'))
  const waiting = await state('the sweeper waits before the occupied crossing',
    `robot.stage === 'yielding' && robot.x > -2.0 && robot.x < -.9 && document.querySelector('.walkway-tour output')?.textContent === 'Walk paused'`)
  await screenshot('pebble-yields-to-pedestrian.png')
  if (movie) await new Promise(resolve => setTimeout(resolve, 1100))
  const held = await state('Pebble continues to wait for the paused pedestrian', `robot.stage === 'yielding'`)
  assert.equal(held.sweepers.robots[0].progress, waiting.sweepers.robots[0].progress)
  assert.equal(held.sweepers.robots[0].brush, waiting.sweepers.robots[0].brush)
  await click(button('.walkway-tour button','Resume walk'))
  await state('the sweeper crosses only after the technician clears the lane', `robot.stage === 'sweeping' && robot.x > .7 && robot.z < -2.2`)
  await screenshot('pebble-resumes-sweeping.png')
  if (movie) {
    const video = await evaluate(`new Promise((resolve, reject) => {
      const { stream, recorder, chunks } = window.merocosmPebbleClip;
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        delete window.merocosmPebbleClip;
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(new Blob(chunks, { type: recorder.mimeType }));
      };
      recorder.stop();
    })`)
    await writeFile(movie, Buffer.from(video, 'base64'))
  }
  const returned = await state('Pebble finishes its lap and returns to the original charger',
    `robot.stage === 'charging' && robot.laps === 1 && Math.abs(robot.x - ${parked.sweepers.robots[0].x}) < .005 &&
      Math.abs(robot.z - ${parked.sweepers.robots[0].z}) < .005`)
  await state('the next sweeping lap starts', `robot.stage === 'sweeping' && robot.progress > .5`)
  await media(true)
  const still = await evaluate(`new Promise((resolve, reject) => {
    const element = document.querySelector('.organization-map'), samples = [];
    const timeout = setTimeout(() => { observer.disconnect(); reject(Error('The court stopped rendering')); }, 9000);
    const observer = new MutationObserver(() => {
      samples.push(JSON.parse(element.dataset.renderStats).sweepers.robots[0]);
      if (samples.length === 2) { clearTimeout(timeout); observer.disconnect(); resolve(samples); }
    });
    observer.observe(element,{ attributes:true,attributeFilter:['data-render-stats'] });
  })`)
  assert.deepEqual(still[0], still[1])
  await media(false)
  await click(button('.walkway-tour button', 'Close preview'))
  const gallery = await openAssetGallery({ evaluate, waitFor, button })
  await gallery.choose('Pebble courtyard sweeper', 'luma/pebble-sweeper')
  const play = button('.luma-preview-controls button', 'Play motion')
  await waitFor('the library offers the original Blender wheels and brushes animation', () => evaluate(`!!(${play})`))
  await click(play)
  await waitFor('the vehicle moves its brushes in the gallery preview', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > .85`))
  await screenshot('pebble-gallery.png')
  return { sweepers: parked.sweepers.count, stoppedAtCrossing: waiting.sweepers.robots[0], lapsAtDock: returned.sweepers.robots[0].laps,
    reducedMotionHeld: true }
}

export async function verifyGeneratedWorld({ evaluate,cdp,waitFor,evidence }) {
  const button = (scope,name) => `[...document.querySelectorAll(${JSON.stringify(scope)})].find(item=>item.textContent===${JSON.stringify(name)})`
  const click = locator => evaluate(`(${locator}).click()`)
  const set = (locator,value) => evaluate(`(() => {
    const input = (${locator})
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),'value').set.call(input,${JSON.stringify(value)})
    input.dispatchEvent(new Event(input instanceof HTMLSelectElement?'change':'input',{bubbles:true}))
  })()`)
  const worldTab = `document.querySelector('button[aria-label="Worlds"]')`
  const worldSelect = `document.querySelector('.organization-heading select')`
  const createMenu = `document.querySelector('.assistant-create-menu > summary')`
  const newWorld = `[...document.querySelectorAll('.assistant-create-menu button')].find(item=>item.textContent.trim()==='New world')`
  const form = `document.querySelector('dialog[open] form[aria-label="Create a world"]')`
  const state = (description,condition) => waitFor(description,()=>evaluate(`(() => {
    const map = JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}')
    return (${condition}) && map
  })()`))
  const capture = async file => writeFile(join(evidence,file),Buffer.from((await cdp('Page.captureScreenshot',{ format:'png' })).data,'base64'))
  await cdp('Emulation.setDeviceMetricsOverride',{ width:1500,height:1040,deviceScaleFactor:1,mobile:false })
  await waitFor('the Assistant workbench offers its Create menu',()=>evaluate(`!!window.merocosm?.world && !!(${createMenu})`))
  await click(createMenu)
  await click(newWorld)
  await waitFor('the local district generator is offered',()=>evaluate(`!!(${form})?.querySelector('option[value="generated-district"]')`))
  await set(`(${form}).querySelector('select')`,'generated-district')
  await set(`(${form}).querySelector('textarea')`,'A violet seed market promenade')
  await capture('assistant-create-district.png')
  await click(`(${form}).querySelector('button[type="submit"]')`)
  const original = await state('the scene produces eight pieces of fresh geometry and an animated artifact stand',
    'map.generatedWorld?.count === 8 && map.generatedWorld.designs === 5 && map.generatedWorld.artifacts === 1 && map.generatedWorld.seconds > .3')
  const id = await evaluate(`(${worldSelect}).value`)
  const read = `window.merocosm.society({type:'read',id:${JSON.stringify(id)}}).then(data=>data.society)`
  const opened = await evaluate(read)
  assert.equal(opened.nodes[0].appearance.sites[0].items.length,0)
  assert.equal(opened.nodes[0].appearance.sites[0].generated[1].design.name,'Iris seed exchange')
  await waitFor('the district is open in the World panel beside the Assistant conversation',()=>evaluate(`
    !!document.querySelector('.assistant-dock.has-panel .assistant-conversation') &&
    !!document.querySelector('.assistant-world-content:not([hidden]) .organization-map') &&
    !document.querySelector('.organization-scene-tools') && !document.querySelector('dialog[open]')
  `))
  await capture('assistant-world-district.png')
  async function openArtifact(name) {
    await click(`document.querySelector('.world-artifacts-list > summary')`)
    await click(button('.world-artifacts-list button',name))
  }
  await openArtifact('District field notes')
  const card = `document.querySelector('.world-artifact-surface')`
  const input = (id,element='input')=>`(${card})?.querySelector('[data-artifact-input="${id}"] ${element}')`
  const check = input('inspect')
  const drive = input('drive')
  const saveInputs = button('.world-artifact-surface button','Save inputs')
  const handoff = 'Close the reserve tray before the evening shift.'
  await waitFor('the saved artifact renders text, a metric and an interactive checklist with A2UI',()=>evaluate(`
    (${card})?.textContent.includes('A violet seed market promenade') && (${card}).textContent.includes('Iris') && (${check})?.checked === false
  `))
  await click(check)
  await waitFor('the artifact checklist change is committed',async()=>{
    const world=await evaluate(read)
    return world.nodes[0].appearance.sites[0].generated.find(item=>item.artifact)?.artifact.blocks.find(block=>block.id==='inspect')?.done === true
  })
  const running = await state('the saved station mechanism is moving before its control is changed',
    'map.generatedWorld?.controlled[0]?.running && map.generatedWorld.controlled[0].elapsed > .3')
  await click(drive)
  const paused = await state('the artifact checkbox pauses the kiosk motion in the world',
    'map.generatedWorld?.controlled[0]?.running === false')
  assert.ok(paused.generatedWorld.controlled[0].elapsed >= running.generatedWorld.controlled[0].elapsed)
  await state('the kiosk holds its exact phase while the other mechanisms continue',
    `map.generatedWorld?.seconds > ${paused.generatedWorld.seconds+.35} &&
      map.generatedWorld.controlled[0].elapsed === ${paused.generatedWorld.controlled[0].elapsed}`)
  await set(input('rate'),'3')
  await click(saveInputs)
  await waitFor('an out-of-range rate is rejected before saving',()=>evaluate(`(${card})?.querySelector('[role=alert]')?.textContent.includes('numeric field')`))
  await set(input('rate'),'1.5')
  await set(input('shift','select'),'evening')
  await set(input('note','textarea'),handoff)
  await click(saveInputs)
  const tuned = await state('the saved form updates the geometry rate and the chart displays the same value',
    `map.generatedWorld?.controlled[0]?.rate === 1.5 && (${card})?.querySelector('.world-artifact-chart output')?.textContent.trim() === '1.5 ×'`)
  assert.equal(tuned.sceneBuilds,running.sceneBuilds)
  assert.equal(tuned.generatedWorld.controlled[0].elapsed,paused.generatedWorld.controlled[0].elapsed)
  await click(drive)
  await state('the kiosk resumes from its held phase using the updated rate',
    `map.generatedWorld?.controlled[0]?.running && map.generatedWorld.controlled[0].elapsed > ${paused.generatedWorld.controlled[0].elapsed+.2}`)
  await click(drive)
  await state('the panel can leave the saved station paused','map.generatedWorld?.controlled[0]?.running === false')
  await evaluate(`(${card}).querySelector('footer').scrollIntoView({ block:'nearest' })`)
  await capture('district-with-artifact.png')
  await click(button('.world-artifact-surface button','Close'))
  await enableSceneTools({ evaluate,waitFor })
  await click(sceneControl(button('.organization-toolbar button','Outdoor kit')))
  await waitFor('the outdoor editor offers local object generation',()=>evaluate(`!!(${button('.site-kit-editor button','Generate object')})`))
  await click(button('.site-kit-editor button','Generate object'))
  await set(`document.querySelector('.generated-design-form input')`,'A blue wayfinding totem')
  await set(`document.querySelector('.generated-design-form textarea')`,'Use the south entrance during the evening market.')
  await click(button('.generated-design-form button','Generate for placement'))
  await evaluate(`document.querySelector('.site-placement-status details').open=true`)
  await set(`document.querySelector('.site-coordinates input:first-of-type')`,'4.2')
  await set(`document.querySelectorAll('.site-coordinates input')[1]`,'1.8')
  await click(button('.site-coordinates button','Place here'))
  await state('the editor shows the new generated object and note before saving',
    'map.generatedWorld?.count === 9 && map.generatedWorld.artifacts === 2')
  assert.equal((await evaluate(read)).nodes[0].appearance.sites[0].generated.length,8)
  await click(button('.site-kit-editor footer button','Save outdoor layout'))
  await waitFor('the generated model and note save together',async()=>{
    const saved=await evaluate(read)
    return saved.nodes[0].appearance.sites[0].generated.find(item=>item.design.name==='Glacier wayfinding totem' && item.x===4.2 && item.z===1.8)
  })
  await cdp('Page.reload')
  await waitFor('the desktop launches after reload',()=>evaluate(`!!(${worldTab})`))
  await click(worldTab)
  await waitFor('the generated district is available after reload',()=>evaluate(`!!(${worldSelect})?.querySelector('option[value="${id}"]')`))
  await set(worldSelect,id)
  await state('the district reconstructs its animations and both artifacts after reload',
    'map.generatedWorld?.count === 9 && map.generatedWorld.artifacts === 2 && map.generatedWorld.seconds > .3 && map.generatedWorld.controlled[0]?.running === false')
  await openArtifact('District field notes')
  await waitFor('the saved chart, checklist and form state survive reload',()=>evaluate(`(${check})?.checked === true &&
    (${drive})?.checked === false && (${input('rate')})?.value === '1.5' && (${input('shift','select')})?.value === 'evening' &&
    (${input('note','textarea')})?.value === ${JSON.stringify(handoff)} &&
    (${card})?.querySelector('.world-artifact-chart output')?.textContent.trim() === '1.5 ×'`))
  await cdp('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:evidence})
  await click(button('.world-artifact-surface button','Download JSON'))
  const station = await waitFor('the composed station panel exports its saved form values',async()=>
    JSON.parse(await readFile(join(evidence,'district-field-notes.world-artifact.json'),'utf8')))
  assert.equal(station.artifact.blocks.find(block=>block.id==='rate').value,1.5)
  assert.equal(station.artifact.blocks.find(block=>block.id==='drive').done,false)
  await click(button('.world-artifact-surface button','Close'))
  await openArtifact('Glacier wayfinding totem notes')
  await waitFor('the second object’s saved note renders',()=>evaluate(`(${card})?.textContent.includes('Use the south entrance during the evening market.')`))
  await cdp('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:evidence})
  await click(button('.world-artifact-surface button','Download JSON'))
  const exported = await waitFor('the world artifact exports readable JSON',async()=>
    JSON.parse(await readFile(join(evidence,'glacier-wayfinding-totem-notes.world-artifact.json'),'utf8')))
  assert.equal(exported.format,'merocosm.world-artifact.v1')
  assert.equal(exported.artifact.blocks[0].text,'Use the south entrance during the evening market.')
  await writeFile(join(evidence,'generated-district.json'),JSON.stringify(await evaluate(read),null,2)+'\n')
  await capture('generated-object-after-reopen.png')
  const editedTitle = 'Evening market console'
  const dialog = 'dialog[open] .artifact-editor'
  const editor = `document.querySelector(${JSON.stringify(dialog)})`
  const field = (label,selector) => `[...(${editor}).querySelectorAll('label')].find(item=>item.firstChild?.textContent.trim()===${JSON.stringify(label)})?.querySelector(${JSON.stringify(selector)})`
  const press = name=>click(button(dialog+' button',name))
  async function editArtifact(name) {
    await click(button('.world-artifact-surface button','Edit artifact'))
    await waitFor('the artifact editor opens in the Assistant workbench',()=>evaluate(`!!(${editor})`))
    await set(field('Artifact title','input'),name)
  }
  await click(button('.world-artifact-surface button','Close'))
  await openArtifact('District field notes')
  const beforeEdit = await state('the source station is paused', 'map.generatedWorld?.controlled[0]?.running===false')
  await editArtifact(editedTitle)
  await press('Add section')
  await click(`(${editor}).querySelector('.artifact-editor-section:last-of-type summary')`)
  await set(`(${editor}).querySelector('.artifact-editor-section:last-of-type input')`,'Evening operations')
  await set(`(${editor}).querySelector('.artifact-editor-section:last-of-type select')`,'2')
  await set(field('Block type','select'),'metric')
  await press('Add block')
  await set(field('Label','input'),'Tray stock')
  await set(field('Displayed value','input'),'24 seed packs')
  await set(field('Block type','select'),'chart')
  await press('Add block')
  await set(field('Label','input'),'Evening speed')
  await set(field('Bar label','input'),'Station')
  await set(field('Bar source','select'),'rate')
  await waitFor('the visual preview renders the two-column section and new live-linked chart',()=>evaluate(`(() => {
    const preview = document.querySelector('[aria-label="Artifact preview"]')
    return preview?.textContent.includes('24 seed packs') && preview?.querySelector('[aria-label="Evening speed"] output')?.textContent==='1.5'
  })()`))
  await capture('artifact-composer.png')
  await press('Save artifact')
  const afterEdit = await state('the changed layout renders without rebuilding the scene',
    `!(${editor}) && (${card})?.querySelector('h2')?.textContent===${JSON.stringify(editedTitle)} &&
      (${card})?.textContent.includes('24 seed packs') && map.generatedWorld?.controlled[0]?.running===false`)
  assert.equal(afterEdit.sceneBuilds,beforeEdit.sceneBuilds)
  assert.equal(afterEdit.generatedWorld.controlled[0].elapsed,beforeEdit.generatedWorld.controlled[0].elapsed)
  const panelFile = join(evidence,'evening-market-console.world-artifact.json')
  const objectFile = join(evidence,'iris-seed-exchange.world-object.json')
  await click(button('.world-artifact-surface button','Download JSON'))
  await click(button('.world-artifact-surface button','Download 3D object'))
  const portable = await waitFor('the animated station and its revised panel export together',async()=>
    JSON.parse(await readFile(objectFile,'utf8')))
  const panel = await waitFor('the revised panel also exports independently',async()=>JSON.parse(await readFile(panelFile,'utf8')))
  assert.equal(portable.format,'merocosm.world-object.v1')
  assert.deepEqual(portable.object.artifact,panel.artifact)
  assert.deepEqual(portable.object.motionInputs,{ enabled:'drive',rate:'rate' })
  assert.ok(portable.object.design.parts.length>8)
  assert.equal(portable.object.x,undefined)
  assert.equal(panel.artifact.sections.at(-1).columns,2)
  await click(button('.world-artifact-surface button','Close'))
  await click(createMenu)
  await click(newWorld)
  await waitFor('the Assistant can create a second world',()=>evaluate(`!!(${form})`))
  await set(`(${form}).querySelector('input')`,'Evening market annex')
  await click(`(${form}).querySelector('button[type="submit"]')`)
  const annexId = await waitFor('the empty destination world is selected',()=>evaluate(`(() => {
    const select = ${worldSelect}
    return select?.selectedOptions[0]?.textContent==='Evening market annex' && select.value
  })()`))
  assert.notEqual(annexId,id)
  const readAnnex = `window.merocosm.society({type:'read',id:${JSON.stringify(annexId)}}).then(data=>data.society)`
  async function outdoorKit() {
    await enableSceneTools({ evaluate,waitFor })
    await click(sceneControl(button('.organization-toolbar button','Outdoor kit')))
    await waitFor('the destination outdoor kit opens',()=>evaluate(`!!document.querySelector('.site-kit-editor input[type=file]')`))
  }
  async function importFile(path) {
    const { root } = await cdp('DOM.getDocument')
    const { nodeId } = await cdp('DOM.querySelector',{ nodeId:root.nodeId,selector:'.site-kit-editor input[type=file]' })
    await cdp('DOM.setFileInputFiles',{ nodeId,files:[path] })
  }
  async function placeImported(name,x,z,count) {
    await waitFor('the imported file is ready to place',()=>evaluate(`document.querySelector('.site-placement-status')?.textContent.includes(${JSON.stringify(name)})`))
    await evaluate(`document.querySelector('.site-placement-status details').open=true`)
    await set(`document.querySelectorAll('.site-coordinates input')[0]`,String(x))
    await set(`document.querySelectorAll('.site-coordinates input')[1]`,String(z))
    await click(button('.site-coordinates button','Place here'))
    await state('the imported item renders on the destination map',`map.generatedWorld?.count===${count}`)
    await click(button('.site-kit-editor footer button','Save outdoor layout'))
    await waitFor('the imported layout is committed',async()=>{
      const root = (await evaluate(readAnnex)).nodes[0]
      return root.appearance?.sites?.[0]?.generated?.length===count && root.appearance.sites[0].generated
    })
  }
  await outdoorKit()
  await importFile(join(evidence,'generated-district.json'))
  await waitFor('a full raw world snapshot is rejected by the portable file importer',()=>evaluate(
    `document.querySelector('.site-kit-editor [role=alert]')?.textContent.includes('Choose an Merocosm world artifact or world object')`))
  await importFile(panelFile)
  await placeImported('Celadon information stand',-2,0,1)
  const [stand] = (await evaluate(readAnnex)).nodes[0].appearance.sites[0].generated
  assert.deepEqual(stand.artifact,panel.artifact)
  assert.equal(stand.motionInputs,undefined)
  await openArtifact(editedTitle)
  await editArtifact('Evening market handbook')
  await press('Save artifact')
  await waitFor('the artifact-only copy can be edited independently',()=>evaluate(`!(${editor}) &&
    (${card})?.querySelector('h2')?.textContent==='Evening market handbook'`))
  await click(button('.world-artifact-surface button','Close'))
  await outdoorKit()
  await importFile(objectFile)
  await placeImported('Iris seed exchange',3,0,2)
  await cdp('Page.reload')
  await waitFor('the workbench is ready to reopen the annex',()=>evaluate(`!!(${worldTab})`))
  await click(worldTab)
  await waitFor('the destination world remains in the workbench',()=>evaluate(`!!(${worldSelect})?.querySelector('option[value="${annexId}"]')`))
  await set(worldSelect,annexId)
  const annex = await state('the transferred station reopens with the same saved motion settings',
    'map.generatedWorld?.count===2 && map.generatedWorld.artifacts===2 && map.generatedWorld.controlled[0]?.running===false && map.generatedWorld.controlled[0].rate===1.5')
  assert.equal(annex.generatedWorld.designs,2)
  const annexSnapshot = await evaluate(readAnnex)
  const transferred = annexSnapshot.nodes[0].appearance.sites[0].generated[1]
  assert.notEqual(transferred.id, (await evaluate(read)).nodes[0].appearance.sites[0].generated[1].id)
  assert.deepEqual(transferred.design,portable.object.design)
  assert.deepEqual(transferred.motionInputs,portable.object.motionInputs)
  assert.deepEqual(transferred.artifact,panel.artifact)
  await capture('annex-with-transferred-objects.png')
  await openArtifact(editedTitle)
  await click(drive)
  await state('the transferred panel starts its own 3D animation',
    'map.generatedWorld.controlled[0]?.running===true && map.generatedWorld.controlled[0].elapsed>.2')
  await evaluate(`(${card}).querySelector('footer').scrollIntoView({ block:'nearest' })`)
  await capture('transferred-station-controls.png')
  await click(button('.world-artifact-surface button','Close'))
  await outdoorKit()
  await click(button('.site-kit-editor button','New artifact'))
  await waitFor('a fresh artifact can be authored in the outdoor kit',()=>evaluate(`!!(${editor})`))
  await set(field('Artifact title','input'),'Market arrival board')
  await set(field('Saved notes','textarea'),'The evening market opens at 17:00.')
  await press('Prepare for placement')
  await placeImported('Celadon information stand',0,4,3)
  await openArtifact('Market arrival board')
  await waitFor('the newly authored board renders its saved notes',()=>evaluate(
    `(${input('notes','textarea')})?.value==='The evening market opens at 17:00.'`))
  await writeFile(join(evidence,'evening-market-annex.json'),JSON.stringify(await evaluate(readAnnex),null,2)+'\n')
  return { initialObjects:original.generatedWorld.count, savedObjects:9, savedArtifacts:2, checklistPersisted:true,
    exportedArtifact:true,generatedWithoutBlender:true,staticCatalogObjects:0,assistantWorkbench:true,
    savedStationRate:1.5,stationHeldPhase:true,chartUpdated:true,formPersisted:true,
    visualEditor:true,importedArtifact:true,importedAnimatedObject:true,transferredMotion:true,authoredNewArtifact:true }
}

export async function verifyTideFerry({ evaluate, cdp, waitFor, evidence }) {
  const button = (scope, name) => `[...document.querySelectorAll(${JSON.stringify(scope)})].find(item => item.textContent === ${JSON.stringify(name)})`
  const click = locator => evaluate(`(${locator}).click()`)
  const form = `document.querySelector('form[aria-label="Create a world"]')`
  const state = (description, check) => waitFor(description, () => evaluate(`(() => {
    const map = JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}')
    return (${check}) && map
  })()`))
  const screenshot = async file => writeFile(join(evidence,file),Buffer.from((await cdp('Page.captureScreenshot',{format:'png'})).data,'base64'))
  const worlds = `document.querySelector('button[aria-label="Worlds"]')`
  const newWorld = button('.organization-heading button','New world')
  const eye = button('.walkway-tour button','Walk at eye level')
  const status = `document.querySelector('.walkway-eye-controls output')?.textContent`
  await waitFor('the packaged Worlds tab is ready', () => evaluate(`!!window.merocosm?.world && !!(${worlds})`))
  await click(worlds)
  await waitFor('the Worlds starter control appears', () => evaluate(`!!(${newWorld})`))
  await click(newWorld)
  await waitFor('Tide Ferry is offered as a starter', () => evaluate(`!!(${form})?.querySelector('option[value="tide-ferry"]')`))
  await evaluate(`(() => {
    const select = (${form}).querySelector('select')
    select.value = 'tide-ferry'
    select.dispatchEvent(new Event('change',{bubbles:true}))
  })()`)
  await waitFor('the ferry thumbnail loads', () => evaluate(`(${form}).querySelector('img')?.naturalWidth === 360`))
  await click(`(${form}).querySelector('button[type="submit"]')`)
  await state('the basin, water finish, two landings and route open in Worlds',
    `map.tideFerry?.count === 1 && map.tideFerry.south === 1 && map.tideFerry.north === 0 && map.waterCuts === 1 &&
      map.siteWaterFinishes === 1 && !!(${eye}) && document.querySelector('.walkway-tour select').options.length === 2`)
  await screenshot('tide-ferry-basin.png')
  await click(eye)
  await state('the southern ramp is extended as the camera reaches the boarding deck',
    `map.walkCamera?.position[2] < 9 && map.walkCamera.position[2] > 7.9 && map.tideFerry.offset === 5.58 &&
      map.tideFerry.south === 1 && ${status} === 'Walking'`)
  const movie = process.env.MEROCOSM_TIDE_FERRY_MOVIE
  if (movie) await evaluate(`(() => {
    const stream = document.querySelector('.organization-map canvas').captureStream(24)
    const recorder = new MediaRecorder(stream,{mimeType:'video/webm',videoBitsPerSecond:4600000})
    const chunks = []
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data) }
    window.tideFerryFilm = { stream, recorder, chunks }
    recorder.start(200)
  })()`)
  const outbound = await state('the passenger moves with the ferry while it leaves a wake and holds both gates closed',
    `map.tideFerry?.moving && map.tideFerry.wakeSouth > .74 && map.tideFerry.south === 0 && map.tideFerry.north === 0 &&
      ${status} === 'Crossing by ferry' && Math.abs(map.walkCamera.position[2] - map.tideFerry.offset) < .015`)
  await screenshot('tide-ferry-under-way.png')
  await state('the ferry reaches the North dock and extends its ramp before disembarkation',
    'map.tideFerry?.north === 1 && map.tideFerry.offset === -5.58 && map.walkCamera?.position[2] < -6.3 && map.walkCamera.position[2] > -8.3')
  await screenshot('tide-ferry-north-landing.png')
  await state('the walker makes it ashore', `${status} === 'Walk complete' && map.walkCamera?.position[2] < -18.4`)
  if (movie) {
    const clip = await evaluate(`new Promise((resolve,reject) => {
      const { stream, recorder, chunks } = window.tideFerryFilm
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop())
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result.split(',')[1])
        reader.onerror = () => reject(reader.error)
        reader.readAsDataURL(new Blob(chunks,{type:recorder.mimeType}))
      }
      recorder.stop()
    })`)
    await writeFile(movie,Buffer.from(clip,'base64'))
  }
  await click(button('.walkway-eye-controls button','Back to map'))
  const firstMap = await state('the completed route restores the orbit camera', '!!map.orbitCamera')
  assert.equal(firstMap.tideFerry.offset,-5.58)
  // Repeating the southern approach calls the empty boat back to the first landing.
  await click(eye)
  await state('the empty ferry crosses toward the waiting side before the passenger reaches the dock',
    'map.tideFerry?.moving && map.tideFerry.wakeNorth > .5 && map.walkCamera?.position[2] > 10')
  await state('the reberthed ferry is ready to board', 'map.tideFerry?.offset === 5.58 && map.tideFerry.south === 1')
  await click(button('.walkway-eye-controls button','Back to map'))
  await state('the declined ride leaves the ferry parked on the requested side','!!map.orbitCamera && map.tideFerry?.offset === 5.58')
  await evaluate(`(() => {
    const select = document.querySelector('.walkway-tour select')
    select.selectedIndex = 1
    select.dispatchEvent(new Event('change',{bubbles:true}))
  })()`)
  await click(button('.walkway-tour button','Preview walk'))
  const returning = await state('the character stands on deck while the ferry travels south',
    'map.tideFerry?.moving && map.tideFerry.wakeNorth > .75 && map.pedestrian?.motion === "Idle" && Math.abs(map.pedestrian.z - map.tideFerry.offset) < .015')
  await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]})
  const held = await state('Reduce Motion stops the rider and ferry together',
    'map.tideFerry?.moving === false && map.tideFerry.wakeNorth > .5 && document.querySelector(".walkway-tour output")?.textContent.includes("Reduce Motion")')
  assert.ok(Math.abs(held.pedestrian.z - held.tideFerry.offset) < .015)
  await screenshot('tide-ferry-rider.png')
  await cdp('Emulation.setEmulatedMedia',{features:[]})
  await state('the returning passenger disembarks at the South dock',
    'map.tideFerry?.offset === 5.58 && map.tideFerry.south === 1 && document.querySelector(".walkway-tour output")?.textContent === "Walk complete"')
  const gallery = await openAssetGallery({ evaluate, waitFor, button })
  await gallery.filter('prop')
  await gallery.choose('Tide Ferry crossing','luma/tide-ferry-crossing')
  const play = button('.luma-preview-controls button','Play motion')
  await waitFor('the ferry gallery has its original Blender rehearsal', () => evaluate(`!!(${play})`))
  await click(play)
  await waitFor('the gallery plays the original ferry’s transit', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > 3.2`))
  await screenshot('tide-ferry-gallery.png')
  return { crossings: 2, distanceMetres: 11.16, synchronizedCamera: outbound.walkCamera.position[2],
    returnedWith: returning.pedestrian.motion, waterCuts: outbound.waterCuts, emptyCrossingVerified: true, reducedMotionHeld: true }
}

export async function verifySkyGarden({ evaluate, cdp, waitFor, evidence }) {
  const button = (scope, name) => `[...document.querySelectorAll(${JSON.stringify(scope)})].find(item => item.textContent === ${JSON.stringify(name)})`
  const click = locator => evaluate(`(${locator}).click()`)
  const form = `document.querySelector('form[aria-label="Create a world"]')`
  const state = (description, check) => waitFor(description, () => evaluate(`(() => {
    const map = JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}')
    return (${check}) && map
  })()`))
  const screenshot = async file => writeFile(join(evidence, file), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  const worlds = `document.querySelector('button[aria-label="Worlds"]')`
  await waitFor('the packaged Worlds tab is ready', () => evaluate(`!!window.merocosm?.world && !!(${worlds})`))
  await click(worlds)
  const create = button('.organization-heading button', 'New world')
  await waitFor('the new world action is visible', () => evaluate(`!!(${create})`))
  await click(create)
  await waitFor('Sky Garden is offered as a starter', () => evaluate(`!!(${form})?.querySelector('option[value="sky-garden"]')`))
  await evaluate(`(() => {
    const select = (${form}).querySelector('select')
    select.value = 'sky-garden'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })()`)
  await waitFor('the Sky Garden lift thumbnail loads', () => evaluate(`(${form}).querySelector('img')?.naturalWidth === 360`))
  await click(`(${form}).querySelector('button[type="submit"]')`)
  const eye = button('.walkway-tour button', 'Walk at eye level')
  await state('the glazed lift and planted deck open with a two-floor route',
    `map.skyLift?.count === 1 && map.siteProps === 5 && map.skyLift.height === 0 && !!(${eye}) &&
      [...document.querySelectorAll('.walkway-tour-points select option')].some(option => option.textContent.includes('Sky garden') && option.textContent.includes('Floor 2'))`)
  await screenshot('sky-garden-from-the-path.png')
  await click(eye)
  await state('the lower landing opens while the cabin is parked',
    'map.walkCamera?.position[2] > 3.4 && map.walkCamera.position[2] < 5.8 && map.skyLift.height === 0 && map.skyLift.lower > .98')
  const movie = process.env.MEROCOSM_SKY_GARDEN_MOVIE
  if (movie) await evaluate(`(() => {
    const stream = document.querySelector('.organization-map canvas').captureStream(24)
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 4200000 })
    const chunks = []
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data) }
    window.merocosmSkyGarden = { stream, recorder, chunks }
    recorder.start(200)
  })()`)
  const ascent = await state('the cabin matches the passenger with all doors closed during ascent',
    `map.skyLift.height > 2 && map.skyLift.height < 4.5 && map.skyLift.lower === 0 && map.skyLift.upper === 0 && map.skyLift.moving &&
      Math.abs(map.walkCamera.position[1] - (map.skyLift.height + .265 + map.walkCamera.eyeHeight)) < .03 &&
      document.querySelector('.walkway-eye-controls output')?.textContent === 'Riding lift'`)
  await screenshot('sky-garden-glazed-ascent.png')
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await state('Reduce Motion holds the cabin and passenger midway through the ascent',
    `map.skyLift.moving === false && map.skyLift.height > 2 && map.skyLift.height < 5.5 &&
      document.querySelector('.walkway-eye-controls output')?.textContent.includes('Reduce Motion')`)
  const held = await evaluate(`new Promise((resolve, reject) => {
    const element = document.querySelector('.organization-map'), frames = []
    const timeout = setTimeout(() => { observer.disconnect(); reject(Error('The lift stopped rendering')) }, 9000)
    const observer = new MutationObserver(() => {
      const map = JSON.parse(element.dataset.renderStats)
      frames.push([map.skyLift.height, map.walkCamera.metres])
      if (frames.length === 2) { clearTimeout(timeout); observer.disconnect(); resolve(frames) }
    })
    observer.observe(element, { attributes: true, attributeFilter: ['data-render-stats'] })
  })`)
  assert.deepEqual(held[0], held[1])
  await cdp('Emulation.setEmulatedMedia', { features: [] })
  await state('the upper gate is fully open by the time the visitor steps out',
    'map.skyLift.height === 7 && map.skyLift.upper > .98 && map.skyLift.lower === 0 && map.walkCamera?.position[2] < -1.35')
  await screenshot('sky-garden-upper-landing.png')
  await state('the eye-level walk completes on the planted terrace',
    `map.walkCamera?.position[1] > 8.8 && map.walkCamera.position[2] < -9.05 &&
      document.querySelector('.walkway-eye-controls output')?.textContent === 'Walk complete'`)
  await screenshot('sky-garden-terrace.png')
  if (movie) {
    const data = await evaluate(`new Promise((resolve, reject) => {
      const { recorder, stream, chunks } = window.merocosmSkyGarden
      delete window.merocosmSkyGarden
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop())
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result.split(',')[1])
        reader.onerror = () => reject(reader.error)
        reader.readAsDataURL(new Blob(chunks, { type: 'video/webm' }))
      }
      recorder.stop()
    })`)
    await writeFile(movie, Buffer.from(data, 'base64'))
  }
  await click(button('.walkway-eye-controls button', 'Back to map'))
  await state('the cabin parks at the upper floor and closes its landing gate', 'map.skyLift.height === 7 && map.skyLift.upper === 0')
  const start = `document.querySelector('.walkway-tour-points select')`
  await evaluate(`(() => {
    const select = ${start}
    select.value = [...select.options].find(option => option.textContent.includes('Floor 2')).value
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })()`)
  await click(button('.walkway-tour button', 'Preview walk'))
  const descent = await state('the standing crew character descends with the cabin',
    `map.skyLift.moving && map.skyLift.height < 5.8 && map.skyLift.height > 4.3 &&
      map.pedestrian?.motion === 'Idle' && Math.abs(map.pedestrian.y - (map.skyLift.height + .265)) < .025`)
  await screenshot('sky-garden-descending.png')
  await state('the return trip ends with the cabin on the lower landing', 'map.skyLift.height === 0 && map.skyLift.lower > .98 && map.pedestrian?.z > 9')
  const gallery = await openAssetGallery({ evaluate, waitFor, button })
  await gallery.choose('Sky Garden glazed lift', 'luma/sky-garden-lift')
  const play = button('.luma-preview-controls button', 'Play motion')
  await waitFor('the gallery exposes the original Blender lift action', () => evaluate(`!!(${play})`))
  await click(play)
  await waitFor('the lift mechanism plays in the asset preview', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > 3.7`))
  await screenshot('sky-garden-lift-gallery.png')
  return { liftRise: 7, centreAscent: ascent.skyLift.height, standingDescent: descent.pedestrian.motion,
    lowerDoorClosedDuringTravel: true, upperDoorOpenedBeforeExit: true, reduceMotionHeld: true }
}

export async function verifyMovingPromenade({ evaluate, cdp, waitFor, evidence }) {
  const button = (scope, name) => `[...document.querySelectorAll(${JSON.stringify(scope)})].find(item => item.textContent === ${JSON.stringify(name)})`
  const click = locator => evaluate(`(${locator}).click()`)
  const form = `document.querySelector('form[aria-label="Create a world"]')`
  const state = (description, check) => waitFor(description, () => evaluate(`(() => {
    const map = JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}');
    return (${check}) && map;
  })()`))
  const screenshot = async file => writeFile(join(evidence, file), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  await waitFor('Worlds is ready', () => evaluate(`!!window.merocosm?.world && !!document.querySelector('button[aria-label="Worlds"]')`))
  await click(`document.querySelector('button[aria-label="Worlds"]')`)
  const create = button('.organization-heading button', 'New world')
  await waitFor('the new world action is available', () => evaluate(`!!(${create})`))
  await click(create)
  await waitFor('the Transit Garden starter is available', () => evaluate(`!!(${form})?.querySelector('option[value="transit-garden"]')`))
  await evaluate(`(() => {
    const control = (${form}).querySelector('select');
    control.value = 'transit-garden'; control.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  await waitFor('the starter displays the new layout thumbnail', () => evaluate(
    `(${form}).querySelector('img')?.naturalWidth === 360 && (${form}).querySelector('input').value === 'LUMA Transit Garden'`))
  await click(`(${form}).querySelector('button[type="submit"]')`)
  const walk = button('.walkway-tour button', 'Walk at eye level')
  const opened = await state('the starter opens with two circulating belts, the walk and two tram platforms',
    `map.outdoorAmbient?.count === 2 && map.outdoorAmbient.mixers === 1 && map.outdoorAmbient.seconds > .3 &&
      map.tramPlatforms?.length === 2 && map.gardenFinches?.sites === 2 && !!(${walk})`)
  await screenshot('transit-garden-overview.png')
  const saved = await evaluate(`(async () => {
    const id = document.querySelector('.organization-heading select').value;
    return (await window.merocosm.society({ type: 'read', id })).society.nodes[0].appearance.sites[0].items;
  })()`)
  assert.deepEqual(saved.filter(item => item.asset === 'luma/promenade-moving-walk').map(item => item.finish), ['celadon', 'iris'])
  assert.equal(saved.filter(item => item.asset === 'luma/finch-birdbath').length, 2)
  await click(button('.organization-map-controls button', 'Focus birdbath'))
  await state('the camera focuses a reusable bath and loads its finch',
    'Math.abs(map.orbitCamera?.target[0] - 3.15) < .001 && map.gardenFinches?.visible === 2')
  const finchMovie = process.env.MEROCOSM_GARDEN_FINCH_MOVIE
  const finchStart = Date.now()
  if (finchMovie) await evaluate(`(() => {
    const stream = document.querySelector('.organization-map canvas').captureStream(24)
    const recorder = new MediaRecorder(stream, {mimeType: 'video/webm', videoBitsPerSecond: 4000000})
    const chunks = []
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data) }
    window.merocosmFinchClip = {stream, recorder, chunks}
    recorder.start(200)
  })()`)
  await state('the perched finch hops into the water', 'map.gardenFinches?.lead?.[1] > .75 && map.gardenFinches.lead[1] < .835')
  await screenshot('finch-at-the-birdbath.png')
  const inFlight = await state('the finch circles above the bath', 'map.gardenFinches?.lead?.[1] > 1.44')
  await screenshot('finch-in-flight.png')
  await state('the finch returns to the same rim', `map.gardenFinches.seconds > ${inFlight.gardenFinches.seconds} &&
    Math.abs(map.gardenFinches.lead[0] - 3.854) < .025 && Math.abs(map.gardenFinches.lead[1] - .895) < .018`)
  if (finchMovie) {
    await new Promise(resolve => setTimeout(resolve, Math.max(0, 12300 - (Date.now() - finchStart))))
    const movie = await evaluate(`new Promise((resolve, reject) => {
      const {stream, recorder, chunks} = window.merocosmFinchClip
      delete window.merocosmFinchClip
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop())
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result.split(',')[1])
        reader.onerror = () => reject(reader.error)
        reader.readAsDataURL(new Blob(chunks, {type: recorder.mimeType}))
      }
      recorder.stop()
    })`)
    await writeFile(finchMovie, Buffer.from(movie, 'base64'))
  }
  await click(button('.organization-map-controls button', 'Fit this view'))
  const clip = process.env.MEROCOSM_PROMENADE_MOVIE
  await click(button('.campus-tram button', 'Run tram'))
  await click(walk)
  await state('the eye-level camera starts on the end landing', 'map.walkCamera?.position[2] > 9.5')
  if (clip) await evaluate(`(() => {
    const stream = document.querySelector('.organization-map canvas').captureStream(24);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 4200000 });
    const chunks = [];
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    window.merocosmPromenadeClip = { stream, recorder, chunks };
    recorder.start(200);
  })()`)
  const forward = await state('the first belt carries the eye-level camera toward the shelter',
    'map.walkCamera?.position[2] < 7.85 && map.walkCamera.position[2] > 3.0 && Math.abs(map.walkBeltSpeed - .6) < .001')
  await screenshot('moving-promenade-boarding.png')
  await state('the shelter is a stationary transfer deck between the belts',
    'map.walkCamera?.position[2] < 1.65 && map.walkCamera.position[2] > -.3 && map.walkBeltSpeed === 0')
  await screenshot('moving-promenade-transfer.png')
  await state('the second belt also carries the camera toward the exit landing',
    'map.walkCamera?.position[2] < -1.2 && map.walkCamera.position[2] > -5 && Math.abs(map.walkBeltSpeed - .6) < .001')
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await state('Reduce Motion holds the eye-level walk',
    `document.querySelector('.walkway-eye-controls output')?.textContent.includes('Reduce Motion') && map.walkCamera`)
  const still = await evaluate(`new Promise((resolve, reject) => {
    const element = document.querySelector('.organization-map'), samples = [];
    const timeout = setTimeout(() => { observer.disconnect(); reject(Error('The promenade stopped rendering')); }, 9000);
    const observer = new MutationObserver(() => {
      const map = JSON.parse(element.dataset.renderStats);
      samples.push([map.walkCamera.metres, map.outdoorAmbient.seconds, map.gardenFinches?.seconds]);
      if (samples.length === 2) { clearTimeout(timeout); observer.disconnect(); resolve(samples); }
    });
    observer.observe(element, { attributes: true, attributeFilter: ['data-render-stats'] });
  })`)
  assert.deepEqual(still[0], still[1])
  await cdp('Emulation.setEmulatedMedia', { features: [] })
  await state('the eye-level crossing resumes and completes at the opposite landing',
    `map.walkCamera?.position[2] < -9.85 && document.querySelector('.walkway-eye-controls output')?.textContent === 'Walk complete'`)
  if (clip) {
    const movie = await evaluate(`new Promise((resolve, reject) => {
      const { stream, recorder, chunks } = window.merocosmPromenadeClip;
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        delete window.merocosmPromenadeClip;
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(new Blob(chunks, { type: recorder.mimeType }));
      };
      recorder.stop();
    })`)
    await writeFile(clip, Buffer.from(movie, 'base64'))
  }
  await click(button('.walkway-eye-controls button', 'Back to map'))
  await state('the tram reaches a platform during the visit', 'map.trams?.[0]?.status.arrivals > 0')
  const source = `document.querySelector('.walkway-tour-points select')`
  await evaluate(`(() => {
    const select = ${source}; select.selectedIndex = select.options.length - 1;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  await click(walk)
  const reverse = await state('walking the reverse route goes against the belt',
    'map.walkCamera?.position[2] < -1.3 && map.walkCamera.position[2] > -6 && Math.abs(map.walkBeltSpeed + .6) < .001')
  await click(button('.walkway-eye-controls button', 'Back to map'))
  const gallery = await openAssetGallery({ evaluate, waitFor, button })
  await gallery.choose('Moving walkway', 'luma/promenade-moving-walk')
  const play = button('.luma-preview-controls button', 'Play motion')
  await waitFor('the authored tread clip is available in the asset library', () => evaluate(`!!(${play})`))
  await click(play)
  await waitFor('the Blender tread repeats in the gallery preview', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > .6`))
  await screenshot('moving-walkway-gallery.png')
  await gallery.choose('Garden finch birdbath', 'luma/finch-birdbath')
  await waitFor('the birdbath previews with its reusable wildlife cycle', () => evaluate(`!!(${play})`))
  await click(play)
  await waitFor('the finch can animate in the birdbath preview', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > 7.6`))
  await screenshot('garden-finch-gallery.png')
  return { belts: opened.outdoorAmbient.count, sharedBeltMixers: opened.outdoorAmbient.mixers, tramPlatforms: opened.tramPlatforms.length,
    forwardBeltSpeed: forward.walkBeltSpeed, reverseBeltSpeed: reverse.walkBeltSpeed, reduceMotionHeld: true,
    birdbaths: opened.gardenFinches.sites, finchFlightHeight: inFlight.gardenFinches.lead[1] }
}

export async function verifyWalkwayKit({ evaluate, cdp, waitFor, evidence,
  stats = `JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}')`,
  button = (selector,caption) => `[...document.querySelectorAll(${JSON.stringify(selector)})].find(button => button.textContent === ${JSON.stringify(caption)})`,
}) {
  await waitFor('Worlds is available for a walkway study',() => evaluate(`!!window.merocosm?.world && !!document.querySelector('button[aria-label="Worlds"]')`))
  if (!await evaluate(`!!document.querySelector('.organization-heading')`)) await evaluate(`document.querySelector('button[aria-label="Worlds"]').click()`)
  const created = await evaluate(`window.merocosm.world({ type: 'createWorld', requestId: crypto.randomUUID(), name: 'Walkway study' })`)
  const id = created.snapshot.worldId
  await waitFor('the walkway study appears in Worlds', () => evaluate(`!!document.querySelector(${JSON.stringify('.organization-heading option[value="' + id + '"]')})`))
  await evaluate(`(() => {
    const select = document.querySelector('.organization-heading select');
    select.value = ${JSON.stringify(id)}; select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  await waitFor('the isolated walkway study opens', () => evaluate(`document.querySelector('.organization-heading h1')?.textContent === 'Walkway study'`))

  const selectAsset = async (name, asset) => {
    const gallery = await openAssetGallery({ evaluate, waitFor, button })
    await gallery.choose(name, asset)
    await gallery.use('Place outdoors')
  }
  const numericPlace = async (x, z) => {
    const drop = button('.site-coordinates button', 'Place here')
    await waitFor('the walkway coordinate form is available', () => evaluate(`!!(${drop})`))
    await evaluate(`(() => {
      document.querySelector('.site-placement-status details').open = true;
      document.querySelectorAll('.site-coordinates input').forEach((input, index) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, [${x}, ${z}][index]);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    })()`)
    await evaluate(`(${drop}).click()`)
  }
  await selectAsset('Walkway straight', 'luma/walkway-straight')
  await numericPlace(0, 0)
  await waitFor('the first walkway renders in the draft', () => evaluate(`(${stats}).siteProps === 1`))
  await selectAsset('Walkway canopy', 'luma/walkway-canopy')
  const fit = button('.organization-map-controls button', 'Fit this view')
  await evaluate(`(${fit}).click()`)
  const bounds = await evaluate(`(() => {
    const { left, top, width, height } = document.querySelector('.organization-map canvas').getBoundingClientRect();
    return { left, top, width, height };
  })()`)
  const first = { id: 'preview', asset: 'luma/walkway-straight', x: 0, z: 0, rotation: 0 }
  const view = fitOrganizationCamera([], new Map(), bounds.width / bounds.height, undefined, siteLayoutBounds([{ floor: 0, items: [first] }]))
  const camera = new PerspectiveCamera(45, bounds.width / bounds.height, .1, 2_000_000)
  camera.position.fromArray(view.position)
  camera.lookAt(...view.target)
  camera.updateMatrixWorld()
  const aim = new Vector3(.28, 0, 4.75).project(camera)
  const pointer = { x: Math.round(bounds.left + (aim.x + 1) * bounds.width / 2), y: Math.round(bounds.top + (1 - aim.y) * bounds.height / 2) }
  const screenshot = async name => writeFile(join(evidence, name), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', ...pointer })
  await waitFor('the mint join preview shows the canopy will attach exactly at the straight end', () => evaluate(`document.querySelector('.organization-map')?.dataset.walkwaySnap === '0,5,0'`))
  await screenshot('walkway-snap-preview.png')
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', ...pointer, button: 'left', buttons: 1, clickCount: 1 })
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', ...pointer, button: 'left', buttons: 0, clickCount: 1 })
  await waitFor('the clicked canopy locks into the shown joint', () => evaluate(`(${stats}).siteProps === 2`))

  await selectAsset('Walkway landing', 'luma/walkway-landing')
  await evaluate(`document.querySelector('.site-walkway-snap input').click()`)
  await numericPlace(.35, -3.8)
  await waitFor('free placement is available after switching off snapping', () => evaluate(`(${stats}).siteProps === 3`))
  const save = button('.site-kit-editor footer button', 'Save outdoor layout')
  await evaluate(`(${save}).click()`)
  await waitFor('the joined modules save through the outdoor editor', () => evaluate(`!document.querySelector('.site-kit-editor') && (${stats}).siteProps === 3`))
  const read = `window.merocosm.society({ type: 'read', id: ${JSON.stringify(id)} })`
  const modules = await evaluate(`(async () => (await ${read}).society.nodes[0].appearance.sites[0].items)()`)
  assert.deepEqual(modules.map(({ asset, x, z, rotation }) => [asset, x, z, rotation]), [
    ['luma/walkway-straight', 0, 0, 0], ['luma/walkway-canopy', 0, 5, 0], ['luma/walkway-landing', .35, -3.8, 0],
  ])

  await selectAsset('Canopied promenade', 'canopied-promenade')
  await numericPlace(16, 0)
  await waitFor('the complete promenade stamps into the same draft', () => evaluate(`(${stats}).siteProps === 12`))
  await evaluate(`(${save}).click()`)
  await waitFor('the promenade saves alongside the joined modules', () => evaluate(`!document.querySelector('.site-kit-editor') && (${stats}).siteProps === 12`))
  await evaluate(`(${fit}).click()`)
  await screenshot('walkway-kit-worlds.png')
  const walking = await verifyPedestrianPreview({ evaluate, cdp, waitFor, evidence, stats, button })
  const after = await evaluate(`(async () => (await ${read}).society)()`)
  assert.equal(after.nodes[0].appearance.sites[0].items.length,12)
  assert.equal(after.nodes.length,1,'the preview does not create a world agent')
  return { snappedAt: [0, 5], freePlacement: [.35, -3.8], promenadeParts: 9, walking }
}

async function verifyPedestrianPreview({ evaluate, cdp, waitFor, evidence, stats, button }) {
  const tour = '.walkway-tour'
  const select = async (index,name) => {
    const option = `(() => [...(document.querySelectorAll('${tour} select')[${index}]?.options ?? [])].find(option => option.textContent === ${JSON.stringify(name)}))()`
    await waitFor(name+' is available',() => evaluate(`!!(${option})`))
    await evaluate(`(() => {
      const select = document.querySelectorAll('${tour} select')[${index}];
      select.value = (${option}).value; select.dispatchEvent(new Event('change',{ bubbles: true }));
    })()`)
  }
  await select(0,'Landing · 16, 12.1 · Floor 1')
  await select(1,'Landing · 21.2, 6.1 · Floor 1')
  await evaluate(`document.querySelector('${tour} .walkway-follow input').click()`)
  const action = name => evaluate(`(${button(tour+' button',name)}).click()`)
  const pose = `(${stats}).pedestrian`
  await action('Preview walk')
  const climbing = await waitFor('the rigged technician climbs the first ramp',() => evaluate(`(() => {
    const pose = ${pose};
    return pose?.motion === 'Walk' && pose.character === 'luma-field' && pose.y > .13 && pose.y < .262 && pose;
  })()`))
  await action('Pause walk')
  await waitFor('the pedestrian preview can pause',() => evaluate(`document.querySelector('${tour} output')?.textContent === 'Walk paused'`))
  const still = await evaluate(`new Promise(resolve => setTimeout(() => resolve(${pose}),650))`)
  assert.deepEqual(await evaluate(`new Promise(resolve => setTimeout(() => resolve(${pose}),650))`),still)
  await action('Resume walk')
  await waitFor('walking resumes from the same point',() => evaluate(`(${pose})?.metres > ${still.metres}`))
  await cdp('Emulation.setEmulatedMedia',{ features:[{ name:'prefers-reduced-motion',value:'reduce' }] })
  await waitFor('Reduce Motion holds the pedestrian preview',() => evaluate(`document.querySelector('${tour} output')?.textContent?.includes('Reduce Motion')`))
  const held = await evaluate(`new Promise(resolve => setTimeout(() => resolve(${pose}),650))`)
  assert.deepEqual(await evaluate(`new Promise(resolve => setTimeout(() => resolve(${pose}),650))`),held)
  await cdp('Emulation.setEmulatedMedia',{ features:[] })
  await action('Close preview')
  await waitFor('the preview character clears the map',() => evaluate(`!(${pose})`))

  const movie = process.env.MEROCOSM_WALK_MOVIE
  if (movie) await evaluate(`(() => {
    const canvas = document.querySelector('.organization-map canvas');
    const stream = canvas.captureStream(30);
    const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9') ? 'video/webm;codecs=vp9' : 'video/webm';
    const recorder = new MediaRecorder(stream,{ mimeType,videoBitsPerSecond:2400000 });
    const chunks = [];
    recorder.addEventListener('dataavailable',event => { if (event.data.size) chunks.push(event.data) });
    window.merocosmWalkRecording = { recorder,stream,chunks };
    recorder.start(200);
  })()`)
  await action('Preview walk')
  await waitFor('the follow camera can start a second walk',() => evaluate(`(${pose})?.motion === 'Walk'`))
  const clip = await evaluate(`(() => {
    const box = document.querySelector('.organization-map canvas').getBoundingClientRect();
    const x = Math.ceil(box.left), y = Math.ceil(Math.max(0,box.top));
    return { x,y,width:Math.floor(box.width),height:Math.floor(Math.min(innerHeight,box.bottom)-y),scale:1 };
  })()`)
  const capture = async () => Buffer.from((await cdp('Page.captureScreenshot',{ format:'png',clip })).data,'base64')
  const frames = process.env.MEROCOSM_WALK_FRAMES
  if (frames) {
    await mkdir(frames,{ recursive:true })
    for (let index = 0; index < 112; index++) {
      await writeFile(join(frames,`walk-${String(index).padStart(3,'0')}.png`),await capture())
      if (await evaluate(`document.querySelector('${tour} output')?.textContent === 'Walk complete'`)) break
      await evaluate('new Promise(resolve => setTimeout(resolve,120))')
    }
  }
  const arrived = await waitFor('the technician reaches the east landing after following the curve',() => evaluate(`(() => {
    const pose = ${pose};
    return document.querySelector('${tour} output')?.textContent === 'Walk complete' && pose?.motion === 'Idle' && pose;
  })()`),36_000)
  assert.ok(Math.hypot(arrived.x-21.2,arrived.z-6.1)<.001 && Math.abs(arrived.y-.043)<.01)
  await writeFile(join(evidence,'pedestrian-arrival.png'),await capture())
  if (movie) {
    const video = await evaluate(`new Promise((resolve,reject) => {
      const { recorder,stream,chunks } = window.merocosmWalkRecording;
      recorder.addEventListener('stop',() => {
        stream.getTracks().forEach(track => track.stop());
        delete window.merocosmWalkRecording;
        const file = new FileReader();
        file.addEventListener('load',() => resolve(file.result.split(',')[1]));
        file.addEventListener('error',() => reject(file.error));
        file.readAsDataURL(new Blob(chunks,{ type:recorder.mimeType }));
      },{ once:true });
      recorder.stop();
    })`)
    await writeFile(movie,Buffer.from(video,'base64'))
  }
  return { climbing, arrived, pauseHoldsPose:true, reducedMotionHoldsPose:true }
}

export async function verifySaltglassReach({ evaluate, cdp, waitFor, evidence }) {
  const form = `document.querySelector('form[aria-label="Create a world"]')`
  const root = `document.querySelector('.organization-map')`
  const lighting = `document.querySelector('select[aria-label="Campus lighting"]')`
  const button = (scope, name) => `[...document.querySelectorAll(${JSON.stringify(scope)})].find(item => item.textContent === ${JSON.stringify(name)})`
  const click = locator => evaluate(`(${sceneControl(locator)}).click()`)
  const select = (locator, value) => evaluate(`(() => {
    const input = (${sceneControl(locator)}); input.value = ${JSON.stringify(value)}; input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  const state = (description, predicate) => waitFor(description, () => evaluate(`(() => {
    const map = JSON.parse((${root})?.dataset.renderStats ?? '{}'); return (${predicate}) && map;
  })()`), 45_000)
  async function screenshot(name) {
    const clip = await evaluate(`(() => {
      const rect = (${root}).querySelector('canvas').getBoundingClientRect();
      return { x: rect.left + window.scrollX, y: rect.top + window.scrollY, width: rect.width, height: rect.height, scale: 1 };
    })()`)
    const { data } = await cdp('Page.captureScreenshot', { format: 'png', clip })
    await writeFile(join(evidence, name), Buffer.from(data, 'base64'))
  }

  await waitFor('the bundled Worlds tab', () => evaluate(`!!document.querySelector('button[aria-label="Worlds"]')`))
  await click(`document.querySelector('button[aria-label="Worlds"]')`)
  const newWorld = button('.organization-heading button', 'New world')
  await waitFor('the create world control', () => evaluate(`!!(${newWorld})`))
  await click(newWorld)
  await waitFor('the Saltglass Reach starter', () => evaluate(`!!(${form})?.querySelector('option[value="saltglass-reach"]')`))
  await select(`(${form}).querySelector('select')`, 'saltglass-reach')
  await waitFor('the Saltglass harbor thumbnail', () => evaluate(`(${form}).querySelector('img')?.naturalWidth === 360 &&
    (${form}).querySelector('input').value === 'LUMA Saltglass Reach'`))
  await click(`(${form}).querySelector('button[type="submit"]')`)
  const start = button('.walkway-tour button', 'Walk at eye level')
  const loaded = await state('the harbor loads its coast, animated dunes, lighthouse, wildlife and vehicles',
    `map.lightingMode === 'blue-hour' && map.siteProps === 23 && map.harborTransfers?.count === 1 && map.siteBeams?.active === 1 && map.siteLighting?.active === 6 &&
    map.outdoorAmbient?.count === 1 && map.outdoorAmbient.seconds > .4 &&
    map.siteWaterFinishes === 1 && map.waterCuts === 1 && map.surveyDrones === 24 && !!(${start}) &&
    map.seabirds?.count === 7 && map.seabirds.draws <= 14 && map.seabirds.seconds > .4 && map.skiffs?.count === 1 &&
    map.harborSeals?.sites === 2 &&
    map.sitePlantFinishes >= 8 && map.woodlandOverview + map.woodlandDetailed >= 7`)
  await screenshot('saltglass-harbor-overview.png')
  await click(start)
  await state('two seals are present beside the first landing', `map.walkCamera?.position[2] > 12.25 &&
    map.walkCamera.position[2] < 13.5 && map.harborSeals?.visible === 2`)
  await click(button('.walkway-eye-controls button', 'Pause walk'))
  await select(lighting, 'daylight')
  const sealPause = await state('the early walk is paused beside the haul-out in daylight', `map.lightingPhase === 0 &&
    document.querySelector('.walkway-eye-controls output')?.textContent === 'Walk paused' && map.harborSeals?.lead?.length === 3`)
  const sealPose = await state('the seal lifts or turns its head while the visitor watches', `map.harborSeals?.visible === 2 &&
    Math.abs(map.harborSeals.lead[1] - ${sealPause.harborSeals.lead[1]}) > .027 &&
    Math.abs(map.walkCamera?.metres - ${sealPause.walkCamera.metres}) < .001`)
  await screenshot('saltglass-seals-beside-the-walk.png')
  await select(lighting, 'blue-hour')
  await click(button('.walkway-eye-controls button', 'Resume walk'))
  await state('the walker approaches the inlet at eye level', `map.walkCamera?.metres > 3 && map.labels === 0`)
  await click(button('.walkway-eye-controls button', 'Pause walk'))
  const paused = await state('the lantern sweeps toward the inlet with the camera paused',
    `document.querySelector('.walkway-eye-controls output')?.textContent === 'Walk paused' &&
    map.outdoorAmbient.seconds % 12 > 2.8 && map.outdoorAmbient.seconds % 12 < 4.4`)
  await screenshot('saltglass-beacon-eye-level.png')
  const flockPass = await state('the terns continue to flap and move after the walk pauses',
    `map.seabirds?.seconds > ${paused.seabirds.seconds + .7} && map.seabirds.leadFrame !== ${paused.seabirds.leadFrame} &&
    Math.hypot(map.seabirds.lead[0] - ${paused.seabirds.lead[0]}, map.seabirds.lead[2] - ${paused.seabirds.lead[2]}) > .75 &&
    !!map.walkCamera`)
  const laterPass = await state('the flock continues while the paused camera settles',
    `map.seabirds?.seconds > ${flockPass.seabirds.seconds + .55} && !!map.walkCamera &&
    document.querySelector('.walkway-eye-controls output')?.textContent === 'Walk paused'`)
  assert.ok(Math.abs(laterPass.walkCamera.metres - flockPass.walkCamera.metres) < .001)
  const sailing = await state('the skiff leaves the berth and gathers speed', 'map.skiffs?.stage === "outbound" && map.skiffs.speed > .025')
  if (process.env.MEROCOSM_SALTGLASS_MOVIE) {
    const movie = await evaluate(`new Promise((resolve, reject) => {
      const stream = (${root}).querySelector('canvas').captureStream(24);
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 3300000 });
      const chunks = [];
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = event => reject(event.error);
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(new Blob(chunks, { type: 'video/webm' }));
      };
      recorder.start(200);
      setTimeout(() => recorder.stop(), 6200);
    })`)
    await writeFile(process.env.MEROCOSM_SALTGLASS_MOVIE, Buffer.from(movie, 'base64'))
  }

  await select(lighting, 'daylight')
  const daylight = await state('daylight removes the beam while the tide remains visible',
    `map.lightingPhase === 0 && map.siteBeams?.active === 0 && map.siteLighting?.active === 0 &&
    map.siteWaterFinishes === 1 && !!map.walkCamera`)
  await screenshot('saltglass-headland-eye-level.png')
  await state('the leading tern banks over the far side of the inlet in daylight',
    `map.seabirds.lead[0] > -8.45 && map.seabirds.lead[2] < -4 && map.seabirds.leadFrame > 0`)
  await screenshot('saltglass-flock-eye-level.png')
  const stopped = await state('the Tideglass stops at its sounding station and lowers the sampling arm',
    `map.skiffs?.stage === 'sampling' && map.skiffs.speed === 0 && map.skiffs.probe > .38 && map.skiffs.probe < .73`)
  assert.ok(Math.hypot(...[0, 2].map(axis => stopped.skiffs.position[axis] - sailing.skiffs.position[axis])) > 3)
  await screenshot('saltglass-skiff-sampling.png')
  await select(lighting, 'blue-hour')
  await state('the beam returns with the camera in the same position',
    `map.siteBeams?.active === 1 && map.siteLighting?.active === 6 &&
    Math.abs(map.walkCamera?.metres - ${daylight.walkCamera.metres}) < .001`)
  await click(button('.walkway-eye-controls button', 'Back to map'))
  await state('the camera returns to the harbor map', '!map.walkCamera && !!map.orbitCamera')

  const watch = button('.campus-survey button', 'Watch formation')
  await waitFor('the harbor survey view is available', () => evaluate(`!!(${watch}) && !(${watch}).disabled`))
  await click(watch)
  await state('the aerial camera frames all 24 aircraft', 'map.flightCamera?.aircraft === 24')
  await click(button('.formation-watch-controls button', 'Run survey'))
  const airborne = await state('the survey fleet climbs while the lighthouse and water remain active',
    `map.flightCamera?.aircraft === 24 && map.surveyDockModes?.away === 24 && map.siteBeams?.active === 1 && map.siteWaterFinishes === 1`)
  await screenshot('saltglass-aerial-survey.png')
  await click(button('.formation-watch-controls button', 'Recall fleet'))
  await state('all aircraft return safely to the harbor', 'map.surveyDockModes?.ready === 24')
  await click(button('.formation-watch-controls button', 'Back to map'))
  const returned = await state('the skiff completes its lap and berths with the arm retracted',
    `map.skiffs?.stage === 'moored' && map.skiffs.laps >= 1 && map.skiffs.probe === 0 && map.skiffs.progress === 0`)
  const delivered = await state('the moored skiff transfers its cassette onto the receiving rack',
    'map.harborTransfers?.stage === "stowed" && map.harborTransfers.completed >= 1 && Math.abs(map.harborTransfers.position?.[2] - 5.27) < .015')
  await screenshot('saltglass-cassette-delivered.png')
  const enterLab = `document.querySelector('[aria-label="Enter Saltglass field lab"]')`
  await waitFor('the coastal lab is available from the harbor map', () => evaluate(`!!(${enterLab})`))
  await click(enterLab)
  const lab = await state('the coastal lab loads all its furnishings and both moving Blender instruments',
    `map.roomStyle === 'habitat-coastal-lab' && map.architectureAssets >= 7 &&
    map.roomAmbience?.fixtures === 2 && map.roomAmbience.elapsed > 2.7`)
  await screenshot('saltglass-field-lab-in-merocosm.png')
  if (process.env.MEROCOSM_FIELD_LAB_MOVIE) {
    const video = await evaluate(`new Promise((resolve, reject) => {
      const stream = (${root}).querySelector('canvas').captureStream(24);
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 3100000 });
      const chunks = [];
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = event => reject(event.error);
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(new Blob(chunks, { type: recorder.mimeType }));
      };
      recorder.start(200);
      setTimeout(() => recorder.stop(), 8500);
    })`)
    await writeFile(process.env.MEROCOSM_FIELD_LAB_MOVIE, Buffer.from(video, 'base64'))
  }
  const furnish = button('.organization-toolbar button', 'Furnish room')
  await waitFor('the installed instruments are editable', () => evaluate(`!!(${furnish}) && !(${furnish}).disabled`))
  await click(furnish)
  await waitFor('all three new instruments have native catalog previews', () => evaluate(`
    ['Saltglass optical bench', 'Saltglass sample archive', 'Saltglass chart table'].every(name =>
      document.querySelector('.room-furnishing-editor [aria-label="Add ' + name + '"] img')?.naturalWidth === 360)`))
  const turnbench = `document.querySelector('.room-furnishing-transform select')`
  await waitFor('the optical bench has a saved placement to edit', () => evaluate(`(${turnbench})?.value === '0'`))
  await select(turnbench, '1')
  await waitFor('the optical bench rotates in the room draft', () => evaluate(`(${turnbench})?.value === '1'`))
  await click(button('.room-furnishing-editor footer button', 'Cancel'))
  await state('both original lab cycles resume after closing the editor',
    `map.roomAmbience?.fixtures === 2 && map.roomAmbience.elapsed > .8 && !document.querySelector('.room-furnishing-editor')`)
  const gallery = await openAssetGallery({ evaluate, waitFor, button })
  await gallery.filter('wildlife')
  await gallery.choose('Saltglass tern', 'luma/saltglass-tern')
  const play = button('.luma-preview-controls button', 'Play motion')
  await waitFor('the tern preview has the authored flight action', () => evaluate(`!!(${play})`))
  const ternMovie = process.env.MEROCOSM_TERN_MOVIE
  if (ternMovie) await evaluate(`(() => {
    const stream = document.querySelector('.luma-preview-canvas canvas').captureStream(24);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 2600000 });
    const chunks = [];
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    window.merocosmTernFilm = { stream, recorder, chunks };
    recorder.start(100);
  })()`)
  await click(play)
  await waitFor('the tern glides and starts a second wingbeat', () => evaluate(`
    Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > 2.84`))
  const canvasClip = await evaluate(`(() => {
    const rect = document.querySelector('.luma-preview-canvas canvas').getBoundingClientRect();
    return { x: rect.left + window.scrollX, y: rect.top + window.scrollY, width: rect.width, height: rect.height, scale: 1 };
  })()`)
  const detail = await cdp('Page.captureScreenshot', { format: 'png', clip: canvasClip })
  await writeFile(join(evidence, 'saltglass-tern-gallery.png'), Buffer.from(detail.data, 'base64'))
  if (ternMovie) {
    await waitFor('the tern finishes two animation cycles', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > 5.44`))
    const video = await evaluate(`new Promise((resolve, reject) => {
      const { stream, recorder, chunks } = window.merocosmTernFilm;
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        delete window.merocosmTernFilm;
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(new Blob(chunks,{ type:recorder.mimeType }));
      };
      recorder.stop();
    })`)
    await writeFile(ternMovie, Buffer.from(video, 'base64'))
  }
  await gallery.filter('vehicle')
  await gallery.choose('Tideglass survey skiff', 'luma/saltglass-survey-skiff')
  await waitFor('the stand-alone skiff preview exposes the Blender sampling action', () => evaluate(`!!(${play})`))
  await click(play)
  await waitFor('the skiff visibly lowers its probe in the asset library', () => evaluate(`
    Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > 1.75`))
  const skiffClip = await evaluate(`(() => {
    const rect = document.querySelector('.luma-preview-canvas canvas').getBoundingClientRect();
    return { x: rect.left + window.scrollX, y: rect.top + window.scrollY, width: rect.width, height: rect.height, scale: 1 };
  })()`)
  const skiffDetail = await cdp('Page.captureScreenshot', { format: 'png', clip: skiffClip })
  await writeFile(join(evidence, 'tideglass-skiff-gallery.png'), Buffer.from(skiffDetail.data, 'base64'))
  if (process.env.MEROCOSM_SKIFF_MOVIE) {
    const video = await evaluate(`new Promise((resolve, reject) => {
      const stream = document.querySelector('.luma-preview-canvas canvas').captureStream(24);
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 2800000 });
      const chunks = [];
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = event => reject(event.error);
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(new Blob(chunks, { type: recorder.mimeType }));
      };
      recorder.start(200);
      setTimeout(() => recorder.stop(), 5700);
    })`)
    await writeFile(process.env.MEROCOSM_SKIFF_MOVIE, Buffer.from(video, 'base64'))
  }
  await gallery.filter('wildlife')
  await gallery.choose('Saltglass harbor seal', 'luma/saltglass-harbor-seal')
  await waitFor('the harbor seal has its authored resting clip', () => evaluate(`!!(${play})`))
  await click(play)
  await waitFor('the harbor seal lifts its head in the asset library', () =>
    evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > 4.5`))
  await writeFile(join(evidence, 'saltglass-seal-gallery.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  await gallery.filter('layout')
  await gallery.choose('Saltglass sample transfer berth', 'saltglass-transfer-berth')
  await waitFor('the berth offers a playable handoff', () =>
    evaluate(`!!(${play}) && document.querySelector('.luma-preview-canvas canvas')?.width > 300`))
  await evaluate(`new Promise(resolve => {
    const view = document.querySelector('.luma-preview-canvas');
    for (let step = 0; step < 5; step++) view.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    view.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }));
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  })`)
  if (process.env.MEROCOSM_HARBOR_TRANSFER_MOVIE) await evaluate(`(() => {
    const stream = document.querySelector('.luma-preview-canvas canvas').captureStream(24);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 3600000 });
    const chunks = [];
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    recorder.onerror = event => { window.harborTransferRecordingError = event.error.message; };
    recorder.onstop = () => {
      stream.getTracks().forEach(track => track.stop());
      const reader = new FileReader();
      reader.onload = () => { window.harborTransferRecording = reader.result.split(',')[1]; };
      reader.onerror = () => { window.harborTransferRecordingError = reader.error.message; };
      reader.readAsDataURL(new Blob(chunks, { type: recorder.mimeType }));
    };
    recorder.start(200);
    setTimeout(() => recorder.stop(), 6300);
    return true;
  })()`)
  await click(play)
  await waitFor('the cassette is carried across the berth in the gallery',
    () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > 2.1`))
  await screenshot('saltglass-transfer-gallery.png')
  if (process.env.MEROCOSM_HARBOR_TRANSFER_MOVIE) {
    await waitFor('the Saltglass handoff video is recorded', () => evaluate(`(() => {
      if (window.harborTransferRecordingError) throw new Error(window.harborTransferRecordingError);
      return !!window.harborTransferRecording;
    })()`))
    await writeFile(process.env.MEROCOSM_HARBOR_TRANSFER_MOVIE, Buffer.from(await evaluate('window.harborTransferRecording'), 'base64'))
  }
  return { transferredCassettes: delivered.harborTransfers.completed, harborCuts: loaded.waterCuts, waterMaterials: loaded.siteWaterFinishes, activeBeams: loaded.siteBeams.active,
    activePracticalLights: loaded.siteLighting.active, seabirds: loaded.seabirds.count, seabirdDraws: loaded.seabirds.draws,
    skiffs: returned.skiffs.count, sampledAt: stopped.skiffs.position, skiffLaps: returned.skiffs.laps,
    seals: sealPose.harborSeals.visible,
    coastalPlantFinishes: loaded.sitePlantFinishes, sceneryWithDistanceMeshes: loaded.woodlandOverview + loaded.woodlandDetailed,
    animatedLabFixtures: lab.roomAmbience.fixtures, editableLab: true,
    surveyAircraft: airborne.surveyDrones, recalled: true }
}

export async function verifyMeridianDeck({ evaluate, cdp, waitFor, evidence }) {
  const form = `document.querySelector('form[aria-label="Create a world"]')`
  const root = `document.querySelector('.organization-map')`
  const lighting = `document.querySelector('select[aria-label="Campus lighting"]')`
  const button = (scope, name) => `[...document.querySelectorAll(${JSON.stringify(scope)})].find(item => item.textContent === ${JSON.stringify(name)})`
  const click = locator => evaluate(`(${locator}).click()`)
  const select = (locator, value) => evaluate(`(() => {
    const input = (${sceneControl(locator)}); input.value = ${JSON.stringify(value)}; input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  const state = (description, predicate) => waitFor(description, () => evaluate(`(() => {
    const map = JSON.parse((${root})?.dataset.renderStats ?? '{}'); return (${predicate}) && map;
  })()`), 45_000)
  async function screenshot(name, cropped = false) {
    const clip = cropped ? await evaluate(`(() => {
      const rect = (${root}).querySelector('canvas').getBoundingClientRect();
      return { x: rect.left + window.scrollX, y: rect.top + window.scrollY, width: rect.width, height: rect.height, scale: 1 };
    })()`) : undefined
    const { data } = await cdp('Page.captureScreenshot', { format: 'png', clip })
    await writeFile(join(evidence, name), Buffer.from(data, 'base64'))
  }

  await waitFor('the bundled Worlds tab', () => evaluate(`!!document.querySelector('button[aria-label="Worlds"]')`))
  await click(`document.querySelector('button[aria-label="Worlds"]')`)
  const newWorld = button('.organization-heading button', 'New world')
  await waitFor('the create world control', () => evaluate(`!!(${newWorld})`))
  await click(newWorld)
  await waitFor('the Meridian Deck starter', () => evaluate(`!!(${form})?.querySelector('option[value="meridian-deck"]')`))
  await select(`(${form}).querySelector('select')`, 'meridian-deck')
  await waitFor('the observation deck thumbnail', () => evaluate(`(${form}).querySelector('img')?.naturalWidth === 360 &&
    (${form}).querySelector('input').value === 'LUMA Meridian Night Deck'`))
  await click(`(${form}).querySelector('button[type="submit"]')`)
  const start = button('.walkway-tour button', 'Walk at eye level')
  const initial = await state('the chart and telescope animate under the starlit sky',
    `map.lightingMode === 'blue-hour' && map.starVisibility === 1 && map.siteProps === 17 && map.siteLighting?.active === 7 &&
    map.outdoorAmbient?.mixers === 2 && map.outdoorAmbient.duskCount === 1 && map.outdoorAmbient.duskSeconds > .5 &&
    map.nightGarden?.beds === 2 && map.nightGarden.openness > .98 && map.nightGarden.airborne === 6 && !!(${start})`)
  await screenshot('meridian-night-deck-overview.png', true)
  await click(start)
  await state('the walk starts beside the illuminated moonflower bed',
    'map.walkCamera?.position[2] > 9.6 && map.walkCamera.position[2] < 11.3 && map.nightGarden?.airborne === 6')
  await click(button('.walkway-eye-controls button', 'Pause walk'))
  const pausingGarden = await state('the visitor pauses beside the open flowers and circling insects',
    `document.querySelector('.walkway-eye-controls output')?.textContent === 'Walk paused' && map.nightGarden?.airborne === 6`)
  const gardenView = await state('the rendered walk camera settles at the moonflowers',
    `map.nightGarden.seconds > ${pausingGarden.nightGarden.seconds + .55} && !!map.walkCamera &&
    document.querySelector('.walkway-eye-controls output')?.textContent === 'Walk paused'`)
  await state('the moths continue circling the open blossoms under the low lamps',
    `map.nightGarden.seconds > ${gardenView.nightGarden.seconds + .61} &&
    Math.hypot(map.nightGarden.lead[0] - ${gardenView.nightGarden.lead[0]}, map.nightGarden.lead[2] - ${gardenView.nightGarden.lead[2]}) > .33 &&
    Math.abs(map.walkCamera?.metres - ${gardenView.walkCamera.metres}) < .001`)
  await screenshot('meridian-moonflowers-beside-the-walk.png', true)
  await click(button('.walkway-eye-controls button', 'Resume walk'))
  await state('the eye-level walk reaches the observing deck approach', `map.walkCamera?.metres > 5.4 && map.labels === 0`)
  await click(button('.walkway-eye-controls button', 'Pause walk'))
  await state('the pedestrian remains at the observing deck while the refractor opens',
    `document.querySelector('.walkway-eye-controls output')?.textContent === 'Walk paused' &&
    map.outdoorAmbient.duskSeconds % 10 > 4.3 && map.outdoorAmbient.duskSeconds % 10 < 7.4`)
  await screenshot('meridian-night-deck-eye-level.png', true)

  await select(lighting, 'daylight')
  const parked = await state('daylight fades the stars and parks the refractor',
    `map.lightingPhase === 0 && map.starVisibility === 0 && map.siteLighting?.active === 0 &&
    map.outdoorAmbient.duskParked === 1 && map.nightGarden.openness < .02 && map.nightGarden.airborne === 0 && !!map.walkCamera`)
  await screenshot('meridian-daylight-parked.png', true)
  await select(lighting, 'blue-hour')
  const dusk = await state('the night cycle returns without moving the pedestrian camera',
    `map.starVisibility > .99 && map.outdoorAmbient.duskParked === 0 && map.outdoorAmbient.duskSeconds > ${parked.outdoorAmbient.duskSeconds} + .2 &&
    map.nightGarden.openness > .96 && map.nightGarden.airborne === 6 &&
    Math.abs(map.walkCamera?.metres - ${parked.walkCamera.metres}) < .001`)
  const weather = `document.querySelector('select[aria-label="Campus weather"]')`
  await select(weather, 'rain')
  await state('overcast rain closes the telescope and veils the stars',
    'map.campusWeather?.mode === "rain" && map.starVisibility < .16 && map.outdoorAmbient?.duskParked === 1 && map.nightGarden.airborne === 0 && map.nightGarden.openness > .96')
  await select(weather, 'clear')
  await state('the telescope resumes after the sky clears',
    `map.starVisibility > .99 && map.outdoorAmbient.duskSeconds > ${dusk.outdoorAmbient.duskSeconds} + .3 && map.nightGarden.airborne === 6`)
  await click(button('.walkway-eye-controls button', 'Back to map'))

  const gallery = await openAssetGallery({ evaluate, waitFor, button })
  await gallery.filter('prop')
  await gallery.choose('Moonwatch refractor', 'luma/moonwatch-refractor')
  const play = button('.luma-preview-controls button', 'Play motion')
  await waitFor('the exported telescope clip is available in the catalog', () => evaluate(`!!(${play})`))
  await evaluate(`(() => {
    const preview = document.querySelector('.luma-preview-canvas');
    for (const key of ['-', 'ArrowLeft']) preview.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  })()`)
  await click(play)
  if (process.env.MEROCOSM_MOONWATCH_MOVIE) {
    const movie = await evaluate(`new Promise((resolve, reject) => {
      const stream = document.querySelector('.luma-preview-canvas canvas').captureStream(24);
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 3500000 });
      const chunks = [];
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = event => reject(event.error);
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(new Blob(chunks, { type: 'video/webm' }));
      };
      recorder.start(200);
      setTimeout(() => recorder.stop(), 10400);
    })`)
    await writeFile(process.env.MEROCOSM_MOONWATCH_MOVIE, Buffer.from(movie, 'base64'))
  }
  await waitFor('the authored camera and shutters move in the asset gallery', () => evaluate(`(() => {
    const seconds = Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) % 10;
    return seconds > 4.4 && seconds < 6.8;
  })()`))
  await screenshot('moonwatch-in-asset-library.png')
  await gallery.filter('prop')
  await gallery.choose('Meridian moonflower planter', 'luma/meridian-moonflower-planter')
  await waitFor('the planter exposes its night garden preview', () => evaluate(`!!(${play})`))
  await click(play)
  const gardenMovie = process.env.MEROCOSM_MERIDIAN_GARDEN_MOVIE
  if (gardenMovie) {
    const movie = await evaluate(`new Promise((resolve, reject) => {
      const stream = document.querySelector('.luma-preview-canvas canvas').captureStream(24);
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 3300000 });
      const chunks = [];
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = event => reject(event.error);
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(new Blob(chunks, { type: recorder.mimeType }));
      };
      recorder.start(200);
      setTimeout(() => recorder.stop(), 9000);
    })`)
    await writeFile(gardenMovie, Buffer.from(movie, 'base64'))
  }
  await waitFor('the flowers open and the moths circle in the catalog preview', () =>
    evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > 5.2`))
  await screenshot('meridian-moonflower-planter-gallery.png')
  await gallery.filter('wildlife')
  await gallery.choose('Meridian silk moth', 'luma/meridian-silk-moth')
  await waitFor('the silk moth shows its articulated wingbeat clip', () => evaluate(`!!(${play})`))
  await screenshot('meridian-silk-moth-gallery.png')
  return { placedProps: initial.siteProps, practicalLights: initial.siteLighting.active, observedAtDusk: true,
    parkedAtDaylight: parked.outdoorAmbient.duskParked, parkedInRain: true, independentClips: initial.outdoorAmbient.mixers,
    nightPlanters: initial.nightGarden.beds, airborneMoths: initial.nightGarden.airborne }
}

export async function verifyWindwardStation({ evaluate, cdp, waitFor, evidence }) {
  const form = `document.querySelector('form[aria-label="Create a world"]')`
  const button = (scope, name) => `[...document.querySelectorAll(${JSON.stringify(scope)})].find(item => item.textContent === ${JSON.stringify(name)})`
  const click = locator => evaluate(`(${sceneControl(locator)}).click()`)
  const select = (locator, value) => evaluate(`(() => {
    const control = ${locator}; control.value = ${JSON.stringify(value)};
    control.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  const state = (description, predicate) => waitFor(description, () => evaluate(`(() => {
    const map = JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}');
    return (${predicate}) && map;
  })()`), 50_000)
  const screenshot = async file => writeFile(join(evidence, file), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  async function startRecording(path, selector) {
    if (!path) return
    await evaluate(`(() => {
      const stream = document.querySelector(${JSON.stringify(selector)}).captureStream(24);
      if (window.merocosmChimeMedia?.context.state === 'running') {
        const { mix } = window.merocosmChimeMedia;
        for (const track of mix.stream.getAudioTracks()) stream.addTrack(track);
      }
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 3100000 });
      const chunks = [];
      window.merocosmWindwardRecording = { stream, recorder, chunks };
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.start(200);
    })()`)
  }
  async function finishRecording(path) {
    if (!path) return
    const movie = await evaluate(`new Promise((resolve, reject) => {
      const { stream, recorder, chunks } = window.merocosmWindwardRecording;
      delete window.merocosmWindwardRecording;
      recorder.onerror = event => reject(event.error);
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(new Blob(chunks, { type: 'video/webm' }));
      };
      recorder.stop();
    })`)
    await writeFile(path, Buffer.from(movie, 'base64'))
  }
  async function record(path, selector, milliseconds) {
    if (!path) return
    await startRecording(path, selector)
    await new Promise(resolve => setTimeout(resolve, milliseconds))
    await finishRecording(path)
  }
  const worlds = `document.querySelector('button[aria-label="Worlds"]')`
  const create = button('.organization-heading button', 'New world')
  await waitFor('the bundled Worlds tab', () => evaluate(`!!(${worlds})`))
  await click(worlds)
  await waitFor('the new world control', () => evaluate(`!!(${create})`))
  await click(create)
  await waitFor('the Windward starter', () => evaluate(`!!(${form})?.querySelector('option[value="windward-station"]')`))
  await select(`(${form}).querySelector('select')`, 'windward-station')
  await waitFor('the bundled Windward preview', () => evaluate(`(${form}).querySelector('img')?.naturalWidth === 360 &&
    (${form}).querySelector('input').value === 'LUMA Windward Station'`))
  await click(`(${form}).querySelector('button[type="submit"]')`)

  const walk = button('.walkway-tour button', 'Walk at eye level')
  const loaded = await state('Windward opens with its aerostat, meadow refuges, walkway, and flight yard',
    `map.siteProps === 34 && map.chimes?.count === 1 && map.surveyUplink?.stations === 1 && map.airfieldWind?.masts === 1 && map.airfieldWind.streamers === 2 && map.airfieldWind.dials === 1 && map.meadowHares?.sites === 2 && map.outdoorAmbient?.count === 2 && map.outdoorAmbient.mixers === 2 &&
    map.outdoorAmbient.seconds > 1 && map.samplingStations === 1 && map.surveyDrones === 12 && map.surveyDockModes?.ready === 12 && !!(${walk})`)
  await screenshot('windward-overview.png')
  const chimeAudio = `document.querySelector('button[aria-label="Chime audio"]')`
  assert.equal(await evaluate(`(${chimeAudio})?.getAttribute('aria-pressed')`), 'false')
  await click(button('.organization-map-controls button', 'Focus chimes'))
  await state('the map camera frames the listening sculpture',
    'Math.abs(map.orbitCamera?.target[0] - 3.32) < .001 && Math.abs(map.orbitCamera.target[2] - 6.9) < .001')
  await evaluate(`(() => {
    // Keep Chromium's audio clock running when the test session has no working speaker stream.
    const Context = window.AudioContext
    window.AudioContext = new Proxy(Context, {
      construct(type, [options], target) {
        window.AudioContext = Context
        return Reflect.construct(type, [{ ...options, sinkId: { type: 'none' } }], target)
      }
    })
    const createGain = AudioContext.prototype.createGain
    AudioContext.prototype.createGain = function () {
      AudioContext.prototype.createGain = createGain
      const master = createGain.call(this)
      const mix = this.createMediaStreamDestination()
      const analyser = this.createAnalyser()
      master.connect(analyser).connect(mix)
      const capture = { context: this, mix, analyser, starts: 0 }
      window.merocosmChimeMedia = capture
      const createBufferSource = this.createBufferSource
      this.createBufferSource = function () {
        const source = createBufferSource.call(this)
        const start = source.start.bind(source)
        source.start = (...args) => { capture.starts++; start(...args) }
        return source
      }
      return master
    }
  })()`)
  const mouse = await evaluate(`(() => {
    const { x, y, width, height } = (${chimeAudio}).getBoundingClientRect()
    return { x: x + width / 2, y: y + height / 2, button: 'left', clickCount: 1 }
  })()`)
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', ...mouse })
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', ...mouse })
  await waitFor('the four chime notes load after audio is enabled', () => evaluate(`(${chimeAudio})?.getAttribute('aria-pressed') === 'true'`))
  await screenshot('windward-listening-chimes.png')
  const chimeMovie = process.env.MEROCOSM_WINDWARD_CHIMES_MOVIE
  await startRecording(chimeMovie, '.organization-map canvas')
  const recordingStarted = Date.now()
  let signal
  try {
    signal = await waitFor('a striker contact produces audible output at the camera', () => evaluate(`(() => {
      const { analyser } = window.merocosmChimeMedia
      const audio = new Float32Array(analyser.fftSize)
      analyser.getFloatTimeDomainData(audio)
      const peak = Math.max(...audio.map(Math.abs))
      return peak > .008 && peak
    })()`))
  } catch (cause) {
    const details = await evaluate(`(() => {
      const { context, starts } = window.merocosmChimeMedia
      const { chimes, orbitCamera } = JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}')
      return { contextState: context.state, audioSeconds: context.currentTime, starts, chimes, camera: orbitCamera?.position }
    })()`)
    throw new Error('Chime audio sample was silent. ' + JSON.stringify(details), { cause })
  }
  if (chimeMovie) await new Promise(resolve => setTimeout(resolve, Math.max(0, 10800 - (Date.now() - recordingStarted))))
  await finishRecording(chimeMovie)
  await click(button('.organization-map-controls button', 'Fit this view'))
  const distant = await state('the fitted camera is out of chime range',
    'map.orbitCamera && Math.hypot(map.orbitCamera.position[0] - 3.32, map.orbitCamera.position[1] - 1.74, map.orbitCamera.position[2] - 6.9) > 18')
  const stopped = await evaluate('window.merocosmChimeMedia.starts')
  await state('the sculpture keeps striking from beyond hearing range', `map.chimes?.strikes >= ${distant.chimes.strikes} + 2`)
  assert.equal(await evaluate('window.merocosmChimeMedia.starts'), stopped)
  await click(chimeAudio)
  await waitFor('turning off the chimes closes the audio context', () => evaluate(`window.merocosmChimeMedia.context.state === 'closed'`))
  await evaluate('delete window.merocosmChimeMedia')
  await click(walk)
  await state('the near meadow hare renders beside the weather walk',
    'map.walkCamera?.position[2] < 11.2 && map.walkCamera.position[2] > 9.2 && map.meadowHares?.visible === 2')
  await click(button('.walkway-eye-controls button', 'Pause walk'))
  const wildlife = await state('the meadow hare lifts into an authored bound while the camera stays parked',
    `map.meadowHares?.lead?.[1] > .105 && document.querySelector('.walkway-eye-controls output')?.textContent === 'Walk paused'`)
  await screenshot('windward-hare-beside-the-walk.png')
  await click(button('.walkway-eye-controls button', 'Resume walk'))
  await state('the eye-level walk reaches the tether platform',
    'map.walkCamera?.position[2] < 5 && map.walkCamera.position[2] > 3 && map.outdoorAmbient.seconds > 2.5')
  await screenshot('windward-weather-walk.png')
  const arrived = await state('the meadow walk completes',
    `map.walkCamera?.metres > 24 && document.querySelector('.walkway-eye-controls output')?.textContent === 'Walk complete'`)
  await click(button('.walkway-eye-controls button', 'Back to map'))
  const weather = `document.querySelector('.campus-survey-weather select')`
  const run = button('.campus-survey button', 'Run survey')
  await select(weather, 'strong')
  await state('strong wind holds all drones while the outdoor animation continues',
    `map.surveyDockModes?.ready === 12 && (${run})?.disabled === true && document.querySelector('.campus-survey').textContent.includes('Wind hold') && map.airfieldWind?.speed > 10 && map.airfieldWind.fill === 1`)
  await select(weather, 'crosswind')
  const crosswind = await state('the airfield textiles and dial reflect the crosswind used by the fleet',
    'Math.abs(map.airfieldWind?.speed - 4.8) < .02 && Math.abs(Math.abs(map.airfieldWind?.heading) - Math.PI) < .02')
  const route = `[...document.querySelectorAll('.campus-survey-settings select')][1]`
  const calibration = await evaluate(`[...(${route}).options].find(option => option.textContent.includes('Aerial survey station'))?.value`)
  assert.ok(calibration)
  await select(route, calibration)
  await click(button('.campus-survey button', 'Watch formation'))
  const followRun = button('.formation-watch-controls button', 'Run survey')
  await state('the calibration flight is ready in crosswind', `map.flightCamera?.aircraft === 12 && (${followRun})?.disabled === false`)
  await click(followRun)
  const sampling = await state('the entire formation visits the calibration plot alongside the weather art',
    'map.flightCamera?.aircraft === 12 && map.surveyDockModes?.away === 12 && map.sampling?.active === 1 && map.outdoorAmbient.mixers === 2')
  await screenshot('windward-calibration-flight.png')
  const landed = await state('all twelve drones return to their pads after collecting the sample',
    'map.sampling?.recorded === 1 && map.surveyDockModes?.ready === 12')
  await click(button('.formation-watch-controls button', 'Back to map'))
  const pattern = `document.querySelector('.campus-survey select:has(option[value="relay"])')`
  const focusUplink = button('.organization-map-controls button', 'Focus uplink')
  const interrupt = button('.campus-survey button', 'Simulate link loss')
  await select(weather, 'breeze')
  await select(pattern, 'relay')
  await click(focusUplink)
  await state('the ground station frames up and is selected by the relay controller',
    `map.surveyUplink?.station === 'windward-uplink' && map.surveyUplink.phase === 'ready' &&
      Math.abs(map.orbitCamera?.target[0] - 43.4) < .001 && (${run})?.disabled === false`)
  const uplinkMovie = process.env.MEROCOSM_SURVEY_UPLINK_MOVIE
  await startRecording(uplinkMovie, '.organization-map canvas')
  if (uplinkMovie) await new Promise(resolve => setTimeout(resolve, 900))
  await click(run)
  await state('the dish elevates to acquire the departing relay',
    `map.surveyUplink.phase === 'positioning' && map.surveyUplink.elevation > .28 && map.surveyRelays === 1`)
  await screenshot('survey-uplink-acquiring.png')
  const linked = await state('the dish tracks the relay and the section reports relayed aircraft',
    `map.surveyUplink.phase === 'online' && map.surveyUplink.elevation > .3 &&
      map.surveySignals > 1 && (${interrupt})?.disabled === false &&
      Number(document.querySelector('.survey-relay-status')?.dataset.viaRelay) > 0`)
  await screenshot('survey-uplink-linked.png')
  if (uplinkMovie) await new Promise(resolve => setTimeout(resolve, 1000))
  await click(interrupt)
  await state('link loss changes the readout and lowers the tracker while the fleet comes home',
    `map.surveyUplink.phase === 'interrupted' && map.surveyUplink.elevation < .21 &&
      document.querySelector('.survey-relay-status')?.dataset.viaRelay === '0'`)
  await screenshot('survey-uplink-recovery.png')
  if (uplinkMovie) await new Promise(resolve => setTimeout(resolve, 1300))
  await finishRecording(uplinkMovie)
  await state('the fleet is back on the pads and the uplink is parked',
    `map.surveyUplink.phase === 'complete' && map.surveyDockModes?.ready === 12 && map.surveySignals === 0`)
  const enter = `document.querySelector('[aria-label="Enter Windward field lab"]')`
  await waitFor('the Windward field lab is enterable from the meadow map', () => evaluate(`!!(${enter})`))
  await click(enter)
  const instrumentLab = await state('the lab loads the wind tunnel and plays all three Blender actions',
    `map.roomStyle === 'habitat-air-lab' && map.architectureAssets >= 8 &&
    map.roomAmbience?.fixtures === 3 && map.roomAmbience.elapsed > 2.7`)
  await screenshot('windward-air-lab-in-merocosm.png')
  await record(process.env.MEROCOSM_WINDWARD_LAB_MOVIE, '.organization-map canvas', 12000)
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await waitFor('the desktop reports Reduce Motion for the Windward lab', () => evaluate(`matchMedia('(prefers-reduced-motion: reduce)').matches`))
  const still = await evaluate(`new Promise((resolve, reject) => {
    const map = document.querySelector('.organization-map'), elapsed = [];
    const timeout = setTimeout(() => { observer.disconnect(); reject(Error('The lab stopped rendering')); }, 9000);
    const observer = new MutationObserver(() => {
      elapsed.push(JSON.parse(map.dataset.renderStats).roomAmbience?.elapsed);
      if (elapsed.length === 2) { clearTimeout(timeout); observer.disconnect(); resolve(elapsed); }
    });
    observer.observe(map, { attributes: true, attributeFilter: ['data-render-stats'] });
  })`)
  assert.equal(still[0], still[1])
  await cdp('Emulation.setEmulatedMedia', { features: [] })
  await state('the lab mechanisms resume after Reduce Motion is cleared',
    `map.roomAmbience?.fixtures === 3 && map.roomAmbience.elapsed > ${still[1]} + .25`)
  const furnish = button('.organization-toolbar button', 'Furnish room')
  await waitFor('the lab furnishings can be edited', () => evaluate(`!!(${furnish}) && !(${furnish}).disabled`))
  await click(furnish)
  await waitFor('each laboratory furnishing has a bundled catalog preview', () => evaluate(`
    ['Windward filter chamber', 'Windward profile recorder', 'Windward cassette island', 'Scout wind tunnel'].every(name =>
      document.querySelector('.room-furnishing-editor [aria-label="Add ' + name + '"] img')?.naturalWidth === 360)`))
  await click(button('.room-furnishing-editor footer button', 'Cancel'))

  const gallery = await openAssetGallery({ evaluate, waitFor, button })
  await gallery.filter('furnishing')
  const play = button('.luma-preview-controls button', 'Play motion')
  await gallery.choose('Windward filter chamber', 'luma/windward-filter-chamber')
  await waitFor('the chamber preview exposes the loading cycle', () => evaluate(`!!(${play})`))
  await click(play)
  await waitFor('the hatch opens and the cassette begins loading', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > 2.4`))
  await screenshot('windward-filter-chamber-gallery.png')
  await gallery.choose('Windward profile recorder', 'luma/windward-profile-recorder')
  await waitFor('the recorder preview exposes its chart motion', () => evaluate(`!!(${play})`))
  await click(play)
  await waitFor('the profile recorder follows its printed curve', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > 2.6`))
  await screenshot('windward-profile-recorder-gallery.png')
  await record(process.env.MEROCOSM_WINDWARD_RECORDER_MOVIE, '.luma-preview-canvas canvas', 10000)
  await gallery.choose('Scout wind tunnel', 'luma/scout-wind-tunnel')
  await waitFor('the enclosed Scout exposes its air test cycle', () => evaluate(`!!(${play})`))
  await click(play)
  const tunnelRecording = record(process.env.MEROCOSM_SCOUT_TUNNEL_MOVIE, '.luma-preview-canvas canvas', 14200)
  await waitFor('the visor opens over the stationary Scout', () => evaluate(`(() => {
    const seconds = Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds)
    return seconds > 2.1 && seconds < 3.2
  })()`))
  await screenshot('scout-wind-tunnel-open.png')
  await waitFor('the airflow test reaches the impeller and cradle sweep', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > 7.6`))
  await screenshot('scout-wind-tunnel-running.png')
  await tunnelRecording
  await gallery.filter('prop')
  await gallery.choose('Windward listening chimes', 'luma/windward-chimes')
  await waitFor('the chimes offer their authored contact cycle in the gallery', () => evaluate(`!!(${play})`))
  await click(play)
  await waitFor('the sculpture plays its Blender action', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > 1.8`))
  await screenshot('windward-listening-chimes-gallery.png')
  await gallery.choose('Survey uplink station', 'luma/survey-uplink')
  await waitFor('the uplink gallery exposes its authored acquisition loop', () => evaluate(`!!(${play})`))
  await click(play)
  await waitFor('both gimbal axes move in the gallery', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > 1.8`))
  await screenshot('survey-uplink-gallery.png')
  await record(process.env.MEROCOSM_SURVEY_UPLINK_GALLERY_MOVIE, '.luma-preview-canvas canvas', 10000)
  await gallery.choose('Windward weather aerostat', 'luma/windward-aerostat')
  await waitFor('the tether animation is available in the asset library', () => evaluate(`!!(${play})`))
  await click(play)
  await waitFor('the aerostat plays the tether and instrument clip', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > 2`))
  await screenshot('windward-aerostat-gallery.png')
  await record(process.env.MEROCOSM_WINDWARD_MOVIE, '.luma-preview-canvas canvas', 10000)
  await gallery.filter('wildlife')
  await gallery.choose('Windward meadow hare', 'luma/windward-hare')
  await waitFor('the skinned hare has an authored clip in the library', () => evaluate(`!!(${play})`))
  await click(play)
  await waitFor('the hare lifts its head and listens before hopping', () => evaluate(`(() => {
    const time = Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds);
    return time > 3.35 && time < 4.45;
  })()`))
  await screenshot('windward-hare-gallery.png')
  await record(process.env.MEROCOSM_WINDWARD_HARE_MOVIE, '.luma-preview-canvas canvas', 14000)
  await gallery.filter('layout')
  await gallery.choose('Windward weather walk', 'windward-weather-walk')
  await gallery.choose('Airfield wind observation strip', 'airfield-wind-strip')
  await waitFor('the wind strip offers the animated preview', () => evaluate(`!!(${play}) && document.querySelector('.luma-preview-canvas canvas')?.width > 300`))
  await evaluate(`(() => {
    const preview = document.querySelector('.luma-preview-canvas');
    preview.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }));
  })()`)
  await click(play)
  await waitFor('the textiles and dial move in the preview', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > .45`))
  await screenshot('airfield-wind-strip-gallery.png')
  await record(process.env.MEROCOSM_AIRFIELD_WIND_MOVIE, '.luma-preview-canvas canvas', 9400)
  return { placedProps: loaded.siteProps, chimeAudioPeak: signal, ambientClips: loaded.outdoorAmbient.count, walkMetres: arrived.walkCamera.metres,
    aircraft: sampling.flightCamera.aircraft, samples: landed.sampling.recorded, readyDocks: landed.surveyDockModes.ready,
    windHold: true, crosswind: crosswind.airfieldWind, uplink: linked.surveyUplink, relayRecovery: true,
    labFixtures: instrumentLab.roomAmbience.fixtures, labReduceMotionHeld: true,
    hareRefuges: loaded.meadowHares.sites, liveHares: wildlife.meadowHares.visible }
}

export async function verifyAlderCanopy({ evaluate, cdp, waitFor, evidence }) {
  const root = `document.querySelector('.organization-map')`
  const form = `document.querySelector('form[aria-label="Create a world"]')`
  const button = (scope, name) => `[...document.querySelectorAll(${JSON.stringify(scope)})].find(item => item.textContent === ${JSON.stringify(name)})`
  const click = locator => evaluate(`(${locator}).click()`)
  const select = (locator, value) => evaluate(`(() => {
    const control = ${locator};
    control.value = ${JSON.stringify(value)};
    control.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  const state = (description, predicate) => waitFor(description, () => evaluate(`(() => {
    const map = JSON.parse((${root})?.dataset.renderStats ?? '{}');
    return (${predicate}) && map;
  })()`), 55_000)
  async function screenshot(name) {
    const clip = await evaluate(`(() => {
      const rect = (${root}).querySelector('canvas').getBoundingClientRect();
      return { x: rect.left + window.scrollX, y: rect.top + window.scrollY, width: rect.width, height: rect.height, scale: 1 };
    })()`)
    const { data } = await cdp('Page.captureScreenshot', { format: 'png', clip })
    await writeFile(join(evidence, name), Buffer.from(data, 'base64'))
  }

  const worlds = `document.querySelector('button[aria-label="Worlds"]')`
  const create = button('.organization-heading button', 'New world')
  await waitFor('the bundled Worlds tab', () => evaluate(`!!(${worlds})`))
  await click(worlds)
  await waitFor('the new world control', () => evaluate(`!!(${create})`))
  await click(create)
  await waitFor('the Alder Canopy starter', () => evaluate(`!!(${form})?.querySelector('option[value="alder-canopy"]')`))
  await select(`(${form}).querySelector('select')`, 'alder-canopy')
  await waitFor('the Alder Canopy thumbnail', () => evaluate(`(${form}).querySelector('img')?.naturalWidth === 360 &&
    (${form}).querySelector('input').value === 'LUMA Alder Canopy'`))
  await click(`(${form}).querySelector('button[type="submit"]')`)

  const walk = button('.walkway-tour button', 'Walk at eye level')
  const loaded = await state('the planted backwater, three Blender animations, and four canopy drones are ready',
    `map.siteProps === 38 && map.herons?.sites === 1 && map.shoals?.pools === 1 && map.waterCuts === 1 && map.siteWaterFinishes === 5 &&
    map.outdoorAmbient?.count === 3 && map.outdoorAmbient.dryCount === 1 && map.outdoorAmbient.drySeconds > 1.8 &&
    map.siteSurfaces.includes('ash-timber') && map.surveySkylarks === 4 && map.surveyDocks === 4 &&
    map.alderCableways?.lines === 1 && map.alderCableways.cabins === 2 &&
    map.samplingStations === 1 && map.surveyDockModes?.ready === 4 && !!(${walk})`)
  const endpoints = await evaluate(`[...document.querySelectorAll('.walkway-tour-points select')].map(control => control.selectedOptions[0].text)`)
  assert.match(endpoints[0], /^Landing/)
  assert.match(endpoints[1], /^Canopy overlook/)
  await screenshot('alder-canopy-overview.png')
  const weather = `document.querySelector('select[aria-label="Campus weather"]')`
  await select(weather, 'rain')
  const parked = await state('rain returns the damselflies to their sedge perches',
    'map.campusWeather?.mode === "rain" && map.outdoorAmbient?.dryParked === 1')
  await select(weather, 'clear')
  await state('the damselfly flight restarts after the rain clears',
    `map.campusWeather?.mode === 'clear' && map.outdoorAmbient?.dryParked === 0 &&
    map.outdoorAmbient.drySeconds > ${parked.outdoorAmbient.drySeconds} + .2`)
  await click(walk)
  await state('the camera follows the curve and gains elevation mid-ramp',
    `map.walkCamera?.position[0] > 15 && map.walkCamera.position[0] < 19 &&
    map.walkCamera.position[1] - map.walkCamera.eyeHeight > 1.38 && map.walkCamera.position[2] > .6`)
  await screenshot('alder-canopy-ascent.png')
  await click(button('.walkway-eye-controls button', 'Pause walk'))
  const cablePass = await state('a cabin passes beside the paused path on its way to the upper station',
    `map.alderCableways?.phase?.docked === false && map.alderCableways.cabins === 2 &&
    map.alderCableways.lead[0] - map.walkCamera?.position[0] > 4.1 &&
    map.alderCableways.lead[0] - map.walkCamera?.position[0] < 8 &&
    document.querySelector('.walkway-eye-controls output')?.textContent === 'Walk paused'`)
  await screenshot('alder-cableway-beside-the-walk.png')
  await click(button('.walkway-eye-controls button', 'Resume walk'))
  if (process.env.MEROCOSM_ALDER_CANOPY_MOVIE) {
    const video = await evaluate(`new Promise((resolve, reject) => {
      const stream = (${root}).querySelector('canvas').captureStream(24);
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 3800000 });
      const chunks = [];
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = event => reject(event.error);
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(new Blob(chunks, { type: 'video/webm' }));
      };
      recorder.start(200);
      setTimeout(() => recorder.stop(), 7000);
    })`)
    await writeFile(process.env.MEROCOSM_ALDER_CANOPY_MOVIE, Buffer.from(video, 'base64'))
  }
  const arrived = await state('the eye-level walk reaches the viewing rail at the modeled height',
    `document.querySelector('.walkway-eye-controls output')?.textContent === 'Walk complete' &&
    Math.abs(map.walkCamera?.position[1] - map.walkCamera.eyeHeight - 3.03) < .02 &&
    Math.abs(map.walkCamera.position[0] - 23.65) < .06 &&
    Math.abs(map.walkCamera.position[2] - 2.1) < .06`)
  await screenshot('alder-canopy-view.png')
  await click(button('.walkway-eye-controls button', 'Back to map'))

  const route = `.campus-survey-settings select`
  const scanner = await evaluate(`[...document.querySelectorAll('${route} option')].find(option => /Orchard canopy scanner/.test(option.textContent))?.value`)
  assert.ok(scanner)
  await select(`[...document.querySelectorAll('${route}')][1]`, scanner)
  await click(button('.campus-survey button', 'Watch formation'))
  await state('the aerial camera follows all four Skylarks', 'map.flightCamera?.aircraft === 4 && map.surveyDockModes?.ready === 4')
  await click(button('.formation-watch-controls button', 'Run survey'))
  const airborne = await state('the formation sweeps the canopy scanner',
    'map.flightCamera?.aircraft === 4 && map.surveyDockModes?.away === 4 && map.sampling?.active === 1 && map.sweepingOptics === 4')
  await screenshot('alder-canopy-survey.png')
  const returned = await state('the observation records and all Skylarks return to their charging docks',
    'map.sampling?.recorded === 1 && map.surveyDockModes?.ready === 4 && map.sweepingOptics === 0')
  await click(button('.formation-watch-controls button', 'Back to map'))
  const gallery = await openAssetGallery({ evaluate, waitFor, button })
  await gallery.filter('prop')
  await gallery.choose('Alder damselfly pool', 'luma/alder-damselfly-pool')
  const play = button('.luma-preview-controls button', 'Play motion')
  await waitFor('the damselfly pool exposes its Blender clip', () => evaluate(`!!(${play})`))
  await click(play)
  await waitFor('both damselflies are airborne in the asset preview', () => evaluate(`(() => {
    const elapsed = Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds);
    return elapsed > 3.6 && elapsed < 5.4;
  })()`))
  const { data } = await cdp('Page.captureScreenshot', { format: 'png' })
  await writeFile(join(evidence, 'alder-damselfly-gallery.png'), Buffer.from(data, 'base64'))
  if (process.env.MEROCOSM_ALDER_DAMSELFLY_MOVIE) {
    const movie = await evaluate(`new Promise((resolve, reject) => {
      const stream = document.querySelector('.luma-preview-canvas canvas').captureStream(24);
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 3100000 });
      const chunks = [];
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = event => reject(event.error);
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(new Blob(chunks, { type: 'video/webm' }));
      };
      recorder.start(200);
      setTimeout(() => recorder.stop(), 10000);
    })`)
    await writeFile(process.env.MEROCOSM_ALDER_DAMSELFLY_MOVIE, Buffer.from(movie, 'base64'))
  }
  await gallery.filter('layout')
  await gallery.choose('Alder backwater habitat', 'alder-backwater-habitat')
  await gallery.filter('vehicle')
  await gallery.choose('Alder panorama cabin', 'luma/alder-cable-cabin')
  await waitFor('the cabin preview includes its boarding doors', () => evaluate(`!!(${play})`))
  await click(play)
  await waitFor('the boarding doors open in the vehicle preview', () =>
    evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > 1.25`))
  await writeFile(join(evidence, 'alder-panorama-cabin-gallery.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  await gallery.filter('prop')
  await gallery.choose('Alder canopy cableway', 'luma/alder-cableway')
  await waitFor('both cabins are available in the cableway preview', () => evaluate(`!!(${play})`))
  const cableFilm = process.env.MEROCOSM_ALDER_CABLE_MOVIE
  if (cableFilm) await evaluate(`(() => {
    const stream = document.querySelector('.luma-preview-canvas canvas').captureStream(24);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 3100000 });
    const chunks = [];
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    window.alderCableFilm = { stream, recorder, chunks };
    recorder.start(200);
  })()`)
  await click(play)
  await waitFor('the cabins set off along the modeled cables', () =>
    evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > 8.65`))
  await writeFile(join(evidence, 'alder-cableway-gallery.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  if (cableFilm) {
    await waitFor('the cableway recording reaches the terminals', () =>
      evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > 15.4`))
    const video = await evaluate(`new Promise((resolve, reject) => {
      const { stream, recorder, chunks } = window.alderCableFilm;
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        delete window.alderCableFilm;
        const file = new FileReader();
        file.onload = () => resolve(file.result.split(',')[1]);
        file.onerror = () => reject(file.error);
        file.readAsDataURL(new Blob(chunks, { type: recorder.mimeType }));
      };
      recorder.stop();
    })`)
    await writeFile(cableFilm, Buffer.from(video, 'base64'))
  }
  return { placedProps: loaded.siteProps, ambientClips: loaded.outdoorAmbient.count, walkMetres: arrived.walkCamera.metres,
    outlookDeckMetres: arrived.walkCamera.position[1] - arrived.walkCamera.eyeHeight, aircraft: airborne.surveySkylarks,
    samples: returned.sampling.recorded, readyDocks: returned.surveyDockModes.ready, damselfliesShelterInRain: true,
    cablewayCabins: cablePass.alderCableways.cabins, passedTheWalk: true }
}

export async function verifyAlderRun({ evaluate, cdp, waitFor, evidence }) {
  const form = `document.querySelector('form[aria-label="Create a world"]')`
  const root = `document.querySelector('.organization-map')`
  const button = (scope, name) => `[...document.querySelectorAll(${JSON.stringify(scope)})].find(item => item.textContent === ${JSON.stringify(name)})`
  const click = locator => evaluate(`(${locator}).click()`)
  const state = (description, predicate) => waitFor(description, () => evaluate(`(() => {
    const map = JSON.parse((${root})?.dataset.renderStats ?? '{}'); return (${predicate}) && map;
  })()`), 45_000)
  async function screenshot(name) {
    const clip = await evaluate(`(() => {
      const rect = (${root}).querySelector('canvas').getBoundingClientRect();
      return { x: rect.left + window.scrollX, y: rect.top + window.scrollY, width: rect.width, height: rect.height, scale: 1 };
    })()`)
    const { data } = await cdp('Page.captureScreenshot', { format: 'png', clip })
    await writeFile(join(evidence, name), Buffer.from(data, 'base64'))
  }

  await waitFor('the bundled Worlds tab', () => evaluate(`!!document.querySelector('button[aria-label="Worlds"]')`))
  await click(`document.querySelector('button[aria-label="Worlds"]')`)
  const newWorld = button('.organization-heading button', 'New world')
  await waitFor('the create world control', () => evaluate(`!!(${newWorld})`))
  await click(newWorld)
  await waitFor('the Alder Run starter', () => evaluate(`!!(${form})?.querySelector('option[value="alder-run"]')`))
  await evaluate(`(() => { const select = (${form}).querySelector('select'); select.value = 'alder-run';
    select.dispatchEvent(new Event('change', { bubbles: true })); })()`)
  await waitFor('the crossing thumbnail', () => evaluate(`(${form}).querySelector('img')?.naturalWidth === 360 &&
    (${form}).querySelector('input').value === 'LUMA Alder Run'`))
  await click(`(${form}).querySelector('button[type="submit"]')`)
  const start = button('.walkway-tour button', 'Walk at eye level')
  const loaded = await state('the creek, clear-water shoal and nine minnows load in the Alder world',
    `map.waterCuts === 1 && map.siteWaterFinishes === 5 && map.outdoorAmbient?.count === 1 &&
    map.outdoorAmbient.seconds > .4 && map.siteProps === 20 && map.herons?.sites === 1 && map.siteSurfaces.includes('alder-bark') &&
    map.shoals?.pools === 1 && map.shoals.draws <= 9 &&
    map.woodlandDetailed + map.woodlandOverview >= 8 && !!(${start})`)
  await screenshot('alder-run-overview.png')
  await click(start)
  await state('the eye-level camera climbs the ash footbridge',
    `map.labels === 0 && map.shoals?.fish === 9 && Math.abs(map.walkCamera?.position[0]) < 1 &&
    map.walkCamera.position[1] > map.walkCamera.eyeHeight + .44`)
  await click(button('.walkway-eye-controls button', 'Pause walk'))
  const paused = await state('the camera pauses on the bridge crest',
    `document.querySelector('.walkway-eye-controls output')?.textContent === 'Walk paused' && !!map.walkCamera`)
  await screenshot('alder-bridge-eye-level.png')
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await waitFor('Reduce Motion applies', () => evaluate(`matchMedia('(prefers-reduced-motion: reduce)').matches`))
  const still = await state('the creek retains its water finishes with Reduce Motion enabled', 'map.siteWaterFinishes === 5')
  const stable = await evaluate(`new Promise((resolve, reject) => {
    const map = ${root}, results = [];
    const timeout = setTimeout(() => { observer.disconnect(); reject(Error('Alder Run stopped rendering')); }, 10000);
    const observer = new MutationObserver(() => {
      const frame = JSON.parse(map.dataset.renderStats);
      results.push([frame.siteMotion, frame.outdoorAmbient.seconds, frame.walkCamera.metres, frame.shoals?.lead]);
      if (results.length === 2) { clearTimeout(timeout); observer.disconnect(); resolve(results); }
    });
    observer.observe(map, { attributes: true, attributeFilter: ['data-render-stats'] });
  })`)
  assert.deepEqual(stable[0], stable[1])
  await cdp('Emulation.setEmulatedMedia', { features: [] })
  await state('the foam and current resume while the camera stays parked',
    `map.siteMotion > ${still.siteMotion} + .3 && map.outdoorAmbient.seconds > ${stable[1][1]} &&
    Math.abs(map.walkCamera?.metres - ${stable[1][2]}) < .001`)
  const strike = await state('the heron makes a ripple and the nine minnows scatter',
    'map.herons?.visible === 1 && map.herons.rings === 1 && map.shoals?.alarmed === 9')
  await screenshot('alder-heron-on-the-water.png')
  await click(button('.walkway-eye-controls button', 'Back to map'))

  const gallery = await openAssetGallery({ evaluate, waitFor, button })
  await gallery.filter('layout')
  await gallery.choose('Alder stream crossing', 'alder-stream-crossing')
  const play = button('.luma-preview-controls button', 'Play motion')
  await waitFor('the stream kit offers motion in the gallery', () => evaluate(`!!(${play})`))
  await click(play)
  await evaluate(`(() => {
    const preview = document.querySelector('.luma-preview-canvas');
    for (const key of ['=', '=', '=', 'ArrowRight', 'ArrowUp']) preview.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  })()`)
  await waitFor('the gallery plays the stream current and foam', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > 1.8`))
  const { data } = await cdp('Page.captureScreenshot', { format: 'png' })
  await writeFile(join(evidence, 'alder-run-gallery.png'), Buffer.from(data, 'base64'))
  if (process.env.MEROCOSM_ALDER_RUN_MOVIE) {
    const movie = await evaluate(`new Promise((resolve, reject) => {
      const stream = document.querySelector('.luma-preview-canvas canvas').captureStream(24);
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 2800000 });
      const chunks = [];
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = event => reject(event.error);
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(new Blob(chunks, { type: 'video/webm' }));
      };
      recorder.start(200);
      setTimeout(() => recorder.stop(), 5000);
    })`)
    await writeFile(process.env.MEROCOSM_ALDER_RUN_MOVIE, Buffer.from(movie, 'base64'))
  }
  await gallery.choose('Alder heron shallows', 'alder-heron-shallows')
  await waitFor('the shallows preview contains the animated bird', () =>
    evaluate(`!!(${play}) && document.querySelector('.luma-preview-canvas canvas')?.width > 300`))
  await evaluate(`new Promise(resolve => {
    const view = document.querySelector('.luma-preview-canvas');
    for (const key of ['+', '+', 'ArrowRight']) view.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  })`)
  if (process.env.MEROCOSM_ALDER_HERON_MOVIE) await evaluate(`(() => {
    const stream = document.querySelector('.luma-preview-canvas canvas').captureStream(24);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 3500000 });
    const chunks = [];
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    recorder.onerror = event => { window.alderHeronRecordingError = event.error.message; };
    recorder.onstop = () => {
      stream.getTracks().forEach(track => track.stop());
      const reader = new FileReader();
      reader.onload = () => { window.alderHeronRecording = reader.result.split(',')[1]; };
      reader.onerror = () => { window.alderHeronRecordingError = reader.error.message; };
      reader.readAsDataURL(new Blob(chunks, { type: recorder.mimeType }));
    };
    recorder.start(200);
    setTimeout(() => recorder.stop(), 9350);
    return true;
  })()`)
  await click(play)
  await waitFor('the heron reaches the strike in the asset gallery',
    () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > 4`))
  await writeFile(join(evidence, 'alder-heron-gallery.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  if (process.env.MEROCOSM_ALDER_HERON_MOVIE) {
    await waitFor('the heron animation video is recorded', () => evaluate(`(() => {
      if (window.alderHeronRecordingError) throw new Error(window.alderHeronRecordingError);
      return !!window.alderHeronRecording;
    })()`))
    await writeFile(process.env.MEROCOSM_ALDER_HERON_MOVIE, Buffer.from(await evaluate('window.alderHeronRecording'), 'base64'))
  }
  await gallery.choose('Alder minnow shoal', 'alder-minnow-shoal')
  await waitFor('the full shoal opens in the interactive asset preview', () =>
    evaluate(`!!(${play}) && document.querySelector('.luma-preview-canvas canvas')?.width > 300`))
  await evaluate(`new Promise(resolve => {
    const view = document.querySelector('.luma-preview-canvas');
    for (const key of ['+', '+', 'ArrowUp', 'ArrowUp', 'ArrowRight']) view.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  })`)
  await click(play)
  await waitFor('the gallery plays the school and current together', () =>
    evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > .5`))
  await writeFile(join(evidence, 'alder-minnow-shoal-gallery.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  if (process.env.MEROCOSM_ALDER_SHOAL_MOVIE) {
    const movie = await evaluate(`new Promise((resolve, reject) => {
      const stream = document.querySelector('.luma-preview-canvas canvas').captureStream(24);
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 4000000 });
      const chunks = [];
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = event => reject(event.error);
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(new Blob(chunks, { type: recorder.mimeType }));
      };
      recorder.start(200);
      setTimeout(() => recorder.stop(), 10500);
    })`)
    await writeFile(process.env.MEROCOSM_ALDER_SHOAL_MOVIE, Buffer.from(movie, 'base64'))
  }
  return { herons: strike.herons.visible, strikeRipples: strike.herons.rings, minnows: strike.shoals.fish,
    minnowsScattered: strike.shoals.alarmed, minnowDraws: strike.shoals.draws, placedProps: loaded.siteProps, channelCuts: loaded.waterCuts, waterFinishes: loaded.siteWaterFinishes,
    bridgeDeckHeight: paused.walkCamera.position[1] - paused.walkCamera.eyeHeight, reducedMotionHeld: true }
}

export async function verifyLanternCourt({ evaluate, cdp, waitFor, evidence }) {
  const form = `document.querySelector('form[aria-label="Create a world"]')`
  const map = `document.querySelector('.organization-map')`
  const button = (scope, name) => `[...document.querySelectorAll(${JSON.stringify(scope)})].find(item => item.textContent === ${JSON.stringify(name)})`
  const click = locator => evaluate(`(${sceneControl(locator)}).click()`)
  const select = (locator, value) => evaluate(`(() => {
    const input = (${sceneControl(locator)}); input.value = ${JSON.stringify(value)}; input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  const state = (description, predicate) => waitFor(description, () => evaluate(`(() => {
    const map = JSON.parse((${map})?.dataset.renderStats ?? '{}'); return (${predicate}) && map;
  })()`), 45_000)
  async function screenshot(name, canvas = false) {
    const clip = canvas ? await evaluate(`(() => {
      const rect = (${map}).querySelector('canvas').getBoundingClientRect();
      return { x: rect.left + window.scrollX, y: rect.top + window.scrollY, width: rect.width, height: rect.height, scale: 1 };
    })()`) : undefined
    const { data } = await cdp('Page.captureScreenshot', { format: 'png', clip })
    await writeFile(join(evidence, name), Buffer.from(data, 'base64'))
  }

  await waitFor('the bundled Worlds tab', () => evaluate(`!!document.querySelector('button[aria-label="Worlds"]')`))
  await click(`document.querySelector('button[aria-label="Worlds"]')`)
  const newWorld = button('.organization-heading button', 'New world')
  await waitFor('the create world control', () => evaluate(`!!(${newWorld})`))
  await click(newWorld)
  await waitFor('the Lantern Court starter', () => evaluate(`!!(${form})?.querySelector('option[value="lantern-court"]')`))
  await select(`(${form}).querySelector('select')`, 'lantern-court')
  await waitFor('the Lantern promenade thumbnail', () => evaluate(`(${form}).querySelector('img')?.naturalWidth === 360 &&
    (${form}).querySelector('input').value === 'LUMA Lantern Court'`))
  await click(`(${form}).querySelector('button[type="submit"]')`)
  const start = button('.walkway-tour button', 'Walk at eye level')
  const initial = await state('the kiosks and Moon Gate animate while the eight fixtures light the promenade', `map.lightingMode === 'blue-hour' &&
    map.lightingPhase === 2 && map.outdoorAmbient?.count === 4 && map.outdoorAmbient?.mixers === 2 &&
    map.siteLighting?.fixtures === 8 && map.siteLighting?.active === 8 &&
    map.outdoorAmbient.seconds > .4 && map.siteProps === 23 && !!(${start})`)
  const id = await evaluate(`document.querySelector('.organization-heading select').value`)
  const read = `(async () => (await window.merocosm.society({ type: 'read', id: ${JSON.stringify(id)} })).society)()`
  const original = await evaluate(read)
  const kiosks = original.nodes[0].appearance.sites[0].items.filter(item => item.asset === 'luma/lantern-kiosk')
  assert.deepEqual(kiosks.map(item => item.finish), ['celadon', 'apricot', 'iris'])
  assert.equal(original.nodes[0].appearance.sites[0].items.find(item => item.asset === 'luma/moon-gate').finish, 'celadon')
  await click(start)
  await state('the pedestrian camera reaches the landscaped tea court', `map.walkCamera?.metres > 9 && map.labels === 0`)
  await click(button('.walkway-eye-controls button', 'Pause walk'))
  await screenshot('lantern-court-blue-hour.png', true)
  const lighting = `document.querySelector('select[aria-label="Campus lighting"]')`
  await select(lighting, 'golden-hour')
  await state('the same court changes to golden-hour lighting', `map.lightingMode === 'golden-hour' &&
    Math.abs(map.lightingPhase - 1) < .04 && map.siteLighting?.strength < .3 && map.walkCamera?.metres > 9`)
  await screenshot('lantern-court-golden-hour.png', true)
  await select(lighting, 'daylight')
  await state('the fixtures switch off while the camera remains on the walk', `map.lightingMode === 'daylight' &&
    map.lightingPhase === 0 && map.siteLighting?.active === 0 && map.walkCamera?.metres > 9`)
  await screenshot('lantern-court-daylight.png', true)
  await select(lighting, 'blue-hour')
  await click(button('.walkway-eye-controls button', 'Resume walk'))
  await state('the pedestrian reaches the Moon Gate approach at blue hour', `map.walkCamera?.metres > 15 && map.siteLighting?.strength > .98`)
  await click(button('.walkway-eye-controls button', 'Pause walk'))
  await screenshot('moon-gate-on-the-promenade.png', true)
  await click(button('.walkway-eye-controls button', 'Back to map'))
  await state('the orbit camera is restored', `!map.walkCamera && !!map.orbitCamera`)

  const edit = button('.organization-toolbar button', 'Outdoor kit')
  const selected = `document.querySelector('.site-kit-editor select:has(option[value="${kiosks[0].id}"])')`
  const finish = `document.querySelector('.site-kit-editor select:has(option[value="iris"])')`
  await click(edit)
  await waitFor('the saved kiosk can be selected', () => evaluate(`!!(${selected})`))
  await select(selected, kiosks[0].id)
  await waitFor('the kiosk exposes the saved finish', () => evaluate(`(${finish})?.value === 'celadon' && (${finish}).options.length === 4`))
  await select(finish, 'iris')
  await state('changing a finish preserves the renderer and batches', `(${finish})?.value === 'iris' && map.siteProps === ${initial.siteProps} &&
    map.sitePropDraws === ${initial.sitePropDraws} && map.rendererGeneration === ${JSON.stringify(initial.rendererGeneration)}`)
  await screenshot('lantern-court-finish-edit.png')
  await click(button('.site-kit-editor footer button', 'Save outdoor layout'))
  await waitFor('the finish change is saved', () => evaluate(`!document.querySelector('.site-kit-editor')`))
  const saved = structuredClone(original)
  saved.revision++
  saved.nodes[0].appearance.sites[0].items.find(item => item.id === kiosks[0].id).finish = 'iris'
  assert.deepEqual(await evaluate(read), saved)

  await click(edit)
  await waitFor('the kiosk can be reopened', () => evaluate(`!!(${selected})`))
  await select(selected, kiosks[0].id)
  await waitFor('the reopened editor recalls the finish', () => evaluate(`(${finish})?.value === 'iris'`))
  await select(finish, 'apricot')
  await click(button('.site-kit-editor footer button', 'Cancel'))
  await waitFor('the cancelled draft closes', () => evaluate(`!document.querySelector('.site-kit-editor')`))
  assert.deepEqual(await evaluate(read), saved)

  const gallery = await openAssetGallery({ evaluate, waitFor, button })
  await gallery.filter('layout')
  await gallery.choose('Lantern promenade', 'lantern-promenade')
  const play = button('.luma-preview-controls button', 'Play motion')
  await waitFor('the colored layout offers the Blender animations', () => evaluate(`!!(${play})`))
  await click(play)
  await waitFor('the layout plays its shared animation in the gallery', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > .7`))
  await screenshot('lantern-promenade-gallery.png')
  return { kiosks: kiosks.length, sharedMixers: initial.outdoorAmbient.mixers, litFixtures: initial.siteLighting.active, propDraws: initial.sitePropDraws, savedFinish: 'iris', savedRevision: saved.revision }
}

export async function verifyRainGarden({ evaluate, cdp, waitFor, evidence }) {
  const form = `document.querySelector('form[aria-label="Create a world"]')`
  const map = `document.querySelector('.organization-map')`
  const stats = `JSON.parse((${map})?.dataset.renderStats ?? '{}')`
  const weather = `document.querySelector('select[aria-label="Campus weather"]')`
  const button = (scope, name) => `[...document.querySelectorAll(${JSON.stringify(scope)})].find(item => item.textContent === ${JSON.stringify(name)})`
  const click = locator => evaluate(`(${locator}).click()`)
  const select = (locator, value) => evaluate(`(() => {
    const input = (${sceneControl(locator)}); input.value = ${JSON.stringify(value)}; input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  const state = (description, predicate) => waitFor(description, () => evaluate(`(() => {
    const map = ${stats}; return (${predicate}) && map;
  })()`), 45_000)
  const snapshots = () => evaluate(`new Promise((resolve, reject) => {
    const element = ${map}, frames = [];
    const timeout = setTimeout(() => { observer.disconnect(); reject(Error('The Rain Garden stopped rendering')); }, 10000);
    const observer = new MutationObserver(() => {
      const stats = ${stats};
      frames.push({ rain: stats.campusWeather, runoff: stats.outdoorAmbient.rainSeconds, water: stats.siteMotion, metres: stats.walkCamera?.metres });
      if (frames.length === 2) { clearTimeout(timeout); observer.disconnect(); resolve(frames); }
    });
    observer.observe(element, { attributes: true, attributeFilter: ['data-render-stats'] });
  })`)
  async function screenshot(name, cropped = false) {
    const clip = cropped ? await evaluate(`(() => {
      const rect = (${map}).querySelector('canvas').getBoundingClientRect();
      return { x: rect.left + window.scrollX, y: rect.top + window.scrollY, width: rect.width, height: rect.height, scale: 1 };
    })()`) : undefined
    const { data } = await cdp('Page.captureScreenshot', { format: 'png', clip })
    await writeFile(join(evidence, name), Buffer.from(data, 'base64'))
  }

  await waitFor('the packaged Worlds tab', () => evaluate(`!!document.querySelector('button[aria-label="Worlds"]')`))
  await click(`document.querySelector('button[aria-label="Worlds"]')`)
  const newWorld = button('.organization-heading button', 'New world')
  await waitFor('the new world control', () => evaluate(`!!(${newWorld})`))
  await click(newWorld)
  await waitFor('the Rain Garden starter', () => evaluate(`!!(${form})?.querySelector('option[value="rain-garden"]')`))
  await select(`(${form}).querySelector('select')`, 'rain-garden')
  await waitFor('the bundled Rainharp courtyard preview', () => evaluate(`(${form}).querySelector('img')?.naturalWidth === 360 &&
    (${form}).querySelector('input').value === 'LUMA Rain Garden'`))
  await click(`(${form}).querySelector('button[type="submit"]')`)
  const start = button('.walkway-tour button', 'Walk at eye level')
  const raining = await state('the saved rain garden starts with rain, wet materials, runoff and the basin', `map.campusWeather?.mode === 'rain' &&
    map.campusWeather.streaks === 1680 && map.rainBasinFinishes > 0 && map.wetSurfaceFinishes > 0 && map.outdoorAmbient?.weatherCount === 1 &&
    map.nurseryRills?.connected === 6 && map.nurseryRills.dry === 0 && map.nurseryRills.suppliedGates === 1 &&
    map.nurseryRills.wetSurfaces >= 6 && map.nurseryRills.gateSeconds >= 2.2 &&
    map.outdoorAmbient.rainSeconds > .55 && !!(${start})`)
  const id = await evaluate(`document.querySelector('.organization-heading select').value`)
  const read = `(async () => (await window.merocosm.society({ type: 'read', id: ${JSON.stringify(id)} })).society)()`
  const saved = await evaluate(read)
  assert.equal(saved.nodes[0].appearance.weather, 'rain')
  assert.equal(saved.revision, 0)
  await screenshot('rain-garden-overview.png')
  await click(start)
  await state('the eye-level camera reaches the rain collector and basin', `map.walkCamera?.metres > 8.3 && map.labels === 0`)
  await click(button('.walkway-eye-controls button', 'Pause walk'))
  await state('the walk pauses in the courtyard', `document.querySelector('.walkway-eye-controls output')?.textContent === 'Walk paused' && map.walkCamera?.metres > 8`)
  const [paused, stillPaused] = await snapshots()
  assert.equal(paused.metres, stillPaused.metres)
  await screenshot('rain-garden-eye-level.png', true)
  const movie = process.env.MEROCOSM_RAIN_GARDEN_MOVIE
  if (movie) {
    const video = await evaluate(`new Promise((resolve, reject) => {
      const stream = (${map}).querySelector('canvas').captureStream(30);
      const recorder = new MediaRecorder(stream, {mimeType:'video/webm', videoBitsPerSecond:2800000});
      const chunks = [];
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(new Blob(chunks, {type:'video/webm'}));
      };
      recorder.onerror = event => reject(event.error);
      recorder.start(200);
      setTimeout(() => recorder.stop(), 4000);
    })`)
    await writeFile(movie, Buffer.from(video, 'base64'))
  }
  await select(weather, 'clear')
  const clear = await state('clear skies stop rain streaks and allow the materials to dry', `map.campusWeather?.mode === 'clear' &&
    map.campusWeather.wetness === 0 && map.campusWeather.streaks === 0 && map.rendererGeneration === ${JSON.stringify(raining.rendererGeneration)}`)
  const [dry, stillDry] = await snapshots()
  assert.equal(stillDry.runoff, dry.runoff)
  assert.equal(stillDry.rain.seconds, dry.rain.seconds)
  assert.ok(Math.abs(clear.walkCamera.metres - stillPaused.metres) < .15)
  await screenshot('rain-garden-clear.png', true)

  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await waitFor('Reduce Motion applies', () => evaluate(`matchMedia('(prefers-reduced-motion: reduce)').matches`))
  await select(weather, 'rain')
  await state('the rain keeps its overcast lighting with motion disabled', `map.campusWeather?.mode === 'rain' &&
    map.campusWeather.wetness === 1 && map.campusWeather.streaks === 0`)
  const [reduced, stillReduced] = await snapshots()
  assert.deepEqual(stillReduced, reduced)
  await cdp('Emulation.setEmulatedMedia', { features: [] })
  await state('rain and runoff return without moving the paused camera', `map.campusWeather?.streaks > 0 &&
    map.outdoorAmbient?.rainSeconds > ${reduced.runoff} + .3 && Math.abs(map.walkCamera?.metres - ${clear.walkCamera.metres}) < .001`)
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
  await state('Escape returns to the map', `!map.walkCamera && !!map.orbitCamera && document.activeElement === (${start})`)

  const gallery = await openAssetGallery({ evaluate, waitFor, button })
  await gallery.filter('prop')
  await gallery.choose('Rainharp collector', 'luma/rainharp-collector')
  const play = button('.luma-preview-controls button', 'Play motion')
  await waitFor('the Blender runoff clip is available in the gallery', () => evaluate(`!!(${play})`))
  await click(play)
  await waitFor('the collector moves in the asset preview', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > .6`))
  await screenshot('rainharp-gallery.png')
  await gallery.filter('layout')
  await gallery.choose('Forked nursery waterworks', 'nursery-rill-fork')
  await waitFor('the irrigation layout offers motion playback', () => evaluate(`!!(${play})`))
  const irrigationMovie = process.env.MEROCOSM_NURSERY_RILL_MOVIE
  if (irrigationMovie) {
    await waitFor('the irrigation preview canvas is sized', () => evaluate(`document.querySelector('.luma-preview-canvas canvas')?.width > 300`))
    await evaluate(`new Promise(resolve => {
      const preview = document.querySelector('.luma-preview-canvas');
      for (let step = 0; step < 2; step++) preview.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }));
      requestAnimationFrame(() => requestAnimationFrame(resolve));
    })`)
    await evaluate(`(() => {
      window.nurseryRillRecording = new Promise((resolve, reject) => {
        const stream = document.querySelector('.luma-preview-canvas canvas').captureStream(24);
        const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 3100000 });
        const chunks = [];
        recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
        recorder.onerror = event => reject(event.error);
        recorder.onstop = () => {
          stream.getTracks().forEach(track => track.stop());
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result.split(',')[1]);
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(new Blob(chunks, { type: recorder.mimeType }));
        };
        recorder.start(200);
        setTimeout(() => recorder.stop(), 7900);
      });
      return true;
    })()`)
  }
  await click(play)
  await waitFor('the irrigation shader and sluice animate in the gallery', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > 2.5`))
  await screenshot('nursery-rill-gallery.png')
  if (irrigationMovie) await writeFile(irrigationMovie, Buffer.from(await evaluate('window.nurseryRillRecording'), 'base64'))
  assert.deepEqual(await evaluate(read), saved)
  return { activeStreaks: raining.campusWeather.streaks, wetFinishes: raining.wetSurfaceFinishes, basinFinishes: raining.rainBasinFinishes,
    reduceMotionHeld: true, nurseryRills: raining.nurseryRills, savedRevision: saved.revision }
}

export async function verifyTrailhead({ evaluate, cdp, waitFor, evidence }) {
  const map = `document.querySelector('.organization-map')`
  const stats = `JSON.parse((${map})?.dataset.renderStats ?? '{}')`
  const controls = `document.querySelector('.walkway-eye-controls')`
  const form = `document.querySelector('form[aria-label="Create a world"]')`
  const button = (scope, name) => `[...document.querySelectorAll(${JSON.stringify(scope)})].find(item => item.textContent === ${JSON.stringify(name)})`
  const click = locator => evaluate(`(${locator}).click()`)
  const state = (description, predicate) => waitFor(description, () => evaluate(`(() => {
    const map = ${stats}; return (${predicate}) && map;
  })()`), 60_000)
  const snapshots = () => evaluate(`new Promise((resolve, reject) => {
    const map = ${map}, frames = [];
    const timeout = setTimeout(() => { observer.disconnect(); reject(Error('Walk camera stopped rendering')); }, 12000);
    const observer = new MutationObserver(() => {
      const frame = ${stats};
      frames.push({ camera: frame.walkCamera, ambience: frame.outdoorAmbient.seconds });
      if (frames.length === 2) { clearTimeout(timeout); observer.disconnect(); resolve(frames); }
    });
    observer.observe(map, { attributes: true, attributeFilter: ['data-render-stats'] });
  })`)
  async function screenshot(name, canvas = false) {
    const clip = canvas ? await evaluate(`(() => {
      const { left, top, width, height } = (${map}).querySelector('canvas').getBoundingClientRect();
      return { x: left + window.scrollX, y: top + window.scrollY, width, height, scale: 1 };
    })()`) : undefined
    const { data } = await cdp('Page.captureScreenshot', { format: 'png', clip })
    await writeFile(join(evidence, name), Buffer.from(data, 'base64'))
  }

  await waitFor('the packaged Worlds tab', () => evaluate(`!!document.querySelector('button[aria-label="Worlds"]')`))
  await click(`document.querySelector('button[aria-label="Worlds"]')`)
  const newWorld = button('.organization-heading button', 'New world')
  await waitFor('the new world control', () => evaluate(`!!(${newWorld})`))
  await click(newWorld)
  await waitFor('the Trailhead starter is bundled', () => evaluate(`!!(${form})?.querySelector('option[value="trailhead"]')`))
  await evaluate(`(() => {
    const select = (${form}).querySelector('select');
    select.value = 'trailhead'; select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  await waitFor('the Trailhead starter thumbnail', () => evaluate(`(${form})?.querySelector('img')?.naturalWidth === 360 &&
    (${form}).querySelector('input').value === 'LUMA Trailhead'`))
  await click(`(${form}).querySelector('button[type="submit"]')`)
  const start = button('.walkway-tour button', 'Walk at eye level')
  const initial = await state('the woodland route and shared outdoor Blender clip load',
    `map.siteProps === 21 && map.outdoorAmbient?.count === 1 && map.outdoorAmbient.mixers === 1 && map.outdoorAmbient.seconds > .5 && !!(${start})`)
  const worldId = await evaluate(`document.querySelector('.organization-heading select').value`)
  const read = `(async () => (await window.merocosm.society({ type: 'read', id: ${JSON.stringify(worldId)} })).society)()`
  const saved = await evaluate(read)
  assert.equal(saved.revision, 0)
  await screenshot('trailhead-overview.png')
  await click(start)
  await state('the camera follows the deck from 1.62 m above it in the expanded scene',
    `map.walkCamera?.metres > 2 && map.walkCamera.eyeHeight === 1.62 && map.walkCamera.position[1] > 1.8 &&
    map.labels === 0 && map.pedestrian === undefined && map.outdoorAmbient.seconds > ${initial.outdoorAmbient.seconds} &&
    !!document.querySelector('.eye-level-walk') && document.activeElement.textContent === 'Back to map'`)
  await state('the walk approaches the Heliograph beside the shelter', 'map.walkCamera?.metres > 7.55')
  await click(button('.walkway-eye-controls button', 'Pause walk'))
  await waitFor('the eye-level walk pauses', () => evaluate(`(${controls})?.querySelector('output').textContent === 'Walk paused'`))
  const [paused, stillPaused] = await snapshots()
  assert.deepEqual(paused.camera, stillPaused.camera)
  assert.ok(stillPaused.ambience > paused.ambience)
  await screenshot('trailhead-walk.png', true)
  await screenshot('trailhead-walk-controls.png')
  await click(button('.walkway-eye-controls button', 'Resume walk'))
  await state('the resumed camera advances', `map.walkCamera?.metres > ${paused.camera.metres} + .4`)
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await waitFor('Reduce Motion is active', () => evaluate(`(${controls})?.querySelector('output').textContent === 'Reduce Motion holds the view still'`))
  const [reduced, stillReduced] = await snapshots()
  assert.deepEqual(stillReduced, reduced)
  await cdp('Emulation.setEmulatedMedia', { features: [] })
  await waitFor('the eye-level walk reaches the far landing', () => evaluate(`(${controls})?.querySelector('output').textContent === 'Walk complete'`), 60_000)
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
  const restored = await state('Escape restores the map, its camera, and keyboard focus',
    `map.walkCamera === undefined && map.rendererGeneration === '${initial.rendererGeneration}' &&
    !document.querySelector('.eye-level-walk') && document.activeElement === (${start})`)
  for (const field of ['position', 'target']) {
    assert.ok(restored.orbitCamera[field].every((value, index) => Math.abs(value - initial.orbitCamera[field][index]) < 1e-5))
  }
  assert.equal((await evaluate(read)).revision, saved.revision)
  return { worldId, initial: initial.outdoorAmbient, paused: paused.camera, reducedMotion: reduced, savedRevision: saved.revision }
}

export async function verifyWaterfront({ evaluate, cdp, waitFor, evidence }) {
  const button = (scope, label) => `[...document.querySelectorAll(${JSON.stringify(scope)})].find(item => item.textContent === ${JSON.stringify(label)})`
  const click = locator => evaluate(`(${sceneControl(locator)}).click()`)
  const form = `document.querySelector('form[aria-label="Create a world"]')`
  const newWorld = button('.organization-heading button', 'New world')
  const fit = button('.organization-map-controls button', 'Fit this view')
  const play = button('.walkway-tour button', 'Preview walk')
  const screenshot = async name => writeFile(join(evidence, name), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  const stats = `JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}')`
  const state = (description, criteria) => waitFor(description, () => evaluate(`(() => {
    const map = ${stats}; return (${criteria}) && map;
  })()`), 50_000)
  const select = (locator, value) => evaluate(`(() => {
    const input = (${locator}); input.value = ${JSON.stringify(value)}; input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  const delay = () => evaluate('new Promise(resolve => setTimeout(resolve, 650))')

  await waitFor('the packaged Worlds tab', () => evaluate(`!!window.merocosm?.world && !!document.querySelector('button[aria-label="Worlds"]')`))
  await click(`document.querySelector('button[aria-label="Worlds"]')`)
  await waitFor('the new world control', () => evaluate(`!!(${newWorld})`))
  await click(newWorld)
  await waitFor('the Waterfront starter is available', () => evaluate(`!!(${form})?.querySelector('option[value="waterfront"]')`))
  await select(`(${form}).querySelector('select')`, 'waterfront')
  await waitFor('the new crossing thumbnail is bundled', () => evaluate(`(${form})?.querySelector('img')?.naturalWidth === 360 &&
    (${form}).querySelector('input').value === 'LUMA Waterfront'`))
  await click(`(${form}).querySelector('button[type="submit"]')`)
  await state('one joined waterway, three floating instruments, and a complete walking route load at revision zero',
    `map.waterCuts === 1 && map.siteWaterFinishes === 2 && map.tideSamplers?.floating === 3 && map.siteProps === 38 && (${play})?.disabled === false`)
  const worldId = await evaluate(`document.querySelector('.organization-heading select').value`)
  const read = `(async () => (await window.merocosm.society({ type: 'read', id: ${JSON.stringify(worldId)} })).society)()`
  const saved = await evaluate(read)
  assert.equal(saved.revision, 0)
  await click(fit)
  await screenshot('waterfront-overview.png')
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await delay()
  const still = await evaluate(`({ time: (${stats}).siteMotion, bob: (${stats}).tideSamplers.bob })`)
  await delay()
  assert.deepEqual(await evaluate(`({ time: (${stats}).siteMotion, bob: (${stats}).tideSamplers.bob })`), still)
  await cdp('Emulation.setEmulatedMedia', { features: [] })
  await state('the water and floating samplers resume along the same clock', `map.siteMotion > ${still.time} + .25 && Math.abs(map.tideSamplers.bob - ${still.bob}) > .006`)

  const actorChoice = `document.querySelector('.walkway-tour select:has(option[value="luma-courier"])')`
  await select(actorChoice, 'luma-courier')
  const movie = process.env.MEROCOSM_WATERFRONT_MOVIE
  if (movie) await evaluate(`(() => {
    const stream = document.querySelector('.organization-map canvas').captureStream(30);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 4000000 });
    const chunks = [];
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    window.merocosmWaterfrontFilm = { stream, recorder, chunks };
    recorder.start(200);
  })()`)
  await click(play)
  await state('the courier carries the field case up the approach', `map.pedestrian?.character === 'luma-courier' &&
    map.pedestrian.motion === 'Carry' && map.pedestrian.metres > 3`)
  await click(`document.querySelector('.walkway-follow input')`)
  const midway = await state('the courier crosses above the canal on the arched deck',
    'map.pedestrian?.motion === "Carry" && Math.abs(map.pedestrian.x) < .9 && map.pedestrian.y > .80 && map.tideSamplers.floating === 3')
  await screenshot('waterfront-crossing.png')
  await state('the courier arrives and keeps holding the case', `document.querySelector('.walkway-tour output')?.textContent === 'Walk complete' &&
    map.pedestrian?.motion === 'Hold cargo'`)
  if (movie) {
    const video = await evaluate(`new Promise((resolve, reject) => {
      const { stream, recorder, chunks } = window.merocosmWaterfrontFilm;
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        delete window.merocosmWaterfrontFilm;
        const file = new FileReader();
        file.onload = () => resolve(file.result.split(',')[1]);
        file.onerror = () => reject(file.error);
        file.readAsDataURL(new Blob(chunks, { type: 'video/webm' }));
      };
      recorder.stop();
    })`)
    await writeFile(movie, Buffer.from(video, 'base64'))
  }

  await select(actorChoice, 'luma-guide')
  await waitFor('the guide can start a new walkway preview', () => evaluate(`(${play})?.disabled === false`))
  await click(play)
  await state('the guide walks the same route', 'map.pedestrian?.character === "luma-guide" && map.pedestrian.motion === "Walk"')
  await state('the guide gestures on reaching the destination', 'map.pedestrian?.motion === "Guide"')
  await delay()
  await screenshot('waterfront-guide.png')
  await state('the guide returns to idle after the one-shot signal', 'map.pedestrian?.character === "luma-guide" && map.pedestrian.motion === "Idle"')
  await click(button('.walkway-tour button', 'Close preview'))

  const reach = saved.nodes[0].appearance.sites[0].items.find(item => item.asset === 'luma/canal-reach')
  await click(button('.organization-toolbar button', 'Outdoor kit'))
  const placed = `[...document.querySelectorAll('.site-kit-editor select')].find(item => [...item.options].some(option => option.value === ${JSON.stringify(reach.id)}))`
  await waitFor('the authored canal reach is a regular editable prop', () => evaluate(`!!(${placed})`))
  await select(placed, reach.id)
  const remove = button('.site-kit-editor button', 'Remove prop')
  await waitFor('the selected reach can be removed in the draft', () => evaluate(`!!(${remove})`))
  await click(remove)
  await state('removing the reach restores turf in its gap while the other two cuts remain', 'map.waterCuts === 2 && map.siteProps === 37')
  await click(button('.site-kit-editor footer button', 'Cancel'))
  await state('cancel restores the complete canal and all saved placements', 'map.waterCuts === 1 && map.siteProps === 38')
  assert.deepEqual(await evaluate(read), saved)
  const gallery = await openAssetGallery({ evaluate, waitFor, button })
  await gallery.filter('crew')
  for (const [name, id, motion] of [
    ['Field courier', 'luma-courier', 'Carry'],
    ['Garden guide', 'luma-guide', 'Guide'],
  ]) {
    await gallery.choose(name, id)
    const clips = `document.querySelector('[aria-label="Animation clip"]')`
    await waitFor(name + ' exposes its character action', () => evaluate(`[...(${clips})?.options ?? []].some(option => option.value === ${JSON.stringify(motion)})`))
    await select(clips, motion)
    await click(button('.luma-preview-controls button', 'Play motion'))
    await waitFor(name + ' animates in the gallery', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > .95`))
    await screenshot(id + '-gallery.png')
  }
  await gallery.filter('prop')
  await gallery.choose('Floating tide sampler', 'luma/tide-sampler')
  const playSampler = button('.luma-preview-controls button', 'Play motion')
  await waitFor('the standalone sampler exposes its Blender action', () => evaluate(`!!(${playSampler})`))
  await click(playSampler)
  await waitFor('the sampler plays in the gallery', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > .3`))
  return { floatingSamplers: 3, joinedCuts: 1, dryGapInDraft: true, midpointHeight: midway.pedestrian.y, crossed: true, courierKeptCase: true, guideArrival: true,
    reducedMotionHeld: true, galleryMotion: true, savedRevision: saved.revision }
}

export async function verifyMarketQuarter({ evaluate, cdp, waitFor, evidence }) {
  const button = (scope, label) => `[...document.querySelectorAll(${JSON.stringify(scope)})].find(item => item.textContent === ${JSON.stringify(label)})`
  const click = locator => evaluate(`(${sceneControl(locator)}).click()`)
  const screenshot = async name => writeFile(join(evidence, name), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  const state = (description, criteria) => waitFor(description, () => evaluate(`(() => {
    const map = JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}');
    return (${criteria}) && map;
  })()`))
  const select = (locator, value) => evaluate(`(() => {
    const input = (${locator}); input.value = ${JSON.stringify(value)}; input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  const form = `document.querySelector('form[aria-label="Create a world"]')`
  const create = button('.organization-heading button', 'New world')
  await waitFor('the packaged Worlds tab', () => evaluate(`!!window.merocosm?.world && !!document.querySelector('button[aria-label="Worlds"]')`))
  await click(`document.querySelector('button[aria-label="Worlds"]')`)
  await waitFor('the new world action is visible', () => evaluate(`!!(${create})`))
  await click(create)
  await waitFor('the Market Quarter is available as a starter', () => evaluate(`!!(${form})?.querySelector('option[value="market-quarter"]')`))
  await select(`(${form}).querySelector('select')`, 'market-quarter')
  await waitFor('the starter offers the new market hall thumbnail', () => evaluate(`(${form}).querySelector('img')?.naturalWidth === 360 &&
    (${form}).querySelector('input').value === 'LUMA Market Quarter'`))
  await click(`(${form}).querySelector('button[type="submit"]')`)
  const ready = await state('the three modular buildings and the animated market court load', `map.nodes === 3 &&
    map.modularBatches > 0 && map.campusConnections === 2 && map.siteProps === 12 &&
    map.outdoorAmbient?.count === 2 && map.outdoorAmbient.mixers === 2 && map.outdoorAmbient.seconds > .6 && map.pollinators > 0`)
  const id = await evaluate(`document.querySelector('.organization-heading select').value`)
  const read = `(async () => (await window.merocosm.society({ type: 'read', id: ${JSON.stringify(id)} })).society)()`
  const saved = await evaluate(read)
  assert.deepEqual(saved.nodes.slice(1).map(place => place.appearance.asset).sort(), [...marketFacadeIds].sort())
  assert.deepEqual(saved.nodes.slice(1).map(place => place.appearance.facadeFinish), ['kiln', 'canal', 'iris'])
  await click(button('.organization-map-controls button', 'Fit this view'))
  await screenshot('market-quarter.png')

  const movie = process.env.MEROCOSM_MARKET_MOVIE
  await click(button('.walkway-tour button', 'Walk at eye level'))
  await state('the eye-level walk opens on the south landing', 'map.walkCamera?.position[2] > 7')
  if (movie) await evaluate(`(() => {
    const stream = document.querySelector('.organization-map canvas').captureStream(24);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 3900000 });
    const chunks = [];
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    window.merocosmMarketClip = { stream, recorder, chunks };
    recorder.start(200);
  })()`)
  await state('the camera approaches the turning market mobile',
    'map.walkCamera?.position[2] < 7.1 && map.walkCamera.position[2] > 4.2 && map.outdoorAmbient.count === 2')
  await screenshot('market-court-eye-level.png')
  const arrived = await state('the pedestrian reaches the north landing in front of the hall',
    `map.walkCamera?.position[2] < -5.8 && document.querySelector('.walkway-eye-controls output')?.textContent === 'Walk complete'`)
  if (movie) {
    const video = await evaluate(`new Promise((resolve, reject) => {
      const { stream, recorder, chunks } = window.merocosmMarketClip;
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        delete window.merocosmMarketClip;
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(new Blob(chunks, { type: recorder.mimeType }));
      };
      recorder.stop();
    })`)
    await writeFile(movie, Buffer.from(video, 'base64'))
  }
  await click(button('.walkway-eye-controls button', 'Back to map'))
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  const held = await evaluate(`new Promise((resolve, reject) => {
    const element = document.querySelector('.organization-map'), samples = [];
    const timeout = setTimeout(() => { observer.disconnect(); reject(Error('The market stopped rendering')); }, 9000);
    const observer = new MutationObserver(() => {
      samples.push(JSON.parse(element.dataset.renderStats).outdoorAmbient.seconds);
      if (samples.length === 2) { clearTimeout(timeout); observer.disconnect(); resolve(samples); }
    });
    observer.observe(element, { attributes: true, attributeFilter: ['data-render-stats'] });
  })`)
  assert.equal(held[0], held[1])
  await cdp('Emulation.setEmulatedMedia', { features: [] })
  await state('the courtyard resumes its animation', `map.outdoorAmbient?.seconds > ${held[1]} + .2`)

  const hall = `[...document.querySelectorAll('.organization-places nav button')].find(item => item.firstChild?.textContent === 'Ribbon market hall')`
  await waitFor('the hall is visible in the district tree', () => evaluate(`!!(${hall})`))
  await click(hall)
  const customize = button('.organization-toolbar button', 'Customize facade')
  await waitFor('the market hall offers facade customization', () => evaluate(`(${customize})?.disabled === false`))
  await click(customize)
  const preview = `document.querySelector('.luma-facade-editor [data-asset="luma/market-hall"]')`
  const choice = `document.querySelector('.luma-facade-editor select[aria-label="Bay 1 roof"]')`
  const finish = `document.querySelector('.luma-facade-editor fieldset:first-child select')`
  await waitFor('the market facade preview opens with Kiln and offers the Arcade planted roof', () => evaluate(`!!(${preview}) && (${finish})?.value === 'kiln' &&
    !!(${choice})?.querySelector('option[value="luma/arcade-terrace"]')`))
  await screenshot('market-facade-kiln.png')
  await select(finish, 'iris')
  await select(choice, 'luma/arcade-terrace')
  const save = button('.luma-facade-actions button', 'Save facade')
  await waitFor('the Iris preview and shared roof load together', () => evaluate(`!!(${preview}) &&
    (${finish}).value === 'iris' && (${choice}).value === 'luma/arcade-terrace' && (${save})?.disabled === false`))
  await screenshot('market-facade-customizer.png')
  assert.deepEqual(await evaluate(read), saved)
  await click(save)
  const edited = await waitFor('the roof and finish persist in the saved market', async () => {
    const world = await evaluate(read)
    return world.revision === saved.revision + 1 && world
  })
  assert.deepEqual(edited.nodes.find(place => place.id === 'market-hall')?.appearance.facadeModules,
    [{ column: 0, level: 'roof', asset: 'luma/arcade-terrace' }])
  assert.equal(edited.nodes.find(place => place.id === 'market-hall')?.appearance.facadeFinish, 'iris')
  assert.deepEqual(edited.nodes.filter(place => place.id !== 'market-hall'), saved.nodes.filter(place => place.id !== 'market-hall'))
  await waitFor('facade customization is available again', () => evaluate(`(${customize})?.disabled === false`))
  await click(customize)
  await waitFor('the editor opens on the saved Iris finish', () => evaluate(`!!(${preview}) && (${finish})?.value === 'iris'`))
  await click(button('.luma-facade-actions button', 'Reset to preset'))
  await waitFor('resetting the draft previews Original', () => evaluate(`!!(${preview}) && (${finish})?.value === 'original'`))
  await click(button('.luma-facade-actions button', 'Cancel'))
  assert.deepEqual(await evaluate(read), edited)
  await click(`document.querySelector('[aria-label="Enter Market reading gallery"]')`)
  await state('the reading gallery opens into its furnished lounge',
    `map.roomStyle === 'habitat-conservatory' && map.roomAmbience?.elapsed > .15`)
  await screenshot('market-reading-gallery.png')
  const gallery = await openAssetGallery({ evaluate, waitFor, button })
  await gallery.choose('Market petal mobile', 'luma/market-petal-mobile')
  const play = button('.luma-preview-controls button', 'Play motion')
  await waitFor('the mobile offers its original Blender motion', () => evaluate(`!!(${play})`))
  await click(play)
  await waitFor('the three crowns move in the 3D gallery', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > .8`))
  await screenshot('market-mobile-gallery.png')
  return { buildings: ready.nodes, layoutProps: ready.siteProps, courtyardAnimations: ready.outdoorAmbient.count,
    walkMetres: arrived.walkCamera.metres, reducedMotionHeld: true, reusedArcadeRoof: true, savedFacadeFinish: 'iris', refurbishedRevision: edited.revision }
}

export async function verifyForum({ evaluate, cdp, waitFor, evidence }) {
  const button = (scope, label) => `[...document.querySelectorAll(${JSON.stringify(scope)})].find(item => item.textContent === ${JSON.stringify(label)})`
  const click = locator => evaluate(`(${sceneControl(locator)}).click()`)
  const screenshot = async name => writeFile(join(evidence, name), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  const stats = `JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}')`
  const state = (description, criteria) => waitFor(description, () => evaluate(`(() => {
    const map = ${stats}; return (${criteria}) && map;
  })()`), 50_000)
  const select = (locator, value) => evaluate(`(() => {
    const input = (${sceneControl(locator)}); input.value = ${JSON.stringify(value)}; input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  const form = `document.querySelector('form[aria-label="Create a world"]')`
  const newWorld = button('.organization-heading button', 'New world')
  await waitFor('the packaged Worlds tab', () => evaluate(`!!window.merocosm?.world && !!document.querySelector('button[aria-label="Worlds"]')`))
  await click(`document.querySelector('button[aria-label="Worlds"]')`)
  await waitFor('the new world control', () => evaluate(`!!(${newWorld})`))
  await click(newWorld)
  await waitFor('the Forum appears in the world starter list', () => evaluate(`!!(${form})?.querySelector('option[value="forum"]')`))
  await select(`(${form}).querySelector('select')`, 'forum')
  await waitFor('the Forum displays its assembly hall thumbnail', () => evaluate(`(${form}).querySelector('img').naturalWidth === 360 &&
    (${form}).querySelector('input').value === 'LUMA Forum'`))
  await click(`(${form}).querySelector('button[type="submit"]')`)
  const initial = await state('four composed facades, connecting paths, and garden animations appear',
    'map.nodes === 4 && map.campusConnections === 3 && map.modularBatches > 0 && map.pollinators > 0 && map.siteWaterFinishes > 0 && map.renewables?.windCount === 1')
  await click(button('.organization-map-controls button', 'Fit this view'))
  await screenshot('forum-worlds.png')
  const weather = `document.querySelector('select[aria-label="Campus weather"]')`
  const lighting = `document.querySelector('select[aria-label="Campus lighting"]')`
  const shade = await state('both articulated canopies and side screens are tilted for daylight',
    'map.forumShade?.canopies === 2 && map.forumShade.screens === 2 && map.forumShade.aperture === .42 && map.siteLighting?.fixtures >= 4')
  await select(weather, 'rain')
  await select(lighting, 'blue-hour')
  await state('rain keeps the canopies closed at blue hour', 'map.forumShade?.mode === "rain" && map.forumShade.aperture === 0')
  await select(weather, 'clear')
  const openSky = await state('the louvered roof and screens open at dusk and the garden lights come on',
    'map.forumShade?.mode === "open-sky" && map.forumShade.aperture > .97 && map.siteLighting?.active >= 4')
  await screenshot('forum-open-sky.png')
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await select(weather, 'rain')
  await state('reduced motion settles the shade court in the rain position',
    'matchMedia("(prefers-reduced-motion: reduce)").matches && map.forumShade?.aperture === 0')
  await select(weather, 'clear')
  await select(lighting, 'daylight')
  await state('the Forum is back in its daylight position', 'map.forumShade?.aperture === .42')
  await cdp('Emulation.setEmulatedMedia', { features: [] })

  const worldSelect = `document.querySelector('.organization-heading select')`
  const id = await evaluate(`(${worldSelect}).value`)
  const read = `(async () => (await window.merocosm.society({ type: 'read', id: ${JSON.stringify(id)} })).society)()`
  const saved = await evaluate(read)
  assert.equal(saved.revision, 0)
  assert.deepEqual(saved.nodes.slice(1).map(node => node.appearance.asset).sort(), [...forumFacadeIds].sort())
  const walk = button('.walkway-tour button', 'Preview walk')
  await waitFor('the promenade is available as a walking route', () => evaluate(`(${walk})?.disabled === false`))
  await select(`document.querySelector('.walkway-tour select:has(option[value="luma-guide"])')`, 'luma-guide')
  await click(walk)
  await state('the guide walks the Forum promenade while the gardens move',
    'map.pedestrian?.character === "luma-guide" && map.pedestrian.motion === "Walk" && map.pedestrian.metres > 2 && map.pollinators > 0')
  await screenshot('forum-promenade.png')
  await click(button('.walkway-tour button', 'Close preview'))

  await click(`document.querySelector('[aria-label="Enter Canopy conservatory"]')`)
  await state('the conservatory opens into its furnished and animated lounge',
    'map.roomStyle === "habitat-conservatory" && map.roomAmbience?.fixtures === 1 && map.roomAmbience.elapsed > .25')
  assert.deepEqual(await evaluate(read), saved)
  await click(button('[aria-label="Organization path"] button', 'LUMA Forum'))

  const assembly = `[...document.querySelectorAll('.organization-places nav button')].find(item => item.firstChild?.textContent === 'Forum assembly hall')`
  await waitFor('the assembly hall can be selected outdoors', () => evaluate(`!!(${assembly})`))
  await click(assembly)
  const customize = button('.organization-toolbar button', 'Customize facade')
  const facade = 'document.querySelector("dialog:has(.luma-facade-editor)")'
  const preview = `(${facade})?.querySelector('[data-asset="luma/assembly-hall"]')`
  const module = label => `(${facade}).querySelector('select[aria-label="${label}"]')`
  const facadeButton = label => button('.luma-facade-actions button', label)
  await waitFor('the selected hall can be customized', () => evaluate(`(${customize})?.disabled === false`))
  const previous = await state('the assembly hall is displayed before editing', 'map.selected === "forum-assembly" && map.modularBatches > 0')
  await click(customize)
  await waitFor('the assembly hall opens as a 3D facade preview', () => evaluate(`!!${preview}`))
  await screenshot('assembly-hall-before.png')
  const edits = [
    { column: 0, level: 0, asset: 'luma/arcade-service-bay' },
    { column: 0, level: 'roof', asset: 'luma/forum-breeze-canopy' },
    { column: 1, level: 'roof', asset: 'luma/forum-meridian-dome' },
  ]
  const labels = ['Bay 1 ground floor', 'Bay 1 roof', 'Bay 2 roof']
  for (const [slot, label] of labels.entries()) await select(module(label), edits[slot].asset)
  await waitFor('compatible new modules load and the draft can be saved', () => evaluate(`!!${preview} &&
    !(${facadeButton('Save facade')}).disabled && ${labels.map((label, index) => `${module(label)}.value === "${edits[index].asset}"`).join(' && ')}`))
  assert.deepEqual(await evaluate(read), saved)
  await screenshot('assembly-hall-customizer.png')
  await click(facadeButton('Save facade'))
  const customized = await waitFor('the exact module changes persist on that one building', async () => {
    const graph = await evaluate(read)
    return graph.revision === saved.revision + 1 && graph
  })
  const configured = customized.nodes.find(node => node.id === 'forum-assembly')
  assert.deepEqual(configured.appearance.facadeModules, edits)
  assert.deepEqual(customized.nodes.filter(node => node.id !== configured.id), saved.nodes.filter(node => node.id !== configured.id))
  await state('the customized facade is drawn on the district map',
    `map.nodes === 4 && map.modularBatches > 0 && map.selected === "forum-assembly" && map.sceneBuilds > ${previous.sceneBuilds}`)
  await screenshot('assembly-hall-saved.png')
  await click(customize)
  await waitFor('the facade editor reopens with the saved modules', () => evaluate(`!!${preview} &&
    ${labels.map((label, index) => `${module(label)}.value === "${edits[index].asset}"`).join(' && ')}`))
  await click(facadeButton('Reset to preset'))
  assert.equal(await evaluate(`${module('Bay 1 roof')}.value`), 'luma/forum-garden-roof')
  await click(facadeButton('Cancel'))
  assert.deepEqual(await evaluate(read), customized)
  const gallery = await openAssetGallery({ evaluate, waitFor, button })
  await gallery.filter('layout')
  await gallery.choose('Forum shade court', 'forum-shade-court')
  const play = button('.luma-preview-controls button', 'Play motion')
  await waitFor('the full shade court offers its weather cycle', () =>
    evaluate(`!!(${play}) && document.querySelector('.luma-preview-canvas canvas')?.width > 300`))
  await evaluate(`new Promise(resolve => {
    const view = document.querySelector('.luma-preview-canvas');
    for (let i = 0; i < 2; i++) view.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }));
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  })`)
  if (process.env.MEROCOSM_FORUM_SHADE_MOVIE) await evaluate(`(() => {
    const stream = document.querySelector('.luma-preview-canvas canvas').captureStream(24);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 3500000 });
    const chunks = [];
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    recorder.onerror = event => { window.forumShadeRecordingError = event.error.message; };
    recorder.onstop = () => {
      stream.getTracks().forEach(track => track.stop());
      const reader = new FileReader();
      reader.onload = () => { window.forumShadeRecording = reader.result.split(',')[1]; };
      reader.onerror = () => { window.forumShadeRecordingError = reader.error.message; };
      reader.readAsDataURL(new Blob(chunks, { type: recorder.mimeType }));
    };
    recorder.start(200);
    setTimeout(() => recorder.stop(), 13700);
    return true;
  })()`)
  await click(play)
  await waitFor('the gallery plays the opening and closing sequence', () =>
    evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > 8.25`))
  await screenshot('forum-shade-gallery.png')
  if (process.env.MEROCOSM_FORUM_SHADE_MOVIE) {
    await waitFor('the Forum shade video is recorded', () => evaluate(`(() => {
      if (window.forumShadeRecordingError) throw new Error(window.forumShadeRecordingError);
      return !!window.forumShadeRecording;
    })()`))
    await writeFile(process.env.MEROCOSM_FORUM_SHADE_MOVIE, Buffer.from(await evaluate('window.forumShadeRecording'), 'base64'))
  }
  await gallery.filter('building')
  await gallery.choose('Meridian observatory', 'luma/meridian-observatory')
  await screenshot('meridian-observatory-gallery.png')
  await gallery.use('Use for Forum assembly hall')
  const edited = await waitFor('a Forum facade can be applied and saved from the library', async () => {
    const graph = await evaluate(read)
    return graph.nodes.find(node => node.id === 'forum-assembly').appearance.asset === 'luma/meridian-observatory' && graph
  })
  assert.equal(edited.revision, customized.revision + 1)
  assert.equal(edited.nodes.find(node => node.id === 'forum-assembly').appearance.facadeModules, undefined)

  const dense = 'forum-density-proof'
  const slots = facadeSlots('luma/assembly-hall')
  const configurations = Array.from({length:1024}, (_, index) => slots.flatMap(slot => {
    const asset = slot.choices[index % slot.choices.length]
    index = Math.floor(index / slot.choices.length)
    return asset === slot.asset ? [] : [{ column: slot.column, level: slot.level, asset }]
  }))
  assert.equal(new Set(configurations.map(modules => JSON.stringify(modules))).size, 1024)
  await evaluate(`window.merocosm.society({type:'create', society:{ version:1, id:${JSON.stringify(dense)}, name:'Shared facade density', revision:0,
    nodes:[{id:'root',kind:'community',name:'Shared facade density',budget:${JSON.stringify(saved.nodes[0].budget)},
      appearance:{landscape:'garden',layout:'district'}},
      ...${JSON.stringify(configurations)}.map((facadeModules,index) => ({id:'forum-density-'+(index+1),name:'Building '+(index+1),kind:'team',parentId:'root',
        position:{floor:0,x:(index%32)*17,z:Math.floor(index/32)*17},
        appearance:{asset:'luma/assembly-hall',facadeModules,rotation:Math.floor(index/8)%4}}))], links:[] }})`)
  await waitFor('the district with 1,024 different facade configurations is ready', () => evaluate(`!!(${worldSelect})?.querySelector('option[value="${dense}"]')`))
  await select(worldSelect, dense)
  const scale = await state('all facade configurations render with shared module batches',
    'map.nodes === 1024 && map.modularBatches > 0 && map.modularBatches < 130 && map.samples >= 90')
  await screenshot('custom-facade-density.png')
  return { shadeCanopies: shade.forumShade.canopies, shadeScreens: shade.forumShade.screens, openedAtDusk: openSky.forumShade.aperture > .97,
    starterBuildings: initial.nodes, paths: initial.campusConnections, pollinators: initial.pollinators,
    walked: true, conservatory: true, facadeEditSaved: true, distinctFacadeVariants: scale.nodes, overviewModuleBatches: scale.modularBatches,
    overviewFrameP95Ms: scale.frameP95Ms }
}

export async function verifyArcadeDistrict({ evaluate, cdp, waitFor, evidence }) {
  const button = (scope, label) => `[...document.querySelectorAll(${JSON.stringify(scope)})].find(item => item.textContent === ${JSON.stringify(label)})`
  const click = locator => evaluate(`(${locator}).click()`)
  const form = `document.querySelector('form[aria-label="Create a world"]')`
  const newWorld = button('.organization-heading button', 'New world')
  const fit = button('.organization-map-controls button', 'Fit this view')
  const screenshot = async name => writeFile(join(evidence, name), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  const stats = `JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}')`
  const state = (description, criteria) => waitFor(description, () => evaluate(`(() => {
    const map = ${stats}; return (${criteria}) && map;
  })()`), 45_000)
  const select = (locator, value) => evaluate(`(() => {
    const input = (${locator}); input.value = ${JSON.stringify(value)}; input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)

  await waitFor('the packaged Worlds tab', () => evaluate(`!!window.merocosm?.world && !!document.querySelector('button[aria-label="Worlds"]')`))
  await click(`document.querySelector('button[aria-label="Worlds"]')`)
  await waitFor('the new world control', () => evaluate(`!!(${newWorld})`))
  await click(newWorld)
  await waitFor('the Arcade District template is in Worlds', () => evaluate(`!!(${form})?.querySelector('option[value="arcade-district"]')`))
  await select(`(${form}).querySelector('select')`, 'arcade-district')
  await waitFor('the architectural preview thumbnail and name', () => evaluate(`(${form})?.querySelector('img')?.naturalWidth === 360 &&
    (${form}).querySelector('input').value === 'LUMA Arcade District'`))
  await click(`(${form}).querySelector('button[type="submit"]')`)
  const district = await state('four modular buildings and three connecting garden paths render',
    'map.nodes === 4 && map.modularBatches > 0 && map.campusConnections === 3 && map.siteProps === 30 && map.renewables?.windCount === 1')
  await click(fit)
  await state('the planted district keeps its landscape motion', `map.siteMotion > ${district.siteMotion} + .3 && map.renewables?.rotorAngle > 0`)
  await screenshot('arcade-district-worlds.png')
  const id = await evaluate(`document.querySelector('.organization-heading select').value`)
  const readWorld = `(async () => (await window.merocosm.society({ type: 'read', id: ${JSON.stringify(id)} })).society)()`
  const saved = await evaluate(readWorld)
  assert.deepEqual(saved.nodes.slice(1).map(node => node.appearance.asset).sort(), [...arcadeFacadeIds].sort())
  assert.equal(saved.nodes.find(node => node.id === 'arcade-terraces').appearance.roomStyle, 'habitat-seed-lab')

  assert.equal(saved.nodes.find(node => node.id === 'arcade-workshop').appearance.roomStyle, 'habitat-maintenance')
  await click(`document.querySelector('[aria-label="Enter Switchback workshop"]')`)
  await state('the fitted maintenance bay runs its authored fixture',
    'map.roomStyle === "habitat-maintenance" && map.architectureAssets >= 9 && map.roomAmbience?.fixtures === 1 && map.roomAmbience.elapsed > .9')
  await click(fit)
  await screenshot('rotor-maintenance-workshop.png')
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await evaluate('new Promise(resolve => setTimeout(resolve, 400))')
  const held = await evaluate(`(${stats}).roomAmbience.elapsed`)
  await evaluate('new Promise(resolve => setTimeout(resolve, 500))')
  assert.equal(await evaluate(`(${stats}).roomAmbience.elapsed`), held)
  await cdp('Emulation.setEmulatedMedia', { features: [] })
  await state('the same fixture resumes from its held pose', `map.roomAmbience?.elapsed > ${held} + .3`)

  const maintenance = await openAssetGallery({ evaluate, waitFor, button })
  await maintenance.filter('furnishing')
  await maintenance.choose('Rotor wash cabinet', 'luma/rotor-wash-cabinet')
  await maintenance.choose('Acoustic workshop screen', 'luma/acoustic-workshop-screen')
  await maintenance.choose('Rotor balancing cell', 'luma/rotor-balancing-cell')
  const playRotor = button('.luma-preview-controls button', 'Play motion')
  await waitFor('the individual balancer exposes the Blender clip', () => evaluate(`!!(${playRotor})`))
  await click(playRotor)
  await waitFor('the standalone rotor transfer plays in the gallery', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > 2.42`))
  await screenshot('rotor-balancing-gallery.png')
  await click(`document.querySelector('.modal[aria-label="LUMA asset library"] [aria-label="Close dialog"]')`)
  assert.deepEqual(await evaluate(readWorld), saved)
  await click(button('[aria-label="Organization path"] button', 'LUMA Arcade District'))
  const enterSunroom = `document.querySelector('[aria-label="Enter Cedar sunroom"]')`
  await waitFor('the arcade is open again', () => evaluate(`!!(${enterSunroom})`))
  await click(enterSunroom)
  await state('the sunroom uses the furnished conservatory interior', 'map.roomStyle === "habitat-conservatory" && map.roomAmbience?.fixtures === 1')
  await click(button('[aria-label="Organization path"] button', 'LUMA Arcade District'))
  const terraces = `document.querySelector('[aria-label="Enter Meadow garden terraces"]')`
  await waitFor('the seedling lab is available from the district', () => evaluate(`!!(${terraces})`))
  await click(terraces)
  const garden = await state('both plant fixtures run beside the two cultivation stations',
    'map.roomStyle === "habitat-seed-lab" && map.crewConsoles === 2 && map.roomAmbience?.fixtures === 2 && map.roomAmbience.elapsed > 1.6')
  await click(fit)
  await screenshot('seedling-lab-worlds.png')
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await evaluate('new Promise(resolve => setTimeout(resolve, 450))')
  const seedlingHeld = await evaluate(`(${stats}).roomAmbience.elapsed`)
  await evaluate('new Promise(resolve => setTimeout(resolve, 500))')
  assert.equal(await evaluate(`(${stats}).roomAmbience.elapsed`), seedlingHeld)
  await cdp('Emulation.setEmulatedMedia', { features: [] })
  await state('the room animation resumes from its paused position', `map.roomAmbience?.elapsed > ${seedlingHeld} + .4`)
  const seedlingGallery = await openAssetGallery({ evaluate, waitFor, button })
  await seedlingGallery.filter('furnishing')
  for (const [name, asset, clipTime, movie] of [
    ['Seedling propagation wheel', 'luma/seedling-propagator', 1.8, process.env.MEROCOSM_PROPAGATION_WHEEL_MOVIE],
    ['Seedling inspection bench', 'luma/seedling-inspection-bench', 3.4, process.env.MEROCOSM_SEEDLING_BENCH_MOVIE],
  ]) {
    const play = button('.luma-preview-controls button', 'Play motion')
    await seedlingGallery.choose(name, asset)
    await waitFor(name + ' exposes its Blender action', () => evaluate(`!!(${play}) && document.querySelector('.luma-preview-canvas canvas')?.width > 300`))
    await evaluate(`new Promise(resolve => {
      const view = document.querySelector('.luma-preview-canvas');
      for (const key of ['+', '+']) view.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      requestAnimationFrame(() => requestAnimationFrame(resolve));
    })`)
    await click(play)
    await waitFor(name + ' moves in the interactive gallery', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > ${clipTime}`))
    await screenshot(asset.split('/')[1] + '-gallery.png')
    if (movie) {
      const video = await evaluate(`new Promise((resolve, reject) => {
        const stream = document.querySelector('.luma-preview-canvas canvas').captureStream(24);
        const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 3500000 });
        const chunks = [];
        recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
        recorder.onerror = event => reject(event.error);
        recorder.onstop = () => {
          stream.getTracks().forEach(track => track.stop());
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result.split(',')[1]);
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(new Blob(chunks, { type:recorder.mimeType }));
        };
        recorder.start(200);
        setTimeout(() => recorder.stop(), ${asset === 'luma/seedling-propagator' ? 8000 : 10200});
      })`)
      await writeFile(movie, Buffer.from(video, 'base64'))
    }
  }
  await click(`document.querySelector('.modal[aria-label="LUMA asset library"] [aria-label="Close dialog"]')`)
  assert.deepEqual(await evaluate(readWorld), saved)
  await click(button('[aria-label="Organization path"] button', 'LUMA Arcade District'))
  const sunroom = `[...document.querySelectorAll('.organization-places nav button')].find(item => item.firstChild?.textContent === 'Cedar sunroom')`
  await waitFor('the original four buildings are back on the map', () => evaluate(`!!(${sunroom})`))
  await click(sunroom)
  const gallery = await openAssetGallery({ evaluate, waitFor, button })
  await gallery.filter('building')
  await gallery.choose('Skybridge studios', 'luma/skybridge-studios')
  await screenshot('skybridge-studios-gallery.png')
  await gallery.use('Use for Cedar sunroom')
  await waitFor('the facade composition is saved to the real place', () => evaluate(`(async () => (${readWorld}).then(graph =>
    graph.nodes.find(node => node.id === 'arcade-sunroom').appearance.asset === 'luma/skybridge-studios'))()`))

  const denseId = 'arcade-density-check'
  await evaluate(`window.merocosm.society({type:'create', society:{ version:1, id:${JSON.stringify(denseId)}, name:'Arcade density check', revision:0,
    nodes:[{id:'root',kind:'community',name:'Arcade density check',budget:${JSON.stringify(saved.nodes[0].budget)},
      appearance:{landscape:'garden',layout:'district'}},
      ...Array.from({length:1024}, (_,index) => ({id:'arcade-building-'+(index+1),name:'Building '+(index+1),kind:'team',parentId:'root',
        position:{floor:0,x:(index%32)*17,z:Math.floor(index/32)*17}, appearance:{asset:${JSON.stringify(arcadeFacadeIds)}[index%${arcadeFacadeIds.length}],rotation:0}}))], links:[] }})`)
  const worldList = `document.querySelector('.organization-heading select')`
  await waitFor('the prepared 1,024-building district is available', () => evaluate(`!!(${worldList})?.querySelector('option[value="${denseId}"]')`))
  await select(worldList, denseId)
  const dense = await state('all 1,024 buildings load with shared overview module batches',
    'map.nodes === 1024 && map.modularBatches > 0 && map.modularBatches <= 64 && map.samples >= 90')
  await screenshot('arcade-density-overview.png')
  return { starterBuildings: 4, gardenPaths: district.campusConnections, detailedModuleBatches: district.modularBatches,
    seedlingFixtures: garden.roomAmbience.fixtures, cultivationStations: garden.crewConsoles, seedlingReducedMotionHeld: true,
    maintenanceFixture: true, reducedMotionHeld: true, galleryMotion: true, facadeEditSaved: true, denseBuildings: dense.nodes,
    overviewModuleBatches: dense.modularBatches, frameP95Ms: dense.frameP95Ms }
}

export async function verifyPublishedAssets({ evaluate, cdp, waitFor, evidence }) {
  const button = (scope, label) => `[...document.querySelectorAll(${JSON.stringify(scope)})].find(item => item.textContent === ${JSON.stringify(label)})`
  const click = locator => evaluate(`(${locator}).click()`)
  const screenshot = async name => writeFile(join(evidence, name), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  const stats = `JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}')`
  await waitFor('the packaged Worlds tab', () => evaluate(`!!window.merocosm?.world && !!document.querySelector('button[aria-label="Worlds"]')`))
  const created = await evaluate(`window.merocosm.world({ type: 'createWorld', requestId: crypto.randomUUID(), name: 'Field service pack' })`)
  await click(`document.querySelector('button[aria-label="Worlds"]')`)
  await waitFor('the field service world', () => evaluate(`document.querySelector('.organization-heading h1')?.textContent === 'Field service pack'`))
  const read = `window.merocosm.society({ type: 'read', id: ${JSON.stringify(created.snapshot.worldId)} })`
  await evaluate(`(async () => {
    const { society } = await ${read};
    await window.merocosm.society({ type: 'edit', id: society.id, revision: society.revision, operations: [{
      type: 'putNode', node: { id: 'field-studio', parentId: society.nodes.find(node => !node.parentId).id,
        name: 'Field calibration studio', kind: 'office', appearance: { roomStyle: 'habitat-review' }, position: { x: 8, z: -8, floor: 0 } }
    }] });
  })()`)

  let gallery = await openAssetGallery({ evaluate, waitFor, button })
  await gallery.filter('prop')
  await gallery.choose('Field service terminal', 'luma/field-service-terminal')
  await screenshot('field-terminal-gallery.png')
  await gallery.use('Place outdoors')
  await waitFor('the terminal coordinates open', () => evaluate(`(() => {
    const coordinates = document.querySelector('.site-placement-status details');
    if (!coordinates) return false;
    coordinates.open = true;
    return true;
  })()`))
  await click(button('.site-coordinates button', 'Place here'))
  await waitFor('the outdoor terminal renders in the draft', () => evaluate(`(${stats}).siteProps === 1`))
  await click(button('.site-kit-editor footer button', 'Save outdoor layout'))
  await waitFor('the outdoor terminal remains after saving', () => evaluate(`!document.querySelector('.site-kit-editor') && (${stats}).siteProps === 1`))
  const enter = `document.querySelector('[aria-label="Enter Field calibration studio"]')`
  await waitFor('the calibration studio is in the district', () => evaluate(`!!(${enter})`))
  await click(enter)

  gallery = await openAssetGallery({ evaluate, waitFor, button })
  await gallery.filter('furnishing')
  await gallery.choose('Sample case shelf', 'luma/sample-case-shelf')
  await gallery.choose('Lens calibration carousel', 'luma/lens-carousel')
  const play = button('.luma-preview-controls button', 'Play motion')
  await waitFor('the authored carousel clip is ready to play', () => evaluate(`!!(${play})`))
  await click(play)
  await waitFor('the standalone preview advances through the clip', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > .7`))
  await screenshot('lens-carousel-gallery.png')
  if (process.env.MEROCOSM_FIELD_SERVICE_MOVIE) {
    const video = await evaluate(`new Promise((resolve, reject) => {
      const stream = document.querySelector('.luma-preview-canvas canvas').captureStream(30);
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 3200000 });
      const chunks = [];
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(new Blob(chunks, { type: 'video/webm' }));
      };
      recorder.onerror = event => reject(event.error);
      recorder.start();
      setTimeout(() => recorder.stop(), 6500);
    })`)
    await writeFile(join(evidence, 'lens-indexing.webm'), Buffer.from(video, 'base64'))
  }
  await gallery.use('Add to room')
  await waitFor('the same published thumbnails load in the room editor', () => evaluate(`['Lens calibration carousel', 'Sample case shelf'].every(name =>
    document.querySelector('.room-furnishing-editor [aria-label="Add ' + name + '"] img')?.naturalWidth === 360)`))
  await click(`document.querySelector('.room-furnishing-editor [aria-label="Add Sample case shelf"]')`)
  await click(button('.room-furnishing-editor footer button', 'Save furnishings'))
  await waitFor('the saved carousel animates in the empty room', () => evaluate(`(${stats}).roomAmbience?.fixtures === 1 && (${stats}).roomAmbience.elapsed > .4`))
  await screenshot('field-service-room.png')
  const { society } = await evaluate(read)
  const sites = society.nodes.flatMap(node => node.appearance?.sites ?? [])
  assert.deepEqual(sites.flatMap(site => site.items.map(item => item.asset)), ['luma/field-service-terminal'])
  const room = society.nodes.find(node => node.id === 'field-studio').appearance.furnishings[0]
  assert.deepEqual(room.items.map(item => item.asset), ['luma/lens-carousel', 'luma/sample-case-shelf'])
  return { savedOutdoor: 1, savedFurnishings: room.items.length, animatedFixtures: 1, galleryMotion: true, savedRevision: society.revision }
}

export async function verifyConservatory({ evaluate, cdp, waitFor, evidence }) {
  const button = (selector, label) => `[...document.querySelectorAll(${JSON.stringify(selector)})].find(item => item.textContent === ${JSON.stringify(label)})`
  const click = locator => evaluate(`(${locator}).click()`)
  const screenshot = async name => writeFile(join(evidence, name), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  const stats = `JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}')`
  const state = (description, criteria) => waitFor(description, () => evaluate(`(() => {
    const map = ${stats}; return (${criteria}) && map;
  })()`))
  const worldTab = `document.querySelector('button[aria-label="Worlds"]')`
  const enter = `document.querySelector('[aria-label="Enter Cedar commons"]')`
  await waitFor('the packaged Worlds tab', () => evaluate(`!!(${worldTab}) && !!window.merocosm?.world`))
  const created = await evaluate(`window.merocosm.world({ type: 'createWorld', requestId: crypto.randomUUID(), name: 'LUMA Living Campus', template: 'living-campus' })`)
  await click(worldTab)
  await waitFor('the campus includes Cedar commons', () => evaluate(`!!(${enter})`))
  const read = `(async () => (await window.merocosm.society({ type: 'read', id: ${JSON.stringify(created.snapshot.worldId)} })).society)()`
  const original = await evaluate(read)
  assert.equal(original.nodes.find(node => node.id === 'commons').appearance.roomStyle, 'habitat-conservatory')
  await click(enter)
  await state('the room and one animated mobile render while the conservatory is empty',
    `map.roomStyle === 'habitat-conservatory' && map.architectureAssets >= 10 && map.roomAmbience?.fixtures === 1 && map.roomAmbience.elapsed > .3`)
  await click(button('.organization-map-controls button', 'Fit this view'))
  await screenshot('conservatory-worlds.png')
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await evaluate('new Promise(resolve => setTimeout(resolve, 700))')
  const held = await evaluate(`(${stats}).roomAmbience.elapsed`)
  await evaluate('new Promise(resolve => setTimeout(resolve, 700))')
  assert.equal(await evaluate(`(${stats}).roomAmbience.elapsed`), held)
  await cdp('Emulation.setEmulatedMedia', { features: [] })
  await state('the same animation clock resumes', `map.roomAmbience?.elapsed > ${held} + .25`)
  assert.deepEqual(await evaluate(read), original)

  const gallery = await openAssetGallery({ evaluate, waitFor, button })
  await gallery.filter('furnishing')
  await gallery.choose('Canopy mobile', 'luma/canopy-mobile')
  const play = button('.luma-preview-controls button', 'Play motion')
  await waitFor('the authored mobile clip is ready to play', () => evaluate(`!!(${play})`))
  await click(play)
  await waitFor('the mobile moves in its standalone preview', () => evaluate(`Number(document.querySelector('.luma-preview-canvas')?.dataset.motionSeconds) > .35`))
  await screenshot('canopy-mobile-gallery.png')
  await gallery.use('Add to room')
  await waitFor('the room draft offers the whole conservatory kit', () => evaluate(`['Curved banquette', 'Limestone reading table',
    'Tea service bar', 'Ash reed screen', 'Canopy mobile', 'Woven reading rug'].every(name =>
      document.querySelector('.room-furnishing-editor [aria-label="Add ' + name + '"] img')?.naturalWidth === 360)`))
  await click(button('.room-furnishing-editor footer button', 'Save furnishings'))
  await state('the added copy animates independently alongside the preset mobile', 'map.roomAmbience?.fixtures === 2 && map.roomAmbience.elapsed > .25')
  const saved = await evaluate(read)
  const commons = saved.nodes.find(node => node.id === 'commons')
  assert.equal(commons.appearance.roomStyle, 'habitat-conservatory')
  assert.equal(commons.appearance.furnishings[0].includePreset, true)
  assert.deepEqual(commons.appearance.furnishings[0].items.map(item => item.asset), ['luma/canopy-mobile'])
  assert.equal(saved.revision, original.revision + 1)
  return { preset: commons.appearance.roomStyle, reducedMotionHeld: true, galleryMotion: true, animatedFixtures: 2, savedRevision: saved.revision }
}

export async function verifyRoomFurnishings({ evaluate, cdp, waitFor, evidence }) {
  await waitFor('the desktop workbench', () => evaluate(`!!window.merocosm?.world && !!document.querySelector('button[aria-label="Worlds"]')`))
  const world = await evaluate(`window.merocosm.world({ type: 'createWorld', requestId: crypto.randomUUID(), name: 'Furnishing workshop' })`)
  await evaluate(`document.querySelector('button[aria-label="Worlds"]').click()`)
  await waitFor('the furnishing workshop World', () => evaluate(`document.querySelector('.organization-heading h1')?.textContent === 'Furnishing workshop'`))
  const screenshot = async name => writeFile(join(evidence, name), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  const readRoomWorld = `window.merocosm.society({ type: 'read', id: ${JSON.stringify(world.snapshot.worldId)} })`
  await evaluate(`(async () => {
    const { society } = await ${readRoomWorld};
    await window.merocosm.society({ type: 'edit', id: society.id, revision: society.revision, operations: [{
      type: 'putNode', node: { id: 'furnishing-studio', parentId: society.nodes.find(node => !node.parentId).id,
        name: 'Optics studio', kind: 'office', appearance: { roomStyle: 'habitat-review' }, position: { x: 0, z: 26, floor: 0 } }
    }] });
  })()`)
  await waitFor('the saved optics studio in Places and people here', () => evaluate(`!!document.querySelector('[aria-label="Enter Optics studio"]')`))
  await evaluate(`document.querySelector('[aria-label="Enter Optics studio"]').click()`)
  const furnish = `[...document.querySelectorAll('.organization-toolbar button')].find(button => button.textContent === 'Furnish room')`
  const openEditor = () => evaluate(`(${sceneControl(furnish)}).click()`)
  await waitFor('the native room toolbar', () => evaluate(`[...document.querySelectorAll('.organization-toolbar button')].some(button => button.textContent === 'Furnish room' && !button.disabled)`))
  await openEditor()
  await waitFor('the original Blender thumbnail to load in the native catalog', () => evaluate(`document.querySelector('[aria-label="Add Optics station"] img')?.naturalWidth === 360`))
  await waitFor('the bundled workshop assets in the furnishing catalog', () => evaluate(`['Drone inspection bench', 'Drone component wall', 'Drone service trolley']
    .every(name => document.querySelector('[aria-label="Add ' + name + '"] img')?.naturalWidth === 360)`))
  await evaluate(`(() => {
    const editor = document.querySelector('.room-furnishing-editor');
    editor.querySelector('input[type="checkbox"]').click();
    editor.querySelector('[aria-label="Add Optics station"]').click();
  })()`)
  await waitFor('the placed mesh and its transform controls', () => evaluate(`(() => {
    const map = document.querySelector('.organization-map'), stats = JSON.parse(map?.dataset.renderStats ?? '{}');
    return stats.architectureAssets === 3 && !map.querySelector('[role="status"]') && !!document.querySelector('.room-furnishing-transform select');
  })()`))
  const location = await evaluate(`(() => {
    document.querySelector('.organization-map-controls button').click();
    [...document.querySelectorAll('.room-furnishing-placement button')].find(button => button.textContent === 'Place on floor').click();
    const rect = document.querySelector('.organization-map canvas').getBoundingClientRect();
    return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
  })()`)
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', ...location, button: 'left', buttons: 1, clickCount: 1 })
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', ...location, button: 'left', buttons: 0, clickCount: 1 })
  await waitFor('clicking the floor to move the optics station', () => evaluate(`!document.querySelector('.room-furnishing-hint') && Number(document.querySelectorAll('.room-furnishing-transform input[type="number"]')[1].value) !== 2.8`))
  await evaluate(`(() => {
    const panel = document.querySelector('.room-furnishing-transform');
    const turn = panel.querySelector('select');
    turn.value = '1';
    turn.dispatchEvent(new Event('change', { bubbles: true }));
    const scale = panel.querySelector('input[type="range"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(scale, '1.25');
    scale.dispatchEvent(new Event('input', { bubbles: true }));
  })()`)
  await waitFor('the new scale in the editor', () => evaluate(`document.querySelector('.room-furnishing-transform output')?.textContent === '125%'`))
  await screenshot('furnishing-editor.png')
  await evaluate(`document.querySelector('.room-furnishing-editor footer button').click()`)
  await waitFor('the saved optical station to expose its authored work controls', () => evaluate(`(() => {
    const stats = JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}');
    return !document.querySelector('.room-furnishing-editor') && stats.crewConsoles === 1;
  })()`))
  const savedRoom = await evaluate(`(async () => (await ${readRoomWorld}).society.nodes.find(node => node.id === 'furnishing-studio').appearance.furnishings[0])()`)
  assert.equal(savedRoom.includePreset, false)
  assert.equal(savedRoom.items.length, 1)
  assert.equal(savedRoom.items[0].asset, 'luma/optics-station')
  assert.equal(savedRoom.items[0].rotation, 1)
  assert.equal(savedRoom.items[0].scale, 1.25)
  assert.notEqual(savedRoom.items[0].z, 2.8)
  await openEditor()
  await waitFor('reopening the saved placement', () => evaluate(`document.querySelector('.room-furnishing-transform output')?.textContent === '125%'`))
  await evaluate(`[...document.querySelectorAll('.room-furnishing-placement button')].find(button => button.textContent === 'Remove furnishing').click()`)
  await evaluate(`[...document.querySelectorAll('.room-furnishing-editor footer button')].find(button => button.textContent === 'Cancel').click()`)
  assert.deepEqual(await evaluate(`(async () => (await ${readRoomWorld}).society.nodes.find(node => node.id === 'furnishing-studio').appearance.furnishings[0])()`), savedRoom)
  const outdoor = await verifyOutdoorKit({ evaluate, cdp, waitFor, screenshot, readRoomWorld })
  return { room: 'Optics studio', saved: savedRoom, nativeFloorPlacement: true, outdoor }
}

async function verifyOutdoorKit({ evaluate, cdp, waitFor, screenshot, readRoomWorld }) {
  const click = (selector, text) => evaluate(`(() => {
    const item = [...document.querySelectorAll(${JSON.stringify(selector)})].find(button => button.textContent === ${JSON.stringify(text)});
    if (!item || item.disabled) return false;
    item.click(); return true;
  })()`)
  const rendered = `JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats ?? '{}')`
  const list = [
    ['Field power bank', 'luma/field-power-bank'], ['Water recovery module', 'luma/water-recovery', -4, 12],
    ['Spare-parts locker', 'luma/spares-locker', -8, 20], ['Mesh relay mast', 'luma/mesh-relay-mast', 5, 23],
    ['Field rest shelter', 'luma/field-rest-shelter', 6, 16], ['Campus status pylon', 'luma/campus-status-pylon', 3, 11],
  ]
  const rootWorld = `(${readRoomWorld}).then(({ society }) => society.nodes.find(node => !node.parentId))`
  await click('[aria-label="Organization path"] button', 'Furnishing workshop')
  await waitFor('the outdoor kit in the district toolbar', () => click('.organization-toolbar button', 'Outdoor kit'))
  await waitFor('each Blender layout thumbnail', () => evaluate(`(${JSON.stringify(sitePresetIds.map(id => sitePresets[id].name))}).every(name =>
    document.querySelector('.site-kit-editor [aria-label="Choose ' + name + '"] img')?.naturalWidth === 360)`))
  assert(await click('.site-kit-library-toggle button', 'Individual props'))
  await waitFor('all six original Blender thumbnails', () => evaluate(`(${JSON.stringify(list.map(asset => asset[0]))}).every(name =>
    document.querySelector('.site-kit-editor [aria-label="Choose ' + name + '"] img')?.naturalWidth === 360)`))
  const before = await evaluate(rendered)
  const choose = name => evaluate(`document.querySelector(${JSON.stringify('.site-kit-editor [aria-label="Choose ' + name + '"]')}).click()`)
  const coordinates = (x, z) => evaluate(`(() => {
    const details = document.querySelector('.site-placement-status details');
    details.open = true;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    for (const [input, number] of [...details.querySelectorAll('input')].map((input, i) => [input, ${JSON.stringify([x, z])}[i]])) {
      setter.call(input, String(number)); input.dispatchEvent(new Event('input', { bubbles: true }));
    }
  })()`)
  await choose(list[0][0])
  const point = await evaluate(`(() => {
    const rect = document.querySelector('.organization-map canvas').getBoundingClientRect();
    return { x: Math.round(rect.left + rect.width * .5), y: Math.round(rect.top + rect.height * .62) };
  })()`)
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', buttons: 1, clickCount: 1 })
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', buttons: 0, clickCount: 1 })
  await waitFor('the first outdoor asset placed by clicking the map', () => evaluate(`(${rendered}).siteProps === 1`))
  for (const [name, , x, z] of list.slice(1)) {
    await choose(name)
    await coordinates(x, z)
    assert(await click('.site-coordinates button', 'Place here'))
  }
  assert(await click('.site-placement-status button', 'Stop placing'))
  await evaluate(`(() => {
    const select = document.querySelector('.site-kit-editor .room-furnishing-transform select');
    select.value = '1'; select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  await waitFor('all six props drawn by the original WebGL renderer', () => evaluate(`(() => {
    const stats = ${rendered};
    return stats.siteProps === 6 && stats.sitePropDraws > 0 && stats.rendererGeneration === ${JSON.stringify(before.rendererGeneration)};
  })()`))
  assert.equal(await evaluate(`(async () => (await ${rootWorld}).appearance?.sites ?? null)()`), null, 'a draft is local until saved')
  assert(await click('.organization-map-controls button', 'Fit this view'))
  await screenshot('outdoor-kit-editor.png')
  assert(await click('.site-kit-editor footer button', 'Save outdoor layout'))
  await waitFor('the saved outdoor site remains visible after closing the editor', () => evaluate(`!document.querySelector('.site-kit-editor') && (${rendered}).siteProps === 6`))
  const saved = await evaluate(`(async () => (await ${rootWorld}).appearance.sites[0])()`)
  assert.equal(saved.floor, 0)
  assert.deepEqual(saved.items.map(item => item.asset), list.map(asset => asset[1]))
  assert.deepEqual(saved.items.slice(1).map(({ x, z }) => [x, z]), list.slice(1).map(([, , x, z]) => [x, z]))
  assert.equal(saved.items.at(-1).rotation, 1)
  assert.equal(await evaluate(`(async () => (await ${readRoomWorld}).society.nodes.length)()`), 2, 'scenery adds no organizational definitions')
  await screenshot('outdoor-kit-saved.png')
  assert(await click('.organization-toolbar button', 'Outdoor kit'))
  assert(await click('.site-kit-editor .room-furnishing-placement button', 'Remove prop'))
  assert(await click('.site-kit-editor footer button', 'Cancel'))
  await waitFor('Cancel restores the saved assets', () => evaluate(`(${rendered}).siteProps === 6`))
  assert.deepEqual(await evaluate(`(async () => (await ${rootWorld}).appearance.sites[0])()`), saved)
  assert(await click('.organization-toolbar button', 'Outdoor kit'))
  await choose(sitePresets['field-service-court'].name)
  await evaluate(`(() => {
    const orientation = document.querySelector('.site-placement-status select');
    orientation.value = '1'; orientation.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  await coordinates(9999, 15)
  assert(await click('.site-coordinates button', 'Place here'))
  await waitFor('an out-of-bounds layout is refused as a whole', () => evaluate(`
    document.querySelector('.site-placement-status [role="alert"]')?.textContent.includes('beyond the map boundary')
    && (${rendered}).siteProps === 6`))
  await coordinates(16, 15)
  assert(await click('.site-coordinates button', 'Place here'))
  const court = sitePresets['field-service-court'].items
  const countWithCourt = 6 + court.length
  await waitFor('the complete rotated court is drawn in its draft', () => evaluate(`(${rendered}).siteProps === ${countWithCourt}`))
  await choose(sitePresets['trail-waystation'].name)
  assert(await click('.organization-map-controls button', 'Fit this view'))
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point, buttons: 0 })
  await screenshot('courtyard-layout-editor.png')
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', buttons: 1, clickCount: 1 })
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', buttons: 0, clickCount: 1 })
  const trail = sitePresets['trail-waystation'].items
  const total = countWithCourt + trail.length
  await waitFor('clicking the map places every waystation prop', () => evaluate(`(${rendered}).siteProps === ${total}`))
  assert.deepEqual(await evaluate(`(async () => (await ${rootWorld}).appearance.sites[0])()`), saved)
  assert(await click('.site-kit-editor footer button', 'Save outdoor layout'))
  await waitFor('both saved layouts render after the editor closes', () => evaluate(`!document.querySelector('.site-kit-editor') && (${rendered}).siteProps === ${total}`))
  const expanded = await evaluate(`(async () => (await ${rootWorld}).appearance.sites[0])()`)
  assert.deepEqual(expanded.items.slice(0, 6), saved.items)
  assert.deepEqual(expanded.items.slice(6, countWithCourt).map(({ id, ...item }) => item),
    court.map(({ asset, x, z, rotation }) => ({ asset, x: 16 + z, z: 15 - x, rotation: (rotation + 1) % 4 })))
  const trailItems = expanded.items.slice(countWithCourt)
  assert.deepEqual(trailItems.map(item => item.asset), trail.map(item => item.asset))
  assert.equal(new Set(expanded.items.map(item => item.id)).size, total)
  assert.equal((await evaluate(rendered)).rendererGeneration, before.rendererGeneration)
  await screenshot('courtyard-layout-saved.png')
  return { saved, nativeMapPlacement: true, rendererRetained: true, savedLayoutPresets: ['field-service-court', 'trail-waystation'], totalProps: total }
}
