import { B, BLOCKS, ITEMS, PLACEABLE, RECIPES, TOOLS } from './blocks'
import { Terrain, hash, SEA, viewDirection } from './terrain'
import { deterministicDigest } from '../digest'
import { WORLD_VERSION, clamp, quantize as q, key3, type BodyEvent, type PrimitiveAction, type Vec3, type WorldEnvironment, type WorldObservation, type WorldSnapshot, type PerceptionMode, type VisibleObject } from './types'

const RADIUS = .3, HEIGHT = 1.8, DT = 1 / 60
export class WorldKernel implements WorldEnvironment {
  terrain!: Terrain
  state!: WorldSnapshot
  events: BodyEvent[] = []
  private observationSequence = 0
  private previousCommand = ''
  constructor(seed = 64127) { this.reset(seed) }
  reset(seed: number): WorldSnapshot {
    if (!Number.isSafeInteger(seed)) throw new Error('World seed must be an integer')
    seed >>>= 0
    this.terrain = new Terrain(seed)
    let spawn: Vec3 = [0.5, 60, .5], found = false
    for (let radius = 0; radius < 70 && !found; radius += 2) {
      for (let x = -radius; x <= radius && !found; x += 2) for (let z = -radius; z <= radius && !found; z += 2) {
        const h = this.terrain.height(x, z)
        if (h <= SEA + 2 || this.terrain.tree(x, z) || this.terrain.solid(x, h + 1, z) || this.terrain.solid(x, h + 2, z)) continue
        let treeNear = false
        for (let dx = -6; dx <= 6 && !treeNear; dx++) for (let dz = -6; dz <= 6; dz++) if (this.terrain.tree(x + dx, z + dz)) { treeNear = true; break }
        if (treeNear) { spawn = [x + .5, h + 1, z + .5]; found = true }
      }
    }
    this.state = { version: WORLD_VERSION, seed, tick: 0, spawn, closed: false,
      body: { position: [...spawn], velocity: [0, 0, 0], yaw: 0, pitch: 0, grounded: true, swimming: false, animation: 'idle', fallStart: spawn[1], needs: { health: 100, hunger: 100, thirst: 100, stamina: 100, fatigue: 0, oxygen: 100 } },
      inventory: { items: { apple: 3 }, durability: {}, selected: 'apple' }, edits: [], entities: [], discovered: [], mining: { key: '', progress: 0 },
      stats: { mined: 0, collectedWood: 0, crafted: 0, placed: 0, distance: 0, failures: 0 },
    }
    for (let i = 0; i < 12; i++) {
      const x = Math.floor(spawn[0] + (hash(seed + 51, i) - .5) * 40), z = Math.floor(spawn[2] + (hash(seed + 52, i) - .5) * 40), y = this.terrain.height(x, z) + 1
      if (y > SEA + 1 && !this.terrain.solid(x, y, z)) this.state.entities.push({ id: `sheep-${i}`, kind: 'sheep', position: [x + .5, y, z + .5], item: 'raw_food', quantity: 2, phase: i * 79 })
    }
    const beaconX = spawn[0] + 12, beaconZ = spawn[2] - 12
    this.state.entities.push({ id: 'landmark-beacon', kind: 'beacon', position: [beaconX, Math.max(SEA, this.terrain.height(Math.floor(beaconX), Math.floor(beaconZ))) + 1, beaconZ], item: 'planks', quantity: 1, phase: 0 })
    this.events = []; this.observationSequence = 0; this.previousCommand = ''
    return this.snapshot()
  }
  eye(): Vec3 { const p = this.state.body.position; return [p[0], p[1] + 1.62, p[2]] }
  target(max = 4.5, water = false) { return this.terrain.ray(this.eye(), viewDirection(this.state.body.yaw, this.state.body.pitch), max, water) }
  collides(p: Vec3): boolean {
    for (let x = Math.floor(p[0] - RADIUS + .001); x <= Math.floor(p[0] + RADIUS - .001); x++)
      for (let y = Math.floor(p[1] + .001); y <= Math.floor(p[1] + HEIGHT - .001); y++)
        for (let z = Math.floor(p[2] - RADIUS + .001); z <= Math.floor(p[2] + RADIUS - .001); z++) if (this.terrain.solid(x, y, z)) return true
    return false
  }
  private event(a: PrimitiveAction, direction: BodyEvent['direction'], region: BodyEvent['region'], kind: string, outcome: string, value = 0): void {
    this.events.push({ tick: this.state.tick, commandId: a.commandId ?? 'human', direction, region, kind, outcome, value: q(value) })
  }
  private fail(a: PrimitiveAction, message: string): void { this.state.stats.failures++; this.event(a, 'sensory', 'hands', 'failed', message) }
  private add(item: string, quantity = 1): void { this.state.inventory.items[item] = (this.state.inventory.items[item] ?? 0) + quantity }
  private consume(item: string, quantity = 1): void { const inv = this.state.inventory; inv.items[item] -= quantity; if (inv.items[item] <= 0) { delete inv.items[item]; delete inv.durability[item] } }
  private useTool(): void {
    const inv = this.state.inventory, tool = inv.items[inv.selected] > 0 ? TOOLS[inv.selected] : undefined
    if (!tool) return
    inv.durability[inv.selected] = (inv.durability[inv.selected] ?? tool.durability) - 1
    if (inv.durability[inv.selected] <= 0) { this.consume(inv.selected); if (inv.items[inv.selected]) inv.durability[inv.selected] = tool.durability }
  }
  step(action: PrimitiveAction = {}): BodyEvent[] {
    if (this.state.closed) throw new Error('World is closed')
    if (this.state.body.needs.health <= 0) return []
    validatePrimitive(action)
    this.events = []; this.state.tick++
    const s = this.state, b = s.body, n = b.needs, p = b.position, inv = s.inventory
    const previousAnimation = b.animation
    const command = `${action.commandId ?? 'human'}:${action.interaction ?? ''}:${action.forward ?? 0}:${action.right ?? 0}`
    const newCommand = command !== this.previousCommand; this.previousCommand = command
    if (newCommand && action.interaction) this.event(action, 'motor', action.interaction === 'rest' ? 'body' : 'hands', 'command', `${action.interaction} commanded`)
    if (action.selected && inv.items[action.selected] > 0) inv.selected = action.selected
    b.yaw = q((b.yaw + (action.yaw ?? 0)) % (Math.PI * 2)); b.pitch = q(clamp(b.pitch + (action.pitch ?? 0), -1.5, 1.5))
    b.swimming = this.terrain.get(p[0], p[1] + .7, p[2]) === B.water
    const underwater = this.terrain.get(...this.eye()) === B.water
    const forward = action.forward ?? 0, right = action.right ?? 0, length = Math.max(1, Math.hypot(forward, right))
    const running = !!action.sprint && n.stamina > 2 && n.fatigue < 95
    const speed = b.swimming ? 2.2 : running ? 6 : 3.8
    b.velocity[0] = (-Math.sin(b.yaw) * forward + Math.cos(b.yaw) * right) * speed / length
    b.velocity[2] = (-Math.cos(b.yaw) * forward - Math.sin(b.yaw) * right) * speed / length
    if (action.jump && (b.grounded || b.swimming) && n.stamina > 1) {
      b.velocity[1] = b.swimming ? 3 : 7; b.grounded = false; n.stamina -= b.swimming ? .03 : 1
      this.event(action, 'motor', 'legs', b.swimming ? 'swim' : 'jump', 'Upward movement commanded')
    }
    b.velocity[1] = Math.max(b.swimming ? -2 : -35, b.velocity[1] - (b.swimming ? 4 : 20) * DT)
    const before = [...p], wasGrounded = b.grounded
    b.grounded = false
    let blocked = false
    for (const axis of [0, 2, 1]) {
      const amount = b.velocity[axis] * DT, steps = Math.max(1, Math.ceil(Math.abs(amount) / .15))
      for (let sub = 0; sub < steps; sub++) {
        const old = p[axis]; p[axis] += amount / steps
        if (this.collides(p)) {
          // Axis sweep prevents tunnelling and keeps contact surfaces stable.
          const cell = Math.floor(axis === 1 ? amount < 0 ? p[1] : p[1] + HEIGHT : p[axis] + Math.sign(amount) * RADIUS)
          p[axis] = amount < 0 ? cell + 1 + (axis === 1 ? 0 : RADIUS) : cell - (axis === 1 ? HEIGHT : RADIUS)
          if (this.collides(p)) p[axis] = old
          if (axis === 1 && amount < 0) b.grounded = true
          if (axis !== 1 && Math.abs(amount) > .0001) blocked = true
          b.velocity[axis] = 0; break
        }
      }
    }
    if (b.grounded && !wasGrounded) {
      const fall = b.fallStart - p[1]
      if (fall > 3 && !b.swimming) { n.health -= (fall - 3) * 8; this.event(action, 'sensory', 'legs', 'impact', 'Fall damage', (fall - 3) * 8) }
      this.event(action, 'sensory', 'legs', 'contact', 'Feet contacted ground')
    }
    if (b.grounded || b.swimming || b.velocity[1] > 0) b.fallStart = p[1]
    const distance = Math.hypot(p[0] - before[0], p[2] - before[2])
    s.stats.distance = q(s.stats.distance + distance)
    b.animation = b.swimming ? 'swim' : !b.grounded ? 'jump' : distance > .001 ? running ? 'sprint' : 'walk' : 'idle'
    if (b.animation === 'idle' && (b.animationUntil ?? 0) > s.tick && previousAnimation === 'eat') b.animation = previousAnimation
    if ((newCommand || s.tick % 15 === 0) && (forward || right)) {
      this.event(action, 'motor', 'legs', 'move', 'Locomotion commanded', speed)
      this.event(action, 'sensory', 'legs', blocked ? 'blocked' : 'movement', blocked ? 'Movement obstructed' : 'Distance moved this tick', distance)
    }
    if (action.yaw || action.pitch) this.event(action, 'motor', 'eyes', 'look', 'View direction changed')
    if (action.interaction) this.interact(action)
    else { s.mining.progress = 0; s.mining.key = '' }
    const resting = action.interaction === 'rest' && b.grounded && distance < .001
    if (resting) b.animation = 'rest'
    n.hunger -= .001 + (running ? .002 : 0); n.thirst -= .0015 + (running ? .003 : 0)
    n.stamina += resting ? .25 : running && distance > .001 ? -.13 : b.swimming && (distance > .001 || action.jump) ? -.075 : action.interaction === 'mine' ? -.035 : distance > .001 ? -.008 : .05
    n.fatigue += resting ? -.045 : running ? .0036 : action.interaction === 'mine' ? .0018 : .0012
    n.oxygen += underwater ? -.11 : 2
    if (n.hunger <= 0 || n.thirst <= 0 || n.oxygen <= 0) n.health -= .08
    else if (n.hunger > 65 && n.thirst > 65 && resting) n.health += .01
    for (const k of Object.keys(n) as (keyof typeof n)[]) n[k] = q(clamp(n[k], 0, 100))
    b.position = p.map(q) as Vec3; b.velocity = b.velocity.map(q) as Vec3
    if (s.tick % 120 === 0) this.event(action, 'needs', underwater ? 'lungs' : 'body', 'needs', 'Body needs updated', underwater ? n.oxygen : n.stamina)
    this.entities(action)
    if (n.health <= 0) this.event(action, 'needs', 'body', 'death', 'The character died')
    return this.events
  }
  private interact(a: PrimitiveAction): void {
    const s = this.state, inv = s.inventory, n = s.body.needs, item = inv.selected
    if (a.interaction === 'rest') return
    if (a.expectedBlock && (a.interaction === 'mine' || a.interaction === 'place')) {
      const hit = this.target()
      if (!hit || hit.position.some((v, i) => v !== a.expectedBlock![i])) { s.mining = { key: '', progress: 0 }; this.fail(a, 'The selected target is outside current reach or obstructed'); return }
    }
    if (a.interaction === 'mine') {
      s.body.animation = 'mine'
      const hit = this.target()
      if (!hit || hit.block === B.bedrock) { s.mining = { key: '', progress: 0 }; return }
      const key = key3(...hit.position), def = BLOCKS[hit.block], tool = inv.items[item] > 0 ? TOOLS[item] : undefined
      if (s.mining.key !== key) s.mining = { key, progress: 0 }
      const stone = [B.stone, B.coal, B.iron, B.furnace].includes(hit.block as 3)
      const boost = tool && (stone ? tool.type === 'pickaxe' : [B.wood, B.planks, B.table].includes(hit.block as 5) && tool.type === 'axe') ? tool.power : 1
      s.mining.progress += boost
      if (s.mining.progress < def.hardness) return
      if (stone && (!tool || tool.type !== 'pickaxe' || hit.block === B.iron && tool.tier < 1)) { s.mining.progress = 0; this.fail(a, hit.block === B.iron ? 'Iron needs a stone or iron pickaxe' : 'A pickaxe is required'); return }
      this.terrain.set(...hit.position, B.air); this.useTool(); s.stats.mined++
      const drop = hit.block === B.leaves && hash(s.seed, ...hit.position) > .7 ? 'apple' : def.item
      if (drop) s.entities.push({ id: `drop-${s.tick}-${key}`, kind: 'drop', position: hit.position.map(v => v + .5) as Vec3, item: drop, quantity: 1, phase: s.tick })
      this.event(a, 'sensory', 'hands', 'mined', def.name, 1); s.mining = { key: '', progress: 0 }
      return
    }
    if (a.interaction === 'place') {
      const hit = this.target(), block = PLACEABLE[item]
      if (!hit || !block || !inv.items[item]) { this.fail(a, 'Select a block and target a surface within reach'); return }
      const at = hit.position.map((v, i) => v + hit.normal[i]) as Vec3
      if (at[1] < 1 || at[1] >= 128 || this.terrain.solid(...at)) { this.fail(a, 'Placement space is occupied'); return }
      const p = s.body.position
      if (p[0] + RADIUS > at[0] && p[0] - RADIUS < at[0] + 1 && p[1] + HEIGHT > at[1] && p[1] < at[1] + 1 && p[2] + RADIUS > at[2] && p[2] - RADIUS < at[2] + 1) { this.fail(a, 'Cannot place a block inside the body'); return }
      this.terrain.set(...at, block); this.consume(item); s.stats.placed++; this.event(a, 'sensory', 'hands', 'placed', BLOCKS[block].name, 1)
    } else if (a.interaction === 'craft') {
      const recipe = RECIPES.find(r => r.id === a.recipe)
      if (!recipe || Object.entries(recipe.requires).some(([id, count]) => (inv.items[id] ?? 0) < count)) { this.fail(a, 'Missing crafting ingredients'); return }
      if (recipe.station && !this.nearStation(recipe.station)) { this.fail(a, 'Required crafting station must be within reach'); return }
      for (const [id, count] of Object.entries(recipe.requires)) this.consume(id, count)
      this.add(recipe.output, recipe.count); s.stats.crafted++; this.event(a, 'sensory', 'hands', 'crafted', recipe.output, recipe.count)
    } else if (a.interaction === 'eat') {
      const nutrition: Record<string, number> = { apple: 15, raw_food: 12, cooked_food: 35 }
      if (!nutrition[item] || !inv.items[item]) { this.fail(a, 'Select food from the inventory'); return }
      const amount = Math.min(nutrition[item], 100 - n.hunger); n.hunger += amount; this.consume(item); s.body.animation = 'eat'; s.body.animationUntil = s.tick + 36; this.event(a, 'needs', 'mouth', 'eat', 'Food consumed', amount)
    } else if (a.interaction === 'drink') {
      const hit = this.target(4.5, true)
      if (s.body.swimming || hit?.block === B.water) { const amount = 100 - n.thirst; n.thirst = 100; this.event(a, 'needs', 'mouth', 'drink', 'Water consumed', amount) }
      else this.fail(a, 'Water must be within reach')
    } else if (a.interaction === 'attack') {
      const eye = this.eye(), dir = viewDirection(s.body.yaw, s.body.pitch)
      const animal = s.entities.find(e => e.kind === 'sheep' && Math.hypot(e.position[0] - eye[0], e.position[1] + .5 - eye[1], e.position[2] - eye[2]) < 3 && e.position.reduce((sum, v, i) => sum + (v + (i === 1 ? .5 : 0) - eye[i]) * dir[i], 0) > 1 && !this.terrain.ray(eye, directionTo(eye, [e.position[0], e.position[1] + .5, e.position[2]]), Math.hypot(...e.position.map((v, i) => v - eye[i]))))
      if (!animal) { this.fail(a, 'No animal in reach'); return }
      animal.kind = 'drop'; this.event(a, 'motor', 'hands', 'harvest', 'Animal harvested for food')
    }
  }
  nearStation(block: number): boolean {
    const p = this.state.body.position
    for (let x = Math.floor(p[0]) - 3; x <= p[0] + 3; x++) for (let z = Math.floor(p[2]) - 3; z <= p[2] + 3; z++) for (let y = Math.floor(p[1]) - 1; y <= p[1] + 2; y++) {
      if (this.terrain.get(x, y, z) !== block) continue
      const at: Vec3 = [x + .5, y + .5, z + .5], hit = this.terrain.ray(this.eye(), directionTo(this.eye(), at), 4.5)
      if (hit && key3(...hit.position) === key3(x, y, z)) return true
    }
    return false
  }
  private entities(a: PrimitiveAction): void {
    const s = this.state, p = s.body.position
    for (const entity of s.entities) {
      if (entity.kind === 'drop') {
        if (!this.terrain.solid(entity.position[0], entity.position[1] - .3, entity.position[2])) entity.position[1] = q(entity.position[1] - .06)
        if (Math.hypot(entity.position[0] - p[0], entity.position[1] - p[1] - .5, entity.position[2] - p[2]) < 2 && !this.terrain.ray(this.eye(), directionTo(this.eye(), entity.position), Math.max(0, Math.hypot(...entity.position.map((v, i) => v - this.eye()[i])) - .3))) {
          this.add(entity.item, entity.quantity); if (entity.item === 'wood') s.stats.collectedWood += entity.quantity
          this.event(a, 'sensory', 'hands', 'collected', entity.item, entity.quantity); entity.quantity = 0
        }
      } else if (entity.kind === 'sheep' && s.tick % 4 === 0) {
        const angle = hash(s.seed, entity.phase, Math.floor(s.tick / 240)) * Math.PI * 2
        const x = q(entity.position[0] + Math.cos(angle) * .025), z = q(entity.position[2] + Math.sin(angle) * .025), y = entity.position[1]
        if (!this.terrain.solid(x, y, z) && this.terrain.solid(x, y - .1, z) && !this.terrain.solid(x, y + .7, z)) entity.position = [x, y, z]
      }
    }
    s.entities = s.entities.filter(e => e.quantity > 0 && (e.kind !== 'drop' || s.tick - e.phase < 36000))
  }
  observe(mode: PerceptionMode): WorldObservation {
    const s = this.state, seen = new Map<string, number>(s.discovered), objects = new Map<string, VisibleObject>(), eye = this.eye()
    // Same 70-degree vertical FOV and 4:3 aspect as the agent camera.
    for (let sy = 0; sy <= 8; sy++) for (let sx = 0; sx <= 12; sx++) {
      const direction = cameraRay(s.body.yaw, s.body.pitch, sx / 12, sy / 8)
      const hit = this.terrain.ray(eye, direction, 24, true)
      if (!hit) continue
      const key = key3(...hit.position); seen.set(key, hit.block)
      objects.set(key, { id: `${s.tick}:${key}`, name: BLOCKS[hit.block].name, position: hit.position, distance: q(hit.distance) })
      // Directly observed empty cells along these rays support assisted navigation.
      for (let t = .5; t < hit.distance; t += .7) { const cell = eye.map((v, i) => Math.floor(v + direction[i] * t)) as Vec3; seen.set(key3(...cell), this.terrain.get(...cell)) }
    }
    for (const entity of s.entities) {
      const target: Vec3 = [entity.position[0], entity.position[1] + .5, entity.position[2]], delta = target.map((v, i) => v - eye[i]), distance = Math.hypot(...delta)
      if (distance > 24) continue
      const front = viewDirection(s.body.yaw, s.body.pitch), right: Vec3 = [Math.cos(s.body.yaw), 0, -Math.sin(s.body.yaw)], up: Vec3 = [Math.sin(s.body.yaw) * Math.sin(s.body.pitch), Math.cos(s.body.pitch), Math.cos(s.body.yaw) * Math.sin(s.body.pitch)]
      const dot = (v: Vec3) => delta.reduce((sum, n, i) => sum + n * v[i], 0), depth = dot(front)
      if (depth <= 0 || Math.abs(dot(right) / depth) > Math.tan(35 * Math.PI / 180) * 4 / 3 || Math.abs(dot(up) / depth) > Math.tan(35 * Math.PI / 180) || this.terrain.ray(eye, directionTo(eye, target), Math.max(0, distance - .7))) continue
      objects.set(entity.id, { id: `${s.tick}:${entity.id}`, name: entity.kind === 'sheep' ? 'Sheep' : entity.kind === 'beacon' ? 'Landmark beacon' : entity.item, position: [...entity.position], distance: q(distance) })
    }
    s.discovered = [...seen].slice(-20000)
    const observation: WorldObservation = { version: WORLD_VERSION, id: `${s.seed}:${s.tick}:${++this.observationSequence}`, tick: s.tick, perception: mode, body: structuredClone(s.body), inventory: structuredClone(s.inventory), lastEvents: structuredClone(this.events) }
    if (mode === 'structured') observation.visible = [...objects.values()].sort((a, b) => a.distance - b.distance).slice(0, 96)
    return observation
  }
  snapshot(): WorldSnapshot { return structuredClone({ ...this.state, edits: [...this.terrain.edits].sort(([a], [b]) => a.localeCompare(b)) }) }
  restore(value: unknown): void {
    const s = validateSnapshot(value)
    this.terrain = new Terrain(s.seed)
    for (const [key, block] of s.edits) this.terrain.edits.set(key, block)
    this.state = s; this.events = []; this.observationSequence = 0; this.previousCommand = ''
  }
  digest(): string { const snapshot = this.snapshot(); snapshot.discovered = []; return deterministicDigest(snapshot) }
  respawn(): void {
    const origin = this.state.spawn
    const safe = (p: Vec3) => !this.collides(p) && this.terrain.solid(p[0], p[1] - .05, p[2]) && this.terrain.get(p[0], p[1] + .7, p[2]) !== B.water && this.terrain.get(p[0], p[1] + 1.62, p[2]) !== B.water
    let spawn: Vec3 | null = safe(origin) ? [...origin] : null
    // Building or digging can invalidate the original spawn during a continued life.
    for (let radius = 0; radius <= 16 && !spawn; radius++) for (let dx = -radius; dx <= radius && !spawn; dx++) for (let dz = -radius; dz <= radius && !spawn; dz++) {
      if (Math.max(Math.abs(dx), Math.abs(dz)) !== radius) continue
      for (let y = 126; y > 0; y--) { const p: Vec3 = [Math.floor(origin[0]) + dx + .5, y, Math.floor(origin[2]) + dz + .5]; if (safe(p)) { spawn = p; break } }
    }
    if (!spawn) throw new Error('No safe respawn space near the original spawn. Restore an earlier saved life.')
    const b = this.state.body; b.position = spawn; b.velocity = [0, 0, 0]; b.fallStart = b.position[1]; b.needs = { health: 100, hunger: 100, thirst: 100, stamina: 100, fatigue: 0, oxygen: 100 }; b.grounded = true; b.swimming = false; b.animation = 'idle'; b.animationUntil = 0; this.state.mining = { key: '', progress: 0 }
  }
  close(): void { this.state.closed = true; this.terrain.chunks.clear() }
}
export function directionTo(from: Vec3, to: Vec3): Vec3 { const d = to.map((v, i) => v - from[i]), length = Math.hypot(...d) || 1; return d.map(v => v / length) as Vec3 }
export function cameraRay(yaw: number, pitch: number, sx: number, sy: number): Vec3 {
  const forward = viewDirection(yaw, pitch), right: Vec3 = [Math.cos(yaw), 0, -Math.sin(yaw)], up: Vec3 = [Math.sin(yaw) * Math.sin(pitch), Math.cos(pitch), Math.cos(yaw) * Math.sin(pitch)]
  const x = (sx * 2 - 1) * Math.tan(35 * Math.PI / 180) * 4 / 3, y = (1 - sy * 2) * Math.tan(35 * Math.PI / 180)
  const v = forward.map((f, i) => f + right[i] * x + up[i] * y), length = Math.hypot(...v)
  return v.map(n => n / length) as Vec3
}
export function validatePrimitive(a: PrimitiveAction): void {
  if (!a || typeof a !== 'object' || Object.keys(a).some(k => !['commandId', 'forward', 'right', 'yaw', 'pitch', 'jump', 'sprint', 'selected', 'interaction', 'recipe', 'expectedBlock'].includes(k))) throw new Error('Invalid body action')
  if (a.expectedBlock !== undefined && (!Array.isArray(a.expectedBlock) || a.expectedBlock.length !== 3 || a.expectedBlock.some((v, i) => !Number.isInteger(v) || (i === 1 ? v < 0 || v >= 128 : Math.abs(v) > 1e6)))) throw new Error('Invalid expected block target')
  for (const key of ['forward', 'right', 'yaw', 'pitch'] as const) if (a[key] !== undefined && (!Number.isFinite(a[key]) || Math.abs(a[key]!) > (key === 'forward' || key === 'right' ? 1 : Math.PI * 2))) throw new Error('Invalid movement value')
  for (const key of ['jump', 'sprint'] as const) if (a[key] !== undefined && typeof a[key] !== 'boolean') throw new Error('Invalid button value')
  if (a.selected !== undefined && !ITEMS.has(a.selected)) throw new Error('Invalid item')
  if (a.interaction !== undefined && !['mine', 'place', 'eat', 'drink', 'rest', 'craft', 'attack'].includes(a.interaction)) throw new Error('Invalid interaction')
  if (a.recipe !== undefined && !RECIPES.some(r => r.id === a.recipe)) throw new Error('Invalid recipe')
  if (a.commandId !== undefined && (typeof a.commandId !== 'string' || a.commandId.length > 160)) throw new Error('Invalid command identity')
}
export function validateSnapshot(value: unknown): WorldSnapshot {
  const s = structuredClone(value) as WorldSnapshot
  const num = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi
  const vec = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every(n => num(n, -1_000_000, 1_000_000))
  if (!s || s.version !== WORLD_VERSION || !Number.isInteger(s.seed) || !num(s.seed, 0, 4294967295) || !Number.isSafeInteger(s.tick) || s.tick < 0 || typeof s.closed !== 'boolean' || !vec(s.spawn) || !s.body || !vec(s.body.position) || !vec(s.body.velocity) || !num(s.body.yaw, -7, 7) || !num(s.body.pitch, -1.5, 1.5) || !num(s.body.fallStart, -1_000_000, 1_000_000) || typeof s.body.animation !== 'string' || typeof s.body.grounded !== 'boolean' || typeof s.body.swimming !== 'boolean') throw new Error('Invalid world snapshot header/body')
  if (!s.body.needs || !['health', 'hunger', 'thirst', 'stamina', 'fatigue', 'oxygen'].every(k => num(s.body.needs[k as keyof typeof s.body.needs], 0, 100))) throw new Error('Invalid body needs')
  if (s.body.animationUntil !== undefined && (!Number.isSafeInteger(s.body.animationUntil) || s.body.animationUntil < 0 || s.body.animationUntil > s.tick + 120)) throw new Error('Invalid body animation time')
  if (!s.inventory || typeof s.inventory.selected !== 'string' || !ITEMS.has(s.inventory.selected) || !s.inventory.items || !s.inventory.durability || !Object.entries(s.inventory.items).every(([k, v]) => ITEMS.has(k) && Number.isInteger(v) && num(v, 1, 1_000_000)) || !Object.entries(s.inventory.durability).every(([k, v]) => !!TOOLS[k] && num(v, 0, TOOLS[k].durability))) throw new Error('Invalid inventory')
  for (const entries of [s.edits, s.discovered]) if (!Array.isArray(entries) || entries.length > (entries === s.discovered ? 20000 : 1_000_000) || !entries.every(e => Array.isArray(e) && e.length === 2 && typeof e[0] === 'string' && /^-?\d{1,7},\d{1,3},-?\d{1,7}$/.test(e[0]) && e[0].split(',').map(Number).every((v, i) => i !== 1 || v >= (entries === s.edits ? 1 : 0) && v < 128) && Number.isInteger(e[1]) && !!BLOCKS[e[1]])) throw new Error('Invalid voxel data')
  if (!s.mining || typeof s.mining.key !== 'string' || !num(s.mining.progress, 0, 10000) || !s.stats || !['mined', 'collectedWood', 'crafted', 'placed', 'distance', 'failures'].every(k => num(s.stats[k as keyof typeof s.stats], 0, 1e12))) throw new Error('Invalid simulation counters')
  if (!Array.isArray(s.entities) || s.entities.length > 10000 || !s.entities.every(e => e && typeof e.id === 'string' && ['sheep', 'drop', 'beacon'].includes(e.kind) && vec(e.position) && ITEMS.has(e.item) && Number.isInteger(e.quantity) && num(e.quantity, 1, 1000000) && num(e.phase, 0, 1e12))) throw new Error('Invalid world entities')
  return s
}
