import { B, BLOCKS } from './blocks'
import { key3, type Vec3, type RayHit } from './types'
export const CHUNK = 16
export const SEA = 35
export function hash(seed: number, x: number, y = 0, z = 0): number {
  let n = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(z | 0, 1442695041) ^ seed
  n = Math.imul(n ^ n >>> 13, 1274126177)
  return ((n ^ n >>> 16) >>> 0) / 4294967296
}
function noise(seed: number, x: number, z: number, scale: number): number {
  x /= scale; z /= scale
  const ix = Math.floor(x), iz = Math.floor(z), fx = x - ix, fz = z - iz
  const a = fx * fx * (3 - 2 * fx), b = fz * fz * (3 - 2 * fz)
  return (hash(seed, ix, 0, iz) * (1 - a) + hash(seed, ix + 1, 0, iz) * a) * (1 - b) + (hash(seed, ix, 0, iz + 1) * (1 - a) + hash(seed, ix + 1, 0, iz + 1) * a) * b
}
export class Terrain {
  readonly chunks = new Map<string, Uint8Array>()
  readonly edits = new Map<string, number>()
  readonly dirty = new Set<string>()
  private columns = new Map<string, number>()
  constructor(readonly seed: number) {}
  height(x: number, z: number): number {
    const key = `${x},${z}`, cached = this.columns.get(key)
    if (cached !== undefined) return cached
    const value = Math.floor(25 + noise(this.seed, x, z, 60) * 27 + noise(this.seed + 3, x, z, 17) * 8)
    this.columns.set(key, value)
    return value
  }
  tree(x: number, z: number): boolean { return this.height(x, z) > SEA + 2 && hash(this.seed + 91, x, 0, z) > .985 }
  chunk(cx: number, cy: number, cz: number): Uint8Array {
    const key = key3(cx, cy, cz), prior = this.chunks.get(key)
    if (prior) return prior
    const a = new Uint8Array(4096)
    for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++) {
      const wx = cx * 16 + x, wz = cz * 16 + z, h = this.height(wx, wz)
      for (let y = 0; y < 16; y++) {
        const wy = cy * 16 + y
        let block: number = B.air
        if (wy === 0) block = B.bedrock
        else if (wy <= h) {
          block = wy === h ? h <= SEA + 1 ? B.sand : B.grass : wy > h - 4 ? h <= SEA + 1 ? B.sand : B.dirt : B.stone
          if (wy > 4 && wy < h - 5) {
            const cave = Math.sin(wx * .12 + this.seed % 19) + Math.cos(wz * .14) + Math.sin(wy * .24 + wx * .035)
            if (cave > 2.35) block = B.air
            else if (block === B.stone) { const ore = hash(this.seed, wx, wy, wz); if (ore > .988) block = B.coal; else if (ore < .009 && wy < 33) block = B.iron }
          }
        } else if (wy <= SEA) block = B.water
        a[x + z * 16 + y * 256] = block
      }
    }
    // Nearby tree origins also populate leaves across chunk boundaries.
    for (let tz = cz * 16 - 2; tz < cz * 16 + 18; tz++) for (let tx = cx * 16 - 2; tx < cx * 16 + 18; tx++) {
      if (!this.tree(tx, tz)) continue
      const ground = this.height(tx, tz), top = ground + 5
      for (let wz = tz - 2; wz <= tz + 2; wz++) for (let wx = tx - 2; wx <= tx + 2; wx++) for (let wy = ground + 1; wy <= top + 2; wy++) {
        if (wx < cx * 16 || wx >= cx * 16 + 16 || wz < cz * 16 || wz >= cz * 16 + 16 || wy < cy * 16 || wy >= cy * 16 + 16) continue
        const i = wx - cx * 16 + (wz - cz * 16) * 16 + (wy - cy * 16) * 256
        if (wx === tx && wz === tz && wy <= top) a[i] = B.wood
        else if (wy >= top - 1 && Math.abs(wx - tx) + Math.abs(wz - tz) + Math.max(0, wy - top) < 5 && a[i] === B.air) a[i] = B.leaves
      }
    }
    this.chunks.set(key, a)
    return a
  }
  get(x: number, y: number, z: number): number {
    x = Math.floor(x); y = Math.floor(y); z = Math.floor(z)
    if (y < 0) return B.bedrock
    if (y >= 128) return B.air
    const edit = this.edits.get(key3(x, y, z))
    if (edit !== undefined) return edit
    const cx = Math.floor(x / 16), cy = Math.floor(y / 16), cz = Math.floor(z / 16)
    return this.chunk(cx, cy, cz)[x - cx * 16 + (z - cz * 16) * 16 + (y - cy * 16) * 256]
  }
  solid(x: number, y: number, z: number): boolean { return BLOCKS[this.get(x, y, z)].solid }
  set(x: number, y: number, z: number, block: number): void {
    if (![x, y, z, block].every(Number.isInteger) || y < 1 || y >= 128 || !BLOCKS[block]) throw new Error('Invalid block edit')
    this.edits.set(key3(x, y, z), block)
    for (const [dx, dy, dz] of [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) this.dirty.add(key3(Math.floor((x + dx) / 16), Math.floor((y + dy) / 16), Math.floor((z + dz) / 16)))
  }
  evict(x: number, z: number, radius: number): void {
    const cx = Math.floor(x / 16), cz = Math.floor(z / 16)
    for (const key of this.chunks.keys()) { const [a, , b] = key.split(',').map(Number); if (Math.abs(a - cx) > radius || Math.abs(b - cz) > radius) this.chunks.delete(key) }
    if (this.columns.size > 50_000) this.columns.clear()
  }
  ray(origin: Vec3, direction: Vec3, max = 24, includeWater = false): RayHit | null {
    // Amanatides–Woo voxel traversal. Precise normals make placement reliable.
    const p = origin.map(Math.floor) as Vec3, sign = direction.map(d => d >= 0 ? 1 : -1)
    const delta = direction.map(d => d === 0 ? Infinity : Math.abs(1 / d))
    const t = direction.map((d, i) => d === 0 ? Infinity : ((d > 0 ? p[i] + 1 : p[i]) - origin[i]) / d)
    let distance = 0, normal: Vec3 = [0, 0, 0]
    for (let n = 0; n < 200 && distance <= max; n++) {
      const block = this.get(...p)
      if (block !== B.air && (includeWater || block !== B.water)) return { position: [...p], normal, block, distance }
      const axis = t[0] <= t[1] && t[0] <= t[2] ? 0 : t[1] <= t[2] ? 1 : 2
      distance = t[axis]; t[axis] += delta[axis]; p[axis] += sign[axis]; normal = [0, 0, 0]; normal[axis] = -sign[axis]
    }
    return null
  }
}
export function viewDirection(yaw: number, pitch: number): Vec3 { return [-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)] }
