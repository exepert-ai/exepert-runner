const UINT32_RANGE = 0x1_0000_0000

export function normalizeSeed(value: number): number {
  if (!Number.isFinite(value)) throw new TypeError('Seed must be finite.')
  return Math.trunc(value) >>> 0
}

export class DeterministicRandom {
  private value: number

  constructor(seed: number) {
    this.value = normalizeSeed(seed)
  }

  get state(): number {
    return this.value >>> 0
  }

  restore(state: number): void {
    this.value = normalizeSeed(state)
  }

  next(): number {
    this.value = (this.value + 0x6d2b79f5) >>> 0
    let result = this.value
    result = Math.imul(result ^ (result >>> 15), result | 1)
    result ^= result + Math.imul(result ^ (result >>> 7), result | 61)
    return ((result ^ (result >>> 14)) >>> 0) / UINT32_RANGE
  }

  integer(min: number, max: number): number {
    if (!Number.isInteger(min) || !Number.isInteger(max) || max < min) {
      throw new RangeError('Random integer bounds must be ordered integers.')
    }
    return min + Math.floor(this.next() * (max - min + 1))
  }
}

export function deriveCosmeticSeed(gameplaySeed: number): number {
  return (normalizeSeed(gameplaySeed) ^ 0x9e3779b9) >>> 0
}
