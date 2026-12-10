import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BoxGeometry,Matrix4 } from 'three'
import { canonicalJson } from "../src/kernel/canonical.js"
import { generatedDesignPart,generatedObject,generatedPartTexture } from "@merocosm/worlds/shared/generated-design"
import type { GeneratedPart } from "@merocosm/worlds/shared/generated-design"
import { readWorldObject,writeWorldObject } from "@merocosm/worlds/shared/world-object-file"
import { changePartShape } from "@merocosm/worlds/ui/generated-asset-design"
import { generatedMaterialTile,mapGeneratedSurface } from "@merocosm/worlds/ui/generated-surface-textures"
import { generatedSweepGeometry } from "@merocosm/worlds/ui/generated-sweep-mesh"
import { makeGeneratedWorldModels } from "@merocosm/worlds/ui/generated-world-models"

const plank:GeneratedPart = { shape:'panel',material:'wood',size:[4,.2,2],at:[0,.15,0] }

test('old parts receive the material finish and a saved override survives reshaping and export', () => {
  assert.equal(generatedPartTexture(plank),'ash-timber')
  assert.equal(generatedPartTexture({material:'glass'}),undefined)
  assert.equal(generatedPartTexture({ ...plank,surface:{texture:'smooth'} }),undefined)
  const textured = { ...plank,surface:{ texture:'limestone',scale:1.4,grain:'z' } } as const
  const altered = changePartShape(textured,'extrusion')
  assert.deepEqual(altered.surface,textured.surface)
  assert.throws(()=>generatedDesignPart.parse({ ...altered,surface:{ texture:'limestone',scale:0 } }))
  const object = generatedObject.parse({ id:'deck',x:0,z:0,design:{ version:1,name:'Deck',finish:'jade',
    size:[4,.3,2],parts:[altered],
  } })
  assert.equal(canonicalJson(readWorldObject(writeWorldObject(object)).design),canonicalJson(object.design))
})

test('plank grain follows the selected physical axis and scales in meters', () => {
  const part:GeneratedPart = { ...plank,surface:{ grain:'z',scale:2 } }
  const tile = generatedMaterialTile(part,'ash-timber')
  const geometry = mapGeneratedSurface(part,new BoxGeometry(...part.size),tile)
  try {
    const position = geometry.getAttribute('position'), normal = geometry.getAttribute('normal')
    const uv = geometry.getAttribute('uv')
    for (let i=0;i<uv.count;i++) if (normal.getY(i)>.99) {
      assert.ok(Math.abs(uv.getY(i)-position.getZ(i)/tile[1])<.00001)
      assert.ok(Math.abs(Math.abs(uv.getX(i))-Math.abs(position.getX(i))/tile[0])<.00001)
    }
    assert.deepEqual(tile,[1.04,3.3])
  } finally { geometry.dispose() }
})

test('a closed sweep wraps both the brushing and grain at the seam', () => {
  const part = generatedDesignPart.parse({ ...plank,shape:'sweep',closed:true,size:[3,2,.8],path:[
    [-.38,-.35,0,.12],[-.34,.31,-.14,.13],[.32,.35,.1,.16],[.36,-.3,.17,.13],
  ] })
  assert.equal(part.shape,'sweep')
  const geometry = generatedSweepGeometry(part,generatedMaterialTile(part,'brushed-metal'))
  try {
    const uv = geometry.getAttribute('uv')
    assert.equal(uv.getX(0),0)
    assert.equal(uv.getY(0),0)
    assert.equal(uv.getX(16)%1,0)
    assert.equal(uv.getY(uv.count-1)%1,0)
    assert.ok(uv.getY(uv.count-1)>1)
  } finally { geometry.dispose() }
})

test('different finishes split material batches while physical grain variants share them', () => {
  const object = generatedObject.parse({ id:'feature',x:0,z:0,design:{
    version:1,name:'Textured feature',finish:'jade',size:[4,1.2,2],
    parts:[
      { ...plank,joint:0 },
      { ...plank,at:[0,.45,0],joint:0,surface:{scale:2,grain:'z'} },
      { ...plank,at:[0,.75,0],surface:{texture:'smooth'} },
      { ...plank,at:[0,1.05,0],surface:{texture:'limestone'} },
    ],
    joints:[{ at:[0,.2,0],axis:'y',motion:'swing',seconds:8,amount:.2 }],
  } })
  const models = makeGeneratedWorldModels([{ floor:0,items:[],generated:[object] }])!
  try {
    assert.equal(models.objects.length,3)
    const moving = models.objects[0]
    const before = moving.getMatrixAt(0,new Matrix4()).toArray()
    const coords = [...moving.geometry.getAttribute('uv').array]
    models.update(.1,true)
    assert.notDeepEqual(moving.getMatrixAt(0,new Matrix4()).toArray(),before)
    assert.deepEqual([...moving.geometry.getAttribute('uv').array],coords)
  } finally { models.dispose() }
})
