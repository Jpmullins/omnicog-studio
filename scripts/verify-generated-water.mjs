import assert from 'node:assert/strict'
import { readFile,writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { enableSceneTools } from './verify-world-work.mjs'

const name = 'Tidelace Court'
const request = 'Create Tidelace Court, a welcoming observation garden around a sculpted teal reflecting pool. Give it real moving water with a shallow copper-trimmed shoreline, an ash footbridge that a visitor can walk over, apricot ceramics, planted terraces, and a console that saves water observations. Start with golden-hour sunlight and clear air.'
const part = (shape,material,at,size,extra={})=>({ shape,material,at,size,...extra })
const object = (id,x,z,name,finish,size,parts,extra={})=>({
  id,x,z,rotation:0,design:{ version:1,name,finish,size,parts },...extra,
})

function court() {
  const shoreline = [
    [-.493,-.15],[-.365,-.375],[-.18,-.489],[.032,-.414],[.234,-.449],[.441,-.325],
    [.493,-.05],[.46,.267],[.264,.472],[.08,.489],[-.21,.333],[-.437,.287],
  ]
  const pool = object('tidelace-pool',0,0,'Tidelace reflecting pool','jade',[9.7,.34,6.5],[
    part('extrusion','ceramic',[0,.072,0],[9.7,.144,6.49],{ plane:'xz',outline:shoreline,
      label:'Glazed limestone basin',tint:'#c7b392',surface:{texture:'limestone',scale:.82} }),
    part('extrusion','enamel',[0,.153,0],[8.98,.029,5.73],{ plane:'xz',outline:shoreline,
      label:'Sea-green mosaic bed',tint:'#4a8c7e' }),
    part('sweep','metal',[0,.197,0],[9.49,.18,6.21],{ closed:true,
      path:shoreline.map(([x,z])=>[x*.962,0,z*.936,.063]),label:'Swept champagne alloy rim',tint:'#bfa16f' }),
    part('water','water',[0,.195,0],[8.80,.034,5.64],{ outline:shoreline,
      label:'Moving water',tint:'#3b9693',flow:{direction:70,speed:.31,ripple:.62} }),
    ...[[-2.93,-.54],[-2.46,-.45],[2.91,.83],[2.47,.70]].map(([x,z],index)=>
      part('lathe','ceramic',[x,.248,z],[.43+index%2*.24,.16,.38+index%2*.22],{
        profile:[[.49,-.5],[.478,-.35],[.367,.32],[.26,.49]],tint:'#d8ccb1' })),
  ])
  const bridge = object('ash-footbridge',0,0,'Ash footbridge','peach',[2.05,.86,8.46],[
    part('shell','ceramic',[0,.078,-3.64],[1.93,.156,1.04],{tint:'#ddd0b6'}),
    part('shell','ceramic',[0,.078,3.64],[1.93,.156,1.04],{tint:'#ddd0b6'}),
    part('shell','wood',[0,.233,0],[1.79,.226,8.27],{surface:{grain:'x'},tint:'#b78356'}),
    ...Array.from({length:20},(_,index)=>part('panel','dark',[0,.349,-3.81+index*.40],[1.75,.012,.024],{tint:'#88684d'})),
    ...[-1,1].flatMap(side=>[
      part('sweep','enamel',[side*.92,.673,0],[.16,.31,7.10],{ label:'Glazed handrail',tint:'#539890',
        path:[[0,-.17,-.491],[0,.19,-.37],[0,.19,-.19],[0,.19,.19],[0,.19,.37],[0,-.17,.491]]
          .map(([x,y,z])=>[x,y,z,.046]) }),
      ...[-2.7,-.91,.91,2.7].map(z=>part('lathe','metal',[side*.91,.511,z],[.12,.33,.12],{
        profile:[[.48,-.5],[.43,-.32],[.27,.34],[.37,.49]],tint:'#ad936a' })),
    ]),
  ])
  const terrace = object('south-terrace',0,3.85,'Limestone arrival terrace','peach',[10.9,.15,2.65],[
    part('extrusion','ceramic',[0,.067,0],[10.9,.134,2.65],{ plane:'xz',
      outline:[[-.49,-.13],[-.42,-.49],[.41,-.49],[.5,-.05],[.37,.49],[-.39,.48]],
      tint:'#efe0c4',surface:{texture:'limestone',scale:1.18} }),
    ...[-3.7,-1.81,1.81,3.7].map(x=>part('panel','metal',[x,.139,.22],[.02,.013,1.31],{tint:'#b99c73'})),
  ])
  const overlook = object('observation-deck',0,-3.85,'Limestone overlook','peach',terrace.design.size,terrace.design.parts,{rotation:2})
  const desk = object('water-console',2.49,-3.02,'Water observation console','jade',[1.22,1.53,.89],[
    part('shell','ceramic',[0,.103,0],[1.21,.206,.85],{tint:'#e0c8aa'}),
    part('lathe','ceramic',[0,.58,0],[.71,.79,.64],{
      profile:[[.47,-.5],[.448,-.36],[.32,-.18],[.27,.12],[.354,.38],[.46,.49]] }),
    part('shell','enamel',[0,1.06,0],[1.16,.236,.74],{tint:'#529488'}),
    part('shell','wood',[0,1.19,0],[1.13,.065,.70],{tint:'#b7865e'}),
    part('panel','light',[0,1.071,.375],[.52,.018,.021],{tint:'#e7b979'}),
  ],{elevation:.14,artifact:{title:'Water observations',display:{blocks:['sample'],width:.88,at:[0,1.32,.45]},blocks:[
    {type:'metric',id:'sample',label:'Pool station',value:'Tidelace'},
    {type:'notes',id:'notes',label:'Water observations',value:''},
  ]}})
  const planter = object('east-reeds',4.18,-3.95,'Porcelain reed bed','jade',[2.08,1.55,1.21],[
    part('extrusion','ceramic',[0,.258,0],[2.07,.514,1.2],{ plane:'xz',
      outline:[[-.48,-.23],[-.30,-.49],[.34,-.41],[.49,-.13],[.37,.43],[-.32,.49]],tint:'#e1c6a9' }),
    part('shell','dark',[0,.506,0],[1.69,.036,.85],{tint:'#515148'}),
    ...[-.60,-.09,.50].map((x,index)=>part('sprig','leaf',[x,.976,.03],[.83,.95,1.06],{tint:['#6c8967','#8ba574','#789d66'][index]})),
    part('panel','metal',[0,.32,.53],[1.48,.047,.046],{tint:'#be9b72'}),
  ],{elevation:.13})
  const warmBench = object('ash-bench',-2.8,-4.1,'Curved ash observation bench','peach',[2.61,1.20,.98],[
    ...[-.92,.92].map(x=>part('lathe','ceramic',[x,.273,0],[.41,.546,.86],{
      profile:[[.48,-.5],[.49,-.38],[.36,.02],[.29,.27],[.46,.46]],tint:'#e5c1a1' })),
    part('shell','wood',[0,.555,0],[2.58,.148,.89],{tint:'#c59269'}),
    part('sweep','wood',[0,.913,-.19],[2.59,.45,.49],{ tint:'#c89b75',
      path:[[-.429,-.10,.25,.083],[-.28,.05,-.08,.085],[0,.18,-.265,.086],[.28,.05,-.08,.085],[.429,-.10,.25,.083]] }),
  ],{elevation:.14})
  return [desk,pool,bridge,terrace,overlook,planter,warmBench,{ ...planter,id:'west-reeds',x:-4.5,z:3.86,rotation:2 }]
}

export function waterFixture(prompt) {
  if (prompt.includes('You design original 3D outdoor worlds in Merocosm.')) {
    assert.ok(prompt.includes(request) && prompt.includes('Water responds to wind, rain and sky light'))
    const objects = court()
    const designs = new Map()
    return { version:1,landscape:'garden',lighting:'golden-hour',weather:'clear',
      objects:objects.map(({ design,...placement })=>{
        if (!designs.has(design.name)) designs.set(design.name,{id:placement.id+'-design',design})
        return { ...placement,designId:designs.get(design.name).id }
      }),get designs() { return [...designs.values()] },
    }
  }
  if (prompt.includes('You are the personal assistant in Merocosm') && prompt.includes(request)) {
    return { reply:'I’ll build Tidelace Court and open it beside this conversation.',
      actions:[{type:'generateWorld',name,brief:request}],memories:[] }
  }
}

export async function verifyGeneratedWater({ evaluate,cdp,waitFor,evidence,modelRequests }) {
  const before = modelRequests()
  const map = "document.querySelector('.organization-map')"
  const stats = `JSON.parse(${map}?.dataset.renderStats??'{}')`
  const pose = `JSON.parse(${map}?.dataset.walkPose??'null')`
  const water = `${stats}.generatedWorld?.water`
  const button = (scope,label)=>`[...document.querySelectorAll(${JSON.stringify(scope+' button')})].find(item=>item.textContent.trim()===${JSON.stringify(label)})`
  const click = locator=>evaluate(`(${locator}).click()`)
  const field = (scope,label,element='input')=>`[...document.querySelectorAll(${JSON.stringify(scope+' label')})]
    .find(item=>item.firstChild?.textContent.trim()===${JSON.stringify(label)})?.querySelector(${JSON.stringify(element)})`
  const set = (locator,value)=>evaluate(`(() => {
    const element = (${locator})
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element),'value').set.call(element,${JSON.stringify(value)})
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement?'change':'input',{bubbles:true}))
  })()`)
  const file = async (name,clip)=>{
    const { data } = await cdp('Page.captureScreenshot',{format:'png',...(clip && {clip})})
    await writeFile(join(evidence,name),Buffer.from(data,'base64'))
    return data
  }
  const clip = ()=>evaluate(`(() => {
    const {x,y,width,height} = ${map}.querySelector('canvas').getBoundingClientRect()
    return { x:Math.ceil(x),y:Math.ceil(y),width:Math.floor(width)-2,height:Math.floor(height)-2,scale:1 }
  })()`)
  const key = (type,value)=>cdp('Input.dispatchKeyEvent',{type,code:value.startsWith('Arrow') ? value : 'Key'+value.toUpperCase(),key:value})
  const walkUntil = async (name,description,expression)=>{
    await key('keyDown',name)
    try {
      return await evaluate(`new Promise((resolve,reject)=>{
        const map = ${map}
        const observer = new MutationObserver(check)
        const timeout = setTimeout(()=>{
          observer.disconnect()
          reject(new Error(${JSON.stringify('Timed out waiting for '+description)}))
        },12000)
        function check() {
          const result = ${expression}
          if (result) { clearTimeout(timeout);observer.disconnect();resolve(result) }
        }
        observer.observe(map,{attributes:true,attributeFilter:['data-walk-pose']})
        check()
      })`)
    } finally { await key('keyUp',name) }
  }

  await cdp('Emulation.setDeviceMetricsOverride',{width:1760,height:1090,deviceScaleFactor:1,mobile:false})
  await waitFor('the Assistant and scene model',()=>evaluate(
    "!!document.querySelector('#assistant-message') && !!document.querySelector('.assistant-composer select')?.value"))
  await evaluate("document.querySelector('#assistant-message').focus()")
  await cdp('Input.insertText',{text:request})
  await evaluate("document.querySelector('.assistant-composer').requestSubmit()")
  const id = await waitFor('Tidelace Court renders beside the conversation',()=>evaluate(
    `${water}?.surfaces===1 && ${stats}.generatedWorld?.count===8 && document.querySelector('.assistant-dock .assistant-transcript')
      && document.querySelector('.organization-heading select')?.selectedOptions[0]?.textContent===${JSON.stringify(name)}
      && document.querySelector('.organization-heading select').value`))
  const read = `window.merocosm.society({type:'read',id:${JSON.stringify(id)}}).then(result=>result.society)`
  const saved = await evaluate(read)
  const pool = saved.nodes[0].appearance.sites[0].generated.find(item=>item.id==='tidelace-pool')
  assert.equal(pool.design.parts.find(item=>item.shape==='water').outline.length,12)
  assert.equal(modelRequests()-before,2)
  assert.equal(saved.nodes[0].appearance.sites[0].items.length,0)
  await file('tidelace-assistant.png')
  await file('tidelace-court.png',await clip())
  const startWater = await evaluate(water)
  await click(button('.organization-toolbar','Walk in world'))
  const start = await waitFor('a visitor starts on the pool approach',()=>evaluate(pose))
  assert.ok(start.x>2.4 && start.z>2.9)
  await walkUntil('w','the visitor approaches the wet edge',`${pose}?.z<${start.z-.24} && ${pose}`)
  await key('keyDown','w')
  try { await delay(1050) } finally { await key('keyUp','w') }
  const edge = await evaluate(pose)
  assert.ok(edge.z>2.45 && edge.z<start.z-.22,'The visitor should stop at the pool’s edge')
  await file('tidelace-shoreline-eye-level.png',await clip())
  await walkUntil('s','step back past the bridge rails',`${pose}?.z>4.26 && ${pose}`)
  await walkUntil('a','reach the bridge approach',`Math.abs(${pose}?.x)<.25 && ${pose}`)
  await walkUntil('w','cross above the pool on the raised deck',`${pose}?.z<-.32 && ${pose}.y>.32 && ${pose}`)
  await walkUntil('w','reach the opposite bank',`${pose}?.z<-3.14 && ${pose}`)
  await walkUntil('s','return to the middle of the bridge',`${pose}?.z>-.84 && ${pose}`)
  await walkUntil('ArrowLeft','look out over the pool',`${pose}?.yaw<1.71 && ${pose}.yaw>1.38 && ${pose}`)
  await walkUntil('ArrowDown','look down across the ripples',`${pose}?.pitch<-.59 && ${pose}`)
  await file('tidelace-bridge-over-water.png',await clip())
  await click(button('.world-walk-controls','Back to map'))
  await waitFor('return to the World dock',()=>evaluate(`!${pose} && !!document.querySelector('.organization-toolbar')`))
  await enableSceneTools({ evaluate,waitFor })
  const weather = "document.querySelector('select[aria-label=\\\"Campus weather\\\"]')"
  await evaluate(`${weather}.closest('details').open=true`)
  await set(weather,'rain')
  await waitFor('water receives live rain and the ripples advance',()=>evaluate(
    `${water}?.rain>.94 && ${water}.seconds>${startWater.seconds+1}`))
  await evaluate(`${weather}.closest('details').open=false`)
  await click(button('.organization-map-controls','Fit this view'))
  await file('tidelace-rain.png',await clip())
  const video = await evaluate(`new Promise((resolve,reject)=>{
    const stream = ${map}.querySelector('canvas').captureStream(24)
    const recorder = new MediaRecorder(stream,{ mimeType:'video/webm',videoBitsPerSecond:4400000 })
    const chunks = []
    recorder.ondataavailable = event=>{ if (event.data.size) chunks.push(event.data) }
    recorder.onerror = event=>{ stream.getTracks().forEach(track=>track.stop());reject(event.error) }
    recorder.onstop = ()=>{
      stream.getTracks().forEach(track=>track.stop())
      const reader = new FileReader()
      reader.onload = ()=>resolve(reader.result.split(',')[1])
      reader.onerror = ()=>reject(reader.error)
      reader.readAsDataURL(new Blob(chunks,{type:recorder.mimeType}))
    }
    recorder.start()
    setTimeout(()=>recorder.stop(),4500)
  })`)
  assert.ok(video.length>24_000,'The water recording should contain video frames')
  await writeFile(join(evidence,'tidelace-rain.webm'),Buffer.from(video,'base64'))
  await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]})
  await delay(220)
  const rested = await evaluate(water)
  await delay(300)
  assert.equal((await evaluate(water)).seconds,rested.seconds)

  const kit='.site-kit-editor'
  const editor='dialog[open] .generated-asset-editor'
  await evaluate(`(() => {
    const kit = (${button('.organization-toolbar','Outdoor kit')})
    kit.closest('details').open=true
    kit.click()
  })()`)
  await waitFor('the Outdoor kit opens',()=>evaluate(`!!document.querySelector('${kit}')`))
  await set(field(kit,'Placed props','select'),pool.id)
  await click(button(kit,'Edit 3D design'))
  await waitFor('the existing pool opens in the native 3D editor',()=>evaluate(`!!document.querySelector('${editor}')`))
  await set(field(editor,'Selected part','select'),'3')
  await set(field(editor,'Speed (m/s)'),'.48')
  await evaluate(`[...document.querySelectorAll('${editor} details')].find(item=>item.textContent.includes('Edit shoreline')).open=true`)
  await set(field(editor,'X 1'),'-.475')
  await waitFor('the editable shoreline and preview are visible',()=>evaluate(
    `!!document.querySelector('${editor} .asset-profile-plot') && !!document.querySelector('${editor} .luma-preview-canvas[data-asset]')`))
  await click(button(editor,'Play motion'))
  await waitFor('the editor previews the water animation',()=>evaluate(
    `Number(document.querySelector('${editor} .luma-preview-canvas').dataset.motionSeconds)>.25`))
  await file('tidelace-editing-water.png')
  await evaluate(`document.querySelector('${editor} .asset-profile-plot').scrollIntoView({block:'center'})`)
  await file('tidelace-editing-shoreline.png')
  await click(button(editor,'Apply to layout'))
  await click(button(kit+' footer','Save outdoor layout'))
  await waitFor('the edited water settings are saved in the world',async()=>{
    const world = await evaluate(read)
    return world.revision>saved.revision &&
      world.nodes[0].appearance.sites[0].generated.find(item=>item.id===pool.id).design.parts[3].flow.speed===.48
  })
  await cdp('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:evidence})
  await evaluate("document.querySelector('.organization-world-options summary').click()")
  await click(button('.organization-world-options','Download scene'))
  const scene = await waitFor('the portable water garden is downloaded',async()=>
    JSON.parse(await readFile(join(evidence,'tidelace-court.world-scene.json'),'utf8')))
  const portablePool = scene.scene.designs.find(entry=>entry.design.name===pool.design.name).design
  assert.equal(portablePool.parts.find(item=>item.shape==='water').flow.speed,.48)
  assert.equal(portablePool.parts.find(item=>item.shape==='water').outline[0][0],-.475)
  assert.equal(modelRequests()-before,2)
  return { generatedFromChat:true,waterSurfaces:1,shorelinePoints:12,blockedByWater:true,walkedAcrossBridge:true,
    rainRipples:true,reducedMotion:true,editedFlow:.48,portableScene:true,fixtureModel:true }
}
