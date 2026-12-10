import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { GeneratedObject,GeneratedPart } from "@merocosm/worlds/shared/generated-design"
import { makeWorldWalkSpace, moveWorldWalk, walkSpawn, worldWalkGroundHeight } from "@merocosm/worlds/ui/world-walk"
import type { WalkControl,WalkPose,WalkSpace } from "@merocosm/worlds/ui/world-walk"

const ground = { floor:0,x:0,z:0,width:25,depth:25 }
const groundY = worldWalkGroundHeight(0,false)
const start = (x=0,z=0):WalkPose=>({ x,y:groundY,z,yaw:0,pitch:0 })
function model(id:string,part:GeneratedPart,position:Partial<Pick<GeneratedObject,'x'|'z'|'rotation'>>={}):GeneratedObject {
  return { id,x:0,z:0,rotation:0,...position,design:{ version:1,name:id,finish:'jade',size:part.size,parts:[part] } }
}
function press(pose:WalkPose,space:WalkSpace,count:number,...controls:WalkControl[]) {
  for (let i=0;i<count;i++) moveWorldWalk(pose,space,.05,control=>controls.includes(control))
}

test('walking steps onto the terrace and stops at a rotated generated wall', () => {
  const space = makeWorldWalkSpace(ground,groundY,{floor:0,items:[],generated:[
    model('terrace',{ shape:'panel',material:'ceramic',at:[0,.125,0],size:[4,.25,4] },{ z:3.4 }),
    model('wall',{ shape:'panel',material:'ceramic',at:[0,1,0],size:[.4,2,3.9] },{ z:4.25,rotation:1 }),
  ]},[],[])
  const pose = start()
  press(pose,space,23,'forward')
  assert.ok(pose.z>2.9)
  assert.ok(pose.y>.27)
  press(pose,space,60,'forward')
  assert.ok(pose.z>3.6 && pose.z<3.79)
})

test('water cuts block walking while a low bridge provides continuous support', () => {
  const water = [{floor:0,x:0,z:3,width:10,depth:2}]
  const bridge = model('bridge',{ shape:'panel',material:'wood',at:[0,.12,0],size:[1.5,.24,3.4] },{ z:3 })
  const space = makeWorldWalkSpace(ground,groundY,{floor:0,items:[],generated:[bridge]},[],water)
  const shore = start(2), boardwalk = start()
  press(shore,space,55,'forward')
  press(boardwalk,space,55,'forward')
  assert.ok(shore.z>1.5 && shore.z<1.75)
  assert.ok(boardwalk.z>7 && boardwalk.y===groundY)
})

test('walking crosses a generated arch and keeps diagonal movement at walking speed', () => {
  const arch = model('arch',{ shape:'arch',material:'wood',at:[0,2,0],size:[4,4,1] },{ z:3 })
  const space = makeWorldWalkSpace(ground,groundY,{floor:0,items:[],generated:[arch]},[],[])
  const opening = start(), leg = start(1.68), diagonal = start(-4)
  press(opening,space,50,'forward')
  press(leg,space,35,'forward')
  press(diagonal,space,10,'left','forward')
  assert.ok(opening.z>6)
  assert.ok(leg.z>2 && leg.z<2.25)
  assert.ok(Math.abs(Math.hypot(diagonal.x+4,diagonal.z)-1.3)<.00001)
})

test('walk spawn searches around buildings and stays inside the selected floor', () => {
  const floor = 3, bareY = worldWalkGroundHeight(floor,true)
  const blockedFront = { floor,x:0,z:6.5,width:3,depth:4 }
  const space = makeWorldWalkSpace({ ...ground,floor },bareY,undefined,[blockedFront],[])
  const pose = walkSpawn(space,{ x:0,z:0,height:bareY+1.62 },0)
  assert.ok(pose)
  assert.ok(Math.abs(pose.x)>1.8)
  assert.equal(pose.y,21)
  press(pose,space,400,'forward')
  assert.ok(Math.abs(pose.x)<12.5 && Math.abs(pose.z)<12.5)
})
