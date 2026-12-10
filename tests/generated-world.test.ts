import assert from 'node:assert/strict'
import test from 'node:test'
import { Matrix4 } from 'three'
import { generatedDesign,generatedDistrictObjects,generatedObject,generateObjectFromBrief } from "@merocosm/worlds/shared/generated-design"
import { realizeGeneratedScene } from "@merocosm/worlds/shared/generated-scene"
import { applySocietyOperations,initialSociety,societyOperation,societySchema } from '../src/shared/society.js'
import { generatedSiteGeometryKey,makeGeneratedAssetFigure,makeGeneratedWorldModels } from "@merocosm/worlds/ui/generated-world-models"
import { changePartShape,fitAssetBounds,removeGeneratedJoint } from "@merocosm/worlds/ui/generated-asset-design"
import { chartValues,worldArtifact } from "@merocosm/worlds/shared/world-artifact"
import { readWorldObject,writeWorldArtifact,writeWorldObject } from "@merocosm/worlds/shared/world-object-file"

test('A brief changes scene layout and generates distinctive built-in geometry and an editable artifact', () => {
  const court = generatedDistrictObjects('A celadon garden court')
  const avenue = generatedDistrictObjects('A violet seed market promenade')
  assert.equal(avenue.length,8)
  assert.notDeepEqual(court.map(item=>item.z),avenue.map(item=>item.z))
  assert.equal(avenue[1].design.name,'Iris seed exchange')
  assert.equal(avenue[1].artifact?.blocks[0].type,'text')
  assert.equal(avenue[1].artifact?.blocks[2].type,'check')
  assert.ok(avenue.every(item=>generatedObject.safeParse(item).success))
  assert.equal(generateObjectFromBrief('A stationary apricot orbit sculpture')?.joints?.length,0)
  assert.equal(generateObjectFromBrief('A whale'),undefined)
})

test('Custom shape recipes and artifact state save in a world and survive an ordinary outdoor edit', () => {
  const world=initialSociety('Generated world','generated-world-test')
  const object=generatedObject.parse({
    id:'new-marker',x:2,z:3,rotation:1,
    design:{ version:1,name:'Glass crescent',finish:'glacier',size:[2,2,1],parts:[
      {shape:'arch',material:'ceramic',at:[0,.97,0],size:[1.92,1.92,.32]},
      {shape:'ring',material:'glass',at:[0,1.07,0],size:[.69,.69,.134],joint:0},
    ],joints:[{at:[0,1.07,0],axis:'y',motion:'turn',amount:1,seconds:7}] },
    artifact:{title:'Arrival checklist',blocks:[{id:'ready',type:'check',done:false,label:'Confirm arrival'}]},
  })
  const added=applySocietyOperations(world,[societyOperation.parse({type:'designOutdoorObject',target:'community',floor:0,object})])
  const saved=applySocietyOperations(added,[{type:'arrangeSite',target:'community',site:{floor:0,items:[
    {id:'walk',asset:'luma/walkway-straight',x:-3,z:0,rotation:0},
  ]}}])
  const reopened=societySchema.parse(JSON.parse(JSON.stringify(saved)))
  assert.deepEqual(reopened.nodes[0].appearance?.sites?.[0].generated,[object])
  assert.equal(reopened.nodes[0].appearance?.sites?.[0].items.length,1)
  assert.equal(generatedDesign.safeParse({ ...object.design,parts:[{...object.design.parts[0],at:[9,.97,0]}] }).success,false)
  assert.equal(generatedDesign.safeParse({ ...object.design,joints:[] }).success,false)
  assert.equal(generatedObject.safeParse({ ...object,x:10000 }).success,false)
})

test('Repeated generated pieces share meshes and Reduced Motion holds every joint', () => {
  const design=generateObjectFromBrief('A blue orbit sculpture')!
  const models=makeGeneratedWorldModels([{ floor:0,items:[],generated:Array.from({length:60},(_,index)=>({
    id:'orbit-'+index,design,x:index*3,z:0,rotation:0,
  })) }])!
  assert.equal(models.status.count,60)
  assert.equal(models.status.designs,1)
  assert.ok(models.status.draws<12)
  const before=models.objects.map(mesh=>mesh.getMatrixAt(0,new Matrix4()).elements)
  assert.equal(models.update(.09,false),false)
  assert.deepEqual(models.objects.map(mesh=>mesh.getMatrixAt(0,new Matrix4()).elements),before)
  assert.equal(models.update(.09,true),true)
  assert.notDeepEqual(models.objects.map(mesh=>mesh.getMatrixAt(0,new Matrix4()).elements),before)
  models.dispose()
})

test('A model scene plan places one saved recipe many times with independent artifact inputs', () => {
  const { design,x:unusedX,z:unusedZ,...object } = generatedDistrictObjects('A jade market')[1]
  const entry = { id:'seed-exchange',design }
  const plan = { version:1,designs:[entry],objects:Array.from({ length:24 },(_,i)=>({
    ...object,id:'exchange-'+i,designId:entry.id,x:i*3,z:0,
    artifact:worldArtifact.parse({ ...object.artifact,blocks:object.artifact!.blocks.map(block=>
      block.id==='note' ? { ...block,value:'Station '+i } : block) }),
  })) }
  const scene = realizeGeneratedScene(plan)
  assert.equal(scene.objects.length,24)
  const model = makeGeneratedWorldModels([{ floor:0,items:[],generated:scene.objects }])!
  try { assert.equal(model.status.designs,1) }
  finally { model.dispose() }
  assert.equal(scene.objects[0].artifact?.blocks.find(item=>item.id==='note' && item.type==='notes')?.type,'notes')
  assert.notDeepEqual(scene.objects[0].artifact,scene.objects[1].artifact)
  assert.throws(()=>realizeGeneratedScene({ ...plan,designs:[entry,entry] }),/unique ID/)
  assert.throws(()=>realizeGeneratedScene({ ...plan,objects:[{ ...plan.objects[0],designId:'missing' }] }),/missing design/)
})

test('An artifact input edit persists as a bounded field update and feeds its linked chart', () => {
  const [ ,object ] = generatedDistrictObjects('A market court')
  const world = applySocietyOperations(initialSociety('Market','market-test'),[{
    type:'designOutdoorObject',target:'community',floor:0,object,
  }])
  const patch = (changes:Parameters<typeof import("@merocosm/worlds/shared/world-artifact").applyArtifactInputs>[1]) =>
    applySocietyOperations(world,[{type:'setWorldArtifactInputs',target:'community',floor:0,objectId:object.id,changes}])
  const saved = patch([{id:'rate',value:1.5},{id:'shift',value:'evening'},{id:'note',value:'Reset after the market closes.'}])
  const reopened = societySchema.parse(JSON.parse(JSON.stringify(saved)))
  const [updated] = reopened.nodes[0].appearance!.sites![0].generated!
  assert.deepEqual(updated.design,object.design)
  assert.deepEqual(updated.artifact?.sections,object.artifact!.sections)
  const chart = updated.artifact!.blocks.find(block=>block.type==='chart')!
  assert.deepEqual(chartValues(updated.artifact!,chart).map(bar=>bar.value),[1.5,1,2])
  assert.throws(()=>patch([{id:'rate',value:3},{id:'note',value:'The whole edit is invalid.'}]),/value must fit/)
  assert.throws(()=>patch([{id:'shift',value:'unknown'}]),/unique options/)
  assert.throws(()=>patch([{id:'palette',value:'new color'}]),/saved input/)
  assert.throws(()=>patch([{id:'absent',value:false}]),/could not be found/)
  assert.throws(()=>patch([{id:'rate',value:1},{id:'rate',value:2}]),/field once/)
  assert.equal(worldArtifact.safeParse({ ...object.artifact,sections:[{title:'Invalid',blocks:['absent']}] }).success,false)
  assert.equal(generatedObject.safeParse({ ...object,motionInputs:{rate:'palette'} }).success,false)
})

test('A targeted World revision keeps placements, custom meshes, saved controls, and links outside its patch',()=>{
  const original = generatedDistrictObjects('A market court')[1]
  const station = generatedObject.parse({ ...original,rotation:3,elevation:.3,design:{ ...original.design,
    parts:[{shape:'lathe',material:'ceramic',at:[0,.25,0],size:[.5,.5,.5],tint:'#f5e9d0',
      profile:[[.2,-.5],[.46,0],[.17,.5]],surface:{texture:'porcelain',scale:1.4}},...original.design.parts],
  } })
  const other = generatedObject.parse({ ...original,id:'other-station',motionInputs:undefined })
  const world = applySocietyOperations(initialSociety('Saved market','revised-market'),[
    {type:'designOutdoorObject',target:'community',floor:0,object:station},
    {type:'designOutdoorObject',target:'community',floor:0,object:other},
    {type:'setWorldArtifactInputs',target:'community',floor:0,objectId:station.id,
      changes:[{id:'drive',value:false},{id:'note',value:'Prepared for the evening market.'}]},
    {type:'setWorldMotionLinks',target:'community',floor:0,objectId:station.id,
      links:[{inputId:'drive',target:{floor:0,objectId:other.id,channel:'enabled'}}]},
  ])
  const appearance = world.nodes[0].appearance!
  const preserved = structuredClone(appearance)
  const source = appearance.sites![0].generated![0]
  const revise = (changes:unknown)=>applySocietyOperations(world,[societyOperation.parse({
    type:'reviseOutdoorObject',target:'community',floor:0,objectId:station.id,changes,
  })])
  const change = {type:'update',index:0,changes:{tint:'#d6b79a',surface:{scale:2}}}
  const added = {shape:'panel',material:'metal',at:[0,.04,.18],size:[.35,.06,.048],tint:'#c5866a'}
  const revised = revise({x:4,design:{parts:[{type:'append',part:added},change]}})
  const after = revised.nodes[0].appearance!
  const [first,second] = after.sites![0].generated!
  assert.deepEqual(first,{...source,x:4,design:{...source.design,parts:[
    {...source.design.parts[0],tint:'#d6b79a',surface:{texture:'porcelain',scale:2}},...source.design.parts.slice(1),added,
  ]}})
  assert.deepEqual(second,other)
  assert.deepEqual(after.motionLinks,appearance.motionLinks)
  assert.throws(()=>revise({x:4,design:{parts:[change,change]}}),/part index once/)
  assert.throws(()=>revise({design:{joints:[]}}),/attach at least one part/)
  assert.throws(()=>revise({x:10000}),/map boundary/)
  assert.throws(()=>revise({artifact:{}}),/Unrecognized key/)
  assert.deepEqual(world.nodes[0].appearance,preserved)
})

test('A saved station control changes one real 3D mechanism without rebuilding its geometry or resetting phase', () => {
  const from = generatedDistrictObjects('A market court')[1]
  const controlled = { ...from,x:0,z:0 }
  const other = { ...from,id:'other',motionInputs:undefined,x:4,z:0 }
  const layouts = [{ floor:0,items:[],generated:[controlled,other] }]
  const model = makeGeneratedWorldModels(layouts)!
  const snapshots = (slot:number)=>model.objects.map(mesh=>mesh.getMatrixAt(slot,new Matrix4()).elements)
  model.update(.1,true)
  const before = model.status.controlled[0].elapsed
  const poses = snapshots(0), neighbor = snapshots(1)
  const update = (changes:Record<'drive'|'rate',boolean|number>) => {
    const artifact = worldArtifact.parse({ ...controlled.artifact,blocks:controlled.artifact!.blocks.map(block=>
      block.id==='drive'?{ ...block,done:changes.drive }:block.id==='rate'?{ ...block,value:changes.rate }:block,
    ) })
    const edited = [{ ...layouts[0],generated:[{ ...controlled,artifact },other] }]
    assert.equal(generatedSiteGeometryKey(edited),generatedSiteGeometryKey(layouts))
    model.updateArtifacts(edited)
  }
  update({drive:false,rate:1.5})
  for (let i=0;i<3;i++) model.update(.1,true)
  assert.deepEqual(snapshots(0),poses)
  assert.notDeepEqual(snapshots(1),neighbor)
  assert.equal(model.status.controlled[0].elapsed,before)
  update({drive:true,rate:1.5})
  model.update(.1,true)
  assert.ok(Math.abs(model.status.controlled[0].elapsed-before-.15)<1e-9)
  assert.notDeepEqual(snapshots(0),poses)
  model.dispose()
})

test('World files recreate the saved panel or the complete animated object at a new placement', () => {
  const source = { ...generatedDistrictObjects('A violet seed market promenade')[1],rotation:1,elevation:1.2 }
  const { id:unusedId,x:unusedX,z:unusedZ,...assembly } = source
  const file = writeWorldObject(source)
  assert.deepEqual(readWorldObject(file),assembly)
  const imported = generatedObject.parse({ ...readWorldObject(file),id:'placed-copy',x:6,z:-3 })
  assert.deepEqual(imported.motionInputs,source.motionInputs)
  assert.equal(imported.rotation,1)
  assert.equal(imported.elevation,1.2)
  assert.equal(imported.artifact?.blocks.find(item=>item.id==='rate')?.type,'number')
  const panel = readWorldObject(writeWorldArtifact(source.artifact!))
  assert.deepEqual(panel.artifact,source.artifact)
  assert.equal(panel.design.name,'Celadon information stand')
  assert.equal(panel.design.joints?.length,0)
  assert.throws(()=>readWorldObject(file.replace('"rate": "rate"','"rate": "unknown"')), /Bind moving geometry/)
  assert.throws(()=>readWorldObject(file.replace('world-object.v1','world-object.v2')), /Merocosm world artifact/)
  assert.throws(()=>readWorldObject('{oops'), /readable Merocosm JSON/)
  assert.throws(()=>readWorldObject(JSON.stringify({ format:'merocosm.world-object.v1',object:{ ...assembly,x:1 } })),/unrecognized key/i)
})

test('Custom turned profiles and extruded outlines render within their declared footprint and survive export', () => {
  const profile = { shape:'lathe',material:'ceramic',tint:'#d2bb94',at:[0,1,0],size:[1.6,2,1.6],
    profile:[[.5,-.5],[.38,-.3],[.2,.21],[.4,.46],[.34,.5]] }
  const outline = { shape:'extrusion',plane:'xz',material:'glass',tint:'#77bdc2',at:[0,2.1,0],size:[2.8,.2,2.2],
    outline:[[-.5,-.25],[-.15,-.5],[.5,-.21],[.47,.37],[-.1,.5],[-.43,.28]] }
  const design = { version:1,name:'Custom sun canopy',finish:'jade',size:[2.8,2.2,2.2],parts:[profile,outline] }
  const item = generatedObject.parse({ id:'canopy',design,x:0,z:0 })
  assert.deepEqual(readWorldObject(writeWorldObject(item)).design,item.design)
  const models = makeGeneratedWorldModels([{ floor:0,items:[],generated:[item] }])!
  try {
    assert.equal(models.objects.length,2)
    for (const mesh of models.objects) {
      assert.ok(mesh.geometry.getAttribute('position').array.every(Number.isFinite))
      mesh.geometry.computeBoundingBox()
      const bounds = mesh.geometry.boundingBox!
      assert.ok(bounds.min.x>=-1.401 && bounds.max.x<=1.401 && bounds.min.z>=-1.101 && bounds.max.z<=1.101)
      assert.ok(bounds.min.y>=-.001 && bounds.max.y<=2.201)
    }
  } finally { models.dispose() }
  assert.equal(generatedDesign.safeParse({ ...design,parts:[{ ...profile,profile:[[.4,.1],[.4,-.1]] }] }).success,false)
  assert.equal(generatedDesign.safeParse({ ...design,parts:[{ ...outline,outline:[[-.5,-.5],[.5,.5],[-.5,.5],[.5,-.5]] }] }).success,false)
})

test('The editor previews real joint poses and part labels preserve mesh sharing', () => {
  const seed = generateObjectFromBrief('a celadon orbit sculpture')!
  const lifted = changePartShape({ ...seed.parts[0],label:'Crown',at:[0,3.5,0],size:[.84,.42,.68],joint:1 },'lathe')
  const parts = [...seed.parts,lifted]
  const size = fitAssetBounds(parts)
  assert.ok(size[1]>seed.size[1])
  const design = generatedDesign.parse({ ...seed,parts,size,joints:[...seed.joints!,
    { motion:'swing',axis:'z',at:lifted.at,amount:.42,seconds:5 },
  ] })
  const preview = makeGeneratedAssetFigure(design)
  const items = [{ id:'station',x:0,z:0,rotation:0,design },
    { id:'copy',x:4,z:1,rotation:0,design:{ ...design,parts:design.parts.map((part,index)=>index===0
      ? { ...part,label:'Information base' } : part) } }]
  const models = makeGeneratedWorldModels([{ floor:0,items:[],generated:items }])!
  try {
    assert.equal(models.status.designs,1)
    preview.selectPart(parts.length-1)
    const crown = preview.group.children.at(-1)!
    assert.equal(crown.userData.generatedPart,parts.length-1)
    assert.equal(crown.children.length,1)
    preview.tick(.06)
    models.update(.06,true)
    const worldMatrix = new Matrix4()
    models.objects.at(-1)!.getMatrixAt(0,worldMatrix)
    const offset = new Matrix4().makeTranslation(0,.03,0)
    const previewMatrix = crown.matrix.clone().premultiply(offset)
    assert.ok(worldMatrix.elements.every((value,index)=>Math.abs(value-previewMatrix.elements[index])<1e-5))
    preview.selectPart(0)
    assert.equal(crown.children.length,0)
    const moved = generatedDesign.parse(removeGeneratedJoint(design,0))
    assert.equal(moved.joints?.length,1)
    assert.equal(moved.parts.at(-1)?.joint,0)
    assert.equal(moved.parts.filter(part=>part.joint!==undefined).length,1)
  } finally { preview.dispose();models.dispose() }
})

test('Editing an artifact definition keeps the placed geometry, neighboring objects, and valid motion links', () => {
  const objects = generatedDistrictObjects('A violet seed market promenade')
  const object = objects[1]
  const world = applySocietyOperations(initialSociety('Market','market-definition-test'),[{
    type:'arrangeSite',target:'community',site:{ floor:0,items:[],generated:objects },
  }])
  const artifact = { ...object.artifact!,title:'Evening market operations' }
  const patch = { type:'setWorldArtifactDefinition',target:'community',floor:0,objectId:object.id,artifact } as const
  const latest = applySocietyOperations(world,[patch]).nodes[0].appearance!.sites![0].generated!
  assert.deepEqual(latest,objects.map(item=>item.id===object.id ? { ...item,artifact } : item))
  assert.equal(generatedSiteGeometryKey([{floor:0,items:[],generated:latest}]),
    generatedSiteGeometryKey([{floor:0,items:[],generated:objects}]))
  const cleared = applySocietyOperations(world,[{ ...patch,motionInputs:null }]).nodes[0].appearance!.sites![0].generated![1]
  assert.equal(cleared.motionInputs,undefined)
  assert.throws(()=>applySocietyOperations(world,[{ ...patch,motionInputs:{ rate:'missing' } }]),/Bind moving geometry/)
})
