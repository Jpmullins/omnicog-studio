import assert from 'node:assert/strict'
import { readFile,writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { artifactMount,artifactReadout,artifactReadoutPixels,readoutControls } from "@merocosm/worlds/shared/artifact-readout"
import { siteMountHeight } from "@merocosm/worlds/ui/luma-site-layout"
import { walkEyeHeight } from "@merocosm/worlds/ui/luma-walk-camera"
import { worldWalkFov } from "@merocosm/worlds/ui/world-walk"

const title = 'Horizon Garden'
const request = 'Build Horizon Garden, a welcoming coastal observatory entry in apricot ceramic, sea glass and ash. Give the entrance a glazed panel that slides into a recess when a visitor taps the saved Open entrance switch on the 3D display. Make the entrance walkable once the panel is clear. Use golden-hour light.'
const part = (shape,material,at,size,fields={})=>({ shape,material,at,size,...fields })
const design = (name,finish,size,parts,fields={})=>({version:1,name,finish,size,parts,...fields})

function gateScene() {
  const gate = design('Horizon Observatory entrance','peach',[7.1,3.5,1.35],[
    ...[-1.30,1.30].flatMap(x=>[
      part('lathe','ceramic',[x,1.43,.12],[.32,2.86,.57],{tint:'#f0e1ca',
        profile:[[.49,-.5],[.47,-.43],[.345,-.35],[.32,.29],[.405,.41],[.49,.5]]}),
      part('shell','metal',[x,.17,.12],[.47,.24,.55],{tint:'#9e7755'}),
    ]),
    part('sweep','ceramic',[0,2.94,.13],[3.52,.99,.5],{tint:'#ead8b9',
      path:[[-.43,-.33,0,.08],[-.369,.10,.12,.115],[-.161,.339,.099,.128],[.134,.341,-.065,.118],
        [.375,.122,-.057,.10],[.445,-.26,0,.064]]}),
    part('sweep','metal',[0,2.98,.36],[3.52,.93,.23],{tint:'#b99062',
      path:[[-.446,-.38,0,.022],[-.28,.24,0,.028],[.03,.40,.03,.037],[.299,.20,0,.027],[.46,-.34,0,.021]]}),
    part('shell','ceramic',[2.40,1.32,.085],[1.87,2.64,.32],{tint:'#eadcc4'}),
    part('shell','wood',[2.40,1.39,.268],[1.64,2.24,.097],{tint:'#bc9577'}),
    ...Array.from({length:9},(_,i)=>part('panel','enamel',[1.69+i*.176,1.39,.331],[.041,2.17,.065],{tint:'#5a9e96'})),
    part('panel','metal',[0,2.52,-.205],[6.63,.12,.26],{tint:'#a9835b'}),
    part('shell','metal',[-1.31,1.53,.33],[1.12,.66,.137],{tint:'#a47a52'}),
    part('shell','dark',[-1.31,1.53,.414],[1.02,.54,.048],{tint:'#24434c'}),
    part('extrusion','glass',[0,1.23,-.195],[2.06,2.32,.135],{joint:0,tint:'#6cbdc0',
      outline:[[-.49,-.49],[.435,-.49],[.492,-.435],[.492,.336],[.442,.467],[-.363,.49],[-.49,.351]]}),
    part('sweep','enamel',[0,1.25,-.100],[2.12,2.35,.2],{joint:0,closed:true,tint:'#457d7b',
      path:[[-.427,-.449,0,.038],[.422,-.45,0,.038],[.449,.309,0,.036],[.344,.447,0,.042],[-.315,.432,0,.047],[-.453,.308,0,.037]]}),
    ...[-.51,-.37,-.21].map(x=>part('panel','ceramic',[x,1.36,-.108],[.07,.075,.027],{joint:0,tint:'#e6ddd2'})),
    part('panel','metal',[.74,1.02,-.094],[.16,.225,.07],{joint:0,tint:'#c6a16d'}),
  ],{joints:[{ motion:'slide',axis:'x',amount:2.18,seconds:1.45,at:[0,0,0] }]})
  const court = design('Ash approach and glazed terrace','jade',[12,.25,16],[
    part('extrusion','ceramic',[0,.077,0],[12,.154,16],{plane:'xz',tint:'#dfd5bd',surface:{texture:'limestone'},
      outline:[[-.49,-.33],[-.38,-.49],[.39,-.49],[.49,-.30],[.49,.35],[.39,.48],[-.385,.49],[-.49,.32]]}),
    part('shell','wood',[0,.155,.37],[3.35,.059,14.6],{tint:'#c99b70',surface:{grain:'z'}}),
    ...Array.from({length:18},(_,i)=>part('panel','metal',[0,.189,-6.2+i*.77],[3.13,.015,.019],{tint:'#9c7459'})),
  ])
  const planter = design('Porcelain reed planter','jade',[1.7,1.55,1.2],[
    part('lathe','ceramic',[0,.34,0],[1.65,.66,1.15],{tint:'#eee1c9',profile:[[.30,-.5],[.41,-.42],[.44,-.25],[.48,.25],[.49,.41],[.467,.5]]}),
    part('lathe','dark',[0,.62,0],[1.44,.09,1.01],{tint:'#3d5650',profile:[[.48,-.5],[.5,.4],[.446,.5]]}),
    part('sprig','leaf',[.26,1.1,-.09],[.94,.86,.72],{tint:'#82a771'}),
    part('sprig','leaf',[-.24,1.04,.115],[.93,.76,.79],{tint:'#6e9e77'}),
  ])
  const beacon = design('Honey glass path beacon','peach',[.62,1.72,.62],[
    part('shell','ceramic',[0,.115,0],[.6,.22,.59],{tint:'#eee6d4'}),
    part('lathe','metal',[0,.72,0],[.36,1.04,.36],{tint:'#ad8560',profile:[[.49,-.5],[.38,-.41],[.29,.37],[.338,.45],[.45,.5]]}),
    part('lathe','glass',[0,1.44,0],[.56,.4,.56],{tint:'#a6d0c8',profile:[[.36,-.5],[.472,-.38],[.492,.09],[.402,.455],[.281,.5]]}),
    part('column','light',[0,1.43,0],[.24,.31,.24],{tint:'#f3cc8c'}),
    part('lathe','ceramic',[0,1.64,0],[.55,.15,.55],{tint:'#efe0c9',profile:[[.48,-.5],[.493,-.24],[.44,.17],[.215,.5]]}),
  ])
  return { version:1,landscape:'garden',lighting:'golden-hour',designs:[
    {id:'entry-design',design:gate},{id:'court-design',design:court},{id:'planter-design',design:planter},{id:'beacon-design',design:beacon},
  ],objects:[
    {id:'court',designId:'court-design',x:0,z:0},
    {id:'observatory-gate',designId:'entry-design',x:0,z:0,elevation:.195,motionInputs:{travel:'open'},artifact:{
      title:'Observatory entry',display:{blocks:['open'],width:1.02,at:[-1.31,1.53,.453]},
      blocks:[{type:'check',id:'open',label:'Open entrance',done:false}],
    }},
    {id:'reeds-east',designId:'planter-design',x:3.75,z:2.15,elevation:.156},
    {id:'reeds-west',designId:'planter-design',x:-2.91,z:-2.52,elevation:.156,rotation:2},
    {id:'beacon-east',designId:'beacon-design',x:1.83,z:3.65,elevation:.156},
    {id:'beacon-west',designId:'beacon-design',x:-1.83,z:3.65,elevation:.156},
  ] }
}

export function gateFixture(prompt) {
  if (prompt.includes('You design original 3D outdoor worlds in Merocosm.') && prompt.includes(request)) {
    assert.ok(prompt.includes('motion:"slide"'))
    return gateScene()
  }
  if (prompt.includes('You are the personal assistant in Merocosm') && prompt.includes(request)) {
    return { reply:'I’ll build the observatory entrance with an operable screen.',actions:[{type:'generateWorld',name:title,brief:request}],memories:[] }
  }
}

export async function verifySlidingGate({ evaluate,cdp,waitFor,evidence,modelRequests }) {
  const before = modelRequests()
  const map = "document.querySelector('.organization-map')"
  const stats = `JSON.parse(${map}?.dataset.renderStats??'{}')`
  const pose = `JSON.parse(${map}?.dataset.walkPose??'null')`
  const slide = `${stats}.generatedWorld?.slides?.find(item=>item.id==='observatory-gate')`
  const capture = async name=>writeFile(join(evidence,name),Buffer.from((await cdp('Page.captureScreenshot',{format:'png'})).data,'base64'))
  const key = (type,value)=>cdp('Input.dispatchKeyEvent',{type,code:'Key'+value.toUpperCase(),key:value})
  const walkUntil = async (keyName,description,expression)=>{
    await key('keyDown',keyName)
    try {
      return await evaluate(`new Promise((resolve,reject)=>{
        const observer = new MutationObserver(check)
        const timeout = setTimeout(()=>{
          observer.disconnect()
          reject(new Error(${JSON.stringify('Timed out waiting for '+description)}))
        },12000)
        function check() {
          const result = ${expression}
          if (!result) return
          clearTimeout(timeout)
          observer.disconnect()
          resolve(result)
        }
        observer.observe(${map},{attributes:true,attributeFilter:['data-walk-pose']})
        check()
      })`)
    }
    finally { await key('keyUp',keyName) }
  }
  await cdp('Emulation.setDeviceMetricsOverride',{width:1800,height:1000,deviceScaleFactor:1,mobile:false})
  await waitFor('the fixture model and Assistant composer',()=>evaluate(
    "!!document.querySelector('#assistant-message') && !!document.querySelector('.assistant-composer select')?.value"))
  await evaluate("document.querySelector('#assistant-message').focus()")
  await cdp('Input.insertText',{text:request})
  await evaluate("document.querySelector('.assistant-composer').requestSubmit()")
  const id = await waitFor('the generated Horizon Garden opens with the panel retracted to its closed pose',()=>evaluate(
    `${slide}?.position===0 && ${stats}.generatedWorld?.count===6 && document.querySelector('.organization-heading select').value`))
  const read = `window.merocosm.society({type:'read',id:${JSON.stringify(id)}}).then(result=>result.society)`
  const saved = await evaluate(read)
  const gate = saved.nodes[0].appearance.sites[0].generated.find(item=>item.id==='observatory-gate')
  assert.equal(gate.motionInputs.travel,'open')
  assert.equal(gate.design.joints[0].amount,2.18)
  const frame = artifactReadout(gate.artifact), mount = artifactMount(gate.artifact,frame,gate.design.size)
  const button = readoutControls(frame).find(item=>item.action.kind==='toggle')
  const nudge = {
    x:gate.x+mount.at[0]+((button.x+button.width/2)/artifactReadoutPixels-.5)*mount.width,
    y:siteMountHeight+gate.elevation+mount.at[1]+(.5-(button.y+button.height/2)/frame.pixels)*mount.height,
    z:gate.z+mount.at[2],
  }
  await evaluate("[...document.querySelectorAll('.organization-toolbar button')].find(button=>button.textContent==='Walk in world').click()")
  const start = await waitFor('the entrance opens in the walking view',()=>evaluate(pose))
  assert.ok(start.z>5)
  await key('keyDown','w')
  try {
    const reached = await waitFor('the visitor reaches the closed gate',()=>evaluate(
      `${pose}.z>.1 && ${pose}.z<.36 && ${slide}?.position===0 && ${pose}`))
    await delay(420)
    const held = await evaluate(pose)
    assert.ok(held.z>.1 && Math.abs(held.z-reached.z)<.15)
  } finally { await key('keyUp','w') }
  await walkUntil('s','the visitor steps back to the entry console',`${pose}.z>3.72`)
  const back = await evaluate(pose)
  await capture('horizon-gate-closed.png')
  const { left,top,width,height } = await evaluate(`(() => {
    const {left,top,width,height} = ${map}.querySelector('canvas').getBoundingClientRect()
    return { left,top,width,height }
  })()`)
  const x = nudge.x-back.x, y = nudge.y-back.y-walkEyeHeight, z = nudge.z-back.z
  const sin = Math.sin(back.yaw), cos = Math.cos(back.yaw)
  const forward = sin*x+cos*z
  const scale = (height/2)/Math.tan(worldWalkFov*Math.PI/360)/(forward*Math.cos(back.pitch)+y*Math.sin(back.pitch))
  const click = { x:left+width/2+scale*(-cos*x+sin*z),y:top+height/2-scale*(y*Math.cos(back.pitch)-forward*Math.sin(back.pitch)) }
  await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...click,button:'left',buttons:1,clickCount:1})
  await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',...click,button:'left',buttons:0,clickCount:1})
  await waitFor('the mounted switch commands the gate to move toward open',()=>evaluate(`${slide}?.target===1 && ${slide}.position>.15`))
  await capture('horizon-gate-in-motion.png')
  await waitFor('the gate holds open with the display showing its saved setting',()=>evaluate(`${slide}?.position===1`))
  await capture('horizon-gate-open.png')
  await walkUntil('w','the visitor crosses into the open doorway',`${pose}.z<.03 && ${pose}.z>-.38 && ${slide}?.position===1`)
  const opened = await evaluate(read)
  assert.equal(opened.nodes[0].appearance.sites[0].generated.find(item=>item.id==='observatory-gate').artifact.blocks[0].done,true)
  // A second control can request closure while a person is in the doorway.
  await evaluate(`window.merocosm.society({type:'edit',id:${JSON.stringify(id)},revision:${opened.revision},operations:[
    { type:'setWorldArtifactInputs',target:'community',floor:0,objectId:'observatory-gate',changes:[{id:'open',value:false}] }
  ]})`)
  await waitFor('the moving panel stops when it reaches the occupied opening',()=>evaluate(
    `${slide}?.target===0 && ${slide}.blocked===true && ${slide}.position>0`))
  await walkUntil('w','the visitor walks clear of the opening',`${pose}.z<-1.45`)
  await waitFor('the gate completes its saved motion once the doorway is clear',()=>evaluate(
    `${slide}?.target===0 && ${slide}.position===0 && ${slide}.blocked===false`))
  await evaluate("[...document.querySelectorAll('.world-walk-controls button')].find(button=>button.textContent.trim()==='Back to map').click()")
  await waitFor('map controls return after the walkthrough',()=>evaluate("!!document.querySelector('.organization-toolbar button') && !document.querySelector('.world-walk-controls')"))
  await cdp('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:evidence})
  await evaluate("document.querySelector('.organization-world-options summary').click()")
  await evaluate("[...document.querySelectorAll('.organization-world-options button')].find(button=>button.textContent==='Download scene').click()")
  const sceneFile = await waitFor('the entrance can be downloaded with its geometry and slide control',async()=>
    JSON.parse(await readFile(join(evidence,'horizon-garden.world-scene.json'),'utf8')))
  assert.equal(sceneFile.scene.places[0].appearance.sites[0].generated.find(item=>item.id==='observatory-gate').motionInputs.travel,'open')
  assert.equal(sceneFile.scene.designs.some(entry=>entry.design.joints?.some(joint=>joint.motion==='slide')),true)
  assert.equal(modelRequests()-before,2)
  return { assistantGenerated:true,directWorldControl:true,closedGateBlockedWalking:true,openGateWalkable:true,
    pausedForOccupant:true,closedAfterClear:true,portableScene:true,fixtureModel:true }
}
