import assert from 'node:assert/strict'
import { test } from 'node:test'
import { artifactReadout,readoutControls } from "@merocosm/worlds/shared/artifact-readout"
import { generatedObject } from "@merocosm/worlds/shared/generated-design"
import { roomFloorSurface } from "@merocosm/worlds/shared/generated-room"
import { applyArtifactDisplayAction,applyArtifactInputs,artifactBarPosition,artifactChartScale,artifactUsesReadings,chartValues,worldArtifact } from "@merocosm/worlds/shared/world-artifact"
import { readWorldObject,writeWorldArtifact } from "@merocosm/worlds/shared/world-object-file"
import { emptyWorldReadings,objectReadingKey,readingValue,siteReadingKey } from "@merocosm/worlds/shared/world-readings"
import type { ReadWorldSignal } from "@merocosm/worlds/shared/world-readings"
import { makeGeneratedWorldModels } from "@merocosm/worlds/ui/generated-world-models"
import { makeWorldReadingsStore } from "@merocosm/worlds/ui/world-readings-store"

const panel = worldArtifact.parse({
  title:'Route observations',
  display:{blocks:['progress','compare','run']},
  blocks:[
    {type:'reading',id:'progress',label:'Local route progress',source:{scope:'self',metric:'route-progress'}},
    {type:'reading',id:'height',label:'Other height',source:{scope:'object',floor:1,objectId:'cart',metric:'route-height'}},
    {type:'number',id:'desired',label:'Target',value:80,min:0,max:100},
    {type:'chart',id:'compare',label:'Route progress',unit:'%',range:{min:0,max:100},
      bars:[{label:'Current',input:'progress'},{label:'Target',input:'desired'}]},
    {type:'check',id:'run',label:'Run',done:false},
  ],
})
const compare = panel.blocks.find(block=>block.type==='chart')!
const source = panel.blocks.find(block=>block.type==='reading' && block.id==='progress')!

test('live readings round trip as bindings and cannot be written through saved or mounted controls',()=>{
  const exported = writeWorldArtifact(panel)
  assert.deepEqual(readWorldObject(exported).artifact,panel)
  assert.throws(()=>applyArtifactInputs(panel,[{id:'progress',value:90}]),/Choose a saved input/)
  assert.throws(()=>applyArtifactDisplayAction(panel,{id:'progress',kind:'increase'}),/does not support/)
  assert.equal(worldArtifact.safeParse({ ...panel,blocks:panel.blocks.map(block=>block===source ? {...block,value:120} : block) }).success,false)
  assert.equal(artifactUsesReadings(panel,['compare']),true)
  assert.equal(artifactUsesReadings(panel,['run']),false)
  assert.deepEqual(readoutControls(artifactReadout(panel)!).map(control=>control.action.id),['run'])
})

test('charts share the same live values and fixed scale as the physical screen, with missing data distinct from zero',()=>{
  const readings = new Map([[objectReadingKey(0,'cart','route-progress'),42]])
  const read:ReadWorldSignal = reading=>readingValue(readings,reading,{floor:0,objectId:'cart'})
  const missing = chartValues(panel,compare)
  assert.deepEqual(missing,[{label:'Current',value:null},{label:'Target',value:80}])
  const values = chartValues(panel,compare,read)
  const scale = artifactChartScale(values,compare.range)
  assert.deepEqual(artifactBarPosition(42,scale),{start:0,length:.42})
  assert.deepEqual(artifactBarPosition(167,scale),{start:0,length:1})
  assert.deepEqual(artifactBarPosition(null,scale),{start:0,length:0})
  const frame = artifactReadout(panel,read)!
  assert.match(JSON.stringify(frame.rows),/42 %/)
  assert.match(JSON.stringify(artifactReadout(panel)?.rows),/—/)
  assert.equal(readingValue(readings,{scope:'object',floor:1,objectId:'cart',metric:'route-progress'}),undefined)
})

test('readings describe actual route, slide, and dimmer poses from generated instances',()=>{
  const cart = generatedObject.parse({
    id:'cart',x:0,z:0,
    route:{mode:'return',seconds:6,points:[[0,1,-2],[0,1,2]],offset:.25},
    design:{version:1,name:'Garden cart',finish:'jade',size:[4,1,2],
      parts:[{shape:'panel',material:'light',at:[0,.5,0],size:[1,.59,1],joint:0}],
      joints:[{at:[0,0,0],axis:'x',motion:'slide',amount:1,seconds:.35}],
      lights:[{at:[0,.85,0],color:'#ffdca2',intensity:12,range:3,mode:'dusk'}]},
    artifact:panel,
  })
  const layouts = [{floor:1,items:[],generated:[cart]}]
  const world = makeGeneratedWorldModels(layouts)!
  const room = makeGeneratedWorldModels(layouts,undefined,undefined,undefined,roomFloorSurface)!
  try {
    world.update(.1,true)
    world.updateLights(.1,2,false)
    const current = world.sampleReadings()
    assert.equal(current.get(siteReadingKey('moving-routes')),1)
    assert.equal(current.get(siteReadingKey('routed-objects')),1)
    assert.ok(current.get(objectReadingKey(1,'cart','route-progress'))!>50)
    assert.equal(current.get(objectReadingKey(1,'cart','route-height')),1.03)
    assert.equal(room.sampleReadings().get(objectReadingKey(1,'cart','route-height')),1)
    assert.equal(current.get(objectReadingKey(1,'cart','lamp-brightness')),100)
    assert.equal(current.get(objectReadingKey(1,'cart','slide-position',0)),0)
    world.update(.1,false)
    assert.equal(world.sampleReadings().get(siteReadingKey('moving-routes')),0)
  } finally { world.dispose();room.dispose() }
})

test('the client store publishes changed signals and removes stale data when the view changes',()=>{
  const store = makeWorldReadingsStore()
  let notices=0
  const unsubscribe=store.subscribe(()=>{ notices++ })
  assert.equal(store.observed,true)
  const key = siteReadingKey('moving-routes')
  const active = new Map([[key,4]])
  store.publish(active)
  store.publish(new Map(active))
  assert.equal(notices,1)
  assert.equal(store.getSnapshot(),active)
  store.publish(emptyWorldReadings)
  assert.equal(notices,2)
  assert.equal(store.getSnapshot().get(key),undefined)
  unsubscribe()
  assert.equal(store.observed,false)
})
