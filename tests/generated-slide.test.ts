import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Matrix4 } from 'three'
import { generatedObject } from "@merocosm/worlds/shared/generated-design"
import { advanceSlide,slideTranslation } from "@merocosm/worlds/shared/generated-slide"
import { initialSociety,applySocietyOperations } from '../src/shared/society.js'
import { linkedWorldMotion } from "@merocosm/worlds/shared/world-motion"
import { generatedSiteGeometryKey,makeGeneratedWorldModels } from "@merocosm/worlds/ui/generated-world-models"
import { makeWorldWalkSpace,moveWorldWalk } from "@merocosm/worlds/ui/world-walk"
import { readWorldObject,writeWorldObject } from "@merocosm/worlds/shared/world-object-file"
import { fitAssetBounds } from "@merocosm/worlds/ui/generated-asset-design"

const door = generatedObject.parse({
  id:'gate',x:0,z:0,rotation:0,motionInputs:{travel:'open'},
  artifact:{title:'Entrance',blocks:[{type:'check',id:'open',label:'Open the entrance',done:false}]},
  design:{ version:1,name:'Glass gate',finish:'jade',size:[6.4,2.5,.55],
    parts:[{ shape:'panel',material:'glass',at:[0,1.2,0],size:[2,2.4,.42],joint:0 }],
    joints:[{motion:'slide',axis:'x',at:[0,0,0],amount:2.1,seconds:1.4}],
  },
})
const layout = {floor:0,items:[],generated:[door]}

test('design bounds include the complete slide and reject incompatible local position controls',()=>{
  assert.equal(generatedObject.safeParse({ ...door,design:{ ...door.design,size:[2.2,2.5,.55] } }).success,false)
  assert.equal(generatedObject.safeParse({ ...door,motionInputs:{travel:'missing'} }).success,false)
  assert.equal(generatedObject.safeParse({ ...door,design:{ ...door.design,joints:[{
    ...door.design.joints![0],motion:'glide',amount:1,seconds:4,
  }] } }).success,false)
  assert.equal(fitAssetBounds(door.design.parts,door.design.joints)[0],6.2)
  assert.deepEqual(slideTranslation({ ...door.design.joints![0],direction:-1 },1),[-2.1,0,0])
  assert.equal(advanceSlide(.2,1,.1,1.4,1)>.2,true)
  assert.equal(advanceSlide(.9,1,.5,1.4,1),1)
})

test('a saved position moves the mesh once, holds it, and restores its endpoint on reopening',()=>{
  const models = makeGeneratedWorldModels([layout])!
  try {
    const before = models.objects[0].getMatrixAt(0,new Matrix4()).elements[12]
    const open = { ...door,artifact:{ ...door.artifact!,blocks:[{ type:'check' as const,id:'open',label:'Open the entrance',done:true }] } }
    const updated = [{ ...layout,generated:[open] }]
    assert.equal(generatedSiteGeometryKey([layout]),generatedSiteGeometryKey(updated))
    models.updateArtifacts(updated)
    for (let i=0;i<20;i++) models.update(.1,true)
    assert.equal(models.slidePosition(0,door.id,0),1)
    assert.ok(Math.abs(models.objects[0].getMatrixAt(0,new Matrix4()).elements[12]-before-2.1)<1e-6)
    assert.equal(models.update(.1,true),false)
    const restored = makeGeneratedWorldModels([{ ...layout,generated:[{ ...open,...readWorldObject(writeWorldObject(open)) }] }])!
    try {
      assert.equal(restored.slidePosition(0,door.id,0),1)
      assert.ok(Math.abs(restored.objects[0].getMatrixAt(0,new Matrix4()).elements[12]-2.1)<1e-6)
    } finally { restored.dispose() }
    models.updateArtifacts([layout])
    assert.equal(models.update(.02,false),true)
    assert.equal(models.slidePosition(0,door.id,0),0)
  } finally { models.dispose() }
})

test('the walk collider moves with the panel and prevents it sweeping through a person',()=>{
  const models = makeGeneratedWorldModels([layout])!
  try {
    const floor = {floor:0,x:0,z:0,width:15,depth:15}
    const space = makeWorldWalkSpace(floor,0,layout,[],[],(id,joint)=>models.slidePosition(0,id,joint))
    const person = {x:0,y:0,z:2,yaw:Math.PI,pitch:0}
    for (let i=0;i<35;i++) moveWorldWalk(person,space,.05,control=>control==='forward')
    assert.ok(person.z>.47)
    const open = { ...door,artifact:{ ...door.artifact!,blocks:[{ type:'check' as const,id:'open',label:'Open the entrance',done:true }] } }
    models.updateArtifacts([{ ...layout,generated:[open] }])
    for (let i=0;i<20;i++) models.update(.1,true)
    for (let i=0;i<4;i++) moveWorldWalk(person,space,.05,control=>control==='forward')
    assert.ok(Math.abs(person.z)<.2)
    models.updateArtifacts([layout])
    const guard = (_:number,id:string,joint:number,from:number,to:number)=>space.blocksSlide(id,joint,from,to,person)
    for (let i=0;i<20;i++) models.update(.1,true,guard)
    assert.ok(models.slidePosition(0,door.id,0)>0)
    assert.equal(models.status.slides[0].blocked,true)
    for (let i=0;i<8;i++) moveWorldWalk(person,space,.05,control=>control==='forward')
    for (let i=0;i<20;i++) models.update(.1,true,guard)
    assert.equal(models.slidePosition(0,door.id,0),0)
  } finally { models.dispose() }
})

test('an artifact can set a remote gate position without a local motion input',()=>{
  const remote = { ...door,id:'remote',motionInputs:undefined,artifact:undefined,x:3 }
  const world = applySocietyOperations(initialSociety('Observatory','slide-test'),[
    { type:'arrangeSite',target:'community',site:{ ...layout,generated:[door,remote] } },
    { type:'setWorldMotionLinks',target:'community',floor:0,objectId:door.id,links:[
      { inputId:'open',target:{ floor:0,objectId:'remote',channel:'travel' } },
    ] },
    { type:'setWorldArtifactInputs',target:'community',floor:0,objectId:door.id,changes:[{ id:'open',value:true }] },
  ])
  const { sites,motionLinks } = world.nodes[0].appearance!
  const remoteValues = linkedWorldMotion(sites!,motionLinks!)
  assert.deepEqual(remoteValues.get('0/remote'),{travel:1})
  const models = makeGeneratedWorldModels(sites!,undefined,remoteValues)!
  try { assert.equal(models.slidePosition(0,'remote',0),1) }
  finally { models.dispose() }
})
