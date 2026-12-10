import assert from 'node:assert/strict'
import { test } from 'node:test'
import { artifactMount,artifactReadout,artifactReadoutPixels,readoutControlAt,readoutControls } from "@merocosm/worlds/shared/artifact-readout"
import { applyArtifactDisplayAction,applyArtifactInputs,worldArtifact } from "@merocosm/worlds/shared/world-artifact"
import { readWorldObject,writeWorldArtifact } from "@merocosm/worlds/shared/world-object-file"
import { generatedDistrictObjects } from "@merocosm/worlds/shared/generated-design"
import { generatedSiteGeometryKey } from "@merocosm/worlds/ui/generated-world-models"
import { applySocietyOperations,initialSociety } from '../src/shared/society.js'

const definition = worldArtifact.parse({
  title:'Tide station',
  blocks:[
    { id:'drive',type:'check',label:'Drive',done:true },
    { id:'height',type:'number',label:'Tide height',min:-3,max:3,value:-2,unit:'m' },
    { id:'compass',type:'choice',label:'Direction',value:'east',options:[{id:'east',label:'East'},{id:'west',label:'West'}] },
    { id:'tides',type:'chart',label:'Observations',unit:'m',bars:[{label:'Current',input:'height'},{label:'Previous',value:2}] },
    { id:'notes',type:'notes',label:'Field notes',value:'Wave conditions calm' },
  ],
  display:{ blocks:['tides','drive','compass','notes'],width:1.75,at:[.25,1.4,1.1] },
})

test('a world display validates source blocks and bounds its chart layout',()=>{
  const replace = (blocks:string[])=>worldArtifact.parse({ ...definition,display:{ ...definition.display,blocks } })
  assert.throws(()=>replace(['drive','drive']),/distinct existing blocks/)
  assert.throws(()=>replace(['missing']),/distinct existing blocks/)
  assert.throws(()=>replace([]))
  assert.throws(()=>replace(['drive','height','compass','tides','notes']))
  assert.throws(()=>worldArtifact.parse({ ...definition,blocks:[...definition.blocks,{ ...definition.blocks[3],id:'second' }],
    display:{ blocks:['tides','second'] },
  }),/one chart/)
})

test('a world readout projects live values and lays out signed bars around zero',()=>{
  const before = artifactReadout(definition)!
  assert.deepEqual(before.rows,[{
    kind:'chart',label:'Observations',axis:.5,
    bars:[{label:'Current',value:'-2 m',start:0,length:.5},{label:'Previous',value:'2 m',start:.5,length:.5}],
  },{
    kind:'field',label:'Drive',value:'Checked',control:{type:'toggle',id:'drive',checked:true},
  },{
    kind:'field',label:'Direction',value:'East',control:{type:'choice',id:'compass'},
  },{
    kind:'text',label:'Field notes',text:'Wave conditions calm',
  }])
  const edited = applyArtifactInputs(definition,[{id:'height',value:1},{id:'drive',value:false},{id:'compass',value:'west'}])
  const next = artifactReadout(edited)!
  assert.deepEqual(next.rows[0],{
    kind:'chart',label:'Observations',axis:0,
    bars:[{label:'Current',value:'1 m',start:0,length:.5},{label:'Previous',value:'2 m',start:0,length:1}],
  })
  assert.deepEqual(next.rows[1],{kind:'field',label:'Drive',value:'Unchecked',control:{type:'toggle',id:'drive',checked:false}})
  assert.deepEqual(next.rows[2],{kind:'field',label:'Direction',value:'West',control:{type:'choice',id:'compass'}})
  assert.equal(next.pixels,before.pixels)
})

test('the object display mounts in authored meters and preserves legacy nameplates',()=>{
  const frame = artifactReadout(definition)!
  const mounted = artifactMount(definition,frame,[4,3,2])
  assert.equal(mounted.width,1.75)
  assert.equal(mounted.height,1.75*frame.pixels/artifactReadoutPixels)
  assert.deepEqual(mounted.at,[.25,1.4,1.1])
  const automatic = artifactMount({ ...definition,display:{blocks:['tides']} },frame,[4,3,2])
  assert.deepEqual(automatic.at,[0,3*.54,1.018])
  const old = { ...definition,display:undefined }
  assert.equal(artifactReadout(old),undefined)
  assert.deepEqual(artifactMount(old,undefined,[4,3,2]),{width:.9,height:.34,at:automatic.at})
})

test('artifact files preserve readouts and editing one keeps the scene geometry key',()=>{
  assert.deepEqual(readWorldObject(writeWorldArtifact(definition)).artifact,definition)
  const placed = generatedDistrictObjects('Tidewalk')[1]
  const layouts = (artifact:typeof definition)=>[{floor:0,items:[],generated:[{ ...placed,artifact }]}]
  const moved = { ...definition,display:{ blocks:['drive','tides'],width:2 } }
  assert.equal(generatedSiteGeometryKey(layouts(definition)),generatedSiteGeometryKey(layouts(moved)))
})

test('screen hit regions map across the texture and ignore bounds and reading-only rows',()=>{
  const artifact = { ...definition,display:{blocks:['tides','drive','height','compass']} }
  const frame = artifactReadout(artifact)!
  const active = readoutControls(frame)
  assert.deepEqual(active.map(control=>control.action.kind),['toggle','decrease','increase','previous','next'])
  for (const control of active) {
    assert.equal(readoutControlAt(frame,(control.x+control.width/2)/artifactReadoutPixels,1-(control.y+control.height/2)/frame.pixels)?.action.kind,
      control.action.kind)
    assert.equal(readoutControlAt(frame,(control.x-3)/artifactReadoutPixels,1-(control.y+control.height/2)/frame.pixels),undefined)
  }
  assert.equal(readoutControlAt(frame,.5,.75),undefined)
  const full = artifactReadout(applyArtifactInputs(artifact,[{ id:'height',value:3 }]))!
  const increase = readoutControls(full).find(control=>control.action.kind==='increase')!
  assert.equal(increase.enabled,false)
  assert.equal(readoutControlAt(full,(increase.x+2)/artifactReadoutPixels,1-(increase.y+4)/full.pixels),undefined)
})

test('using a world display performs one bounded edit on the saved artifact',()=>{
  const displayed = worldArtifact.parse({ ...definition,blocks:definition.blocks.map(block=>block.type==='number' ?
    { ...block,value:2.9,step:.25 } : block),display:{blocks:['drive','height','compass','tides']} })
  assert.throws(()=>applyArtifactDisplayAction(displayed,{id:'notes',kind:'toggle'}),/on the world display/)
  assert.throws(()=>applyArtifactDisplayAction(displayed,{id:'tides',kind:'increase'}),/does not support/)
  const placed = { ...generatedDistrictObjects('Tidewalk')[1],artifact:displayed,motionInputs:undefined }
  const base = applySocietyOperations(initialSociety('Tidewalk','display-actions'),[
    { type:'arrangeSite',target:'community',site:{ floor:0,items:[],generated:[placed] } },
  ])
  const operation = { type:'activateWorldDisplay',target:'community',floor:0,objectId:placed.id,
    action:{ id:'height',kind:'increase' } } as const
  const edited = applySocietyOperations(base,[operation])
  const saved = edited.nodes[0].appearance!.sites![0].generated![0].artifact!
  assert.equal(saved.blocks[1].type==='number' && saved.blocks[1].value,3)
  assert.equal(applyArtifactDisplayAction(saved,operation.action),saved)
  const switched = applyArtifactDisplayAction(saved,{id:'drive',kind:'toggle'})
  assert.equal(switched.blocks[0].type==='check' && switched.blocks[0].done,false)
  const previous = applyArtifactDisplayAction(switched,{id:'compass',kind:'previous'})
  assert.equal(previous.blocks[2].type==='choice' && previous.blocks[2].value,'west')
})
