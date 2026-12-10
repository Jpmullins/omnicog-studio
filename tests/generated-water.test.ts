import assert from 'node:assert/strict'
import { test } from 'node:test'
import { generatedDesignPart,generatedObject } from "@merocosm/worlds/shared/generated-design"
import type { GeneratedWater } from "@merocosm/worlds/shared/generated-design"
import { readWorldObject,writeWorldObject } from "@merocosm/worlds/shared/world-object-file"
import { changePartShape } from "@merocosm/worlds/ui/generated-asset-design"
import { generatedWaterGeometry } from "@merocosm/worlds/ui/generated-water"
import { makeGeneratedAssetFigure,makeGeneratedWorldModels } from "@merocosm/worlds/ui/generated-world-models"
import { makeWorldWalkSpace,moveWorldWalk } from "@merocosm/worlds/ui/world-walk"

const water:GeneratedWater = {
  shape:'water',material:'water',outline:[[-.5,0],[0,-.5],[.5,0],[0,.5]],at:[0,.14,0],size:[6,.04,4],
  flow:{speed:.5,direction:270,ripple:.8},tint:'#297876',
}
const pool = generatedObject.parse({
  id:'pond',x:0,z:0,rotation:1,
  design:{version:1,name:'Diamond pond',finish:'jade',size:[6,.4,4],parts:[
    {shape:'panel',material:'ceramic',at:[0,.05,0],size:[6,.10,4]},water,
  ]},
})

test('water exports its shaped shoreline and has an upward-facing level surface',()=>{
  assert.deepEqual(readWorldObject(writeWorldObject(pool)).design,pool.design)
  for (const invalid of [{joint:0},{flow:{speed:3}},{material:'glass'},{outline:[[-.5,-.5],[.5,.5],[-.5,.5],[.5,-.5]]}]) {
    assert.equal(generatedDesignPart.safeParse({...water,...invalid}).success,false)
  }
  const dry = changePartShape(water,'extrusion')
  assert.equal(dry.shape,'extrusion')
  assert.deepEqual(changePartShape(dry,'water').shape,'water')
  assert.ok(generatedDesignPart.safeParse(changePartShape(dry,'water')).success)
  const geometry = generatedWaterGeometry(water)
  try {
    geometry.computeBoundingBox()
    assert.equal(geometry.boundingBox!.min.x,-3)
    assert.equal(geometry.boundingBox!.max.z,2)
    assert.ok(Math.abs(geometry.boundingBox!.max.y-.02)<1e-6)
    assert.ok(geometry.getAttribute('normal').getY(0)>.999)
  } finally { geometry.dispose() }
})

test('the weather state drives one water batch and reduced motion holds the ripple phase',()=>{
  const world = makeGeneratedWorldModels([{floor:0,items:[],generated:[pool,{...pool,id:'another-pond',x:9}]}])!
  const figure = makeGeneratedAssetFigure(pool.design)
  try {
    assert.deepEqual(figure.motions,['Water ripples'])
    const meshes = world.objects.filter(mesh=>mesh.material.userData.generatedWater)
    assert.equal(meshes.length,1)
    assert.equal(meshes[0].count,2)
    world.updateWater(.09,4,.4,1,true)
    assert.deepEqual(world.status.water,{surfaces:2,seconds:.09,rain:.4})
    world.updateWater(.09,4,1,2,false)
    assert.deepEqual(world.status.water,{surfaces:2,seconds:.09,rain:1})
  } finally { world.dispose();figure.dispose() }
})

test('a rotated shoreline blocks its water, leaves dry corners, and permits a raised crossing',()=>{
  const ground = {floor:0,x:0,z:0,width:18,depth:18}
  const layout = {floor:0,items:[],generated:[pool]}
  const open = makeWorldWalkSpace(ground,0,layout,[],[])
  const center = {x:0,y:0,z:4,yaw:Math.PI,pitch:0}
  for (let i=0;i<24;i++) moveWorldWalk(center,open,.05,control=>control==='forward')
  assert.ok(center.z>3.27 && center.z<3.5)
  const corner = {x:2.5,y:0,z:2.3,yaw:-Math.PI/2,pitch:0}
  for (let i=0;i<8;i++) moveWorldWalk(corner,open,.05,control=>control==='forward')
  assert.ok(corner.x<1.5)
  const bridge = generatedObject.parse({
    id:'bridge',x:0,z:0,rotation:0,design:{version:1,name:'Crossing',finish:'jade',size:[1.5,.30,7.8],
      parts:[{shape:'panel',material:'wood',at:[0,.20,0],size:[1.5,.20,7.8]}]},
  })
  const crossed = makeWorldWalkSpace(ground,0,{...layout,generated:[pool,bridge]},[],[])
  const visitor = {x:0,y:0,z:4,yaw:Math.PI,pitch:0}
  for (let i=0;i<52;i++) moveWorldWalk(visitor,crossed,.05,control=>control==='forward')
  assert.ok(visitor.z< -2.5 && visitor.y>.30)
})
