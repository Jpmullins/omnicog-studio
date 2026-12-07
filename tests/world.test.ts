import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { Store } from '../src/daemon/store.js'
import { Societies } from '../src/daemon/society.js'
import { Worlds } from '../src/daemon/world.js'
import { generatedDistrictObjects,generatedObject } from "@omnicog/worlds/shared/generated-design"
import { generatedScene } from "@omnicog/worlds/shared/generated-scene"
import { initialSociety,societySchema } from '../src/shared/society.js'
import { instantiateWorldScene,readWorldScene,sceneContents,writeWorldScene } from '../src/shared/world-scene-file.js'
import { hashJson } from "@omnicog/core/kernel/canonical"
import { zeroUsage } from "@omnicog/core/kernel/spec"
import type { ModelRouter } from "@omnicog/core/runtime/org-runner"

function setup(store = new Store(':memory:')) {
  store.saveProvider({ id: 'local', name: 'Fixture', kind: 'compatible', model: 'fixture', baseUrl: 'http://127.0.0.1:1' })
  const inputs: string[] = []
  const models: ModelRouter = (role, input) => ({ requestHash: hashJson({ role, input }), limit: { ...zeroUsage, inputTokens: 100, outputTokens: 100, inferenceCalls: 1 },
    async execute() {
      inputs.push(input.artifactText)
      return { complete: true, usage: { ...zeroUsage, inputTokens: 10, outputTokens: 10, inferenceCalls: 1 },
        text: JSON.stringify(role.kind === 'author' ? { kind: 'claim', text: '42', evidence: ['total'] } : { kind: 'assessment', verdict: 'approve', text: 'Checked', evidence: ['total'] }) }
    } })
  const societies = new Societies(store, { models: () => models, reply: async () => { throw Error('No planning inference') } })
  const worlds = new Worlds(store, societies)
  return { store, societies, worlds, inputs }
}

test('An interrupted scene commit reuses the validated world plan on retry without another inference', async () => {
  const { store,societies,worlds } = setup()
  const requestId = randomUUID()
  const scene = generatedScene.parse({ version:1,landscape:'garden',lighting:'golden-hour',
    objects:generatedDistrictObjects('A jade market promenade').slice(0,2) })
  let plans = 0
  const signal = new AbortController().signal
  const commit = societies.onCommit
  societies.onCommit = ()=>{ throw new Error('Simulated interruption') }
  try {
    await assert.rejects(worlds.createGeneratedScene(requestId,'Tide Garden','A garden',async()=>{ plans++;return scene },signal),
      /Simulated interruption/)
    assert.equal((await worlds.command({type:'list'})).worlds.length,0)
    societies.onCommit = commit
    const retry = await worlds.createGeneratedScene(requestId,'A different retry name','Changed draft',async()=>{ throw Error('Do not infer again') },signal)
    assert.deepEqual(retry,{ worldId:'world-'+requestId,name:'Tide Garden',objects:2,animated:1,artifacts:1 })
    assert.deepEqual(await worlds.createGeneratedScene(requestId,'Tide Garden','A garden',async()=>{ throw Error('Do not infer again') },signal),retry)
    assert.equal(plans,1)
    assert.deepEqual(societies.read(retry.worldId).nodes[0].appearance?.sites?.[0].generated,scene.objects)
    assert.equal(worlds.read(retry.worldId).revision,0)
  } finally { await societies.close();store.db.close() }
})

test('Generated room scenes save indoor objects, controls and light links with an independent outdoor layer', async()=>{
  const { store,societies,worlds } = setup()
  const lamp = generatedObject.parse({id:'lamp',x:-2,z:-.5,design:{
    version:1,name:'Porcelain lamp',finish:'jade',size:[.7,1.2,.7],parts:[{shape:'column',material:'light',at:[0,.6,0],size:[.7,1.2,.7]}],
    lights:[{at:[0,1,0],color:'#ffe3ab',intensity:10,range:3}],
  }})
  const console = generatedObject.parse({ ...lamp,id:'console',x:0,z:0,artifact:{title:'Room controls',blocks:[
    {type:'number',id:'light',label:'Lamp dimmer',value:1,min:0,max:1,step:.25},
    {type:'notes',id:'notes',label:'Field notes',value:''},
  ]} })
  const scene = generatedScene.parse({version:1,layout:'room',objects:[console,lamp],motionLinks:[
    {source:{floor:0,objectId:console.id},inputId:'light',target:{floor:0,objectId:lamp.id,channel:'light'}},
  ]})
  assert.throws(()=>generatedScene.parse({...scene,objects:[console,{...lamp,x:-4.4}]}),/within the room floor/)
  try {
    const receipt = await worlds.createGeneratedScene(randomUUID(),'Room','A warm optics room',async()=>scene,new AbortController().signal)
    const id = receipt.worldId
    const read = ()=>societies.read(id).nodes[0].appearance!
    assert.equal(read().layout,'room')
    assert.deepEqual(read().furnishings,[{floor:0,includePreset:false,items:[]}])
    assert.deepEqual(read().roomMotionLinks,scene.motionLinks)
    await societies.command({type:'edit',id,revision:0,operations:[
      {type:'designOutdoorObject',target:'community',floor:0,object:console},
      {type:'designRoomObject',target:'community',floor:1,object:lamp},
      {type:'reviseRoomObject',target:'community',floor:1,objectId:lamp.id,changes:{z:1.6}},
      {type:'setWorldArtifactInputs',target:'community',floor:0,space:'room',objectId:console.id,
        changes:[{id:'light',value:.25},{id:'notes',value:'Keep the amber lens.'}]},
    ]})
    assert.deepEqual(read().sites?.[0].generated,[console])
    assert.equal(read().roomSites?.[1].generated?.[0].z,1.6)
    const blueprint = readWorldScene(writeWorldScene(societies.read(id)))
    assert.deepEqual(sceneContents(blueprint),{places:1,objects:4,designs:1,artifacts:2})
    assert.deepEqual(instantiateWorldScene(blueprint,'Room copy','room-copy').nodes[0].appearance,read())
    await assert.rejects(societies.command({type:'edit',id,revision:1,operations:[
      {type:'reviseRoomObject',target:'community',floor:1,objectId:lamp.id,changes:{z:4.45}},
    ]}),/within the room floor/)
    assert.equal(societies.read(id).revision,1)
  } finally { await societies.close();store.db.close() }
})

test('A scene file copies the spatial hierarchy, furnishings, and multi-floor objects into a fresh world', async () => {
  const { store,societies,worlds } = setup()
  const world = initialSociety('Tide Garden','tide-garden')
  const station = generatedDistrictObjects('A market promenade')[1]
  const graph = societySchema.parse({ ...world,nodes:[
    { ...world.nodes[0],appearance:{ layout:'district',landscape:'garden',weather:'rain',lighting:'golden-hour',
      sites:[{ floor:0,items:[{ id:'path',asset:'luma/walkway-straight',x:1,z:4 }],generated:[station] },
        { floor:1,items:[],generated:[{ ...station,x:3,z:-2,elevation:.2 }] }],
    } },
    { id:'lab',parentId:'community',kind:'office',name:'Lab',position:{ x:2,z:9,floor:1 },
      appearance:{ layout:'room',furnishings:[{ floor:0,items:[],includePreset:true }] } },
    { id:'crew',parentId:'lab',kind:'agent',name:'Crew',
      agent:{ role:'author',providerId:'local',family:'test',instruction:'Inspect the water.' } },
  ],links:[{ id:'communication',kind:'communicates',from:'crew',to:'lab' }] })
  try {
    await societies.command({ type:'create',society:graph })
    const text = writeWorldScene(graph), blueprint = readWorldScene(text)
    assert.deepEqual(sceneContents(blueprint),{ places:2,objects:2,designs:1,artifacts:2 })
    assert.ok(!text.includes('Inspect the water.'))
    const requestId = randomUUID()
    const args = { type:'createWorld',requestId,name:'Second garden',blueprint } as const
    const imported = await worlds.command(args)
    const retry = await worlds.command(args)
    assert.deepEqual(retry.snapshot,imported.snapshot)
    const clone = societies.read(imported.snapshot!.worldId)
    assert.notEqual(clone.id,graph.id)
    assert.equal(clone.name,'Second garden')
    assert.equal(clone.nodes[0].name,'Second garden')
    assert.deepEqual(clone.nodes[0].appearance,graph.nodes[0].appearance)
    assert.deepEqual(clone.nodes[1],graph.nodes[1])
    assert.deepEqual(clone.links,[])
    assert.deepEqual(societies.read(graph.id),graph)
    assert.throws(()=>readWorldScene(JSON.stringify({ format:'omnicog.world-scene.v1',scene:{ ...blueprint,designs:[] } })),/missing design/)
    const places = blueprint.places.map(place=>place.id==='community'?{ ...place,parentId:'lab' }:place)
    await assert.rejects(worlds.command({ ...args,requestId:randomUUID(),blueprint:{ ...blueprint,places } }),/root|cycle/)
    assert.equal((await worlds.command({type:'list'})).worlds.length,2)
  } finally { await societies.close();store.db.close() }
})

test('The survey campus persists its entire starter scene in the first world revision', async () => {
  const { store, societies, worlds } = setup()
  const command = { type: 'createWorld' as const, requestId: randomUUID(), name: 'Survey fixture', template: 'survey-campus' as const }
  try {
    const [created, receipt] = await Promise.all([worlds.command(command), worlds.command(command)])
    const id = created.snapshot!.worldId
    assert.equal(receipt.snapshot!.worldId, id)
    const graph = societies.read(id)
    assert.equal(graph.revision, 0)
    assert.equal(graph.nodes.length, 10)
    assert.equal(graph.nodes[0].appearance?.sites?.[0].items.length, 44)
    assert.ok(graph.nodes[0].appearance?.sites?.[0].items.some(item => item.asset === 'luma/sampling-station'))
    assert.equal(graph.nodes.find(node => node.id === 'field-operations')?.appearance?.furnishings?.[0].items.length, 3)
    assert.ok(graph.nodes.every(node => node.kind !== 'agent'))
    assert.equal(created.snapshot?.wiki.revision, 0)
    const renamed = { ...graph.nodes.find(node => node.id === 'field-outpost')!, name: 'Renamed outpost' }
    await societies.command({ type: 'edit', id, revision: 0, operations: [{ type: 'putNode', node: renamed }] })
    assert.equal((await worlds.command(command)).snapshot?.revision, 1)
    assert.equal(societies.read(id).nodes.find(node => node.id === renamed.id)?.name, renamed.name)
    await assert.rejects(worlds.command({ ...command, template: undefined }), /request ID/)
  } finally { store.db.close() }
})

test('The living campus saves all places and scenery in an independent world', async () => {
  const { store, societies, worlds } = setup()
  try {
    const command = { type: 'createWorld' as const, requestId: randomUUID(), name: 'Living fixture', template: 'living-campus' as const }
    const [first, duplicate] = await Promise.all([worlds.command(command), worlds.command(command)])
    const worldId = first.snapshot!.worldId
    assert.equal(duplicate.snapshot!.worldId, worldId)
    const saved = societies.read(worldId)
    assert.equal(saved.revision, 0)
    assert.equal(saved.nodes[0].appearance?.sites?.[0].items.length, 96)
    assert.equal(saved.nodes.filter(node => node.appearance?.asset === 'luma/survey-hub').length, 2)
    assert.equal(saved.nodes.filter(node => node.appearance?.asset === 'luma/tram-station').length, 2)
    assert.equal(saved.nodes.filter(node => node.appearance?.asset === 'luma/supply-depot').length, 2)
    assert.equal(first.snapshot?.wiki.revision, 0)
    assert.equal((await worlds.command({ type: 'list' })).worlds.length, 1)
  } finally { store.db.close() }
})

test('World projects own distinct real subtrees and capture graph/project/wiki state atomically', async () => {
  const { store, societies, worlds } = setup()
  try {
    const created = await worlds.command({ type: 'createWorld', requestId: randomUUID(), name: 'Fresh world' })
    const id = created.snapshot!.worldId
    const one = await worlds.command({ type: 'createProject', requestId: randomUUID(), worldId: id, revision: 0, title: 'Research', kind: 'team', access: 'isolated' })
    const two = await worlds.command({ type: 'createProject', requestId: randomUUID(), worldId: id, revision: 1, title: 'Studio', kind: 'company', access: 'isolated' })
    assert.equal(two.snapshot!.projects.length, 2)
    assert.equal(societies.read(id).nodes.find(node => node.id === one.project!.rootId)!.kind, 'team')
    assert.throws(() => worlds.resolveTarget(one.project!.id, two.project!.rootId), /outside the project/)
    assert.equal(worlds.resolveTarget(two.project!.id).target, two.project!.rootId)
    assert.equal(two.snapshot!.wiki.state, 'pending', 'queuing documentation is not generating it')
    const wiki = store.db.prepare('SELECT snapshot FROM world_wiki_jobs WHERE target_hash = ?').get(two.snapshot!.wiki.targetHash)!
    const snapshot = JSON.parse(String(wiki.snapshot))
    assert.equal(hashJson(snapshot), two.snapshot!.wiki.targetHash)
    assert.deepEqual(snapshot.projects, two.snapshot!.projects)
    let previous: string | null = null
    for (const row of store.db.prepare('SELECT data FROM world_events WHERE world_id = ? ORDER BY sequence').all(id)) {
      const { hash, ...event } = JSON.parse(String(row.data))
      assert.equal(event.previous, previous);assert.equal(hashJson(event), hash);previous = hash
    }
    assert.equal(previous, two.snapshot!.head)
  } finally { await societies.close();store.db.close() }
})

test('A failed world transaction rolls back graph history, project ownership, events and wiki targets together', async () => {
  const { store, societies, worlds } = setup()
  try {
    const id = (await worlds.command({ type: 'createWorld', requestId: randomUUID(), name: 'Atomic' })).snapshot!.worldId
    store.db.exec("CREATE TRIGGER fail_wiki BEFORE INSERT ON world_wiki_jobs BEGIN SELECT RAISE(ABORT, 'fixture wiki failure'); END")
    await assert.rejects(worlds.command({ type: 'createProject', requestId: randomUUID(), worldId: id, revision: 0, title: 'No partial project', kind: 'team', access: 'isolated' }), /fixture wiki failure/)
    assert.equal(societies.read(id).revision, 0);assert.equal(societies.read(id).nodes.length, 1)
    assert.deepEqual(worlds.projects(id), [])
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM society_history WHERE society_id = ?').get(id)!.n, 1)
    assert.equal(worlds.read(id).sequence, 1)
  } finally { await societies.close();store.db.close() }
})

test('World project roots cannot disappear or overlap through a direct society edit', async () => {
  const { store, societies, worlds } = setup()
  try {
    const id = (await worlds.command({ type: 'createWorld', requestId: randomUUID(), name: 'Ownership' })).snapshot!.worldId
    const a = (await worlds.command({ type: 'createProject', requestId: randomUUID(), worldId: id, revision: 0, title: 'A', kind: 'team', access: 'isolated' })).project!
    const b = (await worlds.command({ type: 'createProject', requestId: randomUUID(), worldId: id, revision: 1, title: 'B', kind: 'company', access: 'isolated' })).project!
    await assert.rejects(societies.command({ type: 'edit', id, revision: 2, operations: [{ type: 'removeNode', id: a.rootId }] }), /project root/)
    const node = societies.read(id).nodes.find(node => node.id === a.rootId)!
    await assert.rejects(societies.command({ type: 'edit', id, revision: 2, operations: [{ type: 'putNode', node: { ...node, parentId: b.rootId } }] }), /overlap/)
    assert.equal(worlds.read(id).revision, 2)
  } finally { await societies.close();store.db.close() }
})

test('Project decision uses real kernel checks and cannot bypass a losing inherited safety gate', async () => {
  const { store, societies, worlds, inputs } = setup()
  try {
    const id = (await worlds.command({ type: 'createWorld', requestId: randomUUID(), name: 'Governed' })).snapshot!.worldId
    const project = (await worlds.command({ type: 'createProject', requestId: randomUUID(), worldId: id, revision: 0, title: 'Lab', kind: 'team', access: 'isolated' })).project!
    await societies.command({ type: 'edit', id, revision: 1, operations: ['author', 'reviewer'].map(role => ({ type: 'putNode' as const, node: { id: role, parentId: project.rootId, name: role, kind: 'agent' as const, purpose: '', agent: { role: role as 'author' | 'reviewer', family: role, providerId: 'local', instruction: 'Read the source', maxInputTokens: 1024, maxOutputTokens: 128, inputMicrosPerMillion: 0, outputMicrosPerMillion: 0 } } })) })
    const source = 'value\n42', requestId = randomUUID()
    await worlds.command({ type: 'launchDecision', projectId: project.id, revision: 2, requestId, objective: 'Total is 42', artifactText: source, checks: [{ id: 'total', kind: 'csv-integer-total', column: 'value', expected: '42' }] })
    for (let i = 0; i < 100 && societies.ledger.overview(requestId)?.status !== 'complete'; i++) await new Promise(resolve => setTimeout(resolve, 5))
    assert.equal(societies.ledger.load(requestId)!.state.decision!.verdict, 'approved')
    assert.deepEqual(inputs, [source, source])
    const root = societies.read(id).nodes.find(node => !node.parentId)!
    await societies.command({ type: 'edit', id, revision: 2, operations: [{ type: 'putNode', node: { ...root, kernel: { safetyGate: true }, analysis: { safety: { initial: 'bad', states: [{ id: 'bad', name: 'Unsafe', unsafe: true, owner: 'environment', next: ['bad'] }] } } } }] })
    await assert.rejects(worlds.command({ type: 'launchDecision', projectId: project.id, revision: 3, requestId: randomUUID(), objective: 'Try again', artifactText: source, checks: [] }), /no winning/)
    assert.equal(inputs.length, 2)
  } finally { await societies.close();store.db.close() }
})

test('World request identity survives concurrent calls and a lost completion acknowledgment across restart', async () => {
  const { store, societies, worlds } = setup()
  let replacement: Societies | undefined
  try {
    const command = { type: 'createWorld' as const, requestId: randomUUID(), name: 'Once' }
    const [first, second] = await Promise.all([worlds.command(command), worlds.command(command)])
    assert.equal(first.snapshot!.worldId, second.snapshot!.worldId)
    assert.equal(first.snapshot!.sequence, 1)
    await assert.rejects(worlds.command({ ...command, name: 'Different work' }), /different work/)
    const row = store.db.prepare('SELECT data FROM world_commands WHERE id = ?').get(command.requestId)!
    store.db.prepare('UPDATE world_commands SET data = ? WHERE id = ?').run(JSON.stringify({ ...JSON.parse(String(row.data)), state: 'pending' }), command.requestId)
    await societies.close()
    replacement = new Societies(store, { models: () => { throw Error('No inference on restore') }, reply: async () => { throw Error('No planning on restore') } })
    const restored = new Worlds(store, replacement)
    const result = await restored.command(command)
    assert.equal(result.worlds.length, 1);assert.equal(result.snapshot!.sequence, 1)
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM world_wiki_jobs').get()!.n, 1)
    const create = { type: 'createProject' as const, requestId: randomUUID(), worldId: result.snapshot!.worldId, revision: 0, title: 'Stable', kind: 'team' as const, access: 'isolated' as const }
    const project = await restored.command(create)
    assert.equal((await restored.command(create)).project!.id, project.project!.id)
    assert.equal(restored.read(create.worldId).revision, 1)
    await assert.rejects(restored.command({ ...create, title: 'Replacement' }), /different work/)
  } finally { await (replacement ?? societies).close();store.db.close() }
})

test('New runtime runs get stable worlds while older unassigned runs stay unchanged', async () => {
  const { store, societies, worlds } = setup()
  try {
    const { sample } = await import('../src/shared/templates.js')
    const old = { ...structuredClone(sample), id: randomUUID(), sample: undefined }
    const current = { ...structuredClone(sample), id: randomUUID(), sample: undefined }
    store.saveRun(old)
    store.saveRun(current)
    const oldBefore = store.getRun(old.id), currentBefore = store.getRun(current.id)
    const first = await worlds.attachNewRun(current.id)
    assert.equal(await worlds.attachNewRun(current.id), first)
    const index = await worlds.command({ type: 'list' })
    assert.deepEqual(index.runLinks, [{ runId: current.id, worldId: first }])
    assert.deepEqual(index.worlds.map(world => world.id), [first])
    assert.equal(worlds.read(first).sequence, 2)
    assert.deepEqual(store.getRun(old.id), oldBefore)
    assert.deepEqual(store.getRun(current.id), currentBefore)
  } finally { await societies.close(); store.db.close() }
})

test('A project run stays in its existing world when upgrading a legacy run index', async () => {
  const store = new Store(':memory:')
  store.db.exec('CREATE TABLE world_runs (run_id TEXT PRIMARY KEY, world_id TEXT NOT NULL) STRICT')
  store.db.prepare('INSERT INTO world_runs VALUES (?, ?)').run('historical-run', 'historical-world')
  const { societies, worlds } = setup(store)
  try {
    const project = await worlds.createAssistantProject({ id: randomUUID(), title: 'Operations' })
    const otherWorld = (await worlds.command({ type: 'createWorld', requestId: randomUUID(), name: 'Other world' })).snapshot!.worldId
    const { sample } = await import('../src/shared/templates.js')
    const run = { ...structuredClone(sample), id: randomUUID(), sample: undefined }
    store.saveRun(run)
    const scope = { worldId: project.worldId, projectId: project.id }
    await assert.rejects(worlds.attachNewRun(run.id, { ...scope, worldId: otherWorld }), /project’s world/)
    assert.deepEqual(await Promise.all([worlds.attachNewRun(run.id, scope), worlds.attachNewRun(run.id, scope)]), [project.worldId, project.worldId])
    await assert.rejects(worlds.attachNewRun(run.id, { worldId: otherWorld }), /already belongs/)
    const index = await worlds.command({ type: 'list' })
    assert.deepEqual(index.runLinks, [{ runId: 'historical-run', worldId: 'historical-world' }, { runId: run.id, ...scope }])
    assert.equal(index.worlds.length, 2)
    assert.equal(worlds.read(project.worldId).sequence, 3)
  } finally { await societies.close(); store.db.close() }
})

test('World wiki reads authoritative pages, hierarchy and inheritance at a pinned revision', async () => {
  const { store, societies, worlds } = setup()
  try {
    const created = (await worlds.command({ type: 'createWorld', requestId: randomUUID(), name: 'Research Commons' })).snapshot!
    const project = await worlds.createAssistantProject({ id: randomUUID(), title: 'Research', worldId: created.worldId })
    const graph = societies.read(created.worldId)
    const root = graph.nodes.find(node => !node.parentId)!
    const group = graph.nodes.find(node => node.id === project.rootId)!
    societies.commitEdit(graph.id, graph.revision, [
      { type: 'putNode', node: { ...group, policy: { decision: 'majority', approvals: 2 }, purpose: 'Validate each reported metric against its source.' } },
      { type: 'putNode', node: { id: 'analyst', name: 'Avery', kind: 'agent', parentId: group.id, purpose: 'Produce claims from source data.',
        agent: { role: 'author', family: 'analysis', providerId: 'local', instruction: 'Cite the source row for every claim.',
          maxInputTokens: 32000, maxOutputTokens: 2000, inputMicrosPerMillion: 0, outputMicrosPerMillion: 0 } } },
      { type: 'putNode', node: { id: 'council', name: 'Evidence Council', kind: 'council', parentId: root.id, purpose: 'Review work across the project.' } },
      { type: 'putLink', link: { id: 'authority', from: 'council', to: group.id, kind: 'governs', reach: 'subtree', description: 'Require council review before release.' } },
    ], 'Added policy, analyst, and council authority.')
    const command = { type: 'wiki' as const, worldId: graph.id, nodeId: 'analyst' }
    const page = (await worlds.command(command)).wiki!
    assert.equal(page.revision, graph.revision + 1)
    assert.equal(page.node.agent?.instruction, 'Cite the source row for every claim.')
    assert.equal(page.project?.id, project.id)
    assert.equal(page.policy.approvals, 2)
    assert.equal(page.policy.decision, 'majority')
    assert.equal(page.policySources[0].node.id, group.id)
    assert.equal(page.budget.source.id, root.id)
    assert.equal(page.relationships[0].description, 'Require council review before release.')
    assert.equal(page.targetHash, worlds.read(graph.id).wiki.targetHash)
    assert.equal(worlds.read(graph.id).wiki.state, 'current')

    const current = societies.read(graph.id)
    const analyst = current.nodes.find(node => node.id === 'analyst')!
    societies.commitEdit(graph.id, current.revision, [{ type: 'putNode', node: { ...analyst, name: 'Avery Chen' } }], 'Renamed the analyst.')
    assert.equal(worlds.read(graph.id).wiki.state, 'pending')
    const old = (await worlds.command({ ...command, targetHash: page.targetHash })).wiki!
    assert.equal(old.latest, false)
    assert.equal(old.node.name, 'Avery')
    assert.equal(worlds.read(graph.id).wiki.state, 'pending')
    assert.equal((await worlds.command(command)).wiki!.node.name, 'Avery Chen')
    assert.equal((await worlds.command({ ...command, nodeId: undefined, query: 'Avery Chen' })).wiki!.index.entities[0].id, 'analyst')
    await assert.rejects(worlds.command({ ...command, targetHash: 'a'.repeat(64) }), /does not belong/)
    await assert.rejects(worlds.command({ ...command, nodeId: 'absent' }), /not present/)
  } finally { await societies.close(); store.db.close() }
})
