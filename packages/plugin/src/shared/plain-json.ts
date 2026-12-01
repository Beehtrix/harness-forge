/**
 * Plain JSON, the only kind DSH's Remote carrier and model tools pass.
 * @module @kirkchinese/harness-forge
 */

/**
 * An answer as plain JSON, the only kind DSH's Remote carrier and model tools pass: fields
 * that are `undefined` (or functions) are dropped, an `undefined` list item
 * becomes `null`, `-0` becomes `0`, and anything with `toJSON` is converted as
 * JSON would. A number JSON cannot carry, a bigint or a cycle is refused with
 * where it sits, instead of reaching the browser as something else.
 */
export function plainJson(value: unknown, at = 'answer', ancestors = new Set<object>()): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`${at} is ${String(value)}, which JSON cannot carry`)
    return value === 0 ? 0 : value
  }
  if (typeof value === 'bigint') throw new Error(`${at} is a bigint, which JSON cannot carry`)
  if (typeof value !== 'object') return undefined
  if (ancestors.has(value)) throw new Error(`${at} refers to itself, which JSON cannot carry`)
  const toJSON = (value as { toJSON?: unknown }).toJSON
  if (typeof toJSON === 'function') return plainJson((toJSON as () => unknown).call(value), at, ancestors)
  ancestors.add(value)
  try {
    if (Array.isArray(value)) return value.map((item: unknown, index) => plainJson(item, `${at}[${String(index)}]`, ancestors) ?? null)
    const plain: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) {
      const converted = plainJson(item, `${at}.${key}`, ancestors)
      if (converted !== undefined) plain[key] = converted
    }
    return plain
  } finally {
    ancestors.delete(value)
  }
}
