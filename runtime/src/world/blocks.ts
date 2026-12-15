export const B = { air: 0, grass: 1, dirt: 2, stone: 3, sand: 4, wood: 5, leaves: 6, coal: 7, iron: 8, planks: 9, water: 10, bedrock: 11, table: 12, furnace: 13 } as const
export interface BlockDefinition { name: string; item: string; color: string; solid: boolean; hardness: number; layer: 'opaque' | 'cutout' | 'water' }
export const BLOCKS: BlockDefinition[] = [
  { name: 'Air', item: '', color: '#ffffff', solid: false, hardness: 0, layer: 'opaque' },
  { name: 'Grass', item: 'dirt', color: '#668d3c', solid: true, hardness: 30, layer: 'opaque' },
  { name: 'Dirt', item: 'dirt', color: '#795637', solid: true, hardness: 30, layer: 'opaque' },
  { name: 'Stone', item: 'stone', color: '#85878a', solid: true, hardness: 150, layer: 'opaque' },
  { name: 'Sand', item: 'sand', color: '#d6c28b', solid: true, hardness: 25, layer: 'opaque' },
  { name: 'Wood', item: 'wood', color: '#87603c', solid: true, hardness: 90, layer: 'opaque' },
  { name: 'Leaves', item: 'leaves', color: '#39844b', solid: true, hardness: 15, layer: 'cutout' },
  { name: 'Coal ore', item: 'coal', color: '#626367', solid: true, hardness: 180, layer: 'opaque' },
  { name: 'Iron ore', item: 'iron_ore', color: '#ad8870', solid: true, hardness: 240, layer: 'opaque' },
  { name: 'Planks', item: 'planks', color: '#ba945e', solid: true, hardness: 60, layer: 'opaque' },
  { name: 'Water', item: '', color: '#398cca', solid: false, hardness: 0, layer: 'water' },
  { name: 'Bedrock', item: '', color: '#363a40', solid: true, hardness: Infinity, layer: 'opaque' },
  { name: 'Crafting table', item: 'table', color: '#92683d', solid: true, hardness: 70, layer: 'opaque' },
  { name: 'Furnace', item: 'furnace', color: '#54565d', solid: true, hardness: 200, layer: 'opaque' },
]
export const PLACEABLE: Record<string, number> = { dirt: B.dirt, stone: B.stone, sand: B.sand, wood: B.wood, leaves: B.leaves, planks: B.planks, table: B.table, furnace: B.furnace }
export const TOOLS: Record<string, { durability: number; power: number; type: 'pickaxe' | 'axe'; tier: number }> = Object.fromEntries(
  ['wooden', 'stone', 'iron'].flatMap((material, tier) => ['pickaxe', 'axe'].map(type => [ `${material}_${type}`, { durability: [60, 132, 250][tier], power: [3, 5, 8][tier], type: type as 'pickaxe' | 'axe', tier } ])),
)
export interface Recipe { id: string; title: string; requires: Record<string, number>; output: string; count: number; station?: number }
export const RECIPES: Recipe[] = [
  { id: 'planks', title: '4 Planks', requires: { wood: 1 }, output: 'planks', count: 4 },
  { id: 'sticks', title: '4 Sticks', requires: { planks: 2 }, output: 'sticks', count: 4 },
  { id: 'table', title: 'Crafting table', requires: { planks: 4 }, output: 'table', count: 1 },
  { id: 'furnace', title: 'Furnace', requires: { stone: 8 }, output: 'furnace', count: 1, station: B.table },
  ...['wooden', 'stone', 'iron'].flatMap((material, tier) => ['pickaxe', 'axe'].map(type => ({ id: `${material}_${type}`, title: `${material} ${type}`, requires: { [ ['planks', 'stone', 'iron_ingot'][tier] ]: 3, sticks: 2 }, output: `${material}_${type}`, count: 1, station: B.table }))),
  { id: 'iron_ingot', title: 'Smelt iron', requires: { iron_ore: 1, coal: 1 }, output: 'iron_ingot', count: 1, station: B.furnace },
  { id: 'cooked_food', title: 'Cook food', requires: { raw_food: 1, coal: 1 }, output: 'cooked_food', count: 1, station: B.furnace },
]
export const ITEMS = new Set([...Object.keys(PLACEABLE), ...Object.keys(TOOLS), 'sticks', 'coal', 'iron_ore', 'iron_ingot', 'apple', 'raw_food', 'cooked_food'])
export const itemLabel = (item: string): string => item.replaceAll('_', ' ')
