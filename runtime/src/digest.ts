function stableValue(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableValue).join(',')}]`

  const record = value as Record<string, unknown>
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableValue(record[key])}`).join(',')}}`
}

export function canonicalJson(value: unknown): string {
  return stableValue(value)
}

export function deterministicDigest(value: unknown): string {
  const input = canonicalJson(value)
  let hash = 0xcbf29ce484222325n
  const prime = 0x100000001b3n
  const mask = 0xffffffffffffffffn

  for (let index = 0; index < input.length; index += 1) {
    const code = input.charCodeAt(index)
    hash ^= BigInt(code & 0xff)
    hash = (hash * prime) & mask
    if (code > 0xff) {
      hash ^= BigInt(code >>> 8)
      hash = (hash * prime) & mask
    }
  }

  return `fnv1a64:${hash.toString(16).padStart(16, '0')}`
}
