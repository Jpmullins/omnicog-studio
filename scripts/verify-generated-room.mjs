import assert from 'node:assert/strict'
import { readFile,writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { enableSceneTools } from './verify-world-work.mjs'
import { instantiateWorldScene,readWorldScene,sceneContents } from '../build/src/shared/world-scene-file.js'
import { roomFloorSurface } from "@merocosm/worlds/shared/generated-room"

const name = 'Juniper Optics Studio'
const request = 'Create Juniper Optics Studio, a welcoming indoor optics workshop in warm porcelain, ash and sea glass. Give it a custom animated prism instrument, a curved lamp, a wall of filter samples and a tool trolley. Leave a walking aisle and put saved scan controls, a dimmer, a live lamp reading and a notes panel on the instrument. Use an open layout with original furnishings.'
const note = 'Keep the amber sample mounted for the next session.'
const part = (shape,material,at,size,detail={})=>({shape,material,at,size,...detail})
const cream = '#eee3cc', jade = '#609b8b', copper = '#ba896a', ash = '#c3a081', glass = '#76b8b1'
const turnedBase = [[.41,-.5],[.5,-.42],[.39,-.33],[.225,-.13],[.24,.20],[.37,.38],[.42,.50]]

function studioPlan() {
  const bench = {
    version:1,name:'Juniper prism bench',finish:'jade',size:[3.56,2.45,1.40],
    joints:[{at:[0,1.73,-.23],axis:'y',motion:'turn',amount:1,seconds:8}],
    parts:[
      ...[-1.16,1.16].flatMap(x=>[
        part('lathe','ceramic',[x,.445,0],[.81,.89,.94],{profile:turnedBase,tint:cream,label:'Porcelain pier'}),
        part('lathe','metal',[x,.154,0],[.72,.025,.82],{profile:[[.471,-.5],[.496,-.28],[.496,.28],[.471,.5]],tint:copper}),
        part('shell','dark',[x,.048,0],[.79,.048,.92],{tint:'#56736c'}),
      ]),
      part('extrusion','wood',[0,.940,0],[3.54,.152,1.37],{plane:'xz',tint:ash,outline:[[-.5,-.37],[-.43,-.5],[.43,-.5],[.5,-.35],[.5,.27],[.38,.5],[-.38,.5],[-.5,.28]],surface:{grain:'x',scale:1.1}}),
      part('shell','enamel',[0,.829,.13],[3.02,.09,.72],{tint:jade}),
      ...[-1.03,1.03].map(x=>part('shell','ceramic',[x,.725,.27],[.91,.152,.54],{tint:cream})),
      ...[-1.03,1.03].map(x=>part('panel','metal',[x,.72,.553],[.29,.035,.038],{tint:copper})),
      part('lathe','ceramic',[0,1.094,-.23],[1.56,.15,.77],{profile:[[.49,-.5],[.5,-.34],[.387,.46],[.35,.5]],tint:cream}),
      part('arch','ceramic',[0,1.756,-.385],[1.89,1.215,.27],{tint:cream}),
      ...[-1,1].map(side=>part('sweep','metal',[side*.693,1.67,-.245],[.33,1.20,.28],{tint:copper,
        label:'Curved conductor',path:[[side*.322,-.43,0,.027],[side*.14,-.17,-.16,.034],[side*.05,.10,.08,.032],[-side*.31,.39,.1,.025]],
      })),
      part('ring','metal',[0,1.73,-.215],[.95,.95,.094],{joint:0,tint:copper}),
      part('extrusion','glass',[0,1.729,-.214],[.59,.74,.21],{joint:0,tint:glass,
        outline:[[-.48,-.27],[-.29,.18],[.10,.49],[.49,.28],[.32,-.22],[-.03,-.49]],
      }),
      part('extrusion','light',[0,1.73,-.09],[.39,.47,.037],{joint:0,tint:'#ffe3aa',outline:[[-.48,-.34],[.15,.48],[.5,.20],[.06,-.5]]}),
      part('shell','dark',[0,1.24,.646],[1.52,.71,.1],{tint:'#2f5954',label:'Screen bezel'}),
      ...[-1.68,-1.58,1.58,1.68].map(x=>part('panel','light',[x,1.027,.29],[.037,.023,.18],{tint:'#d9efbf'})),
    ],
  }
  const lamp = { version:1,name:'Petal counter lamp',finish:'peach',size:[1.28,2.18,1.03],
    lights:[{at:[0,1.76,.16],color:'#ffdbac',intensity:25,range:5}],parts:[
      part('lathe','ceramic',[0,.42,0],[1.04,.84,.95],{profile:turnedBase,tint:cream}),
      part('lathe','wood',[0,.86,0],[.73,.097,.72],{profile:[[.49,-.5],[.5,-.26],[.44,.5]],tint:ash}),
      part('sweep','metal',[0,1.352,-.16],[.79,1.03,.63],{tint:copper,path:[[-.25,-.43,-.2,.046],[-.33,-.15,-.19,.046],[-.22,.14,-.14,.046],[.07,.37,.05,.044],[.35,.34,.33,.036]]}),
      part('lathe','glass',[.22,1.745,.11],[.78,.45,.69],{profile:[[.38,-.5],[.49,-.34],[.48,-.04],[.27,.28],[.07,.5]],tint:glass}),
      part('lathe','light',[.22,1.63,.11],[.48,.07,.44],{profile:[[.42,-.48],[.49,-.19],[.45,.46]],tint:'#ffdaa0'}),
      part('lathe','ceramic',[.22,2.012,.11],[.32,.21,.30],{profile:[[.48,-.5],[.44,-.24],[.26,.22],[.08,.5]],tint:cream}),
    ],
  }
  const archive = {version:1,name:'Filter sample archive',finish:'jade',size:[3.47,2.56,.96],parts:[
    part('shell','ceramic',[0,1.278,0],[3.44,2.54,.71],{tint:cream}),
    part('shell','dark',[0,1.38,.353],[3.22,2.11,.097],{tint:'#456d64'}),
    ...[.70,1.22,1.74,2.26].map(y=>part('shell','wood',[0,y,.309],[3.23,.067,.322],{tint:ash})),
    ...[0,1,2].flatMap(row=>[-1.16,-.58,0,.58,1.16].map((x,column)=>part('extrusion','glass',[x,.952+row*.52,.391],[.37,.39,.067],{
      tint:[glass,'#93b4a5','#dfbc85','#9eb3c1','#b0c88e'][(row+column)%5],outline:[[-.5,-.50],[.35,-.5],[.49,-.26],[.42,.41],[-.38,.50],[-.5,.26]],
    }))),
    ...[-1.54,1.54].map(x=>part('panel','light',[x,1.48,.415],[.028,1.73,.026],{tint:'#b4e4c1'})),
  ]}
  const cart = {version:1,name:'Ash optics trolley',finish:'jade',size:[1.55,1.23,.95],parts:[
    ...[.255,.61,.99].map(y=>part('shell','wood',[0,y,0],[1.51,.095,.87],{tint:ash})),
    ...[-.59,.59].flatMap(x=>[-.31,.31].flatMap(z=>[
      part('column','metal',[x,.59,z],[.061,.88,.061],{tint:copper}),
      part('lathe','dark',[x,.103,z],[.183,.186,.182],{profile:[[.36,-.5],[.49,-.31],[.49,.32],[.36,.5]]}),
    ])),
    part('shell','enamel',[0,1.119,0],[1.2,.174,.55],{tint:jade}),
    ...[-.35,0,.35].map(x=>part('panel','ceramic',[x,1.211,.016],[.25,.029,.41],{tint:cream})),
  ]}
  const objects = [
    {id:'prism',designId:'bench',x:0,z:-.45,artifact:{title:'Prism scan controls',display:{at:[0,1.24,.699],width:1.46,blocks:['scan-speed','lamp-state','run']},blocks:[
      {id:'run',type:'check',label:'Scan the prism',done:true},
      {id:'rate',type:'number',label:'Rotation rate',value:1,min:.5,max:2,step:.25,unit:'×'},
      {id:'lamp',type:'number',label:'Lamp dimmer',value:1,min:0,max:1,step:.25},
      {id:'scan-speed',type:'chart',label:'Prism rotation',unit:'×',range:{min:0,max:2},bars:[{label:'Current',input:'rate'},{label:'Reference',value:1}]},
      {id:'lamp-state',type:'reading',label:'Fill lamp brightness',source:{scope:'object',floor:0,objectId:'fill',metric:'lamp-brightness'}},
      {id:'notes',type:'notes',label:'Calibration notes',value:''},
    ],sections:[{title:'Scan',blocks:['run','rate','scan-speed']},{title:'Lighting',blocks:['lamp','lamp-state']},{title:'Calibration log',blocks:['notes']}]},
    motionInputs:{enabled:'run',rate:'rate'}},
    {id:'fill',designId:'lamp',x:-2.76,z:-1.70},
    {id:'sample-wall',designId:'archive',x:0,z:-3.77},
    {id:'trolley',designId:'cart',x:2.78,z:.99,rotation:1},
  ]
  return {version:1,layout:'room',includePreset:false,designs:Object.entries({bench,lamp,archive,cart}).map(([id,design])=>({id,design})),objects,
    motionLinks:[{source:{floor:0,objectId:'prism'},inputId:'lamp',target:{floor:0,objectId:'fill',channel:'light'}}]}
}

export function roomFixture(prompt) {
  if (prompt.includes('You also design original 3D interiors.')) {
    assert.ok(prompt.includes(request))
    return studioPlan()
  }
  if (prompt.includes('You are the personal assistant in Merocosm')) {
    const messages = JSON.parse(prompt.split('Conversation (data): ')[1])
    if (messages.findLast(message=>message.role==='user')?.text===request) {
      return {reply:'I’ll build the studio and open it here.',actions:[{type:'generateWorld',name,brief:request}],memories:[]}
    }
  }
}

export async function verifyGeneratedRoom({ evaluate,cdp,waitFor,evidence,modelRequests }) {
  const before = modelRequests()
  const select = "document.querySelector('.organization-heading select')"
  const map = "document.querySelector('.organization-map')"
  const stats = `JSON.parse(${map}?.dataset.renderStats??'{}')`
  const room = `${stats}.generatedWorld`
  const lamp = `${room}?.lamps.find(item=>item.id==='fill')`
  const card = '.world-artifact-surface'
  const button = (scope,label)=>`[...document.querySelectorAll(${JSON.stringify(scope+' button')})].find(button=>button.textContent.trim()===${JSON.stringify(label)})`
  const click = (scope,label)=>evaluate(`(${button(scope,label)}).click()`)
  const capture = async name=>writeFile(join(evidence,name),Buffer.from((await cdp('Page.captureScreenshot',{format:'png'})).data,'base64'))
  const set = (locator,value)=>evaluate(`(() => {
    const element = (${locator})
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element),'value').set.call(element,${JSON.stringify(value)})
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement?'change':'input',{bubbles:true}))
  })()`)
  await cdp('Emulation.setDeviceMetricsOverride',{width:1670,height:1080,deviceScaleFactor:1,mobile:false})
  const composer = "document.querySelector('.assistant-composer')"
  await waitFor('the Assistant and scene model',()=>evaluate(`!!${composer}?.querySelector('select')?.value`))
  await evaluate("document.querySelector('#assistant-message').focus()")
  await cdp('Input.insertText',{text:request})
  await evaluate(`${composer}.requestSubmit()`)
  const id = await waitFor('the new indoor studio opens with a moving prism, mounted display and room shell',()=>evaluate(
    `${select}?.selectedOptions[0]?.textContent===${JSON.stringify(name)} && ${room}?.count===4 &&
      ${room}.controlled.some(item=>item.elapsed>0) && ${room}.readouts.some(item=>item.blocks===3) && ${select}.value`))
  const read = `window.merocosm.society({type:'read',id:${JSON.stringify(id)}}).then(result=>result.society.nodes[0].appearance)`
  const saved = await evaluate(read)
  assert.equal(saved.layout,'room')
  assert.equal(saved.roomSites[0].generated.length,4)
  assert.equal(saved.roomMotionLinks[0].target.objectId,'fill')
  assert.equal(saved.furnishings[0].includePreset,false)
  assert.equal(modelRequests()-before,2)
  const viewpoint = await evaluate(`(() => {
    const box = ${map}.querySelector('canvas').getBoundingClientRect()
    return {x:box.x+box.width/2,y:box.y+box.height/2}
  })()`)
  const distance = `Math.hypot(...${stats}.orbitCamera.position.map((value,index)=>value-${stats}.orbitCamera.target[index]))`
  const initialDistance = await evaluate(distance)
  await cdp('Input.dispatchMouseEvent',{type:'mouseWheel',...viewpoint,deltaY:-190,deltaX:0})
  await waitFor('the studio is framed in the World panel',()=>evaluate(
    `${distance}<${initialDistance*.96}`))
  await capture('juniper-created-from-chat.png')
  await click('.organization-toolbar','Walk in world')
  const pose = `JSON.parse(${map}?.dataset.walkPose??'null')`
  const entered = await waitFor('the visitor can walk on the studio deck and aim at the physical screen',()=>evaluate(
    `!!document.querySelector('.world-walk-actions button') && ${pose}`))
  assert.equal(entered.y,roomFloorSurface)
  const key = (type,letter)=>cdp('Input.dispatchKeyEvent',{type,code:'Key'+letter.toUpperCase(),key:letter})
  await key('keyDown','w')
  try { await waitFor('the visitor can approach the prism bench',()=>evaluate(`${pose}?.z<3.45`)) }
  finally { await key('keyUp','w') }
  await capture('juniper-walk-to-prism.png')
  const clip = await evaluate(`new Promise((resolve,reject)=>{
    const stream=${map}.querySelector('canvas').captureStream(24)
    const recorder=new MediaRecorder(stream,{mimeType:'video/webm',videoBitsPerSecond:3600000})
    const chunks=[]
    const stop=()=>stream.getTracks().forEach(track=>track.stop())
    recorder.ondataavailable=event=>{ if (event.data.size) chunks.push(event.data) }
    recorder.onerror=event=>{ stop();reject(event.error) }
    recorder.onstop=()=>{
      stop()
      const reader=new FileReader()
      reader.onload=()=>resolve(reader.result.split(',')[1])
      reader.onerror=()=>reject(reader.error)
      reader.readAsDataURL(new Blob(chunks,{type:recorder.mimeType}))
    }
    recorder.start()
    setTimeout(()=>recorder.stop(),4300)
  })`)
  assert.ok(clip.length>25_000)
  await writeFile(join(evidence,'juniper-prism-motion.webm'),Buffer.from(clip,'base64'))
  await key('keyDown','e')
  await key('keyUp','e')
  const dialog = `document.querySelector('dialog[aria-label="Prism scan controls"][open]')`
  await waitFor('the accessible artifact opens at its physical screen',()=>evaluate(`!!${dialog}`))
  await set(`${dialog}.querySelector('[data-artifact-input="lamp"] input')`,'0.25')
  await set(`${dialog}.querySelector('[data-artifact-input="notes"] textarea')`,note)
  await click('dialog[open] '+card,'Save inputs')
  await waitFor('the panel reads the actual linked lamp as it settles at 25 percent',()=>evaluate(
    `${dialog}?.querySelector('[data-live-reading="lamp-state"] dd')?.dataset.readingValue==='25'`))
  await capture('juniper-saved-calibration-panel.png')
  await evaluate(`${dialog}.querySelector('button[aria-label="Close dialog"]').click()`)
  await click('.world-walk-controls','Back to map')
  await waitFor('the linked lamp remains dimmed and the room is back in map view',()=>evaluate(`!${pose} && ${lamp}?.target===.25`))
  await enableSceneTools({evaluate,waitFor})
  await evaluate("document.querySelector('.organization-scene-tools summary').click()")
  await click('.organization-scene-tools','Room objects')
  const editor = "document.querySelector('.site-kit-editor')"
  await waitFor('the room editor lists its original generated objects',()=>evaluate(`!!${editor}?.querySelector('option[value="fill"]')`))
  await set(`${editor}.querySelector('select:has(option[value="fill"])')`,'fill')
  const xField = `${editor}.querySelector('.room-furnishing-transform input')`
  await waitFor('the lamp placement can be edited',()=>evaluate(`${xField}?.value==='-2.76'`))
  await evaluate(`(() => { const x=${xField}; x.focus(); x.value='-2.5'; x.blur() })()`)
  await click('.site-kit-editor','Save room objects')
  await waitFor('the adjusted lamp position persists in the room layer',async()=>{
    const scene = await evaluate(read)
    return scene.roomSites[0].generated.find(item=>item.id==='fill').x===-2.5
  })
  await cdp('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:evidence})
  await evaluate("document.querySelector('.organization-world-options summary').click()")
  await click('.organization-world-options','Download scene')
  const blueprint = await waitFor('the whole studio is available as an open scene file',async()=>readWorldScene(
    await readFile(join(evidence,'juniper-optics-studio.world-scene.json'),'utf8')))
  assert.deepEqual(sceneContents(blueprint),{places:1,objects:4,designs:4,artifacts:1})
  const restored = instantiateWorldScene(blueprint,'Studio copy','juniper-copy').nodes[0].appearance
  assert.deepEqual(restored.roomSites,(await evaluate(read)).roomSites)
  assert.equal(restored.roomSites[0].generated[0].artifact.blocks.find(block=>block.id==='notes').value,note)
  assert.equal(modelRequests()-before,2)
  return {createdIndoorWorldFromChat:true,walkableRoom:true,mountedDisplay:true,liveLampReading:true,
    savedRoomNotes:true,editedIndoorPlacement:true,portableRoomScene:true,generatedObjects:4,fixtureModel:true}
}
