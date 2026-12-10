import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Matrix4,Vector3 } from 'three'
import { generatedDesignPart,generatedObject } from "@merocosm/worlds/shared/generated-design"
import type { GeneratedPart } from "@merocosm/worlds/shared/generated-design"
import { sampleSweep } from "@merocosm/worlds/shared/generated-sweep"
import { readWorldObject,writeWorldObject } from "@merocosm/worlds/shared/world-object-file"
import { generatedSweepGeometry } from "@merocosm/worlds/ui/generated-sweep-mesh"
import { makeGeneratedWorldModels } from "@merocosm/worlds/ui/generated-world-models"
import { makeWorldWalkSpace,moveWorldWalk,worldWalkGroundHeight } from "@merocosm/worlds/ui/world-walk"

type SweepPart = Extract<GeneratedPart,{shape:'sweep'}>
const arch:SweepPart = { shape:'sweep',material:'metal',at:[0,2.2,0],size:[4,4.4,.6],path:[
  [-.43,-.47,0,.08],[-.43,.28,.16,.095],[0,.45,-.12,.11],[.43,.28,.16,.09],[.43,-.47,0,.08],
] }
const loop:SweepPart = { shape:'sweep',material:'enamel',at:[0,1.1,0],size:[1.6,2.2,.9],closed:true,path:[
  [-.4,-.34,.07,.035],[-.33,.27,-.22,.055],[.09,.42,.13,.07],
  [.42,.19,.25,.072],[.31,-.35,-.19,.036],
] }

test('swept parts reject crowded knots, reversals, and radii outside the declared bounds', () => {
  assert.ok(generatedDesignPart.parse(arch))
  assert.ok(generatedDesignPart.parse(loop))
  assert.throws(()=>generatedDesignPart.parse({ ...arch,path:[arch.path[0],arch.path[0]] }),/Separate adjacent sweep points/)
  assert.throws(()=>generatedDesignPart.parse({ ...arch,path:[arch.path[0],arch.path[1],arch.path[0]] }),/doubling back/)
  assert.throws(()=>generatedDesignPart.parse({ ...arch,path:[[-.48,-.45,0,.2],[.35,.4,0,.1]] }),/inside the part dimensions/)
  assert.throws(()=>generatedDesignPart.parse({ ...loop,path:loop.path.slice(0,2) }),/at least 3 path points/)
})

test('the swept mesh has finite normals, tapered radii, capped ends, and a seamless 3D loop', () => {
  for (const part of [arch,loop]) {
    const samples = sampleSweep(part.path,part.size,!!part.closed)
    const geometry = generatedSweepGeometry(part)
    try {
      const vertex = geometry.getAttribute('position'), normal = geometry.getAttribute('normal')
      geometry.computeBoundingBox()
      const box = geometry.boundingBox!
      assert.ok(box.max.toArray().every((value,axis)=>value<=part.size[axis]/2+.00001))
      assert.ok(box.min.toArray().every((value,axis)=>value>=-part.size[axis]/2-.00001))
      assert.ok(normal.array.every(Number.isFinite))
      const rowSize = part.closed ? vertex.count/samples.length : (vertex.count-2*17)/samples.length
      assert.equal(rowSize,17)
      for (const [i,knot] of samples.entries()) {
        const radius = new Vector3().fromBufferAttribute(vertex,i*rowSize).distanceTo(new Vector3(knot[0],knot[1],knot[2]))
        assert.ok(Math.abs(radius-knot[3])<.000001)
      }
      if (part.closed) for (let j=0;j<rowSize;j++) {
        const end = vertex.count-rowSize+j
        assert.ok(new Vector3().fromBufferAttribute(vertex,j).distanceTo(new Vector3().fromBufferAttribute(vertex,end))<.000001)
        assert.ok(new Vector3().fromBufferAttribute(normal,j).distanceTo(new Vector3().fromBufferAttribute(normal,end))<.000001)
      }
      else assert.ok(geometry.index!.count>(samples.length-1)*16*6)
    } finally { geometry.dispose() }
  }
})

test('a swept part remains editable and animated after world object export and import', () => {
  const object = generatedObject.parse({ id:'halo',x:0,z:0,rotation:0,design:{ version:1,name:'Bronze halo',finish:'jade',
    size:loop.size,parts:[{ ...loop,joint:0 }],joints:[{ at:loop.at,axis:'y',motion:'swing',amount:.3,seconds:11 }],
  } })
  const imported = readWorldObject(writeWorldObject(object))
  assert.deepEqual(imported.design,object.design)
  const models = makeGeneratedWorldModels([{ floor:0,items:[],generated:[{ ...object,...imported }] }])!
  try {
    const before = models.objects[0].getMatrixAt(0,new Matrix4()).toArray()
    models.update(.1,true)
    const after = models.objects[0].getMatrixAt(0,new Matrix4()).toArray()
    assert.notDeepEqual(after,before)
  } finally { models.dispose() }
})

test('the open space below a tall sweep stays walkable while its support blocks movement', () => {
  const floor = 0, ground = worldWalkGroundHeight(floor,false)
  const object = generatedObject.parse({ id:'gateway',x:0,z:3,design:{ version:1,name:'Gateway',finish:'jade',
    size:arch.size,parts:[arch],
  } })
  const space = makeWorldWalkSpace({ floor,x:0,z:0,width:25,depth:25 },ground,{ floor,items:[],generated:[object] },[],[])
  const middle = { x:0,y:ground,z:0,yaw:0,pitch:0 }, side = { ...middle,x:-1.72 }
  for (let frame=0;frame<45;frame++) {
    moveWorldWalk(middle,space,.05,control=>control==='forward')
    moveWorldWalk(side,space,.05,control=>control==='forward')
  }
  assert.ok(middle.z>5.5)
  assert.ok(side.z<2.8)
})
