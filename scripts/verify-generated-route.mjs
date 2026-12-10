import assert from 'node:assert/strict'
import { readFile,writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { enableSceneTools } from './verify-world-work.mjs'

const name = 'Aster Survey Court'
const request = 'Build Aster Survey Court, a friendly coastal garden where four small fictional craft circle a pond for a garden survey. Use one original pearl ceramic and sea-glass design with copper rotor rings, separate spinning rotors, and four staggered flight paths. Give the courtyard a survey console with saved run and speed controls, a live count of craft moving, and a 0–100 percent chart of actual route progress for each craft. Put the chart on its world display as well. Start paused. Use warm afternoon light.'
const part = (shape,material,at,size,extra={})=>({ shape,material,at,size,...extra })
const object = (id,x,z,name,finish,size,parts,extra={})=>({
  id,x,z,rotation:0,design:{ version:1,name,finish,size,parts },...extra,
})
const octagon = [[-.47,-.24],[-.27,-.47],[.23,-.49],[.47,-.29],[.49,.20],[.29,.47],[-.25,.47],[-.48,.21]]
const fuselage = [[-.475,-.14],[-.379,-.37],[-.19,-.49],[.19,-.49],[.39,-.38],[.48,-.14],[.47,.11],[.36,.32],[.15,.485],[-.15,.485],[-.36,.32],[-.46,.11]]

function asterCourt() {
  const landing = object('aster-landing',0,2.1,'Warmed limestone court','peach',[11.8,.29,11.9],[
    part('extrusion','ceramic',[0,.109,0],[11.8,.218,11.9],{plane:'xz',outline:octagon,
      tint:'#e9d8bc',surface:{texture:'limestone',scale:.82}}),
    part('extrusion','wood',[0,.243,2.60],[5.65,.054,5.14],{plane:'xz',outline:octagon,tint:'#bd956f',surface:{grain:'z'}}),
    ...Array.from({length:13},(_,index)=>part('panel','metal',[0,.274, .31+index*.38],[5.1,.012,.017],{tint:'#ac8666'})),
    ...[-2.8,2.8].map(x=>part('sweep','enamel',[x,.255,2.74],[.23,.065,4.7],{
      tint:'#78a99a',path:[[0,0,-.478],[.12,0,-.28],[-.08,0,.24],[0,0,.482]].map(point=>[...point,.02])})),
  ])
  const basinOutline = [[-.47,-.19],[-.35,-.44],[-.05,-.49],[.14,-.40],[.40,-.42],[.48,-.08],[.40,.23],[.23,.48],[-.27,.43],[-.45,.17]]
  const pond = object('aster-pond',.41,-1.47,'Aster glazed catchment','jade',[7.5,.62,5.68],[
    part('extrusion','ceramic',[0,.134,0],[7.5,.268,5.68],{plane:'xz',outline:basinOutline,
      tint:'#ccad8c',surface:{texture:'limestone',scale:1.14}}),
    part('extrusion','enamel',[0,.302,0],[6.88,.105,4.91],{plane:'xz',outline:basinOutline,tint:'#548f86'}),
    part('sweep','metal',[0,.386,0],[7.26,.16,5.22],{closed:true,tint:'#bf9a65',
      path:basinOutline.map(([x,z])=>[x*.935,0,z*.92,.054])}),
    part('water','water',[0,.373,0],[6.77,.041,4.75],{outline:basinOutline,flow:{direction:27,speed:.23,ripple:.41},tint:'#46918f'}),
    ...[-2.13,2.08].map((x,index)=>part('sprig','leaf',[x,.476,index===0?.35:-.87],[1.11,.28,1.31],{tint:'#79995f'})),
  ],{elevation:.218})
  const console = object('survey-console',0,6.02,'Aster survey console','jade',[2.05,1.75,1.19],[
    part('shell','ceramic',[0,.119,0],[1.97,.238,1.15],{tint:'#e6d7bf'}),
    part('lathe','ceramic',[0,.613,0],[1.53,.81,.96],{tint:'#eee3ce',
      profile:[[.498,-.5],[.491,-.404],[.37,-.21],[.28,.06],[.29,.29],[.403,.455],[.439,.5]]}),
    part('shell','enamel',[0,1.054,0],[1.86,.269,1.13],{tint:'#629d90'}),
    part('shell','wood',[0,1.209,0],[1.81,.085,1.07],{tint:'#bf9672'}),
    part('panel','light',[0,1.056,.54],[.52,.031,.057],{tint:'#fbe2a1'}),
  ],{elevation:.273,artifact:{title:'Aster survey controls',display:{blocks:['moving','fleet-progress','fly','speed'],width:1.64,at:[0,1.57,.58]},blocks:[
    {type:'check',id:'fly',label:'Run the survey',done:false},
    {type:'number',id:'speed',label:'Survey speed',min:.5,max:2,step:.25,value:1,unit:'×'},
    {type:'reading',id:'moving',label:'Craft moving',source:{scope:'site',metric:'moving-routes'}},
    {type:'reading',id:'fleet-size',label:'Craft in scene',source:{scope:'site',metric:'routed-objects'}},
    {type:'reading',id:'lead-height',label:'Lead scout height',source:{scope:'object',floor:0,objectId:'aster-scout-1',metric:'route-height'}},
    ...Array.from({length:4},(_,index)=>({type:'reading',id:'progress-'+(index+1),label:'Aster 0'+(index+1)+' progress',
      source:{scope:'object',floor:0,objectId:'aster-scout-'+(index+1),metric:'route-progress'}})),
    {type:'chart',id:'fleet-progress',label:'Route progress',unit:'%',range:{min:0,max:100},
      bars:Array.from({length:4},(_,index)=>({label:'Aster 0'+(index+1),input:'progress-'+(index+1)}))},
    {type:'notes',id:'notes',label:'Flight observations',value:''},
  ],sections:[
    {title:'Flight controls',columns:2,blocks:['fly','speed']},
    {title:'Fleet overview',columns:2,blocks:['moving','fleet-size','lead-height']},
    {title:'Live routes',blocks:['fleet-progress']},
    {title:'Craft readings',columns:2,blocks:['progress-1','progress-2','progress-3','progress-4']},
    {title:'Field notes',blocks:['notes']},
  ]}})
  const alcove = object('range-shelter',-.15,-4.92,'Open sea-glass shade shelter','jade',[7.8,3.75,3.8],[
    part('extrusion','ceramic',[0,.078,0],[7.8,.156,3.8],{plane:'xz',outline:octagon,tint:'#ead7b7'}),
    ...[-2.94,2.94].flatMap(x=>[-1.3,1.28].map(z=>part('lathe','ceramic',[x,1.48,z],[.45,2.68,.45],{
      profile:[[.49,-.5],[.46,-.43],[.27,-.15],[.23,.25],[.34,.41],[.425,.49]],tint:'#efe4d3'}))),
    ...[-1.25,0,1.25].map(z=>part('sweep','metal',[0,3.08,z],[7.46,1.03,.38],{tint:'#b99a72',
      path:[[-.477,-.24,0,.073],[-.3,.16,.14,.083],[-.05,.35,-.1,.085],[.2,.17,.2,.08],[.477,-.24,0,.073]]})),
    ...Array.from({length:16},(_,i)=>{
      const x=(i-7.5)*.426
      return part('panel',i%4===0?'glass':'wood',[x,2.96+.41*Math.cos(Math.PI*x/7.3),0],[.32,.074,3.45],{tint:i%4===0?'#82bebd':'#d0ac8a'})
    }),
    part('shell','wood',[0,.517,-.86],[5.68,.208,.76],{tint:'#c49873'}),
    ...[-1.92,1.92].map(x=>part('arch','ceramic',[x,.236,-.86],[.52,.472,.72],{tint:'#e5ceb3'})),
  ])
  const planter = object('coral-shrubs',4.95,2.43,'Coral ceramic reed beds','peach',[1.73,1.41,1.23],[
    part('lathe','ceramic',[0,.267,0],[1.7,.534,1.2],{tint:'#d4a081',
      profile:[[.37,-.5],[.438,-.37],[.48,.06],[.49,.28],[.43,.49]]}),
    part('shell','dark',[0,.506,0],[1.28,.05,.94],{tint:'#545144'}),
    ...[-.38,0,.38].map((x,i)=>part('sprig','leaf',[x,.917,0],[.73,.86,.94],{tint:['#70976a','#9aaa70','#859a62'][i]})),
  ],{elevation:.21})
  const craft = object('aster-scout-1',0,0,'Aster sea-glass scout','glacier',[2.33,.78,1.9],[
    part('extrusion','ceramic',[0,.311,.035],[1.43,.274,1.71],{ plane:'xz',label:'Pearl ceramic fuselage',tint:'#f5ead8',
      outline:fuselage}),
    part('shell','dark',[0,.21,-.10],[1.22,.173,1.45],{tint:'#35565c',label:'Tapered underside'}),
    part('sweep','ceramic',[0,.438,.035],[1.52,.12,1.79],{closed:true, label:'Rounded porcelain rim',tint:'#eee1cc',
      path:fuselage.map(([x,z])=>[x*.96,.04,z*.96,.031])}),
    part('lathe','glass',[0,.512,.215],[.88,.369,1.03],{tint:'#6dacae',label:'Sea-glass canopy',
      profile:[[.48,-.5],[.49,-.39],[.456,-.16],[.397,.09],[.316,.28],[.17,.445],[0,.5]]}),
    part('lathe','enamel',[0,.497,-.482],[.815,.203,.62],{tint:'#598e94',label:'Glazed rear fairing',
      profile:[[.47,-.5],[.49,-.38],[.472,-.14],[.41,.14],[.31,.36],[.18,.465],[0,.5]]}),
    ...[-.46,.46].map(x=>part('sweep','metal',[x,.446,.17],[.20,.09,.98],{label:'Champagne shoulder trim',tint:'#bb9a6e',
      path:[[-Math.sign(x)*.21,0,-.46],[Math.sign(x)*.1,.06,-.21],[Math.sign(x)*.18,.08,.12],[-Math.sign(x)*.27,.04,.44]].map(point=>[...point,.018])})),
    part('panel','light',[0,.359,.823],[.45,.043,.053],{tint:'#a8f4d8',label:'Mint nose locator'}),
    ...[-.18,-.06,.06,.18].map(x=>part('panel','metal',[x,.465,-.73],[.06,.016,.143],{tint:'#ac976f'})),
    ...[-1,1].flatMap((side,index)=>{
      const x=.819*side
      return [
        part('sweep','enamel',[side*.603,.305,-.103],[.61,.27,.48],{tint:'#468d88',label:'Glazed rotor arm',
          path:[[-side*.405,-.05,-.25,.042],[-side*.13,.10,-.11,.059],[side*.13,.13,.095,.052],[side*.41,.04,.179,.036]]}),
        part('sweep','metal',[x,.396,-.165],[.67,.15,.67],{closed:true,tint:'#cba072',label:'Copper rotor guard',
          path:Array.from({length:10},(_,i)=>[Math.cos(i*Math.PI/5)*.444,0,Math.sin(i*Math.PI/5)*.444,.030])}),
        part('lathe','ceramic',[x,.365,-.165],[.179,.189,.179],{tint:'#f2e7d7',label:'Ceramic rotor hub',
          profile:[[.43,-.5],[.49,-.39],[.45,.17],[.31,.45],[.18,.49]]}),
        part('fin','dark',[x,.422,-.165],[.516,.025,.084],{joint:index,tint:'#315458',label:'Carbon blades'}),
        part('fin','dark',[x,.426,-.165],[.092,.025,.516],{joint:index,tint:'#315458'}),
        part('lathe','enamel',[x,.45,-.165],[.112,.042,.112],{joint:index,tint:'#6bb19b',
          profile:[[.44,-.5],[.49,-.24],[.40,.20],[.33,.49]]}),
        part('panel','light',[x,.41,.158],[.112,.031,.036],{label:'Amber wing locator',tint:'#ffdc95'}),
        part('lathe','dark',[x,.16,-.105],[.21,.135,.235],{tint:'#345e61',
          profile:[[.30,-.5],[.47,-.26],[.48,.16],[.41,.5]]}),
      ]
    }),
  ])
  craft.design.joints=[-.819,.819].map((x,index)=>({ at:[x,.424,-.165],axis:'y',motion:'turn',amount:1,seconds:.31+index*.06 }))
  craft.design.lights=[{at:[0,.31,.84],color:'#a8f4d8',intensity:1.8,range:1.7}]
  const objects = [console,landing,pond,alcove,planter,{...planter,id:'west-reeds',x:-4.67,z:5.1,rotation:2}]
  for (let index=0;index<4;index++) {
    const lane = index%2, height = 2.65+lane*.70
    const badge = index===0 ? { title:'Aster 1',display:{blocks:['kind'],width:.54,at:[0,.31,.899]},
      blocks:[{type:'metric',id:'kind',label:'Survey unit',value:'ASTER 01'}] } : undefined
    objects.push({ ...craft,id:'aster-scout-'+(index+1),artifact:badge,route:{ mode:'loop',seconds:14+lane*2,offset:index*.245,
      points:[[-3.8-lane,height,4.3],[-5.5-lane,height+.6,.2],[-4.7-lane,height+1,-4.7],
        [0,height+1.27,-6.3],[4.8+lane,height+.97,-4.4],[5.4+lane,height+.46,.37],[3.6+lane,height,4.39],[0,height-.24,5.2]]
        .map(([x,y,z])=>[x,Number(y.toFixed(3)),z]),
    } })
  }
  return objects
}

export function routeFixture(prompt) {
  if (prompt.includes('You design original 3D outdoor worlds in Merocosm.')) {
    assert.ok(prompt.includes(request) && prompt.includes('To animate a whole prop along a path'))
    assert.ok(prompt.includes('Use read-only live artifact blocks'))
    const designs = new Map()
    const objects = asterCourt().map(({ design,...item })=>{
      if (!designs.has(design.name)) designs.set(design.name,{id:item.id+'-design',design})
      return { ...item,designId:designs.get(design.name).id }
    })
    const motionLinks = objects.filter(item=>item.route).flatMap(item=>[['fly','enabled'],['speed','rate']].map(([inputId,channel])=>({
      source:{floor:0,objectId:'survey-console'},target:{floor:0,objectId:item.id,channel},inputId,
    })))
    return { version:1,landscape:'garden',lighting:'golden-hour',objects,designs:[...designs.values()],motionLinks }
  }
  if (prompt.includes('You are the personal assistant in Merocosm') && prompt.includes(request)) {
    return { reply:'I’ll build the court and open the survey console beside this conversation.',
      actions:[{type:'generateWorld',name,brief:request}],memories:[] }
  }
}

export async function verifyGeneratedRoutes({ evaluate,cdp,waitFor,evidence,modelRequests }) {
  const before = modelRequests()
  const map = "document.querySelector('.organization-map')"
  const stats = `JSON.parse(${map}?.dataset.renderStats??'{}')`
  const routes = `${stats}.generatedWorld?.routes`
  const badge = `${stats}.generatedWorld?.readouts.find(item=>item.id==='aster-scout-1')`
  const card = '.world-artifact-surface'
  const moving = `document.querySelector('${card} [data-live-reading="moving"] dd')?.dataset.readingValue`
  const bars = `[...document.querySelectorAll('${card} figure[aria-label="Route progress"] output')].map(output=>output.dataset.readingValue)`
  const consoleDisplay = `${stats}.generatedWorld?.readouts.find(item=>item.id==='survey-console')`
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
  const input = id=>`document.querySelector('${card} [data-artifact-input="${id}"] input')`
  const fleet = await (async()=>{
    await cdp('Emulation.setDeviceMetricsOverride',{width:1770,height:1080,deviceScaleFactor:1,mobile:false})
    await waitFor('the Assistant and scene model',()=>evaluate(
      "!!document.querySelector('#assistant-message') && !!document.querySelector('.assistant-composer select')?.value"))
    await evaluate("document.querySelector('#assistant-message').focus()")
    await cdp('Input.insertText',{text:request})
    await evaluate("document.querySelector('.assistant-composer').requestSubmit()")
    return waitFor('the court opens with four stationary craft on different paths',()=>evaluate(
      `${routes}?.length===4 && ${routes}.every(item=>!item.running) &&
        document.querySelector('.organization-heading select')?.selectedOptions[0]?.textContent===${JSON.stringify(name)}
        && document.querySelector('.organization-heading select').value`))
  })()
  const read = `window.merocosm.society({type:'read',id:${JSON.stringify(fleet)}}).then(result=>result.society)`
  const saved = await evaluate(read)
  const first = await evaluate(routes)
  const badgePaints = await evaluate(`${badge}?.paints`)
  assert.equal(new Set(first.map(item=>item.progress)).size,4)
  assert.ok(badgePaints>0)
  assert.equal(saved.nodes[0].appearance.motionLinks.length,8)
  await file('aster-assistant.png')
  await evaluate("document.querySelector('.world-artifacts-list summary').click()")
  await click(button('.world-artifacts-list','Aster survey controls'))
  await waitFor('the saved run control and four live chart bars are visible',()=>evaluate(
    `${input('fly')}?.checked===false && ${moving}==='0' && ${bars}.length===4 && ${bars}.every(value=>value!==undefined)`))
  const initialBuilds = await evaluate(`${stats}.sceneBuilds`)
  await click(input('fly'))
  await waitFor('the panel starts every craft',()=>evaluate(`${moving}==='4'`))
  await waitFor('each craft advances from the departure pose',()=>evaluate(
    `Math.abs(Number(${bars}[0])-${first[0].progress*100})>7`))
  assert.equal(await evaluate(`${badge}.paints`),badgePaints)
  await set(input('speed'),'1.5')
  await click(button(card,'Save inputs'))
  await waitFor('the new fleet speed is saved',async()=>{
    const world = await evaluate(read)
    return world.nodes[0].appearance.sites[0].generated.find(item=>item.id==='survey-console').artifact.blocks
      .some(block=>block.id==='speed' && block.value===1.5)
  })
  await evaluate(`document.querySelector('${card} figure[aria-label="Route progress"]').scrollIntoView({block:'center'})`)
  await file('aster-fleet-controls.png')
  const note = `document.querySelector('${card} [data-artifact-input="notes"] textarea')`
  await evaluate(`${note}.scrollIntoView({block:'center'});${note}.focus()`)
  await cdp('Input.insertText',{text:'All four scouts are circling the catchment.'})
  const windowless = await waitFor('the notes are in view while the 3D map is out of view',()=>evaluate(
    `${map}.getBoundingClientRect().bottom<0 && document.activeElement===${note} && ${bars}`))
  await waitFor('the chart keeps updating during offscreen simulation without interrupting the note',()=>evaluate(
    `document.activeElement===${note} && ${note}.value==='All four scouts are circling the catchment.'
      && JSON.stringify(${bars})!==${JSON.stringify(JSON.stringify(windowless))}`))
  await click(button(card,'Save inputs'))
  await waitFor('the saved observation appears in the world',async()=>{
    const world = await evaluate(read)
    return world.nodes[0].appearance.sites[0].generated.find(item=>item.id==='survey-console').artifact.blocks
      .some(block=>block.id==='notes' && block.value.startsWith('All four scouts'))
  })
  await click(button(card,'Close'))
  await evaluate(`${map}.scrollIntoView({block:'center'})`)
  await waitFor('all four routes and rotors adopt the shared speed without rebuilding the scene',()=>evaluate(
    `${routes}.every(item=>item.rate===1.5 && item.running) &&
      ${stats}.generatedWorld.controlled.every(item=>item.elapsed>0) && ${stats}.sceneBuilds===${initialBuilds}`))
  await click(button('.organization-toolbar','Walk in world'))
  const pose = `JSON.parse(${map}?.dataset.walkPose??'null')`
  await waitFor('the camera is at walking height facing the console',()=>evaluate(pose))
  const key = (type,value)=>cdp('Input.dispatchKeyEvent',{type,code:'Key'+value.toUpperCase(),key:value})
  await key('keyDown','w')
  try {
    await waitFor('the visitor reaches the live 3D console',()=>evaluate(
      `${pose}?.z<9.5 && ${pose}.z>8.25 && ${consoleDisplay}?.blocks===4`))
  } finally { await key('keyUp','w') }
  const displayPaint = await evaluate(`${consoleDisplay}.paints`)
  await waitFor('the chart on the physical screen repaints as the craft move',()=>evaluate(
    `${consoleDisplay}?.paints>${displayPaint}`))
  await file('aster-world-dashboard.png',true)
  await click(button('.world-walk-controls','Back to map'))
  await waitFor('the World map regains focus',()=>evaluate(`!${pose} && !!document.querySelector('.organization-toolbar')`))
  const target = await evaluate(`(() => {
    ${map}.scrollIntoView({block:'center'})
    const bounds = ${map}.querySelector('canvas').getBoundingClientRect()
    return { x:bounds.left+bounds.width*.50,y:bounds.top+bounds.height*.54 }
  })()`)
  await cdp('Input.dispatchMouseEvent',{type:'mouseWheel',...target,deltaX:0,deltaY:-241})
  const video = await evaluate(`new Promise((resolve,reject)=>{
    const stream = ${map}.querySelector('canvas').captureStream(24)
    const recorder = new MediaRecorder(stream,{mimeType:'video/webm',videoBitsPerSecond:4800000})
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
    setTimeout(()=>recorder.stop(),4800)
  })`)
  assert.ok(video.length>25_000)
  await writeFile(join(evidence,'aster-flight.webm'),Buffer.from(video,'base64'))
  await file('aster-flight.png',true)
  const openConsole = async()=>{
    await evaluate(`(() => {
      const list=document.querySelector('.world-artifacts-list')
      if (!list.open) list.querySelector('summary').click()
    })()`)
    await click(button('.world-artifacts-list','Aster survey controls'))
  }
  await openConsole()
  await click(input('fly'))
  const held = await waitFor('the fleet stops at its current pose',()=>evaluate(`${moving}==='0' && ${bars}`))
  await evaluate("new Promise(resolve=>setTimeout(resolve,250))")
  assert.deepEqual(await evaluate(bars),held)
  await click(button(card,'Edit artifact'))
  const editorForm = "document.querySelector('dialog[aria-label=\\\"Edit artifact\\\"][open] .artifact-editor')"
  await waitFor('the artifact editor opens with scene readings',()=>evaluate(`!!${editorForm}`))
  await click(button('.artifact-editor-block-list','Lead scout height'))
  const readingSource = `[...${editorForm}.querySelectorAll('label')].find(label=>label.firstChild?.textContent==='Reading source').querySelector('select')`
  await set(readingSource,'object/route-height/0/aster-scout-3/')
  await evaluate(`${editorForm}.requestSubmit()`)
  await waitFor('the operator can rebind a reading to a different craft',async()=>{
    const world = await evaluate(read)
    return world.nodes[0].appearance.sites[0].generated.find(item=>item.id==='survey-console').artifact.blocks
      .some(block=>block.id==='lead-height' && block.source.objectId==='aster-scout-3')
  })
  await click(button(card,'Close'))

  const kit='.site-kit-editor'
  const editor='dialog[open] .generated-asset-editor'
  await enableSceneTools({ evaluate,waitFor })
  await evaluate(`(() => {
    const kit = (${button('.organization-toolbar','Outdoor kit')})
    kit.closest('details').open=true
    kit.click()
  })()`)
  const field = (label,element='input')=>`[...document.querySelectorAll('${editor} label')]
    .find(item=>item.firstChild?.textContent.trim()===${JSON.stringify(label)})?.querySelector(${JSON.stringify(element)})`
  const placed = `[...document.querySelectorAll('${kit} label')].find(item=>item.firstChild?.textContent.trim()==='Placed props').querySelector('select')`
  await waitFor('the Outdoor kit opens',()=>evaluate(`!!document.querySelector('${kit}')`))
  await set(placed,'aster-scout-2')
  await click(button(kit,'Edit 3D design'))
  await waitFor('the Scout appears in the native 3D editor',()=>evaluate(`!!document.querySelector('${editor} .luma-preview-canvas[data-asset]')`))
  await click(button(editor,'Play motion'))
  await waitFor('the separate rotors play on the 3D craft',()=>evaluate(
    `Number(document.querySelector('${editor} .luma-preview-canvas').dataset.motionSeconds)>.4`))
  await click(button(editor,'Path'))
  await file('aster-scout-model.png')
  await set(field('Cycle time (s)'),'19')
  await set(field('Height 2'),'4.1')
  await waitFor('the route preview updates with its edited waypoint',()=>evaluate(
    `!!document.querySelector('${editor} [aria-label="Motion path in top view"]') && ${field('Height 2')}.valueAsNumber===4.1`))
  await file('aster-route-editor.png')
  await cdp('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:evidence})
  await click(button(editor,'Download 3D object'))
  const scout = await waitFor('the editable scout downloads with its route and rotor joints',async()=>
    JSON.parse(await readFile(join(evidence,'aster-sea-glass-scout.world-object.json'),'utf8')))
  assert.equal(scout.object.route.seconds,19)
  assert.equal(scout.object.design.joints[0].seconds,.31)
  await click(button(editor,'Apply to layout'))
  await click(button(kit+' footer','Save outdoor layout'))
  await waitFor('the edited flight path persists on just one copy',async()=>{
    const world = await evaluate(read)
    const placements = world.nodes[0].appearance.sites[0].generated
    const edited = placements.find(item=>item.id==='aster-scout-2')
    return edited.route.seconds===19 && edited.route.points[1][1]===4.1 && placements.find(item=>item.id==='aster-scout-1').route.seconds===14
  })
  await openConsole()
  await click(input('fly'))
  await waitFor('the saved fleet can resume after editing a path',()=>evaluate(`${moving}==='4'`))
  await cdp('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:evidence})
  await evaluate("document.querySelector('.organization-world-options summary').click()")
  await click(button('.organization-world-options','Download scene'))
  const exported = await waitFor('the portable site contains all the routes and controls',async()=>
    JSON.parse(await readFile(join(evidence,'aster-survey-court.world-scene.json'),'utf8')))
  const portable = exported.scene.places[0].appearance
  const scouts = portable.sites[0].generated.filter(item=>item.id.startsWith('aster-scout'))
  assert.equal(scouts.length,4)
  assert.equal(new Set(scouts.map(item=>item.designId)).size,1)
  assert.equal(portable.motionLinks.length,8)
  const display = portable.sites[0].generated.find(item=>item.id==='survey-console').artifact
  assert.equal(display.blocks.find(block=>block.id==='lead-height').source.objectId,'aster-scout-3')
  assert.equal(display.blocks.filter(block=>block.type==='reading').length,7)
  assert.ok(display.blocks.filter(block=>block.type==='reading').every(block=>!('value' in block)))
  assert.equal(modelRequests()-before,2)
  return { generatedFromChat:true,sharedDesigns:1,flightPaths:4,speed:1.5,pausedInPlace:true,editedRouteSeconds:19,
    independentlyAnimatedRotors:true,movingReadout:true,liveChartBars:4,offscreenReadings:true,preservedNoteDraft:true,
    reboundReading:true,physicalDashboard:true,portableScout:true,portableScene:true,fixtureModel:true }
}
