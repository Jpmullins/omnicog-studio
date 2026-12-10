import assert from 'node:assert/strict'
import { readFile,writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { enableSceneTools } from './verify-world-work.mjs'

export async function verifyGeneratedAssetEditor({ evaluate,cdp,waitFor,evidence }) {
  const button = (scope,name)=>`[...document.querySelectorAll(${JSON.stringify(scope+' button')})].find(item=>item.textContent.trim()===${JSON.stringify(name)})`
  const click = locator=>evaluate(`(${locator}).click()`)
  const set = (locator,value)=>evaluate(`(() => {
    const element = (${locator})
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element),'value').set.call(element,${JSON.stringify(value)})
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement?'change':'input',{bubbles:true}))
  })()`)
  const form = "document.querySelector('dialog[open] .evolution-new-world')"
  const kit = '.site-kit-editor'
  const editor = 'dialog[open] .generated-asset-editor'
  const editorForm = `document.querySelector(${JSON.stringify(editor)})`
  const panel = '.world-artifact-surface'
  const readMap = "JSON.parse(document.querySelector('.organization-map')?.dataset.renderStats??'{}')"
  const worldPicker = "document.querySelector('.organization-heading select')"
  const worldsButton = "document.querySelector('button[aria-label=\"Worlds\"]')"
  const press = name=>click(button(editor,name))
  const label = (scope,name,control='input')=>
    `[...document.querySelectorAll(${JSON.stringify(scope+' label')})].find(item=>item.firstChild?.textContent.trim()===${JSON.stringify(name)})?.querySelector(${JSON.stringify(control)})`
  const capture = async filename=>writeFile(join(evidence,filename),Buffer.from((await cdp('Page.captureScreenshot',{format:'png'})).data,'base64'))
  async function openKit() {
    await enableSceneTools({ evaluate,waitFor })
    await evaluate(`(() => {
      const button = (${button('.organization-toolbar','Outdoor kit')})
      const tools = button.closest('details')
      if (tools) tools.open=true
      button.click()
    })()`)
    await waitFor('the Outdoor kit is visible',()=>evaluate(`!!document.querySelector(${JSON.stringify(kit)})`))
  }
  async function waitForPreview(id) {
    await waitFor('the editable design renders in the existing 3D viewer',()=>evaluate(`(() => {
      const viewport = document.querySelector(${JSON.stringify(editor+' .luma-preview-canvas')})
      const canvas = viewport?.querySelector('canvas')
      return viewport?.dataset.asset===${JSON.stringify(id)} && canvas?.width>260
    })()`))
  }
  async function addPart(shape,name,material,color,center,size) {
    await set(label(editor,'Add shape','select'),shape)
    await press('Add part')
    await set(label(editor,'Part name'),name)
    await set(label(editor,'Material','select'),material)
    await set(label(editor,'Part color'),color)
    for (const [index,axis] of ['X','Y','Z'].entries()) {
      if (center[index]!==0) await set(label(editor,axis),String(center[index]))
    }
    for (const [index,unit] of ['Width','Height','Depth'].entries()) await set(label(editor,unit),String(size[index]))
  }
  await cdp('Emulation.setDeviceMetricsOverride',{ width:1600,height:1100,deviceScaleFactor:1,mobile:false })
  await waitFor('the Assistant creation menu',()=>evaluate("!!document.querySelector('.assistant-create-menu summary')"))
  await click("document.querySelector('.assistant-create-menu summary')")
  await click(button('.assistant-create-menu','New world'))
  await waitFor('New world form',()=>evaluate(`!!${form}`))
  await set(`${form}.querySelector('select')`,'generated-district')
  await set(`${form}.querySelector('input')`,'Signal Garden')
  await set(`${form}.querySelector('textarea')`,'A celadon observatory courtyard')
  await evaluate(`${form}.requestSubmit()`)
  const id = await waitFor('Signal Garden opens with a generated object',()=>evaluate(
    `${readMap}.generatedWorld?.count===8 && ${worldPicker}?.selectedOptions[0]?.textContent==='Signal Garden' && ${worldPicker}.value`))
  const read = `window.merocosm.society({type:'read',id:${JSON.stringify(id)}}).then(result=>result.society)`
  const original = (await evaluate(read)).nodes[0].appearance.sites[0].generated.find(item=>item.id==='commission-0')
  assert.ok(original.artifact && original.motionInputs)
  await openKit()
  await set(label(kit,'Placed props','select'),original.id)
  await click(button(kit,'Edit 3D design'))
  await waitForPreview(original.id)
  await set(label(editor,'Object name'),'Celadon signal arch')
  await addPart('lathe','Bronze swivel seat','metal','#b28863',[0,3.054,0],[.76,.17,.62])
  await addPart('lathe','Amber crown','light','#e99b49',[0,3.274,0],[.94,.34,.79])
  await evaluate(`(${editorForm}).querySelector('details.asset-profile').open=true`)
  await press('Add point')
  const plot = "document.querySelector('dialog[open] .asset-profile-plot')"
  await evaluate(`${plot}.scrollIntoView({block:'center'})`)
  const point = await evaluate(`(() => {
    const box = ${plot}.getBoundingClientRect()
    const scale = Math.min((box.width-48)/.5,box.height-48)
    const axis = box.left+(box.width-.5*scale)/2
    return { x:axis+.38*scale, target:axis+.23*scale, y:box.top+box.height/2+.5*scale }
  })()`)
  await cdp('Input.dispatchMouseEvent',{type:'mousePressed',x:point.x,y:point.y,button:'left',clickCount:1})
  await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:point.target,y:point.y,button:'left',buttons:1})
  await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',x:point.target,y:point.y,button:'left',clickCount:1})
  const dragRadius = await waitFor('dragging the profile point updates its precise editable value',()=>evaluate(`(() => {
    const radius = Number((${label(editor,'Radius 1')}).value)
    return Math.abs(radius-.23)<.01 && radius
  })()`))
  await waitForPreview(original.id)
  await capture('shaping-the-lantern-profile.png')
  await set(label(editor,'Y'),'-1')
  await waitFor('a below-ground part cannot be applied to the world',()=>evaluate(
    `(${editorForm}).querySelector('.asset-editor-error')?.textContent.includes('within its design dimensions') &&
    (${button(editor,'Apply to layout')}).disabled`))
  await set(label(editor,'Y'),'3.274')
  await waitForPreview(original.id)
  await evaluate(`(${editorForm}).closest('dialog').scrollTop=0`)
  await capture('refining-the-lantern-crown.png')
  await press('Motion')
  await press('Add joint')
  await set(label(editor,'Motion type','select'),'swing')
  await set(label(editor,'Axis','select'),'z')
  await set(label(editor,'Swing (radians)'),'.42')
  await set(label(editor,'Seconds per cycle'),'4.8')
  await waitForPreview(original.id)
  await press('Play motion')
  await waitFor('the authoring viewport plays the two authored joints',()=>evaluate(
    `Number((${editorForm}).querySelector('.luma-preview-canvas').dataset.motionSeconds)>.4`))
  await capture('previewing-authored-motion.png')
  await press('Lights')
  await press('Add light')
  await set(label(editor,'Light Y'),'3.274')
  await set(label(editor,'Light Z'),'.27')
  await set(label(editor,'Intensity (cd)'),'36')
  await set(label(editor,'Range (m)'),'8')
  await set(label(editor,'Follow joint','select'),'1')
  await waitForPreview(original.id)
  await capture('placing-a-light-on-the-lantern-joint.png')
  await cdp('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:evidence})
  await press('Download 3D object')
  const exported = await waitFor('the edited 3D design can be downloaded before changing the world',async()=>
    JSON.parse(await readFile(join(evidence,'celadon-signal-arch.world-object.json'),'utf8')))
  const crown = exported.object.design.parts.at(-1)
  assert.equal(crown.label,'Amber crown')
  assert.equal(crown.shape,'lathe')
  assert.equal(crown.profile.length,5)
  assert.equal(crown.profile[0][0],dragRadius)
  assert.equal(crown.tint,'#e99b49')
  assert.equal(crown.joint,1)
  assert.equal(exported.object.design.joints[1].motion,'swing')
  assert.equal(exported.object.design.joints[1].seconds,4.8)
  assert.deepEqual(exported.object.design.lights,[{ at:[0,3.274,.27],color:'#ffdfb3',intensity:36,range:8,joint:1 }])
  assert.deepEqual(exported.object.artifact,original.artifact)
  assert.deepEqual(exported.object.motionInputs,original.motionInputs)
  await press('Apply to layout')
  await waitFor('the updated design is staged in the Outdoor kit',()=>evaluate(
    `!(${editorForm}) && document.querySelector('.site-kit-editor select option:checked')?.textContent.includes('Celadon signal arch')`))
  assert.deepEqual((await evaluate(read)).nodes[0].appearance.sites[0].generated.find(item=>item.id===original.id),original)
  await click(button(kit,'Edit artifact'))
  const artifactEditor = 'dialog[open] .artifact-editor'
  await set(label(artifactEditor,'Lamp brightness','select'),'drive')
  await click(button(artifactEditor,'Apply to layout'))
  await waitFor('the light control is staged alongside the existing motion settings',()=>evaluate(
    `!document.querySelector(${JSON.stringify(artifactEditor)})`))

  await click(button(kit,'New 3D object'))
  await waitForPreview('object-preview')
  await set(label(editor,'Object name'),'Tideglass walkway beacon')
  await set(label(editor,'Part name'),'Porcelain foot')
  await set(label(editor,'Width'),'1.32')
  await set(label(editor,'Depth'),'.82')
  await addPart('lathe','Ceramic saddle','ceramic','#e6d8bd',[0,.435,0],[.76,.46,.61])
  await addPart('extrusion','Sea-glass silhouette','glass','#69bdc0',[0,1.27,0],[1.13,1.84,.21])
  await addPart('panel','Bronze plaque','metal','#9d785d',[0,.95,.117],[.49,.245,.062])
  await addPart('panel','Guidelight','light','#f3b265',[0,1.54,.125],[.38,.037,.049])
  await addPart('sweep','Tapered bronze halo','metal','#c59a6b',[0,1.31,.10],[1.48,2.3,.48])
  await set(label(editor,'Surface texture','select'),'brushed-metal')
  await set(label(editor,'Texture scale'),'.65')
  await waitForPreview('object-preview')
  await capture('editing-the-beacon-finish.png')
  await evaluate(`(${editorForm}).querySelector('details.asset-profile').open=true`)
  for (let i=0;i<3;i++) await press('Add path point')
  const haloPoints = [
    [-.385,-.407,.12,.035],[-.417,.14,.07,.045],[.012,.416,-.12,.058],
    [.411,.22,.075,.050],[.397,-.37,.13,.031],[-.035,-.432,.279,.041],
  ]
  for (const [index,entry] of haloPoints.entries()) for (const [axis,value] of entry.entries()) {
    await set(label(editor,['X','Y','Z','Radius (m)'][axis]+' '+(index+1)),String(value))
  }
  await click("document.querySelector('dialog[open] details.asset-profile input[type=checkbox]')")
  await set(label(editor,'Projection','select'),'xz')
  await evaluate(`${plot}.scrollIntoView({block:'center'})`)
  const sweepPoint = await evaluate(`(() => {
    const box = ${plot}.getBoundingClientRect()
    const scale = Math.min(box.width-48,box.height-48)
    return { x:box.left+box.width/2-.385*scale,y:box.top+box.height/2-.12*scale,target:box.top+box.height/2-.245*scale }
  })()`)
  await cdp('Input.dispatchMouseEvent',{type:'mousePressed',x:sweepPoint.x,y:sweepPoint.y,button:'left',clickCount:1})
  await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:sweepPoint.x,y:sweepPoint.target,button:'left',buttons:1})
  await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',x:sweepPoint.x,y:sweepPoint.target,button:'left',clickCount:1})
  const sweepDepth = await waitFor('dragging the top projection changes the sweep depth',()=>evaluate(`(() => {
    const depth = Number((${label(editor,'Z 1')}).value)
    return Math.abs(depth-.245)<.015 && depth
  })()`))
  await waitForPreview('object-preview')
  await capture('shaping-the-beacon-halo.png')
  await press('Motion')
  await press('Add joint')
  await set(label(editor,'Motion type','select'),'swing')
  await set(label(editor,'Swing (radians)'),'.18')
  await press('Play motion')
  await waitFor('the curved halo animates in the editor',()=>evaluate(
    `Number((${editorForm}).querySelector('.luma-preview-canvas').dataset.motionSeconds)>.4`))
  await capture('designing-a-new-beacon.png')
  await press('Use for placement')
  await waitFor('the authored beacon is available for placement',()=>evaluate(
    "document.querySelector('.site-placement-status')?.textContent.includes('Tideglass walkway beacon')"))
  await click(button('.site-placement-status','Edit 3D design'))
  await waitForPreview('object-preview')
  await set(label(editor,'Finish','select'),'glacier')
  await press('Download 3D object')
  const beaconFile = await waitFor('the new beacon exports as a native 3D object',async()=>
    JSON.parse(await readFile(join(evidence,'tideglass-walkway-beacon.world-object.json'),'utf8')))
  await press('Use for placement')
  await evaluate("document.querySelector('.site-placement-status details').open=true")
  await set("document.querySelectorAll('.site-coordinates input')[0]",'3.6')
  await set("document.querySelectorAll('.site-coordinates input')[1]",'2.7')
  await click(button('.site-coordinates','Place here'))
  await waitFor('the new asset renders at its requested position',()=>evaluate(`${readMap}.generatedWorld?.count===9`))
  await click(button(kit+' footer','Save outdoor layout'))
  await waitFor('both edited objects commit in a single layout revision',async()=>{
    const saved = await evaluate(read)
    return saved.nodes[0].appearance.sites[0].generated.length===9 && !await evaluate(`!!document.querySelector('${kit}')`)
  })
  const saved = await evaluate(read)
  const placed = saved.nodes[0].appearance.sites[0].generated
  assert.deepEqual(placed.find(item=>item.id===original.id).design,exported.object.design)
  assert.deepEqual(placed.find(item=>item.id===original.id).motionInputs,{ ...original.motionInputs,light:'drive' })
  const beacon = placed.find(item=>item.design.name==='Tideglass walkway beacon')
  assert.equal(beacon.design.finish,'glacier')
  assert.equal(beacon.x,3.6)
  assert.equal(beacon.z,2.7)
  assert.equal(beacon.design.parts[2].shape,'extrusion')
  const halo = beacon.design.parts.at(-1)
  assert.equal(beacon.design.parts.length,6)
  assert.equal(halo.shape,'sweep')
  assert.equal(halo.path.length,6)
  assert.equal(halo.path[0][2],sweepDepth)
  assert.equal(halo.closed,true)
  assert.equal(halo.joint,0)
  assert.deepEqual(halo.surface,{ texture:'brushed-metal',scale:.65 })
  assert.equal(beacon.design.joints[0].motion,'swing')
  assert.deepEqual(beacon.design,beaconFile.object.design)
  await cdp('Page.reload')
  await waitFor('the updated world can be reopened',()=>evaluate(`!!${worldsButton}`))
  await click(worldsButton)
  await waitFor('Signal Garden is saved',()=>evaluate(`!!${worldPicker}?.querySelector('option[value="${id}"]')`))
  await set(worldPicker,id)
  await waitFor('both custom designs reconstruct in the 3D world',()=>evaluate(
    `${readMap}.generatedWorld?.count===9 && ${readMap}.generatedWorld?.artifacts===1 &&
      ${readMap}.generatedWorld?.controlled[0]?.running && ${readMap}.siteLighting?.active===1`))
  await capture('authored-designs-in-signal-garden.png')
  await click("document.querySelector('.world-artifacts-list summary')")
  await click(button('.world-artifacts-list','District field notes'))
  const stationControl = "document.querySelector('.world-artifact-surface [data-artifact-input=drive] input')"
  await waitFor('the original artifact still controls both joints',()=>evaluate(`${stationControl}?.checked===true`))
  await click(stationControl)
  await waitFor('the original artifact pauses the revised geometry and turns off its lamp',()=>evaluate(
    `${readMap}.generatedWorld?.controlled[0]?.running===false && ${readMap}.siteLighting?.active===0 &&
      ${readMap}.generatedWorld?.lamps[0]?.brightness===0`))
  await writeFile(join(evidence,'signal-garden.json'),JSON.stringify(await evaluate(read),null,2)+'\n')
  return { generatedDesignEdited:true,customGeometryFromScratch:true,editedBeforePlacement:true,
    profilePoints:crown.profile.length,animatedJoints:exported.object.design.joints.length,
    draggedControlPoint:true,animatedSweep:true,draggedSweepDepth:true,texturedFinishPreserved:true,draftValidated:true,portableDesign:true,
    authoredLight:true,localLightControl:true,artifactMotionPreserved:true,reopened:true }
}
