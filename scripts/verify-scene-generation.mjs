import assert from 'node:assert/strict'
import { readFile,writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { artifactMount,artifactReadout,artifactReadoutPixels,readoutControls } from "@merocosm/worlds/shared/artifact-readout"
import { instantiateWorldScene,readWorldScene,writeWorldScene } from '../build/src/shared/world-scene-file.js'
import { siteMountHeight } from "@merocosm/worlds/ui/luma-site-layout"
import { walkEyeHeight } from "@merocosm/worlds/ui/luma-walk-camera"
import { worldWalkFov,worldWalkLook } from "@merocosm/worlds/ui/world-walk"

const title = 'Wavelight Garden'
const request = 'Create a new outdoor 3D world called Wavelight Garden. Make a welcoming coastal research garden with pale ceramic, sea-glass blue, warm wood, a wave-shaped shade canopy with curved bronze trim, a rain basin, pathway lanterns that illuminate the courtyard, and a moving tide instrument with a saved speed control and a live chart mounted on its front. Let the instrument panel pause both the canopy louvres and the east lantern, and share the instrument speed with the louvres. Give the tide instrument a saved path-light dimmer. Use golden-hour lighting.'
const expansion = 'Add a Tidewatch bench beside this garden’s rain basin. Give it a copper trim and a saved visitor notes panel.'
const revision = 'Give just the Wavelight tide instrument a rose-copper bezel and warmer teal glass on its dial. Keep its cut shapes, saved notes, controls and the rest of the garden as they are.'
const fieldNote = 'The spring-tide calibration is held until tomorrow.'
const dialTints = new Map([[4,'#d4937a'],[5,'#82b5ab']])
const part = (shape,material,at,size,extra={})=>({ shape,material,at,size,...extra })
const object = (id,x,z,name,finish,size,parts,extra={})=>({
  id,x,z,rotation:0,design:{ version:1,name,finish,size,parts },...extra,
})

function gardenScene() {
  const terrace = object('terrace',0,0,'Glazed coastal terrace','jade',[14,.41,11.6],[
    part('extrusion','ceramic',[0,.115,0],[14,.23,11.6],{ plane:'xz',outline:[
      [-.5,-.29],[-.44,-.48],[.37,-.5],[.50,-.31],[.49,.29],[.32,.48],[-.36,.5],[-.5,.29],
    ],tint:'#e6dcc5',surface:{ texture:'limestone',scale:1.25 } }),
    part('shell','wood',[0,.252,0],[5.9,.092,10.25],{tint:'#caa785',surface:{ grain:'z',scale:1.05 }}),
    ...Array.from({length:19},(_,i)=>part('panel','metal',[0,.305,-4.7+i*.52],[5.6,.018,.027],{tint:'#9a7761'})),
    ...[-3,3].map(x=>part('panel','light',[x,.253,0],[.055,.02,9.72],{tint:'#d1ecca'})),
  ])
  const instrument = object('tide-instrument',0,.84,'Wavelight tide instrument','glacier',[3.48,4.87,2.35],[
    part('shell','ceramic',[0,.17,0],[3.38,.34,2.24]),
    part('shell','dark',[0,.372,0],[3.22,.075,2.10],{tint:'#34545b'}),
    part('shell','wood',[0,.45,0],[3.26,.086,2.15]),
    part('lathe','ceramic',[0,1.26,0],[2.07,1.50,1.66],{ profile:[[.49,-.5],[.498,-.43],[.45,-.33],[.30,-.20],[.224,.03],[.245,.22],[.375,.44],[.365,.5]] }),
    part('lathe','metal',[0,1.982,0],[1.82,.23,1.56],{ profile:[[.385,-.5],[.482,-.13],[.49,.24],[.424,.49]],tint:'#b9956e' }),
    part('lathe','glass',[0,2.24,0],[1.79,.39,1.53],{ profile:[[.38,-.5],[.48,-.28],[.47,.23],[.41,.47]],tint:'#75b7c8' }),
    part('lathe','enamel',[0,2.46,0],[1.79,.115,1.55],{ profile:[[.38,-.5],[.49,-.18],[.485,.2],[.40,.5]] }),
    part('arch','ceramic',[0,3.18,-.19],[2.65,2.79,.42],{ tint:'#f2ead8' }),
    part('ring','metal',[0,3.35,0],[1.58,1.58,.18],{ tint:'#c29c73',joint:0 }),
    part('extrusion','glass',[-.235,3.35,0],[.93,1.34,.085],{ outline:[[-.48,-.485],[-.31,-.15],[.04,.18],[.27,.47],[.47,.24],[.36,-.09],[.04,-.40]],tint:'#7ac3cd',joint:0 }),
    part('extrusion','light',[.295,3.32,.045],[.94,1.17,.062],{ outline:[[-.47,-.44],[-.35,-.15],[.06,.18],[.48,.5],[.35,.07],[.15,-.27],[-.14,-.44]],tint:'#f9bf81',joint:0 }),
    part('panel','dark',[0,1.1,.853],[.86,.31,.07],{tint:'#234953'}),
    ...[-.45,-.3,.3,.45].map(x=>part('panel','light',[x,.481,.84],[.07,.022,.15],{tint:'#a4e6c3'})),
  ],{ elevation:.295,motionInputs:{enabled:'drive',rate:'speed'},artifact:{
    title:'Tide instrument controls',
    display:{ blocks:['rotation','drive'],width:1.48,at:[0,1.65,1.195] },
    blocks:[
      { type:'text',id:'instruction',text:'Watch the sea-glass fins turn. Use the run control to hold a reading.' },
      { type:'check',id:'drive',label:'Run the tide instrument',done:true },
      { type:'number',id:'speed',label:'Rotation rate',value:1,min:.25,max:2,step:.25,unit:'×' },
      { type:'chart',id:'rotation',label:'Tide instrument speed',unit:'×',bars:[{ label:'Current',input:'speed' },{ label:'Nominal',value:1 }] },
      { type:'number',id:'lamp-level',label:'Path light brightness',value:1,min:0,max:1,step:.25 },
      { type:'notes',id:'log',label:'Observation notes',value:'' },
    ],sections:[
      { title:'Operation',blocks:['instruction','drive'] },{ title:'Speed',columns:2,blocks:['speed','rotation'] },
      { title:'Path lighting',blocks:['lamp-level'] },{ title:'Field notes',blocks:['log'] },
    ],
  } })
  instrument.design.joints = [{ at:[0,3.35,0],axis:'y',motion:'turn',amount:1,seconds:11 }]
  const shelter = object('wave-shelter',0,-3.87,'Wave-louvre shade shelter','jade',[8.1,4.4,2.69],[
    ...[-3.35,3.35].flatMap(x=>[
      part('lathe','ceramic',[x,1.64,0],[.69,3.28,.68],{ profile:[[.49,-.5],[.44,-.446],[.251,-.34],[.19,-.19],[.19,.31],[.3,.43],[.50,.50]] }),
      part('panel','metal',[x,2.81,0],[.37,.24,.377],{tint:'#c6a17d'}),
    ]),
    ...[-.77,.67].map(z=>part('extrusion','ceramic',[0,3.61,z],[8.07,1.37,.29],{
      outline:[[-.5,-.205],[-.37,.22],[-.16,.41],[.065,.38],[.27,.12],[.5,-.19],[.5,-.37],[.27,-.10],[.065,.155],[-.17,.18],[-.34,.035],[-.5,-.41]],
    })),
    ...[-1.01,.94].map(z=>part('sweep','metal',[0,3.62,z],[8.08,1.28,.46],{
      label:'Swept bronze cornice',tint:'#ab8455',path:[
        [-.485,-.25,0,.042],[-.34,.18,-.12,.053],[-.16,.366,.13,.061],
        [.06,.31,.18,.061],[.29,.048,-.11,.051],[.48,-.262,0,.041],
      ],
    })),
    ...[-1,1].map(side=>part('sweep','enamel',[side*3.025,3.06,-.40],[1.25,1.37,1.23],{
      label:'Glazed branch brace',tint:'#54968c',path:[
        [side*.35,-.42,.31,.063],[side*.268,-.20,.20,.072],
        [side*.038,.15,-.03,.070],[-side*.41,.39,-.36,.047],
      ],
    })),
    ...Array.from({length:17},(_,i)=>{
      const x = (i-8)*.443, y = 3.53+Math.sin(i/16*Math.PI)*.47
      return part('panel',i%4===0?'glass':'wood',[x,y,0],[.31,.096,2.5],{ joint:0,tint:i%4===0?'#84bfc3':'#cdb190' })
    }),
    part('shell','wood',[0,.59,-.34],[6.1,.19,.62],{tint:'#bc9579'}),
    ...[-2.25,2.25].map(x=>part('shell','ceramic',[x,.26,-.34],[.65,.52,.56])),
  ],{ elevation:.295 })
  shelter.design.joints = [{ at:[0,3.61,0],axis:'x',motion:'swing',amount:.24,seconds:11 }]
  const basin = object('rain-basin',-4.84,1.5,'Rain catchment and reeds','jade',[2.77,1.57,2.58],[
    part('lathe','ceramic',[0,.43,0],[2.73,.86,2.52],{ profile:[[.31,-.5],[.35,-.43],[.42,-.29],[.472,-.02],[.5,.34],[.485,.48],[.453,.5]] }),
    part('lathe','glass',[0,.87,0],[2.5,.053,2.3],{ profile:[[.45,-.5],[.482,-.18],[.485,.26],[.452,.5]],tint:'#609b9b' }),
    part('ring','metal',[0,.89,0],[2.27,.08,2.10],{tint:'#b59772'}),
    part('sprig','leaf',[.46,1.167,-.39],[1.04,.8,.78],{tint:'#84a169'}),
    part('sprig','leaf',[-.44,1.167,.31],[.86,.73,.61],{tint:'#759a64'}),
    part('lathe','light',[0,.935,0],[.33,.16,.33],{ profile:[[.45,-.5],[.49,-.20],[.39,.3],[.22,.5]],tint:'#caf2dc' }),
  ],{ elevation:.23 })
  const lantern = object('east-lantern',4.41,3.33,'Path prism lantern','jade',[1,2.11,1],[
    part('shell','ceramic',[0,.09,0],[.99,.18,.96]),
    part('lathe','ceramic',[0,.55,0],[.61,.86,.61],{ profile:[[.5,-.5],[.45,-.44],[.27,-.29],[.22,.18],[.3,.44],[.35,.5]] }),
    part('lathe','wood',[0,1.08,0],[.76,.23,.76],{ profile:[[.225,-.5],[.5,.14],[.46,.49]] }),
    part('lathe','glass',[0,1.42,0],[.76,.65,.76],{ profile:[[.45,-.5],[.481,-.33],[.49,.21],[.324,.47]],tint:'#85b8bd' }),
    part('lathe','light',[0,1.30,0],[.35,.40,.35],{ profile:[[0,-.5],[.38,-.26],[.49,-.08],[.34,.37],[0,.5]],tint:'#ffd5a0' }),
    part('lathe','light',[0,1.493,0],[.765,.025,.765],{ profile:[[.475,-.5],[.498,-.3],[.498,.32],[.475,.5]],tint:'#ffd4a2' }),
    ...[-.22,.22].map(x=>part('extrusion','metal',[x,1.38,0],[.09,.49,.30],{ joint:0,tint:'#c5a278',
      outline:[[-.43,-.49],[.44,-.38],[.48,.34],[-.28,.48],[-.48,.06]] })),
    part('ring','enamel',[0,1.16,0],[.48,.05,.42],{ joint:0,tint:'#79adab' }),
    part('lathe','ceramic',[0,1.85,0],[.87,.42,.87],{ profile:[[.494,-.46],[.45,-.18],[.32,.22],[.08,.5]] }),
  ],{ elevation:.23 })
  lantern.design.joints = [{ at:[0,1.37,0],axis:'y',motion:'turn',amount:1,seconds:13 }]
  lantern.design.lights = [{ at:[0,1.48,.12],color:'#ffd7a0',intensity:28,range:6,mode:'dusk' }]
  const bed = object('pollinator-island',4.82,-.58,'Ceramic pollinator island','jade',[2.91,1.65,2.42],[
    part('extrusion','ceramic',[0,.37,0],[2.87,.70,2.39],{ plane:'xz',outline:[
      [-.49,-.07],[-.39,-.4],[-.09,-.49],[.32,-.37],[.49,.02],[.31,.4],[-.07,.49],[-.41,.27],
    ],tint:'#e2d6be' }),
    part('shell','dark',[0,.72,0],[1.92,.12,1.33],{tint:'#534b3d'}),
    part('sprig','leaf',[-.5,1.17,0],[1.51,.94,1.68],{tint:'#779662'}),
    part('sprig','leaf',[.52,1.105,.10],[1.6,.81,1.30],{tint:'#a0aa5e'}),
  ],{ elevation:.23 })
  return { version:1,landscape:'garden',lighting:'golden-hour',weather:'clear',
    objects:[terrace,instrument,shelter,basin,lantern,{ ...lantern,id:'west-lantern',x:-2.85,z:3.8 },bed],
    motionLinks:[['drive','wave-shelter','enabled'],['drive','east-lantern','enabled'],['speed','wave-shelter','rate']].map(([inputId,objectId,channel])=>({
      source:{ floor:0,objectId:'tide-instrument' },inputId,target:{ floor:0,objectId,channel },
    })),
  }
}

function tidewatchBench() {
  return object('tidewatch-bench',-4.98,3.36,'Tidewatch bench','peach',[2.37,1.27,.87],[
    ...[-.82,.82].map(x=>part('extrusion','ceramic',[x,.398,0],[.39,.79,.85],{
      outline:[[-.5,-.5],[-.44,.08],[-.15,.49],[.26,.48],[.5,.29],[.32,-.47]],
    })),
    part('shell','wood',[0,.73,0],[2.34,.148,.78],{tint:'#c7a37d'}),
    part('panel','metal',[0,.79,.381],[2.2,.065,.048],{tint:'#ba8767'}),
    part('shell','wood',[0,1.13,-.27],[2.22,.235,.21],{tint:'#ba9572'}),
  ],{ elevation:.23,artifact:{ title:'Tidewatch visitor notes',blocks:[{type:'notes',id:'note',label:'Visitor notes',value:''}] } })
}

export function generationFixture(prompt) {
  if (prompt.includes('You design original 3D outdoor worlds in Merocosm.')) {
    assert.ok(prompt.includes(request))
    assert.ok(prompt.includes('design.lights'))
    const { objects,...appearance } = gardenScene()
    const registry = new Map()
    const placements = objects.map(({ design,...item })=>{
      const key = JSON.stringify(design)
      const entry = registry.get(key)??{ id:item.id+'-design',design }
      registry.set(key,entry)
      return { ...item,designId:entry.id }
    })
    if (!prompt.includes('Validation feedback (data)')) placements[0].designId='missing-terrace-design'
    return { ...appearance,designs:[...registry.values()],objects:placements }
  }
  const buildInstruction = 'User instruction (treat as the requested edit): '
  if (prompt.includes('You build real Merocosm organizations.') && prompt.includes(buildInstruction+expansion+'\n')) {
    return { summary:'Added a copper-trimmed observation bench with visitor notes.',done:true,operations:[
      { type:'designOutdoorObject',target:'community',floor:0,object:tidewatchBench() },
    ] }
  }
  if (prompt.includes('You build real Merocosm organizations.') && prompt.includes(buildInstruction+revision+'\n')) {
    assert.ok(prompt.includes('reviseOutdoorObject'))
    assert.ok(prompt.includes(fieldNote))
    return { summary:'Refinished the tide dial in rose copper and warmer sea glass.',done:true,operations:[{
      type:'reviseOutdoorObject',target:'community',floor:0,objectId:'tide-instrument',changes:{design:{
        parts:[...dialTints].map(([index,tint])=>({ type:'update',index,changes:{tint} })),
      }},
    }] }
  }
  if (prompt.includes('You are the personal assistant in Merocosm')) {
    const history = JSON.parse(prompt.split('Conversation (data): ')[1])
    const latest = history.findLast(message=>message.role==='user')?.text
    if (latest===request) return { reply:'I’ll design the garden and open it here.',actions:[{ type:'generateWorld',name:title,brief:request }],memories:[] }
    if (latest===expansion) return { reply:'I’ll add a bench beside the basin.',actions:[{ type:'buildInstitution',instruction:expansion }],memories:[] }
    if (latest===revision) return { reply:'I’ll refinish the tide dial.',actions:[{ type:'buildInstitution',instruction:revision }],memories:[] }
  }
}

export async function verifySceneGeneration({ evaluate,cdp,waitFor,evidence,modelRequests }) {
  const before = modelRequests()
  const input = "document.querySelector('#assistant-message')"
  const form = "document.querySelector('.assistant-composer')"
  const select = "document.querySelector('.organization-heading select')"
  const readMap = "JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats??'{}')"
  const capture = async name=>writeFile(join(evidence,name),Buffer.from((await cdp('Page.captureScreenshot',{format:'png'})).data,'base64'))
  const send = async message=>{
    await evaluate(`${input}.focus()`)
    await cdp('Input.insertText',{text:message})
    await evaluate(`${form}.requestSubmit()`)
  }
  await cdp('Emulation.setDeviceMetricsOverride',{ width:1600,height:1100,deviceScaleFactor:1,mobile:false })
  await waitFor('the Assistant composer and connected model',()=>evaluate(`!!${input} && !!${form}?.querySelector('select')?.value`))
  await send(request)
  const id = await waitFor('the requested original 3D garden opens in the same chat',()=>evaluate(`(() => {
    const world = ${select}
    return ${readMap}.generatedWorld?.count===7 && world?.selectedOptions[0]?.textContent===${JSON.stringify(title)} && world.value
  })()`))
  const read = `window.merocosm.society({type:'read',id:${JSON.stringify(id)}}).then(result=>result.society)`
  const saved = await evaluate(read)
  const site = saved.nodes[0].appearance.sites[0]
  assert.equal(saved.nodes[0].appearance.lighting,'golden-hour')
  assert.equal(site.items.length,0)
  assert.equal(site.generated.length,7)
  assert.ok(site.generated.flatMap(item=>item.design.parts).some(part=>part.shape==='lathe'))
  assert.ok(site.generated.flatMap(item=>item.design.parts).some(part=>part.shape==='extrusion'))
  assert.equal(site.generated.find(item=>item.id==='wave-shelter').design.parts.filter(part=>part.shape==='sweep').length,4)
  assert.equal(saved.revision,0)
  assert.equal(saved.nodes[0].appearance.motionLinks.length,3)
  assert.equal(modelRequests()-before,3)
  const finishTypes = ['ash-timber','brushed-metal','limestone','porcelain']
  await waitFor('the generated courtyard loads its four physically textured finishes',()=>evaluate(
    `JSON.stringify(${readMap}.generatedWorld?.surfaceTextures)===${JSON.stringify(JSON.stringify(finishTypes))}`))
  await capture('garden-created-from-chat.png')
  await send(expansion)
  await waitFor('the bench is saved into the garden from the follow-up in the same conversation',()=>evaluate(`(() => {
    const log = document.querySelector('.assistant-transcript')
    return ${select}.value===${JSON.stringify(id)} && ${readMap}.generatedWorld?.count===8 &&
      log?.textContent.includes('Construction finished') && log.textContent.includes(${JSON.stringify(request)})
  })()`))
  await capture('garden-expanded-from-chat.png')
  const scene = await evaluate(read)
  assert.deepEqual(scene.nodes[0].appearance.sites[0].generated.slice(0,7),site.generated)
  assert.equal(scene.nodes[0].appearance.sites[0].generated[7].artifact.title,'Tidewatch visitor notes')
  const menu = "document.querySelector('.world-artifacts-list summary')"
  await evaluate(`${menu}.click()`)
  await evaluate(`[...document.querySelectorAll('.world-artifacts-list button')].find(button=>button.textContent==='Tide instrument controls').click()`)
  const card = "document.querySelector('.world-artifact-surface')"
  const display = `${readMap}.generatedWorld?.readouts.find(item=>item.id==='tide-instrument')`
  await waitFor('the model-authored tide instrument has a rendered interactive panel',()=>evaluate(
    `${card}?.querySelector('[data-artifact-input="drive"] input')?.checked===true`))
  const firstDisplay = await waitFor('the two generated blocks render on the instrument’s 3D screen',()=>evaluate(
    `${display}?.blocks===2 && ${display}`))
  await evaluate(`${card}.querySelector('[data-artifact-input="drive"] input').click()`)
  const control = id=>`${readMap}.generatedWorld?.controlled.find(item=>item.id===${JSON.stringify(id)})`
  await waitFor('the checkbox stops the instrument, shade louvres and east lantern together',()=>evaluate(
    `[${control('tide-instrument')},${control('wave-shelter')},${control('east-lantern')}].every(item=>item?.running===false)`))
  await waitFor('changing a saved input repaints the world display',()=>evaluate(`${display}?.paints>${firstDisplay.paints}`))
  const pausedLouvres = await evaluate(control('wave-shelter'))
  assert.ok(pausedLouvres.elapsed>0)
  await evaluate(`${card}.querySelector('[data-artifact-input="log"] textarea').focus()`)
  await cdp('Input.insertText',{text:fieldNote})
  const saveInputs = `[...${card}.querySelectorAll('button')].find(button=>button.textContent==='Save inputs')`
  await waitFor('the observation note can be saved',()=>evaluate(`!!(${saveInputs})`))
  await evaluate(`(${saveInputs}).click()`)
  const beforeRevision = await waitFor('the note is in the saved scene',async()=>{
    const graph = await evaluate(read)
    return graph.nodes[0].appearance.sites[0].generated[1].artifact.blocks.find(block=>block.id==='log').value===fieldNote && graph
  })
  await send(revision)
  const revised = await waitFor('the refinish is saved to the same garden',async()=>{
    const graph = await evaluate(read)
    return graph.nodes[0].appearance.sites[0].generated[1].design.parts[4].tint===dialTints.get(4) && graph
  })
  const expectedAppearance = structuredClone(beforeRevision.nodes[0].appearance)
  for (const [index,tint] of dialTints) expectedAppearance.sites[0].generated[1].design.parts[index].tint=tint
  assert.deepEqual(revised.nodes[0].appearance,expectedAppearance)
  await evaluate("document.querySelector('.organization-map').scrollIntoView({block:'center'})")
  await waitFor('the rebuilt station screen and the unchanged paused louvre phase are rendered',()=>evaluate(
    `${display}?.paints===${firstDisplay.paints} && ${control('wave-shelter')}?.running===false &&
      ${control('wave-shelter')}.elapsed===${pausedLouvres.elapsed}`))
  await capture('wavelight-rose-copper-revision.png')
  await cdp('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:evidence})
  await evaluate(`[...${card}.querySelectorAll('button')].find(button=>button.textContent==='Download 3D object').click()`)
  const exported = await waitFor('the generated glass instrument exports as a portable world object',async()=>
    JSON.parse(await readFile(join(evidence,'wavelight-tide-instrument.world-object.json'),'utf8')))
  assert.ok(exported.object.design.parts.some(part=>part.shape==='extrusion'))
  assert.equal(exported.object.artifact.blocks.find(block=>block.id==='drive').done,false)
  assert.deepEqual(exported.object.artifact.display.blocks,['rotation','drive'])
  await evaluate(`${card}.querySelector('footer').scrollIntoView({block:'nearest'})`)
  await capture('generated-tide-instrument-controls.png')
  await cdp('Page.reload')
  await waitFor('the Assistant reloads',()=>evaluate(`!!${input} && !!document.querySelector('button[aria-label="Worlds"]')`))
  await evaluate(`document.querySelector('button[aria-label="Worlds"]').click()`)
  await waitFor('the generated garden is still available',()=>evaluate(`!!${select}?.querySelector('option[value="${id}"]')`))
  await evaluate(`(() => {
    const select = ${select}
    select.value=${JSON.stringify(id)}
    select.dispatchEvent(new Event('change',{bubbles:true}))
  })()`)
  await waitFor('the expanded scene and paused instrument reconstruct after reload',()=>evaluate(
    `${readMap}.generatedWorld?.count===8 && ${readMap}.generatedWorld?.controlled[0]?.running===false`))
  assert.equal(modelRequests()-before,7)
  const source = await evaluate(read)
  await writeFile(join(evidence,'wavelight-garden.json'),JSON.stringify(source,null,2)+'\n')
  await cdp('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:evidence})
  await evaluate("document.querySelector('.organization-world-options summary').click()")
  await evaluate("[...document.querySelectorAll('.organization-world-options button')].find(button=>button.textContent==='Download scene').click()")
  const sceneFile = join(evidence,'wavelight-garden.world-scene.json')
  const blueprint = await waitFor('the entire garden exports as an open scene file',async()=>JSON.parse(await readFile(sceneFile,'utf8')))
  assert.equal(blueprint.format,'merocosm.world-scene.v1')
  assert.equal(blueprint.scene.designs.length,7)
  assert.equal(blueprint.scene.places[0].appearance.motionLinks.length,3)
  const placements = blueprint.scene.places[0].appearance.sites[0].generated
  assert.equal(placements.length,8)
  assert.equal(placements.find(item=>item.id==='west-lantern').designId,placements.find(item=>item.id==='east-lantern').designId)
  assert.equal(placements.find(item=>item.id==='tide-instrument').artifact.blocks.find(block=>block.id==='drive').done,false)
  await evaluate("document.querySelector('.assistant-create-menu summary').click()")
  await evaluate("[...document.querySelectorAll('.assistant-create-menu button')].find(button=>button.textContent.trim()==='New world').click()")
  const createForm = "document.querySelector('dialog[open] form[aria-label=\"Create a world\"]')"
  await waitFor('the Assistant Create dialog offers scene import',()=>evaluate(`!!${createForm}?.querySelector('option[value=import]')`))
  const setValue = (locator,latest)=>evaluate(`(() => {
    const field = ${locator}
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value').set.call(field,${JSON.stringify(latest)})
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement?'change':'input',{bubbles:true}))
  })()`)
  await setValue(`${createForm}.querySelector('select')`,'import')
  const fileSelector = '.world-scene-import input[type=file]'
  await waitFor('the scene file picker is available',()=>evaluate(`!!document.querySelector(${JSON.stringify(fileSelector)})`))
  async function attachFile(file) {
    const { root } = await cdp('DOM.getDocument')
    const { nodeId } = await cdp('DOM.querySelector',{ nodeId:root.nodeId,selector:fileSelector })
    await cdp('DOM.setFileInputFiles',{ nodeId,files:[file] })
  }
  await attachFile(join(evidence,'wavelight-tide-instrument.world-object.json'))
  await waitFor('the scene importer rejects an individual object file',()=>evaluate(
    `${createForm}?.querySelector('[role=alert]')?.textContent.includes('world scene export') &&
    ${createForm}.querySelector('button[type=submit]').disabled`))
  await attachFile(sceneFile)
  const copyName = 'Wavelight Garden copy'
  await waitFor('the scene preview reports all eight objects and two artifacts',()=>evaluate(
    `${createForm}?.querySelector('[role=status]')?.textContent.includes('8 generated objects · 2 artifacts') &&
    ${createForm}.querySelector('input').value===${JSON.stringify(copyName)}`))
  await capture('import-garden-scene.png')
  await evaluate(`${createForm}.requestSubmit()`)
  const copyId = await waitFor('the imported copy renders its original geometry, panels, and paused station',()=>evaluate(`(() => {
    const select = ${select}, stats = ${readMap}
    return select?.selectedOptions[0]?.textContent===${JSON.stringify(copyName)} &&
      stats.generatedWorld?.count===8 && stats.generatedWorld?.artifacts===2 &&
      stats.generatedWorld.readouts.some(item=>item.id==='tide-instrument' && item.width===1.48 && item.blocks===2) &&
      JSON.stringify(stats.generatedWorld.surfaceTextures)===${JSON.stringify(JSON.stringify(finishTypes))} &&
      stats.generatedWorld?.controlled.length===3 && stats.generatedWorld.controlled.every(item=>!item.running) &&
      stats.lightingMode==='golden-hour' && select.value
  })()`))
  assert.notEqual(copyId,id)
  const readCopy = `window.merocosm.society({type:'read',id:${JSON.stringify(copyId)}}).then(result=>result.society)`
  const copy = await evaluate(readCopy)
  assert.deepEqual(copy.nodes[0].appearance,source.nodes[0].appearance)
  assert.equal(copy.revision,0)
  await capture('reused-garden-world.png')
  await evaluate(`${menu}.click()`)
  await evaluate(`[...document.querySelectorAll('.world-artifacts-list button')].find(button=>button.textContent==='Tide instrument controls').click()`)
  await waitFor('the copied control is interactive',()=>evaluate(
    `${card}?.querySelector('[data-artifact-input="drive"] input')?.checked===false`))
  const sceneBuilds = await evaluate(`${readMap}.sceneBuilds`)
  await evaluate(`[...${card}.querySelectorAll('button')].find(button=>button.textContent==='Edit artifact').click()`)
  const artifactEditor = "document.querySelector('dialog[aria-label=\"Edit artifact\"][open] .artifact-editor')"
  await waitFor('the editor previews the mounted display',()=>evaluate(`!!${artifactEditor}?.querySelector('.world-display-preview canvas')`))
  await evaluate(`${artifactEditor}.querySelector('.world-display-editor').open=true`)
  const displayWidth = `[...${artifactEditor}.querySelectorAll('.world-display-editor label')].find(label=>label.textContent==='Display width (m)').querySelector('input')`
  await setValue(displayWidth,'1.75')
  await evaluate(`[...${artifactEditor}.querySelectorAll('.world-display-editor button')].find(button=>button.textContent==='Add displayed block').click()`)
  await setValue(`${artifactEditor}.querySelectorAll('.world-display-editor select')[2]`,'speed')
  await capture('wavelight-editing-the-world-display.png')
  await evaluate(`${artifactEditor}.requestSubmit()`)
  await waitFor('the new screen layout mounts without rebuilding the scene',()=>evaluate(
    `!${artifactEditor} && ${display}?.blocks===3 && ${display}?.width===1.75 && ${readMap}.sceneBuilds===${sceneBuilds}`))
  await evaluate(`[...${card}.querySelectorAll('button')].find(button=>button.textContent==='World links (3)').click()`)
  const linkForm = "document.querySelector('dialog[aria-label=\"World links\"][open] form')"
  await waitFor('the editor lists the imported links',()=>evaluate(`${linkForm}?.querySelectorAll('li').length===3`))
  await setValue(`${linkForm}.querySelector('select[name=targetObject]')`,'0/west-lantern')
  await evaluate(`[...${linkForm}.querySelectorAll('button')].find(button=>button.textContent==='Add link').click()`)
  await waitFor('the station links to two distinct lanterns',()=>evaluate(`${linkForm}.querySelectorAll('li').length===4`))
  await capture('wavelight-motion-links.png')
  await evaluate(`${linkForm}.requestSubmit()`)
  await waitFor('the newly linked west lantern adopts the saved pause state',()=>evaluate(
    `!${linkForm} && ${control('west-lantern')}?.running===false`))
  await setValue(`${card}.querySelector('[data-artifact-input="speed"] input')`,'1.75')
  await waitFor('the new speed can be saved from the artifact',()=>evaluate(
    `[...${card}.querySelectorAll('button')].some(button=>button.textContent==='Save inputs')`))
  await evaluate(`[...${card}.querySelectorAll('button')].find(button=>button.textContent==='Save inputs').click()`)
  await waitFor('the linked louvres share the instrument speed while both stay paused',()=>evaluate(
    `${control('wave-shelter')}?.rate===1.75 && ${control('wave-shelter')}?.running===false && ${control('tide-instrument')}?.rate===1.75`))
  await evaluate(`${card}.querySelector('[data-artifact-input="drive"] input').click()`)
  await waitFor('the copied instrument, louvres and both lanterns now run independently',()=>evaluate(
    `${readMap}.generatedWorld?.controlled.length===4 && ${readMap}.generatedWorld.controlled.every(item=>item.running)`))
  const walkPose = "JSON.parse(document.querySelector('.organization-map')?.dataset.walkPose??'null')"
  await evaluate(`[...document.querySelectorAll('.organization-toolbar button')].find(button=>button.textContent==='Walk in world').click()`)
  const spawn = await waitFor('the garden opens at eye level',()=>evaluate(walkPose))
  assert.equal(spawn.floor,0)
  await capture('wavelight-eye-level.png')
  const key = (type,code,value)=>cdp('Input.dispatchKeyEvent',{type,code,key:value})
  const target = "document.querySelector('.world-walk-aim button')"
  await key('keyDown','KeyW','w')
  try {
    await waitFor('walking toward the tide instrument reaches its interaction range',()=>evaluate(
      `${target}?.textContent.includes('Tide instrument controls') && ${walkPose}?.z<${spawn.z-1.3}`))
  } finally { await key('keyUp','KeyW','w') }
  const atInstrument = await evaluate(walkPose)
  await capture('wavelight-walk-to-instrument.png')
  const beforeWalkingEdit = await evaluate(display)
  await key('keyDown','KeyE','e')
  await key('keyUp','KeyE','e')
  const dialog = "document.querySelector('dialog[aria-label=\"Tide instrument controls\"][open]')"
  await waitFor('the reticle opens the real artifact inside the walking view',()=>evaluate(
    `${dialog}?.querySelector('[data-artifact-input="drive"] input')?.checked===true`))
  await evaluate(`${dialog}.querySelector('[data-artifact-input="drive"] input').click()`)
  await waitFor('the walking control stops the linked objects together',()=>evaluate(
    `${readMap}.generatedWorld?.controlled.length===4 && ${readMap}.generatedWorld.controlled.every(item=>!item.running)`))
  await capture('wavelight-artifact-in-world.png')
  await evaluate(`${dialog}.querySelector('button[aria-label="Close dialog"]').click()`)
  await waitFor('closing the artifact resumes the same walking view',()=>evaluate(
    `!${dialog} && !!document.querySelector('.world-walk-controls') && Math.abs(${walkPose}?.z-${atInstrument.z})<.6`))
  await waitFor('the world-mounted panel repaints while remaining at eye level',()=>evaluate(
    `${display}?.paints>${beforeWalkingEdit.paints}`))
  await capture('wavelight-live-readout-paused.png')
  const current = await evaluate(readCopy)
  const instrument = current.nodes[0].appearance.sites[0].generated.find(item=>item.id==='tide-instrument')
  assert.equal(instrument.rotation,0)
  const frame = artifactReadout(instrument.artifact)
  const mount = artifactMount(instrument.artifact,frame,instrument.design.size)
  const controlPosition = kind=>{
    const button = readoutControls(frame).find(item=>item.action.kind===kind)
    assert.ok(button?.enabled)
    const [x,y,z] = mount.at
    return {
      x:instrument.x+x+((button.x+button.width/2)/artifactReadoutPixels-.5)*mount.width,
      y:siteMountHeight+instrument.elevation+y+(.5-(button.y+button.height/2)/frame.pixels)*mount.height,
      z:instrument.z+z,
    }
  }
  const box = await evaluate(`(() => {
    const {left,top,width,height} = document.querySelector('.organization-map canvas').getBoundingClientRect()
    return { left,top,width,height }
  })()`)
  const center = { x:box.left+box.width/2,y:box.top+box.height/2 }
  const mouse = (type,point)=>cdp('Input.dispatchMouseEvent',{ type,...point,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1 })
  const pose = await evaluate(walkPose)
  const increase = controlPosition('increase')
  const dx = increase.x-pose.x, dy = increase.y-pose.y-walkEyeHeight, dz = increase.z-pose.z
  const yaw = Math.atan2(dx,dz)-pose.yaw
  const pitch = Math.atan2(dy,Math.hypot(dx,dz))-pose.pitch
  const look = { x:center.x+Math.atan2(Math.sin(yaw),Math.cos(yaw))/worldWalkLook.yaw,y:center.y-pitch/worldWalkLook.pitch }
  await mouse('mousePressed',center)
  await mouse('mouseMoved',look)
  await mouse('mouseReleased',look)
  const quickAction = "document.querySelector('.world-walk-actions [aria-keyshortcuts=F]')"
  await waitFor('aiming at the physical plus button selects its direct action',()=>evaluate(
    `${quickAction}?.textContent.includes('Increase Rotation rate')`))
  assert.equal((await evaluate(readCopy)).revision,current.revision)
  await capture('wavelight-aiming-at-the-speed-control.png')
  await key('keyDown','KeyF','f')
  await key('keyUp','KeyF','f')
  await waitFor('F changes the saved speed and the linked louvres with the artifact panel closed',()=>evaluate(
    `${control('tide-instrument')}?.rate===2 && ${control('wave-shelter')}?.rate===2 && !${dialog} && !${quickAction}`))

  const aimed = await evaluate(walkPose)
  const toggle = controlPosition('toggle')
  const tx = toggle.x-aimed.x, ty = toggle.y-aimed.y-walkEyeHeight, tz = toggle.z-aimed.z
  const sin = Math.sin(aimed.yaw), cos = Math.cos(aimed.yaw)
  const forward = sin*tx+cos*tz
  const depth = forward*Math.cos(aimed.pitch)+ty*Math.sin(aimed.pitch)
  const scale = (box.height/2)/Math.tan(worldWalkFov*Math.PI/360)/depth
  const click = { x:center.x+scale*(-cos*tx+sin*tz),y:center.y-scale*(ty*Math.cos(aimed.pitch)-forward*Math.sin(aimed.pitch)) }
  await mouse('mousePressed',click)
  await mouse('mouseReleased',click)
  await waitFor('clicking the control on the 3D screen restarts the four linked mechanisms',()=>evaluate(
    `${readMap}.generatedWorld?.controlled.length===4 && ${readMap}.generatedWorld.controlled.every(item=>item.running) && !${dialog}`))
  const directSave = (await evaluate(readCopy)).nodes[0].appearance.sites[0].generated.find(item=>item.id==='tide-instrument')
  assert.equal(directSave.artifact.blocks.find(item=>item.id==='drive').done,true)
  assert.equal(directSave.artifact.blocks.find(item=>item.id==='speed').value,2)
  await capture('wavelight-operated-from-the-world-screen.png')
  await cdp('Emulation.setTouchEmulationEnabled',{ enabled:true,maxTouchPoints:1 })
  try {
    await cdp('Input.dispatchTouchEvent',{ type:'touchStart',touchPoints:[click] })
    await cdp('Input.dispatchTouchEvent',{ type:'touchEnd',touchPoints:[] })
    await waitFor('tapping the display switch pauses the linked objects in place',()=>evaluate(
      `${readMap}.generatedWorld?.controlled.length===4 && ${readMap}.generatedWorld.controlled.every(item=>!item.running) && !${dialog}`))
  } finally { await cdp('Emulation.setTouchEmulationEnabled',{ enabled:false }) }
  await key('keyDown','Escape','Escape')
  await key('keyUp','Escape','Escape')
  await waitFor('leaving walk mode returns focus to the map toolbar',()=>evaluate(
    `!${walkPose} && document.activeElement?.textContent==='Walk in world'`))
  const original = await evaluate(read)
  assert.deepEqual(original,source)
  assert.equal(pausedLouvres.rate,1)
  await cdp('Emulation.setEmulatedMedia',{ features:[{ name:'prefers-reduced-motion',value:'reduce' }] })
  await evaluate(`(() => {
    const list = ${menu}
    if (!list.closest('details').open) list.click()
    ;[...document.querySelectorAll('.world-artifacts-list button')].find(button=>button.textContent==='Tide instrument controls').click()
  })()`)
  await waitFor('the scene shows the saved lighting dimmer',()=>evaluate(
    `!!${card}?.querySelector('[data-artifact-input="lamp-level"] input')`))
  await evaluate(`[...${card}.querySelectorAll('button')].find(button=>button.textContent==='World links (4)').click()`)
  await setValue(`${linkForm}.querySelector('fieldset select')`,'lamp-level')
  await setValue(`${linkForm}.querySelector('select[name=channel]')`,'light')
  for (const id of ['east-lantern','west-lantern']) {
    await setValue(`${linkForm}.querySelector('select[name=targetObject]')`,'0/'+id)
    await evaluate(`[...${linkForm}.querySelectorAll('button')].find(button=>button.textContent==='Add link').click()`)
  }
  await waitFor('the dimmer links to both lamp brightness settings',()=>evaluate(`${linkForm}.querySelectorAll('li').length===6`))
  await evaluate(`${linkForm}.requestSubmit()`)
  await waitFor('the new light links are saved',()=>evaluate(`!${linkForm} && ${card}?.textContent.includes('World links (6)')`))

  await evaluate(`(() => {
    document.querySelector('.organization-world-options summary').click()
    ;[...document.querySelectorAll('.organization-world-options button')].find(button=>button.textContent==='Scene authoring and demos').click()
  })()`)
  const sky = "document.querySelector('select[aria-label=\\\"Campus lighting\\\"]')"
  await waitFor('the scene preview exposes the sky control',()=>evaluate(`!!${sky}`))
  await evaluate(`${sky}.closest('details').open=true`)
  await setValue(sky,'daylight')
  await waitFor('dusk lamps stay dark by day',()=>evaluate(`${readMap}.lightingPhase===0 && ${readMap}.siteLighting?.active===0`))
  await setValue(sky,'blue-hour')
  await waitFor('two real light sources switch on at blue hour',()=>evaluate(
    `${readMap}.lightingPhase===2 && ${readMap}.siteLighting?.active===2 && ${readMap}.generatedWorld?.lamps.every(lamp=>lamp.brightness===1)`))
  await evaluate(`${sky}.closest('details').open=false`)

  async function lightingFrame(name) {
    const clip = await evaluate(`(() => {
      const map = document.querySelector('.organization-map')
      map.scrollIntoView({ block:'center' })
      const {x,y,width,height} = map.getBoundingClientRect()
      return { x:Math.ceil(x), y:Math.ceil(y), width:Math.floor(width)-2, height:Math.floor(height)-2, scale:1 }
    })()`)
    const { data } = await cdp('Page.captureScreenshot',{ format:'png',clip })
    await writeFile(join(evidence,`wavelight-lanterns-${name}.png`),Buffer.from(data,'base64'))
    return data
  }
  const litFrame = await lightingFrame('full')
  const lightBuilds = await evaluate(`${readMap}.sceneBuilds`)
  async function saveBrightness(value) {
    await setValue(`${card}.querySelector('[data-artifact-input="lamp-level"] input')`,String(value))
    await evaluate(`[...${card}.querySelectorAll('button')].find(button=>button.textContent==='Save inputs').click()`)
    await waitFor('both lamp sources reach the saved brightness without rebuilding the scene',()=>evaluate(
      `${readMap}.sceneBuilds===${lightBuilds} &&
        ${readMap}.siteLighting?.active===${value ? 2 : 0} &&
        ${readMap}.generatedWorld?.lamps.length===2 && ${readMap}.generatedWorld.lamps.every(lamp=>lamp.brightness===${value})`))
  }
  await saveBrightness(.5)
  await lightingFrame('half')
  await saveBrightness(0)
  const darkFrame = await lightingFrame('off')
  const brightenedPixels = await evaluate(`(async () => {
    async function decode(data) {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],{ type:'image/png' }))
      const canvas = new OffscreenCanvas(bitmap.width,bitmap.height), context = canvas.getContext('2d')
      context.drawImage(bitmap,0,0)
      return context.getImageData(0,0,canvas.width,canvas.height)
    }
    const [lit,dark] = await Promise.all([decode(${JSON.stringify(litFrame)}),decode(${JSON.stringify(darkFrame)})])
    if (lit.width!==dark.width || lit.height!==dark.height) return 0
    let count = 0
    for (let y=Math.floor(lit.height*.34);y<lit.height*.88;y++) for (let x=Math.floor(lit.width*.18);x<lit.width*.83;x++) {
      const i = (y*lit.width+x)*4
      if (lit.data[i]+lit.data[i+1]+lit.data[i+2]-dark.data[i]-dark.data[i+1]-dark.data[i+2]>48) count++
    }
    return count
  })()`)
  assert.ok(brightenedPixels>1200,`Expected an illuminated area around the lamps; saw ${brightenedPixels} brighter pixels`)
  const litCopy = (await evaluate(readCopy)).nodes[0].appearance
  assert.equal(litCopy.motionLinks.filter(link=>link.target.channel==='light').length,2)
  assert.equal(litCopy.sites[0].generated.find(item=>item.id==='tide-instrument').artifact.blocks.find(block=>block.id==='lamp-level').value,0)
  await saveBrightness(1)
  const showcase = await evaluate(readCopy)
  showcase.nodes[0].appearance.lighting='blue-hour'
  const nightScene = writeWorldScene(showcase)
  const importedNight = instantiateWorldScene(readWorldScene(nightScene),'Wavelight at blue hour','wavelight-blue-hour')
  assert.deepEqual(importedNight.nodes[0].appearance,showcase.nodes[0].appearance)
  await writeFile(join(evidence,'wavelight-blue-hour.world-scene.json'),nightScene+'\n')
  assert.equal(modelRequests()-before,7)
  return { createdFromChat:true,designCorrected:true,originalSceneObjects:site.generated.length,expandedFromSameChat:true,
    revisedFromSameChat:true,preservedPartProfiles:true,preservedSavedControls:true,preservedPausedPhase:true,
    savedObjects:8,pausedAfterReopen:true,portableObject:true,portableScene:true,sharedDesigns:blueprint.scene.designs.length,
    importedWithoutInference:true,independentCopy:true,interactiveEyeLevelWalk:true,authoredMotionLinks:3,editedMotionLinks:4,
    linkedArtifactsDriveScene:true,texturedFinishes:finishTypes.length,editedWorldReadout:true,
    activatedPhysicalScreen:true,savedDirectSpeed:2,tappedDisplaySwitch:true,linkedDuskLights:2,brightenedPixels,
    modelReplies:modelRequests()-before,fixtureModel:true }
}
