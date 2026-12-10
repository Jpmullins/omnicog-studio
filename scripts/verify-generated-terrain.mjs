import assert from 'node:assert/strict'
import { readFile,writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { enableSceneTools } from './verify-world-work.mjs'

const name = 'Sunstep Lookout'
const request = 'Design Sunstep Lookout, a green hillside park with a gently graded limestone trail leading to an open hilltop pavilion. Use pale ceramic, champagne metal, and sea-glass accents. Place the benches, path lanterns, and trail instruments at the terrain height. Include a trail map and a saveable summit notebook. Open the world at golden hour.'
const part = (shape,material,at,size,extra={})=>({ shape,material,at,size,...extra })
const object = (id,x,z,name,finish,size,parts,extra={})=>({
  id,x,z,rotation:0,design:{ version:1,name,finish,size,parts },...extra,
})

function lookout() {
  const hill = object('sunstep-hill',0,0,'Sunstep hill and trail','jade',[18,3.1,18],[
    part('terrain','earth',[0,1.55,0],[18,3.1,18],{ label:'Sculpted garden slope',tint:'#82a06b',
      heights:[
        [0,0,0,0,0,0,0],
        [0,.33,.92,.92,.92,.43,0],
        [0,.38,.92,.92,.92,.43,0],
        [0,.22,.55,.60,.61,.40,0],
        [0,.12,.29,.33,.34,.23,0],
        [0,.02,.07,.11,.10,.06,0],
        [0,0,0,0,0,0,0],
      ],trail:{width:2.18,tint:'#d6bf9a',points:[[-.024,.5],[-.054,.32],[-.04,.15],[-.022,-.06],[.032,-.24],[.04,-.37]] },
    }),
  ])
  const trailMap = object('trail-map',.69,2.16,'Enamel trail-marker console','jade',[.65,1.4,.55],[
    part('lathe','ceramic',[0,.32,0],[.54,.64,.48],{
      profile:[[.475,-.5],[.49,-.38],[.31,-.13],[.24,.20],[.38,.44],[.43,.49]] }),
    part('shell','enamel',[0,.736,0],[.65,.258,.51],{tint:'#618f81'}),
    part('panel','metal',[0,.862,0],[.54,.047,.39],{tint:'#bc9a68'}),
  ],{terrainAnchor:true,artifact:{title:'Trail map',display:{blocks:['height'],width:.68,at:[0,1.116,.27]},blocks:[
    {type:'metric',id:'height',label:'Summit',value:'3 m'},
    {type:'text',id:'guide',text:'Follow the limestone trail up the hillside.'},
  ]}})
  const pavilion = object('sunstep-pavilion',0,-4.72,'Sunstep open pavilion','peach',[5.86,3.58,3.82],[
    part('extrusion','ceramic',[0,.112,0],[5.86,.224,3.82],{plane:'xz',
      outline:[[-.5,-.30],[-.42,-.49],[.42,-.48],[.5,-.27],[.49,.35],[.31,.49],[-.32,.49],[-.49,.35]],
      tint:'#e8d9c0',surface:{texture:'limestone',scale:.98} }),
    part('shell','wood',[0,.202,.09],[4.89,.067,3.1],{ tint:'#c19a74',surface:{grain:'z'} }),
    ...Array.from({length:13},(_,i)=>part('panel','metal',[0,.237,-1.23+i*.22],[4.74,.015,.023],{tint:'#ad8b68'})),
    ...[-2.36,2.36].flatMap(x=>[-1.40,1.22].map(z=>part('lathe','ceramic',[x,1.49,z],[.49,2.62,.47],{
      profile:[[.49,-.5],[.475,-.449],[.33,-.368],[.28,-.20],[.24,.189],[.35,.388],[.455,.488]],
      tint:'#f0e4d2' }))),
    ...[-1.48,-.48,.52,1.45].map(z=>part('sweep','metal',[0,2.94,z],[5.83,1.13,.42],{ tint:'#b59a73',
      path:[[-.48,-.318,0,.081],[-.34,-.012,-.12,.089],[-.13,.282,.08,.104],[.12,.408,0,.09],[.32,.108,.07,.083],[.476,-.29,0,.081]] })),
    ...Array.from({length:13},(_,i)=>{
      const x=(i-6)*.38,y=2.82+.56*Math.cos((x-.36)*Math.PI/5.1)
      return part('panel',i%4===0?'glass':'enamel',[x,y,0],[.294,.074,3.14],{tint:i%4===0?'#8ec5c2':'#709f8c'})
    }),
    ...[-2.1,2.1].map(x=>part('panel','light',[x,2.67,.82],[.29,.024,.18],{tint:'#f8dca6'})),
  ],{ terrainAnchor:true })
  pavilion.design.lights=[{at:[-2.1,2.63,.82],color:'#ffddb1',intensity:19,range:4,mode:'dusk'},
    {at:[2.1,2.63,.82],color:'#ffddb1',intensity:19,range:4,mode:'dusk'}]
  const notebook = object('summit-notebook',1.33,-5.14,'Summit notebook stand','glacier',[1.22,1.63,.82],[
    part('shell','ceramic',[0,.122,0],[1.16,.244,.78]),
    part('arch','ceramic',[0,.56,0],[.79,.78,.54],{tint:'#e1c8ae'}),
    part('shell','wood',[0,1.031,0],[1.14,.165,.75],{tint:'#b4835d'}),
    part('panel','enamel',[0,1.185,.235],[1.2,.4,.135],{tint:'#509386'}),
  ],{ terrainAnchor:true,elevation:.235,artifact:{title:'Summit notebook',display:{blocks:['status'],width:1.03,at:[0,1.24,.319]},blocks:[
    {type:'metric',id:'status',label:'Observation point',value:'Sunstep summit'},
    {type:'notes',id:'note',label:'Summit notes',value:''},
  ]}})
  const beacon = object('grade-marker',3,0,'Champagne grade marker','jade',[.71,1.24,.72],[
    part('shell','ceramic',[0,.081,0],[.71,.162,.71],{tint:'#ead4b8'}),
    part('lathe','ceramic',[0,.55,0],[.57,.82,.57],{
      profile:[[.49,-.5],[.467,-.38],[.303,-.12],[.27,.24],[.38,.43],[.47,.49]] }),
    part('lathe','glass',[0,1.015,0],[.49,.25,.49],{
      profile:[[.36,-.5],[.49,-.32],[.45,.28],[.28,.49]],tint:'#82bab1' }),
    part('lathe','light',[0,1.063,0],[.45,.024,.45],{
      profile:[[.44,-.5],[.49,0],[.44,.5]],tint:'#fce0ad' }),
    part('lathe','metal',[0,1.171,0],[.49,.138,.49],{
      profile:[[.48,-.5],[.49,-.3],[.41,.26],[.20,.49]],tint:'#be9a71' }),
  ],{ terrainAnchor:true })
  beacon.design.lights=[{at:[0,1.057,.08],color:'#ffdcaa',intensity:12,range:3.3,mode:'dusk'}]
  const planter = object('hill-reeds',4.19,-2.65,'Terracotta hill reeds','peach',[1.74,1.34,1.22],[
    part('lathe','ceramic',[0,.221,0],[1.72,.442,1.2],{
      profile:[[.41,-.5],[.44,-.36],[.495,.20],[.476,.41],[.428,.5]],tint:'#d3a988' }),
    part('shell','dark',[0,.434,0],[1.37,.042,.91],{tint:'#574c3b'}),
    ...[-.42,.01,.43].map((x,i)=>part('sprig','leaf',[x,.843,-.05],[.72,.84,.85],{tint:['#64875e','#8aa678','#7d985e'][i]})),
  ],{ terrainAnchor:true })
  const bench = object('trail-bench',-2.68,-.33,'Ash trail bench','peach',[2.47,1.16,.98],[
    ...[-.91,.91].map(x=>part('arch','ceramic',[x,.265,0],[.41,.53,.89],{tint:'#e6cfac'})),
    part('shell','wood',[0,.569,0],[2.45,.173,.92],{tint:'#bf8d63'}),
    part('sweep','wood',[0,.895,-.16],[2.43,.44,.52],{
      path:[[-.46,-.12,.23,.078],[-.26,.09,-.04,.078],[0,.23,-.26,.086],[.25,.09,-.02,.078],[.46,-.12,.21,.078]],tint:'#c89b76' }),
  ],{ terrainAnchor:true })
  return [trailMap,hill,pavilion,notebook,beacon,planter,bench,
    {...planter,id:'lower-reeds',x:-4.85,z:3.50,rotation:3},{...beacon,id:'trail-lantern',x:1.88,z:5.4}]
}

export function terrainFixture(prompt) {
  if (prompt.includes('You design original 3D outdoor worlds in Merocosm.')) {
    assert.ok(prompt.includes(request) && prompt.includes('rectangular grid of 2 to 10 rows and 2 to 10 columns'))
    const designs = new Map()
    const objects = lookout().map(({ design,...instance })=>{
      if (!designs.has(design.name)) designs.set(design.name,{id:instance.id+'-design',design})
      return { ...instance,designId:designs.get(design.name).id }
    })
    return { version:1,landscape:'garden',lighting:'golden-hour',objects,designs:[...designs.values()] }
  }
  if (prompt.includes('You are the personal assistant in Merocosm') && prompt.includes(request)) {
    return { reply:'I’ll build the hillside and open the trail beside this conversation.',
      actions:[{type:'generateWorld',name,brief:request}],memories:[] }
  }
}

export async function verifyGeneratedTerrain({ evaluate,cdp,waitFor,evidence,modelRequests }) {
  const before = modelRequests()
  const map = "document.querySelector('.organization-map')"
  const render = `JSON.parse(${map}?.dataset.renderStats??'{}')`
  const pose = `JSON.parse(${map}?.dataset.walkPose??'null')`
  const terrain = `${render}.generatedWorld?.terrain`
  const marker = `${terrain}?.anchored.find(item=>item.id==='grade-marker')`
  const button = (scope,text)=>`[...document.querySelectorAll(${JSON.stringify(scope+' button')})].find(item=>item.textContent.trim()===${JSON.stringify(text)})`
  const click = locator=>evaluate(`(${locator}).click()`)
  const set = (locator,value)=>evaluate(`(() => {
    const element = (${locator})
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element),'value').set.call(element,${JSON.stringify(value)})
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement?'change':'input',{bubbles:true}))
  })()`)
  const file = async (name,crop=false)=>{
    const clip = crop && await evaluate(`(() => {
      const {x,y,width,height} = ${map}.querySelector('canvas').getBoundingClientRect()
      return { x:Math.ceil(x),y:Math.ceil(y),width:Math.floor(width)-2,height:Math.floor(height)-2,scale:1 }
    })()`)
    const { data } = await cdp('Page.captureScreenshot',{format:'png',...(clip && {clip})})
    await writeFile(join(evidence,name),Buffer.from(data,'base64'))
  }
  const key = (type,value)=>cdp('Input.dispatchKeyEvent',{type,code:value.startsWith('Arrow') ? value : 'Key'+value.toUpperCase(),key:value})
  const walkUntil = async (name,description,expression)=>{
    await key('keyDown',name)
    try {
      return await evaluate(`new Promise((resolve,reject)=>{
        const observer = new MutationObserver(check)
        const timeout = setTimeout(()=>{
          observer.disconnect()
          reject(new Error(${JSON.stringify('Timed out waiting for '+description)} + ': ' + JSON.stringify(${pose})))
        },12000)
        function check() {
          const result = ${expression}
          if (result) { clearTimeout(timeout);observer.disconnect();resolve(result) }
        }
        observer.observe(${map},{attributes:true,attributeFilter:['data-walk-pose']})
        check()
      })`)
    } finally { await key('keyUp',name) }
  }
  await cdp('Emulation.setDeviceMetricsOverride',{width:1780,height:1080,deviceScaleFactor:1,mobile:false})
  await waitFor('the Assistant and scene model',()=>evaluate(
    "!!document.querySelector('#assistant-message') && !!document.querySelector('.assistant-composer select')?.value"))
  await evaluate("document.querySelector('#assistant-message').focus()")
  await cdp('Input.insertText',{text:request})
  await evaluate("document.querySelector('.assistant-composer').requestSubmit()")
  const id = await waitFor('the original hillside opens beside the conversation',()=>evaluate(
    `${terrain}?.patches===1 && ${terrain}.anchored.length===8 && document.querySelector('.assistant-dock .assistant-transcript')
      && document.querySelector('.organization-heading select')?.selectedOptions[0]?.textContent===${JSON.stringify(name)}
      && document.querySelector('.organization-heading select').value`))
  const read = `window.merocosm.society({type:'read',id:${JSON.stringify(id)}}).then(result=>result.society)`
  const saved = await evaluate(read)
  assert.equal(saved.nodes[0].appearance.sites[0].items.length,0)
  const markerHeight = await evaluate(`${marker}.height`)
  assert.ok(Math.abs(markerHeight-(.03+.61*3.1))<.001)
  await file('sunstep-assistant.png')
  await file('sunstep-hillside.png',true)

  await click(button('.organization-toolbar','Walk in world'))
  const start = await waitFor('a visitor starts near the foot of the hill',()=>evaluate(pose))
  assert.ok(start.z>8 && start.y<.3)
  await walkUntil('a','reach the center of the trail',`${pose}?.x<-.51 && ${pose}`)
  await evaluate(`(() => {
    const stream = ${map}.querySelector('canvas').captureStream(24)
    const recorder = new MediaRecorder(stream,{mimeType:'video/webm',videoBitsPerSecond:4800000})
    const chunks = []
    window.sunstepWalk = { recorder,stream,chunks }
    recorder.ondataavailable = event=>{ if (event.data.size) chunks.push(event.data) }
    recorder.start()
  })()`)
  const middle = await walkUntil('w','climb the middle of the grade',`${pose}?.z<1.15 && ${pose}.y>1.35 && ${pose}`)
  await file('sunstep-trail-eye-level.png',true)
  const upper = await walkUntil('w','reach the pavilion at the top of the trail',`${pose}?.z<-3.21 && ${pose}.y>2.8 && ${pose}`)
  assert.ok(upper.y>middle.y+.7)
  await file('sunstep-summit.png',true)
  const movie = await evaluate(`new Promise((resolve,reject)=>{
    const {recorder,stream,chunks} = window.sunstepWalk
    recorder.onerror = event=>{ stream.getTracks().forEach(track=>track.stop());reject(event.error) }
    recorder.onstop = ()=>{
      stream.getTracks().forEach(track=>track.stop())
      const reader = new FileReader()
      reader.onload = ()=>resolve(reader.result.split(',')[1])
      reader.onerror = ()=>reject(reader.error)
      reader.readAsDataURL(new Blob(chunks,{type:recorder.mimeType}))
    }
    recorder.stop()
  })`)
  assert.ok(movie.length>25_000)
  await writeFile(join(evidence,'sunstep-trail-walk.webm'),Buffer.from(movie,'base64'))
  const lower = await walkUntil('s','descend the grade',`${pose}?.z>4.2 && ${pose}.y<1.0 && ${pose}`)
  assert.ok(lower.y<upper.y-1.4)
  await click(button('.world-walk-controls','Back to map'))
  await waitFor('return to the World dock',()=>evaluate(`!${pose} && !!document.querySelector('.organization-toolbar')`))
  await evaluate("document.querySelector('.world-artifacts-list summary').click()")
  await click(button('.world-artifacts-list','Summit notebook'))
  const card = '.world-artifact-surface'
  const note = `document.querySelector('${card} [data-artifact-input="note"] textarea')`
  await waitFor('the summit notebook renders its saved notes field',()=>evaluate(`!!${note}`))
  await set(note,'Reached the pavilion by the limestone trail.')
  await click(button(card,'Save inputs'))
  await waitFor('the notebook entry persists on the anchored stand',async()=>{
    const latest = await evaluate(read)
    return latest.nodes[0].appearance.sites[0].generated.find(item=>item.id==='summit-notebook').artifact.blocks
      .some(block=>block.id==='note' && block.value==='Reached the pavilion by the limestone trail.')
  })
  await click(button(card,'Close'))

  await enableSceneTools({ evaluate,waitFor })
  const kit='.site-kit-editor'
  const editor='dialog[open] .generated-asset-editor'
  await evaluate(`(() => {
    const kit = (${button('.organization-toolbar','Outdoor kit')})
    kit.closest('details').open=true
    kit.click()
  })()`)
  const placed = `[...document.querySelectorAll('${kit} label')].find(item=>item.firstChild?.textContent.trim()==='Placed props').querySelector('select')`
  await waitFor('the Outdoor kit opens',()=>evaluate(`!!document.querySelector('${kit}')`))
  await set(placed,'sunstep-hill')
  await click(button(kit,'Edit 3D design'))
  await waitFor('the native terrain editor opens',()=>evaluate(`!!document.querySelector('${editor} .luma-preview-canvas[data-asset]')`))
  await evaluate(`[...document.querySelectorAll('${editor} details')].find(item=>item.firstChild?.textContent==='Shape the terrain').open=true`)
  const height = `document.querySelector('${editor} [aria-label="Height row 4, column 5"]')`
  await set(height,'.72')
  await evaluate(`${height}.scrollIntoView({block:'center'})`)
  await file('sunstep-editing-terrain.png')
  await evaluate(`[...document.querySelectorAll('${editor} details')].find(item=>item.firstChild?.textContent==='Edit trail').open=true`)
  const trailWidth = `[...document.querySelectorAll('${editor} label')].find(item=>item.firstChild?.textContent==='Trail width (m)').querySelector('input')`
  await set(trailWidth,'2.35')
  await click(button(editor,'Apply to layout'))
  await waitFor('the anchored marker rises as part of the terrain draft',()=>evaluate(`${marker}?.height>${markerHeight+.32}`))
  await set(placed,'grade-marker')
  const anchor = `[...document.querySelectorAll('${kit} label')].find(item=>item.textContent.trim()==='Follow terrain')?.querySelector('input')`
  assert.equal(await evaluate(`${anchor}?.checked`),true)
  await evaluate(`${anchor}.click()`)
  await waitFor('turning off terrain anchoring returns this object to the floor',()=>evaluate(`!${marker}`))
  await evaluate(`${anchor}.click()`)
  await waitFor('reenabling terrain anchoring restores the edited height',()=>evaluate(`${marker}?.height>${markerHeight+.32}`))
  await click(button(kit+' footer','Save outdoor layout'))
  await waitFor('the anchored edit is saved in the world',async()=>{
    const world = await evaluate(read)
    return world.revision>saved.revision && world.nodes[0].appearance.sites[0].generated.find(item=>item.id==='sunstep-hill').design.parts[0].heights[3][4]===.72
  })

  await cdp('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:evidence})
  await evaluate("document.querySelector('.organization-world-options summary').click()")
  await click(button('.organization-world-options','Download scene'))
  const exported = await waitFor('the entire editable lookout is downloaded',async()=>
    JSON.parse(await readFile(join(evidence,'sunstep-lookout.world-scene.json'),'utf8')))
  assert.equal(exported.scene.designs.find(item=>item.design.name==='Sunstep hill and trail').design.parts[0].trail.width,2.35)
  assert.equal(exported.scene.places[0].appearance.sites[0].generated.find(item=>item.id==='grade-marker').terrainAnchor,true)
  assert.equal(modelRequests()-before,2)
  return { generatedFromChat:true,terrainPatches:1,anchoredAssets:8,climbMeters:Number((upper.y-start.y).toFixed(2)),
    smoothDescent:true,editedHeight:.72,editedTrailWidth:2.35,anchorsFollowEdits:true,persistedSummitNotebook:true,portableScene:true,fixtureModel:true }
}
