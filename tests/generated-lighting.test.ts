import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Color, PointLight, Vector3 } from 'three'
import { generatedObject } from "@merocosm/worlds/shared/generated-design"
import { readWorldObject,writeWorldObject } from "@merocosm/worlds/shared/world-object-file"
import { linkedWorldMotion,motionLinkIssues } from "@merocosm/worlds/shared/world-motion"
import type { WorldMotionLink } from "@merocosm/worlds/shared/world-motion"
import { removeGeneratedJoint } from "@merocosm/worlds/ui/generated-asset-design"
import { generatedSiteGeometryKey,makeGeneratedWorldModels } from "@merocosm/worlds/ui/generated-world-models"
import { makeSiteLighting } from "@merocosm/worlds/ui/luma-site-lighting"
import type { Practical } from "@merocosm/worlds/ui/luma-site-lighting"

const lamp = generatedObject.parse({
  id:'path-lamp',x:0,z:0,rotation:0,
  design:{ version:1,name:'Amber path lamp',finish:'jade',size:[1,2,1],
    parts:[{ shape:'lathe',material:'light',at:[0,1.5,0],size:[.6,.5,.6],profile:[[.3,-.5],[.45,0],[.35,.5]] }],
    lights:[{ at:[0,1.5,0],color:'#ffd8a0',intensity:32,range:6,mode:'dusk' }],
  },
})
const control = generatedObject.parse({
  ...lamp,id:'local-lamp',x:-2,
  motionInputs:{light:'level'},
  artifact:{title:'Path brightness',blocks:[{type:'number',id:'level',label:'Brightness',value:1,min:0,max:1,step:.25}]},
})
const sites = [{floor:0,items:[],generated:[control,lamp]}]
const links:WorldMotionLink[] = [{source:{floor:0,objectId:control.id},inputId:'level',
  target:{floor:0,objectId:lamp.id,channel:'light'}}]

test('light definitions and local dimmers validate and survive portable object export',()=>{
  assert.deepEqual(readWorldObject(writeWorldObject(control)).design,control.design)
  assert.deepEqual(readWorldObject(writeWorldObject(control)).motionInputs,control.motionInputs)
  const [light] = lamp.design.lights!
  for (const change of [{ color:'yellow' },{ intensity:100 },{ range:0 },{ at:[0,2.3,0] },{ joint:0 }]) {
    assert.equal(generatedObject.safeParse({ ...lamp,design:{...lamp.design,lights:[{...light,...change}]} }).success,false)
  }
  assert.equal(generatedObject.safeParse({ ...control,artifact:{
    ...control.artifact,blocks:[{type:'number',id:'level',label:'Brightness',value:2,min:0,max:2}],
  } }).success,false)
  assert.equal(motionLinkIssues(sites,links).length,0)
  const competing = { ...lamp,artifact:control.artifact,motionInputs:control.motionInputs }
  assert.match(motionLinkIssues([{...sites[0],generated:[control,competing]}],links)[0].message,/own artifact/)
})

test('dusk and saved dimmers update per-instance glow and light output without changing geometry',()=>{
  const dimmer = generatedObject.parse({
    ...control,artifact:{ ...control.artifact,blocks:[{...control.artifact!.blocks[0],value:.5}] },
  })
  const revised = [{ ...sites[0],generated:[dimmer,lamp] }]
  const models = makeGeneratedWorldModels(sites)!
  try {
    const pool = makeSiteLighting(models.practicals)!
    const view = new Vector3(0,4,3)
    const update = (phase:number,animate=false)=>pool.update(view,phase,models.updateLights(.02,phase,animate))
    update(0)
    assert.equal(pool.status.active,0)
    update(2)
    assert.equal(pool.status.active,2)
    assert.equal(generatedSiteGeometryKey(sites),generatedSiteGeometryKey(revised))
    models.updateArtifacts(revised)
    update(2,true)
    assert.ok(models.status.lamps[0].brightness>.5 && models.status.lamps[0].brightness<1)
    update(2)
    const emission = models.objects[0].geometry.getAttribute('worldLightLevel')
    assert.equal(emission.getX(0),.5)
    assert.equal(emission.getX(1),1)
    models.updateArtifacts(revised,linkedWorldMotion(revised,links))
    update(2)
    assert.equal(emission.getX(1),.5)
    assert.ok(pool.group.children.every(light=>light instanceof PointLight && light.intensity===16))
  } finally { models.dispose() }
})

test('a light on a slide follows the placed joint and keeps its source if that joint is removed',()=>{
  const carriage = generatedObject.parse({
    ...control,rotation:1,x:3,z:2,motionInputs:{light:'level',travel:'level'},
    design:{ ...control.design,size:[3,2,1],
      lights:[{ ...lamp.design.lights![0],mode:'always',joint:0 }],
      parts:lamp.design.parts.map(part=>({...part,joint:0})),
      joints:[{ at:[0,0,0],axis:'x',motion:'slide',amount:1,seconds:1 }],
    },
  })
  const models = makeGeneratedWorldModels([{floor:1,items:[],generated:[carriage]}])!
  try {
    models.updateLights(.05,0,false)
    const position = models.practicals[0].position
    assert.ok(position.distanceTo(new Vector3(3,8.53,1))<1e-8)
    assert.equal(models.practicals[0].level,1)
    const detached = removeGeneratedJoint(carriage.design,0)
    assert.equal(detached.lights![0].joint,undefined)
    assert.equal(detached.lights![0].intensity,32)
  } finally { models.dispose() }
})

test('the shared light budget skips dark lamps and preserves the built-in sky-driven sources',()=>{
  const fixtures:Practical[] = Array.from({length:10},(_,index)=>({
    position:new Vector3(index,0,0),color:new Color('#ffffff'),intensity:20,range:8,level:1,
  }))
  fixtures[0].level=0
  delete fixtures[1].level
  const lighting = makeSiteLighting(fixtures)!
  const camera = new Vector3()
  lighting.update(camera,0)
  assert.equal(lighting.status.active,8)
  assert.deepEqual(lighting.group.children.map(light=>light.position.x),[2,3,4,5,6,7,8,9])
  lighting.update(camera,2)
  assert.deepEqual(lighting.group.children.map(light=>light.position.x),[1,2,3,4,5,6,7,8])
  fixtures[2].level=0
  lighting.update(camera,2,true)
  assert.deepEqual(lighting.group.children.map(light=>light.position.x),[1,3,4,5,6,7,8,9])
})
