import { describe, expect, it } from 'vitest'
import { WorldKernel, validateSnapshot } from '../src/world/kernel'
import { B, TOOLS } from '../src/world/blocks'
import { parseDecision } from '../src/world/protocol'
import type { AgentDecision } from '../src/world/types'

function room(): WorldKernel {
  const world = new WorldKernel(64127)
  for (let x = -4; x <= 4; x++) for (let z = -6; z <= 4; z++) for (let y = 58; y <= 64; y++) world.terrain.set(x, y, z, y === 58 ? B.stone : B.air)
  world.state.body.position = [.5, 59, .5]; world.state.body.fallStart = 59
  return world
}
const decision: AgentDecision = { action: 'move', seconds: 1, forward: 1, right: 0, yaw: 0, pitch: 0, target: null, item: null, recipe: null, intent: 'Walk ahead', memory: '' }
describe('EXEPERT World kernel', () => {
  it('spawns safely and generates the same world across eviction and negative boundaries', () => {
    for (const seed of [0, 64127, 19]) {
      const world = new WorldKernel(seed), p = world.state.body.position
      expect(world.collides(p)).toBe(false); expect(world.terrain.solid(p[0], p[1] - .1, p[2])).toBe(true)
      const before = world.terrain.get(-17, 30, -1); world.terrain.chunks.clear(); expect(world.terrain.get(-17, 30, -1)).toBe(before)
      world.terrain.set(-16, 60, 0, B.planks); expect(world.terrain.dirty.has('-2,3,0')).toBe(true)
    }
  })
  it('collides with walls and ceilings, lands, and restores exact transitions', () => {
    const a = room(); for (let y = 59; y <= 62; y++) a.terrain.set(0, y, -2, B.stone)
    const b = new WorldKernel(); b.restore(a.snapshot())
    for (let i = 0; i < 120; i++) { const input = { forward: 1, jump: i === 0 }; a.step(input); b.step(input) }
    expect(a.state.body.position[2]).toBeGreaterThanOrEqual(-.701); expect(a.collides(a.state.body.position)).toBe(false); expect(a.digest()).toBe(b.digest())
    expect(a.state.body.grounded).toBe(true)
    a.terrain.set(0, 61, 0, B.stone); a.state.body.position = [.5, 59, .5]
    for (let i = 0; i < 60; i++) a.step({ jump: i === 0 })
    expect(a.collides(a.state.body.position)).toBe(false)
  })
  it('mines wood, collects it, crafts planks and a table, and requires a station for tools', () => {
    const w = room(); w.terrain.set(0, 60, -2, B.wood)
    for (let i = 0; i < 90; i++) w.step({ interaction: 'mine' })
    expect(w.terrain.get(0, 60, -2)).toBe(B.air)
    for (let i = 0; i < 15; i++) w.step({ forward: 1 })
    expect(w.state.inventory.items.wood).toBe(1)
    w.step({ interaction: 'craft', recipe: 'planks' }); expect(w.state.inventory.items.planks).toBe(4)
    w.step({ interaction: 'craft', recipe: 'table' }); expect(w.state.inventory.items.table).toBe(1)
    w.state.inventory.items.planks = 8; w.state.inventory.items.sticks = 4
    w.step({ interaction: 'craft', recipe: 'wooden_pickaxe' }); expect(w.events.some(e => e.kind === 'failed')).toBe(true)
    w.terrain.set(1, 59, -1, B.table); w.step({ interaction: 'craft', recipe: 'wooden_pickaxe' }); expect(w.state.inventory.items.wooden_pickaxe).toBe(1)
    expect(validateSnapshot(w.snapshot()).inventory.items).toEqual(w.state.inventory.items)
  })
  it('does not mine stone by hand or place inside the body, and tools can exhaust', () => {
    const w = room(); w.terrain.set(0, 60, -2, B.stone)
    for (let i = 0; i < 160; i++) w.step({ interaction: 'mine' })
    expect(w.terrain.get(0, 60, -2)).toBe(B.stone)
    w.state.inventory.items.wooden_pickaxe = 1; w.state.inventory.selected = 'wooden_pickaxe'; w.state.inventory.durability.wooden_pickaxe = 1
    for (let i = 0; i < 60; i++) w.step({ interaction: 'mine' })
    expect(w.state.inventory.items.wooden_pickaxe).toBeUndefined(); expect(TOOLS.wooden_pickaxe.durability).toBe(60)
    w.terrain.set(0, 60, -2, B.stone); for (let i = 0; i < 170; i++) w.step({ interaction: 'mine' }); expect(w.terrain.get(0, 60, -2)).toBe(B.stone)
    w.state.inventory.items.planks = 2; w.state.inventory.selected = 'planks'; w.terrain.set(0, 60, -1, B.stone)
    w.step({ interaction: 'place' }); expect(w.events.some(e => e.kind === 'failed')).toBe(true)
  })
  it('models swimming/oxygen, food, resting, and death without inventing resources', () => {
    const w = room(); for (let y = 59; y <= 62; y++) w.terrain.set(0, y, 0, B.water)
    w.state.body.needs.oxygen = .01; w.step(); expect(w.state.body.swimming).toBe(true); expect(w.state.body.needs.health).toBeLessThan(100)
    w.state.body.needs.hunger = 20; w.step({ interaction: 'eat' }); expect(w.state.body.needs.hunger).toBeGreaterThan(30); expect(w.state.inventory.items.apple).toBe(2)
    w.state.body.needs.health = 0; const tick = w.state.tick; w.step({ forward: 1 }); expect(w.state.tick).toBe(tick)
    w.respawn(); expect(w.state.body.needs.health).toBe(100)
    const spawn = [...w.state.spawn] as [number, number, number]
    w.terrain.set(...spawn.map(Math.floor) as [number, number, number], B.planks); w.state.body.needs.health = 0
    w.respawn(); expect(w.collides(w.state.body.position)).toBe(false); expect(w.state.body.position).not.toEqual(spawn)
  })
  it('observes visible surfaces but never the block behind them', () => {
    const w = room(); for (let x = -4; x <= 4; x++) for (let y = 59; y <= 64; y++) w.terrain.set(x, y, -2, B.stone)
    w.terrain.set(0, 60, -3, B.iron)
    const structured = w.observe('structured'); expect(structured.visible!.some(o => o.name === 'Iron ore')).toBe(false)
    const image = w.observe('image'); expect(image.visible).toBeUndefined(); expect(image.body.needs).toBeDefined()
    for (let i = 0; i < 200; i++) w.step({ interaction: 'mine', expectedBlock: [0, 60, -3] })
    expect(w.terrain.get(0, 60, -2)).toBe(B.stone); expect(w.events.some(e => e.kind === 'failed' && e.outcome.includes('obstructed'))).toBe(true)
  })
  it('slides into a corner at a chunk boundary without penetrating walls', () => {
    const w = room()
    for (let x = 13; x <= 18; x++) for (let z = -3; z <= 2; z++) for (let y = 58; y <= 62; y++) w.terrain.set(x, y, z, y === 58 || x === 16 || z === -2 ? B.stone : B.air)
    w.state.body.position = [15.1, 59, .5]
    for (let i = 0; i < 240; i++) { w.step({ forward: 1, right: 1, sprint: true }); expect(w.collides(w.state.body.position)).toBe(false) }
    expect(w.state.body.position[0]).toBeCloseTo(15.7, 2); expect(w.state.body.position[2]).toBeCloseTo(-.7, 2)
  })
  it('requires the correct pickaxe, smelts iron at a furnace, and restores fatigue by resting', () => {
    const w = room(); w.terrain.set(0, 60, -2, B.iron)
    w.state.inventory.items.wooden_pickaxe = 1; w.state.inventory.selected = 'wooden_pickaxe'
    for (let i = 0; i < 100; i++) w.step({ interaction: 'mine' })
    expect(w.terrain.get(0, 60, -2)).toBe(B.iron)
    w.state.inventory.items.stone_pickaxe = 1; w.state.inventory.selected = 'stone_pickaxe'
    for (let i = 0; i < 60; i++) w.step({ interaction: 'mine' })
    for (let i = 0; i < 15; i++) w.step({ forward: 1 })
    expect(w.state.inventory.items.iron_ore).toBe(1)
    w.state.inventory.items.coal = 1; w.terrain.set(1, 59, -1, B.furnace)
    w.step({ interaction: 'craft', recipe: 'iron_ingot' })
    expect(w.state.inventory.items.iron_ingot).toBe(1); expect(w.state.inventory.items.coal).toBeUndefined()
    w.state.body.needs.fatigue = 50; w.state.body.needs.stamina = 30
    for (let i = 0; i < 120; i++) w.step({ interaction: 'rest' })
    expect(w.state.body.needs.fatigue).toBeLessThan(45); expect(w.state.body.needs.stamina).toBeGreaterThan(59)
  })
  it('rejects corrupt saves and invalid agent actions', () => {
    const w = room(), bad = w.snapshot(); bad.body.position[0] = NaN
    expect(() => w.restore(bad)).toThrow(); expect(() => parseDecision({ ...decision, seconds: 10 }, 'direct', 'structured')).toThrow()
    expect(() => parseDecision({ ...decision, action: 'navigate' }, 'direct', 'structured')).toThrow()
    expect(() => parseDecision({ ...decision, target: { id: 'secret', screen: null } }, 'direct', 'image')).toThrow()
    expect(parseDecision(decision, 'direct', 'structured')).toEqual(decision)
  })
})
