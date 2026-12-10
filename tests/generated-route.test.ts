import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Matrix4,Vector3 } from 'three'
import { generatedObject,generatedObjectRevision,reviseGeneratedObject } from "@merocosm/worlds/shared/generated-design"
import { makeWorldRoutePath,worldRoute } from "@merocosm/worlds/shared/generated-route"
import { linkedWorldMotion,motionLinkIssues } from "@merocosm/worlds/shared/world-motion"
import type { WorldMotionLink } from "@merocosm/worlds/shared/world-motion"
import { readWorldObject,writeWorldObject } from "@merocosm/worlds/shared/world-object-file"
import { siteLayoutBounds } from "@merocosm/worlds/ui/luma-site-layout"
import { generatedSiteGeometryKey,makeGeneratedWorldModels } from "@merocosm/worlds/ui/generated-world-models"
import { makeWorldWalkSpace,moveWorldWalk } from "@merocosm/worlds/ui/world-walk"

const route = worldRoute.parse({ mode:'loop',seconds:8,points:[[0,1,4],[4,1,0],[0,1,-4],[-4,1,0]] })
const vehicle = generatedObject.parse({
  id:'courier',x:0,z:0,route,
  design:{ version:1,name:'Garden courier',finish:'jade',size:[1.4,.7,1.8],
    parts:[{ shape:'panel',material:'light',at:[0,.35,0],size:[1.3,.68,1.7] }],
    lights:[{at:[.4,.62,.37],color:'#ffdcb0',intensity:10,range:4}],
  },
})
const station = generatedObject.parse({
  ...vehicle,id:'console',x:7,route:undefined,
  artifact:{title:'Survey controls',blocks:[
    {type:'check',id:'drive',label:'Run',done:false},{type:'number',id:'speed',label:'Rate',min:.5,max:2,value:1.5,step:.5},
  ]},
})
const links:WorldMotionLink[] = [
  {source:{floor:0,objectId:station.id},inputId:'drive',target:{floor:0,objectId:vehicle.id,channel:'enabled'}},
  {source:{floor:0,objectId:station.id},inputId:'speed',target:{floor:0,objectId:vehicle.id,channel:'rate'}},
]
const layout = {floor:0,items:[],generated:[station,vehicle]}

test('rounded paths advance by distance, wrap continuously, and ease through return endpoints',()=>{
  assert.equal(worldRoute.safeParse({ ...route,points:route.points.slice(0,2) }).success,false)
  assert.equal(worldRoute.safeParse({ ...route,points:[...route.points,route.points[0]] }).success,false)
  const loop = makeWorldRoutePath(route)
  const start = loop.sample(0),end = loop.sample(route.seconds)
  assert.deepEqual(end,start)
  const lengths = Array.from({length:80},(_,i)=>{
    const a=loop.sample(i/10),b=loop.sample((i+1)/10)
    return Math.hypot(b.x-a.x,b.y-a.y,b.z-a.z)
  })
  assert.ok(Math.max(...lengths)-Math.min(...lengths)<.04)
  const shuttle = makeWorldRoutePath(worldRoute.parse({mode:'return',seconds:12,points:[[0,0,-6],[0,0,6]]}))
  assert.equal(shuttle.sample(6).z,6)
  assert.equal(shuttle.sample(12).z,-6)
  assert.ok(shuttle.sample(.1).z+6<.015)
})

test('route placements retain offset, controls, and site extents through the shared object format',()=>{
  const authored = generatedObject.parse({ ...vehicle,rotation:1,route:{...route,offset:.31},artifact:station.artifact,motionInputs:{enabled:'drive'} })
  assert.deepEqual(readWorldObject(writeWorldObject(authored)).route,authored.route)
  assert.equal(readWorldObject(writeWorldObject(authored)).motionInputs?.enabled,'drive')
  assert.equal(generatedObject.safeParse({ ...authored,x:9998 }).success,false)
  const [bounds] = siteLayoutBounds([{floor:0,items:[],generated:[authored]}])
  assert.ok(bounds.width>10 && bounds.depth>10)
})

test('a linked checkbox and rate move the existing instanced geometry and lamps together',()=>{
  assert.deepEqual(motionLinkIssues([layout],links),[])
  const models = makeGeneratedWorldModels([layout],undefined,linkedWorldMotion([layout],links))!
  const slot=1, mesh=models.objects[0]
  try {
    const start=models.routePose(0,vehicle.id)!
    assert.equal(models.update(.1,true),false)
    assert.deepEqual(models.routePose(0,vehicle.id),start)
    const running = { ...layout,generated:[generatedObject.parse({ ...station,artifact:{
      ...station.artifact,blocks:station.artifact!.blocks.map(block=>block.type==='check' ? {...block,done:true} : block),
    }}),vehicle] }
    assert.equal(generatedSiteGeometryKey([layout]),generatedSiteGeometryKey([running]))
    models.updateArtifacts([running],linkedWorldMotion([running],links))
    assert.equal(models.update(.1,true),true)
    const moved=models.routePose(0,vehicle.id)!
    assert.ok(Math.abs(moved.progress-.15/8)<1e-8)
    const matrix=mesh.getMatrixAt(slot,new Matrix4())
    assert.ok(new Vector3().setFromMatrixPosition(matrix).distanceTo(new Vector3(moved.x,moved.y,moved.z))<1e-6)
    assert.equal(models.updateLights(.1,0,true),true)
    assert.ok(models.practicals[1].position.distanceTo(new Vector3(...vehicle.design.lights![0].at).applyMatrix4(matrix))<1e-6)
    models.updateArtifacts([layout],linkedWorldMotion([layout],links))
    assert.equal(models.update(.1,true),false)
    assert.deepEqual(models.routePose(0,vehicle.id),moved)
  } finally { models.dispose() }
})

test('A rebuilt site keeps paused routes at their actual phase through geometry and duration edits',()=>{
  const running = linkedWorldMotion([layout],links)
  const models = makeGeneratedWorldModels([layout],undefined,running)!
  try {
    const enabled = new Map(running)
    enabled.set('0/courier',{enabled:true,rate:1.5})
    models.updateArtifacts([layout],enabled)
    for (let frame=0;frame<14;frame++) models.update(.1,true)
    models.updateArtifacts([layout],running)
    const before = models.routePose(0,vehicle.id)!
    const courier = reviseGeneratedObject(vehicle,generatedObjectRevision.parse({
      route:{seconds:16},design:{parts:[{type:'update',index:0,changes:{tint:'#e2c0ab'}}]},
    }))
    assert.deepEqual(courier.route,{...route,seconds:16})
    const edited = { ...layout,generated:[station,courier] }
    const refreshed = makeGeneratedWorldModels([edited],undefined,running,models.playback)!
    try {
      assert.deepEqual(refreshed.routePose(0,vehicle.id),before)
      refreshed.update(.1,true)
      assert.deepEqual(refreshed.routePose(0,vehicle.id),before)
      refreshed.updateArtifacts([edited],enabled)
      refreshed.update(.1,true)
      assert.ok(Math.abs(refreshed.routePose(0,vehicle.id)!.progress-before.progress-.15/16)<1e-8)
    } finally { refreshed.dispose() }
  } finally { models.dispose() }
})

test('a moving prop blocks walking only at its current pose and pauses for a visitor',()=>{
  const shuttle = generatedObject.parse({ ...vehicle,route:{mode:'return',seconds:12,points:[[0,0,-4],[0,0,4]]} })
  const layout = {floor:0,items:[],generated:[shuttle]}
  const models=makeGeneratedWorldModels([layout])!
  try {
    const grounds = {floor:0,x:0,z:0,width:40,depth:40}
    const space=makeWorldWalkSpace(grounds,0,layout,[],[],undefined,id=>models.routePose(0,id))
    const visitor = {x:0,y:0,z:0,yaw:0,pitch:0}
    const guard = (_:number,id:string,from:NonNullable<ReturnType<typeof models.routePose>>,
      to:NonNullable<ReturnType<typeof models.routePose>>)=>space.blocksRoute(id,from,to,visitor)
    for(let turn=0;turn<80;turn++) models.update(.1,true,undefined,guard)
    const held = models.routePose(0,shuttle.id)!
    assert.ok(held.z<-.9 && held.z>-1.5)
    assert.equal(models.status.routes[0].blocked,true)
    visitor.x=3
    for(let turn=0;turn<28;turn++) models.update(.1,true,undefined,guard)
    assert.ok(models.routePose(0,shuttle.id)!.z>1)
    const lower = {x:0,y:0,z:-5.8,yaw:0,pitch:0}
    for(let turn=0;turn<20;turn++) moveWorldWalk(lower,space,.05,control=>control==='forward')
    assert.ok(lower.z>-3.5)
  } finally { models.dispose() }
})
