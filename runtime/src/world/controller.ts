import { B, BLOCKS } from './blocks'
import { cameraRay, directionTo, type WorldKernel } from './kernel'
import { clamp, key3, type AgentDecision, type PrimitiveAction, type Vec3, type WorldObservation } from './types'

export interface ActionPlan { decision: AgentDecision; ticks: number; elapsed: number; target: Vec3 | null; commandId: string; assistance: string[]; path: Vec3[] }
export function prepareAction(world: WorldKernel, observation: WorldObservation, decision: AgentDecision, commandId: string): ActionPlan {
  let target: Vec3 | null = null
  if (decision.item && !world.state.inventory.items[decision.item]) throw new Error('The requested item is not in the inventory')
  if (decision.target?.id) {
    const object = observation.visible?.find(o => o.id === decision.target!.id)
    if (!object) throw new Error('The target was not present in this observation')
    const entity = world.state.entities.find(e => `${observation.tick}:${e.id}` === object.id)
    target = entity ? [object.position[0], object.position[1] + .5, object.position[2]] : object.position.map(v => v + .5) as Vec3
  } else if (decision.target?.screen) {
    const b = observation.body, eye: Vec3 = [b.position[0], b.position[1] + 1.62, b.position[2]]
    const ray = cameraRay(b.yaw, b.pitch, ...decision.target.screen), hit = world.terrain.ray(eye, ray, 24, true)
    let nearest = hit?.distance ?? 24
    for (const e of world.state.entities) {
      const point: Vec3 = [e.position[0], e.position[1] + .5, e.position[2]], delta = point.map((v, i) => v - eye[i]), along = delta.reduce((n, v, i) => n + v * ray[i], 0)
      if (along > 0 && along < nearest && Math.hypot(...delta.map((v, i) => v - along * ray[i])) < .55) { nearest = along; target = point }
    }
    if (!target && hit) target = hit.position.map(v => v + .5) as Vec3
    if (!target) throw new Error('The selected image point has no visible world surface')
  }
  const skill = ['navigate', 'gather'].includes(decision.action)
  return { decision, ticks: Math.max(3, Math.round(decision.seconds * 60)), elapsed: 0, target, commandId, assistance: skill ? ['A* on observed terrain', 'Local collision sensing', 'Primitive movement controller'] : [], path: target && skill ? observedPath(world, target) : [] }
}
function wrap(v: number): number { return Math.atan2(Math.sin(v), Math.cos(v)) }
export function nextPrimitive(world: WorldKernel, plan: ActionPlan): PrimitiveAction {
  const d = plan.decision, first = plan.elapsed++ === 0, a: PrimitiveAction = { commandId: plan.commandId }, b = world.state.body
  if (d.item && world.state.inventory.items[d.item]) a.selected = d.item
  if (first) { a.yaw = d.yaw * Math.PI / 180; a.pitch = d.pitch * Math.PI / 180 }
  if (plan.target && ['look', 'mine', 'place', 'use', 'gather'].includes(d.action)) {
    const dir = directionTo(world.eye(), plan.target)
    a.yaw = wrap(Math.atan2(-dir[0], -dir[2]) - b.yaw); a.pitch = clamp(Math.asin(dir[1]) - b.pitch, -3, 3)
  }
  if (['move', 'jump', 'sprint', 'swim'].includes(d.action)) { a.forward = d.forward; a.right = d.right; a.jump = d.action === 'jump' ? first : d.action === 'swim' && d.pitch > 0; a.sprint = d.action === 'sprint' }
  if (d.action === 'mine') a.interaction = 'mine'
  if (plan.target && ['mine', 'place', 'gather'].includes(d.action)) a.expectedBlock = plan.target.map(Math.floor) as Vec3
  if (d.action === 'place' && first) a.interaction = 'place'
  if (d.action === 'craft' && first) { a.interaction = 'craft'; a.recipe = d.recipe ?? undefined }
  if (d.action === 'use' && first) a.interaction = d.item && ['apple', 'raw_food', 'cooked_food'].includes(d.item) ? 'eat' : d.item === null && !world.state.body.swimming && world.target(4.5, true)?.block !== B.water ? 'attack' : 'drink'
  if (d.action === 'rest') a.interaction = 'rest'
  if (['navigate', 'gather'].includes(d.action) && plan.target) {
    const targetBlock = world.terrain.get(...plan.target), hit = world.terrain.ray(world.eye(), directionTo(world.eye(), plan.target), 4.5)
    const inReach = hit && hit.position.every((v, i) => v === Math.floor(plan.target![i]))
    if (d.action === 'gather' && targetBlock !== B.air && inReach) a.interaction = 'mine'
    else if (d.action === 'gather' && targetBlock === B.air && Math.hypot(plan.target[0] - b.position[0], plan.target[2] - b.position[2]) < 1.5) { plan.ticks = plan.elapsed; plan.assistance.push('Target mined; approached its drop collection area') }
    else {
      if (!plan.path.length || plan.elapsed % 15 === 1) plan.path = observedPath(world, plan.target)
      while (plan.path.length && Math.hypot(plan.path[0][0] - b.position[0], plan.path[0][2] - b.position[2]) < .4) plan.path.shift()
      // Reaching the old sensing frontier reveals the next local contact cells.
      // Refresh now rather than treating the exhausted previous route as failure.
      if (!plan.path.length) {
        plan.path = observedPath(world, plan.target)
        while (plan.path.length && Math.hypot(plan.path[0][0] - b.position[0], plan.path[0][2] - b.position[2]) < .4) plan.path.shift()
      }
      const waypoint = plan.path[0]
      if (waypoint) {
        const dx = waypoint[0] - b.position[0], dz = waypoint[2] - b.position[2], error = wrap(Math.atan2(-dx, -dz) - b.yaw)
        a.yaw = clamp(error, -.12, .12); a.pitch = clamp(-b.pitch, -.08, .08)
        a.forward = Math.abs(error) < .5 ? 1 : 0; a.jump = b.grounded && waypoint[1] > b.position[1] + .3
      } else {
        // A missing observed route is a real failure, not permission to inspect the hidden world.
        plan.ticks = plan.elapsed
        plan.assistance.push('No further route through observed terrain')
      }
    }
  }
  return a
}
export function observedPath(world: WorldKernel, target: Vec3): Vec3[] {
  const known = new Map(world.state.discovered), p = world.state.body.position
  // Proprioceptive contact at the body's immediate feet; no remote terrain reads.
  for (let x = Math.floor(p[0]) - 1; x <= p[0] + 1; x++) for (let z = Math.floor(p[2]) - 1; z <= p[2] + 1; z++) for (let y = Math.floor(p[1]) - 1; y <= p[1] + 2; y++) known.set(key3(x, y, z), world.terrain.get(x, y, z))
  const solid = (x: number, y: number, z: number) => { const block = known.get(key3(x, y, z)); return block !== undefined && BLOCKS[block].solid }
  const empty = (x: number, y: number, z: number) => { const block = known.get(key3(x, y, z)); return block !== undefined && !BLOCKS[block].solid }
  const start: Vec3 = p.map(Math.floor) as Vec3, startKey = key3(...start)
  const open = [{ p: start, cost: 0 }], costs = new Map([[startKey, 0]]), parents = new Map<string, string>()
  let end = startKey, best = Infinity
  for (let visited = 0; open.length && visited < 1200; visited++) {
    open.sort((a, b) => a.cost + Math.hypot(a.p[0] - target[0], a.p[2] - target[2]) - b.cost - Math.hypot(b.p[0] - target[0], b.p[2] - target[2]))
    const node = open.shift()!, key = key3(...node.p), dist = Math.hypot(node.p[0] + .5 - target[0], node.p[1] - target[1], node.p[2] + .5 - target[2])
    if (dist < best) { best = dist; end = key }
    if (dist < 2) break
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const dy of [0, 1, -1]) {
      const [x, y, z] = [node.p[0] + dx, node.p[1] + dy, node.p[2] + dz]
      if (!solid(x, y - 1, z) || !empty(x, y, z) || !empty(x, y + 1, z) || dy === 1 && !empty(node.p[0], node.p[1] + 2, node.p[2])) continue
      const next = key3(x, y, z), cost = node.cost + 1 + Math.abs(dy) * .4
      if (cost >= (costs.get(next) ?? Infinity)) continue
      costs.set(next, cost); parents.set(next, key); open.push({ p: [x, y, z], cost }); break
    }
  }
  const path: Vec3[] = []
  while (end !== startKey && parents.has(end)) { const [x, y, z] = end.split(',').map(Number); path.unshift([x + .5, y, z + .5]); end = parents.get(end)! }
  return path
}
