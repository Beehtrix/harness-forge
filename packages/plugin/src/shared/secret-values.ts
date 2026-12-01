/**
 * The redaction set: the sensitive `userConfig` values Harness Forge holds, saved or declared as a manifest default,
 * which no message, log line, outcome, Diagnostics page or overview may show. A process a plugin starts gets them; nothing Harness Forge writes does.
 * @module @kirkchinese/harness-forge
 */

/** What stands for a value that was removed. */
export const REDACTED = '[sensitive value]'

/**
 * The shortest value redacted: a shorter one ("1", "on") would blank out ordinary words wherever it occurs, and is no
 * secret worth the name.
 */
const MIN_REDACTED_LENGTH = 4

/** Saved sensitive values by plugin id. */
const values = new Map<string, readonly string[]>()
/** The manifest defaults of sensitive options by plugin id: kept apart, as saving values does not change them. */
const defaults = new Map<string, readonly string[]>()

function keep(into: Map<string, readonly string[]>, pluginId: string, secrets: readonly string[]): void {
  const kept = secrets.filter(value => value.length >= MIN_REDACTED_LENGTH)
  if (kept.length > 0) into.set(pluginId, kept)
  else into.delete(pluginId)
}

/** Add a plugin's saved sensitive values to the set, replacing what it had. */
export function rememberSecrets(pluginId: string, secrets: readonly string[]): void {
  keep(values, pluginId, secrets)
}

/** Drop a plugin's saved values from the set (they are no longer held). */
export function forgetSecrets(pluginId: string): void {
  values.delete(pluginId)
}

/** Add the manifest defaults of a plugin's sensitive options to the set, replacing what its manifest declared before. */
export function rememberSensitiveDefaults(pluginId: string, secrets: readonly string[]): void {
  keep(defaults, pluginId, secrets)
}

/** Drop a plugin's sensitive defaults from the set (the plugin was removed). */
export function forgetSensitiveDefaults(pluginId: string): void {
  defaults.delete(pluginId)
}

/** Every value in the set, longest first, so a value that contains another is replaced whole. */
function all(): string[] {
  return [...new Set([...values.values(), ...defaults.values()].flat())].sort((a, b) => b.length - a.length)
}

/** A text with every sensitive value replaced by {@link REDACTED}. */
export function redactSecrets(text: string): string {
  let out = text
  for (const value of all()) if (out.includes(value)) out = out.split(value).join(REDACTED)
  return out
}

/** A JSON-like value with every string in it (keys included) redacted; returned as is when nothing is held. */
export function redactDeep<T>(value: T): T {
  if (values.size === 0 && defaults.size === 0) return value
  const walk = (item: unknown): unknown => {
    if (typeof item === 'string') return redactSecrets(item)
    if (Array.isArray(item)) return item.map(walk)
    if (typeof item === 'object' && item !== null && Object.getPrototypeOf(item) === Object.prototype) {
      return Object.fromEntries(Object.entries(item).map(([key, entry]) => [redactSecrets(key), walk(entry)]))
    }
    return item
  }
  return walk(value) as T
}
