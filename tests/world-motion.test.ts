import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Matrix4 } from 'three'
import { generatedDistrictObjects } from "@merocosm/worlds/shared/generated-design"
import { realizeGeneratedScene } from "@merocosm/worlds/shared/generated-scene"
import { applySocietyOperations,initialSociety } from '../src/shared/society.js'
import type { SiteLayout,SocietyOperation } from '../src/shared/society.js'
import { linkedWorldMotion } from "@merocosm/worlds/shared/world-motion"
import { instantiateWorldScene,readWorldScene,writeWorldScene } from '../src/shared/world-scene-file.js'
import { generatedSiteGeometryKey,makeGeneratedWorldModels } from "@merocosm/worlds/ui/generated-world-models"

const [paving,station,mechanism] = generatedDistrictObjects('Garden promenade')
const receiver = { ...mechanism,id:'receiver' }
const lower:SiteLayout = { floor:0,items:[],generated:[station,receiver] }
const upper:SiteLayout = { floor:2,items:[],generated:[receiver] }
const connect = { type:'setWorldMotionLinks',target:'community',floor:0,objectId:station.id,links:[
  { inputId:'drive',target:{ floor:0,objectId:receiver.id,channel:'enabled' } },
  { inputId:'drive',target:{ floor:2,objectId:receiver.id,channel:'enabled' } },
  { inputId:'rate',target:{ floor:2,objectId:receiver.id,channel:'rate' } },
] } satisfies SocietyOperation
const create = () => applySocietyOperations(initialSociety('Courtyard','linked-courtyard'),[
  { type:'arrangeSite',target:'community',site:lower },
  { type:'arrangeSite',target:'community',site:upper },
])

test('a saved station drives meshes on two floors and preserves animation phase on an input edit', () => {
  const linked = applySocietyOperations(create(),[connect])
  const first = linked.nodes[0].appearance!
  const meshes = makeGeneratedWorldModels([upper],undefined,linkedWorldMotion(first.sites!,first.motionLinks!))!
  try {
    meshes.update(.1,true)
    const before = meshes.status.controlled[0].elapsed
    const pose = meshes.objects.map(mesh=>mesh.getMatrixAt(0,new Matrix4()).toArray())
    const pause = applySocietyOperations(linked,[{ type:'setWorldArtifactInputs',target:'community',
      floor:0,objectId:station.id,changes:[{ id:'drive',value:false },{ id:'rate',value:1.75 }],
    }])
    const saved = pause.nodes[0].appearance!
    const values = linkedWorldMotion(saved.sites!,saved.motionLinks!)
    assert.deepEqual(values.get('0/receiver'),{ enabled:false })
    assert.deepEqual(values.get('2/receiver'),{ enabled:false,rate:1.75 })
    assert.equal(generatedSiteGeometryKey(first.sites!),generatedSiteGeometryKey(saved.sites!))
    meshes.updateArtifacts([upper],values)
    meshes.update(.1,true)
    assert.equal(meshes.status.controlled[0].elapsed,before)
    assert.deepEqual(meshes.objects.map(mesh=>mesh.getMatrixAt(0,new Matrix4()).toArray()),pose)
    const resumed = applySocietyOperations(pause,[{ type:'setWorldArtifactInputs',target:'community',floor:0,
      objectId:station.id,changes:[{ id:'drive',value:true }],
    }]).nodes[0].appearance!
    meshes.updateArtifacts([upper],linkedWorldMotion(resumed.sites!,resumed.motionLinks!))
    meshes.update(.1,true)
    assert.ok(Math.abs(meshes.status.controlled[0].elapsed-before-.175)<1e-9)
    assert.notDeepEqual(meshes.objects.map(mesh=>mesh.getMatrixAt(0,new Matrix4()).toArray()),pose)
    meshes.updateArtifacts([upper])
    assert.deepEqual(meshes.status.controlled,[])
  } finally { meshes.dispose() }
})

test('motion links reject wrong input types, missing objects, and competing inputs', () => {
  const world = create()
  const first = connect.links[0]
  assert.throws(()=>applySocietyOperations(world,[{ ...connect,links:[{ ...first,inputId:'note' }] }]),/existing artifact checkbox/)
  assert.throws(()=>applySocietyOperations(world,[{ ...connect,links:[{ ...first,target:{ ...first.target,objectId:'missing' } }] }]),/existing animated object/)
  assert.throws(()=>applySocietyOperations(world,[{ ...connect,links:[first,first] }]),/one linked input/)
  const localized = { ...receiver,artifact:station.artifact,motionInputs:station.motionInputs }
  const local = applySocietyOperations(world,[{ type:'arrangeSite',target:'community',
    site:{ ...lower,generated:[station,localized] },
  }])
  assert.throws(()=>applySocietyOperations(local,[connect]),/object’s own artifact/)
  assert.equal(world.nodes[0].appearance?.motionLinks,undefined)
})

test('scene copies retain links and removing a placed object clears its connections', () => {
  const world = applySocietyOperations(create(),[connect])
  const copy = instantiateWorldScene(readWorldScene(writeWorldScene(world)),'Courtyard copy','courtyard-copy')
  assert.deepEqual(copy.nodes[0].appearance,world.nodes[0].appearance)
  const edited = applySocietyOperations(copy,[{ type:'arrangeSite',target:'community',site:{ ...upper,generated:[] } }])
  assert.deepEqual(edited.nodes[0].appearance?.motionLinks,copy.nodes[0].appearance?.motionLinks?.slice(0,1))
  const cleared = applySocietyOperations(edited,[{ type:'arrangeSite',target:'community',site:{ ...lower,generated:[receiver] } }])
  assert.equal(cleared.nodes[0].appearance?.motionLinks,undefined)
})

test('scene generation validates links after resolving the placed objects', () => {
  const noDesigns = { version:1,objects:[paving,station,receiver],
    motionLinks:[{ ...connect.links[0],source:{ floor:0,objectId:station.id } }],
  }
  assert.deepEqual(realizeGeneratedScene(noDesigns).motionLinks,noDesigns.motionLinks)
  assert.throws(()=>realizeGeneratedScene({ ...noDesigns,objects:[paving,station] }),/existing animated object/)
})
