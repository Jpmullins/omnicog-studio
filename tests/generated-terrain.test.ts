import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Matrix4,Raycaster,Vector3 } from 'three'
import { generatedDesignPart,generatedObject } from "@merocosm/worlds/shared/generated-design"
import type { GeneratedTerrain } from "@merocosm/worlds/shared/generated-design"
import { readWorldObject,writeWorldObject } from "@merocosm/worlds/shared/world-object-file"
import { resizeTerrainGrid,terrainSurface } from "@merocosm/worlds/shared/generated-terrain"
import { generatedTerrainGeometry } from "@merocosm/worlds/ui/generated-terrain-mesh"
import { generatedPlacementHeight,generatedSiteTerrain,placedTerrain } from "@merocosm/worlds/ui/generated-terrain-layout"
import { generatedSiteGeometryKey,makeGeneratedWorldModels } from "@merocosm/worlds/ui/generated-world-models"
import { makeWorldWalkSpace,moveWorldWalk } from "@merocosm/worlds/ui/world-walk"

const formation:GeneratedTerrain = { shape:'terrain',material:'earth',at:[0,1.5,0],size:[8,3,10],
  heights:[[1,1,1],[.47,.55,.47],[0,0,0]],trail:{points:[[0,.5],[-.1,.1],[0,-.5]],width:1.5} }
const hill = generatedObject.parse({
  id:'hill',x:0,z:0,rotation:0,design:{version:1,name:'Test hillside',finish:'jade',size:[8,3,10],parts:[formation]},
})
const lamp = generatedObject.parse({
  id:'marker',x:1,z:-2,rotation:1,elevation:.08,terrainAnchor:true,
  design:{version:1,name:'Survey marker',finish:'jade',size:[.5,.8,.4],
    parts:[{shape:'column',material:'enamel',at:[0,.4,0],size:[.5,.8,.4]}]},
})

test('terrain grid editing preserves normalized bounds, rejects ragged data, and carries an authored trail',()=>{
  assert.equal(generatedDesignPart.safeParse({...formation,heights:[[0,1],[0,1,0]]}).success,false)
  assert.equal(generatedDesignPart.safeParse({...formation,joint:0}).success,false)
  assert.equal(generatedObject.safeParse({...hill,terrainAnchor:true}).success,false)
  assert.deepEqual(readWorldObject(writeWorldObject(hill)).design, hill.design)
  assert.equal(readWorldObject(writeWorldObject(lamp)).terrainAnchor,true)
  const resized = resizeTerrainGrid(formation.heights,6,8)
  assert.ok(resized.every(row=>row.length===6 && row.every(height=>height>=0 && height<=1)))
  assert.equal(resized[0][0],1)
  assert.equal(resized[7][5],0)
})

test('the rendered heightfield and rotated terrain sampler agree inside both halves of each cell',()=>{
  const rotated = { ...hill,x:12,z:7,rotation:1 as const,elevation:.43 }
  const tile = placedTerrain(2,rotated,formation)
  const models = makeGeneratedWorldModels([{floor:2,items:[],generated:[rotated]}])!
  const surface = terrainSurface(formation.heights)
  const ray = new Raycaster()
  try {
    models.group.updateMatrixWorld(true)
    for (const u of [.09,.23,.51,.76,.93]) for (const v of [.07,.31,.43,.69,.88]) {
      const x=rotated.x+(v-.5)*formation.size[2],z=rotated.z-(u-.5)*formation.size[0]
      const expected = 14+.03+.43+3*surface.at(u,v).height
      ray.set(new Vector3(x,25,z),new Vector3(0,-1,0))
      const hit = ray.intersectObjects(models.terrainMeshes)[0]
      assert.ok(Math.abs(tile.at(x,z).height-expected)<1e-7)
      assert.ok(Math.abs(hit.point.y-expected)<1e-6)
    }
  } finally { models.dispose() }
  const geometry = generatedTerrainGeometry(formation)
  try { assert.ok(geometry.getAttribute('normal').getY(0)>.5) } finally { geometry.dispose() }
})

test('walking follows the grade uphill and downhill and stops before a steep face',()=>{
  const ground = {floor:0,x:0,z:0,width:20,depth:20}
  function walk(object:typeof hill,steps:number) {
    const space = makeWorldWalkSpace(ground,0,{floor:0,items:[],generated:[object]},[],[])
    const visitor = {x:0,y:0,z:6,yaw:Math.PI,pitch:0}
    for (let i=0;i<steps;i++) moveWorldWalk(visitor,space,.05,control=>control==='forward')
    return { visitor,space }
  }
  const { visitor,space } = walk(hill,73)
  assert.ok(visitor.z<-3.4 && visitor.y>2.4)
  const uphill = visitor.y
  for (let i=0;i<30;i++) moveWorldWalk(visitor,space,.05,control=>control==='back')
  assert.ok(visitor.y<uphill-1 && visitor.y>.6)
  const steep = { ...hill,design:{ ...hill.design,parts:[{...formation,heights:[[0,0],[0,0],[1,1],[0,0]]}] } }
  assert.ok(walk(steep,73).visitor.z>4.9)
})

test('anchored objects use the same floor and height in the scene and foot collider',()=>{
  const layout = {floor:0,items:[],generated:[hill,lamp]}
  const terrain = generatedSiteTerrain([layout])
  const unanchored = { ...lamp,terrainAnchor:false }
  assert.ok(generatedPlacementHeight(0,lamp,terrain)>1.5)
  assert.equal(generatedPlacementHeight(0,{...lamp,x:10},terrain),.11)
  assert.notEqual(generatedSiteGeometryKey([layout]),generatedSiteGeometryKey([{...layout,generated:[hill,unanchored]}]))
  const models = makeGeneratedWorldModels([layout])!
  try {
    const marker = models.objects.find(mesh=>mesh.userData.generatedObjects[0].id===lamp.id)!
    const elevation = generatedPlacementHeight(0,lamp,terrain)
    assert.ok(Math.abs(marker.getMatrixAt(0,new Matrix4()).elements[13]-elevation)<1e-6)
    const space = makeWorldWalkSpace({floor:0,x:0,z:0,width:20,depth:20},0,layout,[],[])
    assert.ok(space.nearby(lamp.x,lamp.z).some(part=>Math.abs(part.bottom-elevation)<1e-8 && part.top>elevation+.79))
  } finally { models.dispose() }
})
