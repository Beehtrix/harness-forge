/**
 * Claude Code's plugin `userConfig`: the options a plugin declares, checking
 * the values a person gives against them, and which options each part uses.
 * Where the values are kept is `forge/user-config-store.ts`; where
 * `${user_config.KEY}` resolves and what is exported is the runtime table
 * (`plugin-environment.ts`).
 *
 * Source: https://code.claude.com/docs/en/plugins/manifest-reference.md, "User configuration":
 * - "Keys are identifiers made of letters, digits, and underscores, and can't start with a digit."
 * - fields `type` ("One of `string`, `number`, `boolean`, `directory`, or `file`"), `title`, `description`,
 *   `required` ("If `true`, the configuration dialog doesn't accept an empty value"), `default` ("Value used when
 *   the user provides nothing: a string, number, boolean, or array of strings"), `options`, `multiple`,
 *   `sensitive` ("masks input and stores the value in secure storage instead of `settings.json`"), `min` / `max`;
 * - "Channels": a channel's own `userConfig` "Saved values substitute into `${user_config.KEY}` references in the
 *   server's `env`".
 * @module @kirkchinese/harness-forge
 */
import { readFileSync } from 'node:fs'
import { readHookEventTable, type ForeignComponent, type ForeignPlugin } from '@kirkchinese/harness-forge-core'
import { environmentDialect, partContract, type PartField, type PartKind } from './plugin-environment.js'

/** The types an option may have. */
export const USER_CONFIG_TYPES = ['string', 'number', 'boolean', 'directory', 'file'] as const
export type UserConfigType = (typeof USER_CONFIG_TYPES)[number]

/** An option key: "letters, digits, and underscores, and can't start with a digit". */
export const USER_CONFIG_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/u

/** A `${user_config.KEY}` reference. */
export const USER_CONFIG_REFERENCE = /\$\{user_config\.([A-Za-z_][A-Za-z0-9_]*)\}/gu

/** Each `options` entry "is a plain label of 1 to 64 characters". */
const MAX_CHOICE_LENGTH = 64

/** The longest value kept for one option, in characters: a path, a URL or a token fits; a file's content does not. */
export const MAX_VALUE_LENGTH = 8192

/** A saved or default value. */
export type UserConfigValue = string | number | boolean | readonly string[]

/** One declared option. */
export interface UserConfigOption {
  readonly key: string
  readonly type: UserConfigType
  readonly title: string
  readonly description: string
  readonly required: boolean
  readonly sensitive: boolean
  readonly default?: UserConfigValue
  /** For a `string`: the values it accepts. */
  readonly options?: readonly string[]
  /** For a `string`: an array of strings. */
  readonly multiple?: boolean
  readonly min?: number
  readonly max?: number
  /** Declared by the channel bound to this MCP server: it substitutes in that server's `env` only. */
  readonly server?: string
}

/**
 * A map by option key. An option may be named `constructor` or `__proto__`, so a map of values has no prototype and
 * is read through {@link ownValue}: nothing counts as set through `Object.prototype`.
 */
export function valueMap<T>(entries: Iterable<readonly [string, T]> = []): Record<string, T> {
  const map: Record<string, T> = Object.create(null) as Record<string, T>
  for (const [key, value] of entries) setOwn(map, key, value)
  return map
}

/** Add a key to a map as its own property: assigning `__proto__` would change the prototype instead. */
export function setOwn<T>(map: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(map, key, { value, enumerable: true, writable: true, configurable: true })
}

/** The value of `key` in a map the person's or a file's keys were put in; undefined unless it is the map's own. */
export function ownValue<T>(map: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return map !== undefined && Object.hasOwn(map, key) ? map[key] : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isValue(value: unknown): value is UserConfigValue {
  return typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))
    || (Array.isArray(value) && value.every(item => typeof item === 'string'))
}

function optionsOf(declaration: unknown, server?: string): UserConfigOption[] {
  if (!isRecord(declaration)) return []
  const out: UserConfigOption[] = []
  for (const [key, raw] of Object.entries(declaration)) {
    if (!USER_CONFIG_KEY.test(key) || !isRecord(raw)) continue
    const type = (USER_CONFIG_TYPES as readonly unknown[]).includes(raw['type']) ? raw['type'] as UserConfigType : 'string'
    const choices = Array.isArray(raw['options']) ? raw['options'].filter((item): item is string => typeof item === 'string' && item.length > 0 && item.length <= MAX_CHOICE_LENGTH) : []
    out.push({
      key,
      type,
      title: typeof raw['title'] === 'string' && raw['title'].length > 0 ? raw['title'] : key,
      description: typeof raw['description'] === 'string' ? raw['description'] : '',
      required: raw['required'] === true,
      sensitive: raw['sensitive'] === true,
      ...(isValue(raw['default']) ? { default: raw['default'] } : {}),
      ...(type === 'string' && choices.length > 0 ? { options: choices } : {}),
      ...(type === 'string' && raw['multiple'] === true ? { multiple: true } : {}),
      ...(type === 'number' && typeof raw['min'] === 'number' ? { min: raw['min'] } : {}),
      ...(type === 'number' && typeof raw['max'] === 'number' ? { max: raw['max'] } : {}),
      ...(server !== undefined ? { server } : {}),
    })
  }
  return out
}

/** The options a plugin's manifest declares: its `userConfig`, then each channel's (a key declared twice keeps the first). */
export function userConfigOptions(manifest: Readonly<Record<string, unknown>> | undefined): UserConfigOption[] {
  if (manifest === undefined) return []
  const all = optionsOf(manifest['userConfig'])
  for (const channel of Array.isArray(manifest['channels']) ? manifest['channels'] : []) {
    if (isRecord(channel) && typeof channel['server'] === 'string') all.push(...optionsOf(channel['userConfig'], channel['server']))
  }
  const seen = new Set<string>()
  return all.filter(option => !seen.has(option.key) && seen.add(option.key))
}

/**
 * What skill and agent content gets (`PartPlaces`): the values of the non-sensitive options, and the keys of the
 * sensitive ones, whose values stay out of reach. A channel's option substitutes in its server's `env` only. Empty
 * for a plugin that declares nothing, which leaves a reference there as written.
 */
export function contentOptions(declared: readonly UserConfigOption[], values: Readonly<Record<string, string>>): { readonly options?: Readonly<Record<string, string>>; readonly sensitiveOptions?: readonly string[] } {
  const own = declared.filter(option => option.server === undefined)
  if (own.length === 0) return {}
  const options = valueMap<string>()
  for (const option of own) if (!option.sensitive && ownValue(values, option.key) !== undefined) setOwn(options, option.key, ownValue(values, option.key)!)
  return { options, sensitiveOptions: own.filter(option => option.sensitive).map(option => option.key) }
}

/** A value as it is substituted into text: a string as it is, anything else as JSON. */
export function valueText(value: UserConfigValue): string {
  return typeof value === 'string' ? value : JSON.stringify(value)
}

/** Whether a value counts as given: an empty string or list does not ("doesn't accept an empty value"). */
function given(value: UserConfigValue | undefined): value is UserConfigValue {
  return value !== undefined && !(typeof value === 'string' && value.length === 0) && !(Array.isArray(value) && value.length === 0)
}

/**
 * The values a plugin's parts get: each declared option's saved value, else its default ("Value used when the user
 * provides nothing"), as text. An option with neither is absent.
 */
export function effectiveValues(options: readonly UserConfigOption[], saved: Readonly<Record<string, UserConfigValue>>): Record<string, string> {
  const out = valueMap<string>()
  for (const option of options) {
    const value = given(ownValue(saved, option.key)) ? ownValue(saved, option.key) : option.default
    if (given(value)) setOwn(out, option.key, valueText(value))
  }
  return out
}

/** The required options that have neither a saved value nor a default. */
export function unsetRequired(options: readonly UserConfigOption[], saved: Readonly<Record<string, UserConfigValue>>): string[] {
  return options.filter(option => option.required && !given(ownValue(saved, option.key)) && !given(option.default)).map(option => option.key)
}

/** A value refused, saying which option and why: the message never quotes the value. */
export class UserConfigError extends Error {
  constructor(readonly option: string | undefined, message: string) {
    super(message)
    this.name = 'UserConfigError'
  }
}

/** What a form submits for one option: a value, or null (and an empty string) to clear it. */
export type UserConfigInput = Readonly<Record<string, unknown>>

/**
 * Check a form's values against the declaration, as `claude plugin configure` does ("validates each value against the
 * option's declared type"; "If you pass a key the manifest doesn't declare, or a value that fails validation, the
 * command saves nothing"). A number or boolean may come as text. Returns what to save and what to clear; an option
 * the input leaves out keeps its saved value ("Options you leave out keep their saved values").
 * @throws UserConfigError for the first option refused.
 */
export function validateUserConfig(options: readonly UserConfigOption[], input: UserConfigInput): { readonly set: Record<string, UserConfigValue>; readonly clear: string[] } {
  const byKey = new Map(options.map(option => [option.key, option]))
  const set = valueMap<UserConfigValue>()
  const clear: string[] = []
  for (const [key, raw] of Object.entries(input)) {
    const option = byKey.get(key)
    if (option === undefined) throw new UserConfigError(key, `"${key}" isn't declared in this plugin's userConfig`)
    if (raw === null || raw === undefined || raw === '' || (Array.isArray(raw) && raw.length === 0)) {
      if (option.required && !given(option.default)) throw new UserConfigError(key, `${option.title} is required`)
      clear.push(key)
      continue
    }
    setOwn(set, key, checked(option, raw))
  }
  return { set, clear }
}

function checked(option: UserConfigOption, raw: unknown): UserConfigValue {
  const refuse = (why: string): never => { throw new UserConfigError(option.key, `${option.title} ${why}`) }
  const text = (value: unknown): string => {
    if (typeof value !== 'string') refuse('must be text')
    const string = value as string
    if (string.length > MAX_VALUE_LENGTH) refuse(`must be at most ${MAX_VALUE_LENGTH} characters`)
    return string
  }
  switch (option.type) {
    case 'number': {
      const value = typeof raw === 'string' && raw.trim().length > 0 ? Number(raw) : raw
      if (typeof value !== 'number' || !Number.isFinite(value)) return refuse('must be a number')
      if (option.min !== undefined && value < option.min) refuse(`must be at least ${option.min}`)
      if (option.max !== undefined && value > option.max) refuse(`must be at most ${option.max}`)
      return value as number
    }
    case 'boolean':
      if (raw === true || raw === 'true') return true
      if (raw === false || raw === 'false') return false
      return refuse('must be true or false')
    case 'directory':
    case 'file':
      return text(raw)
    default: {
      if (option.multiple === true) {
        if (!Array.isArray(raw)) return refuse('must be a list of text')
        const list = (raw as unknown[]).map(text)
        if (option.options !== undefined && list.some(item => !option.options!.includes(item))) refuse('must be one of the listed choices')
        return list
      }
      const value = text(raw)
      if (option.options !== undefined && !option.options.includes(value)) refuse('must be one of the listed choices')
      return value
    }
  }
}

/** The keys a text references as `${user_config.KEY}`. */
export function referencedOptions(text: string): string[] {
  return [...new Set([...text.matchAll(USER_CONFIG_REFERENCE)].map(match => match[1] ?? ''))]
}

/** `CLAUDE_PLUGIN_OPTION_<KEY>` names a shell-form command reads: an option's value exported to hook processes. */
const OPTION_VARIABLE = /CLAUDE_PLUGIN_OPTION_([A-Z0-9_]+)/gu

/** One text a part reads, with the field it is in. */
interface FieldText {
  readonly field: PartField
  readonly text: string
}

/** The texts of a hooks part's command handlers, by field: `command` and, in exec form, `args`. */
function hookTexts(component: Extract<ForeignComponent, { kind: 'hooks' }>): FieldText[] {
  let raw: unknown = component.inline
  if (component.configPath.length > 0) {
    try {
      raw = JSON.parse(readFileSync(component.configPath, 'utf8').replace(/^\uFEFF/u, ''))
    } catch {
      return []
    }
  }
  const out: FieldText[] = []
  for (const groups of readHookEventTable(raw).events.values()) {
    for (const group of groups) {
      for (const handler of group.handlers) {
        for (const key of ['command', 'commandWindows']) if (typeof handler[key] === 'string') out.push({ field: 'command', text: handler[key] as string })
        for (const arg of Array.isArray(handler['args']) ? handler['args'] : []) if (typeof arg === 'string') out.push({ field: 'args', text: arg })
      }
    }
  }
  return out
}

/** The kind of part a component is in the runtime table, and the texts it reads there by field. */
function partTexts(component: ForeignComponent): { readonly kind: PartKind; readonly texts: FieldText[] } | undefined {
  if (component.kind === 'mcp') {
    if (component.transport === 'stdio') {
      return {
        kind: 'mcp-stdio',
        texts: [
          ...(component.command !== undefined ? [{ field: 'command' as const, text: component.command }] : []),
          ...(component.args ?? []).map(text => ({ field: 'args' as const, text })),
          ...Object.values(component.env ?? {}).map(text => ({ field: 'env' as const, text })),
        ],
      }
    }
    return {
      kind: 'mcp-remote',
      texts: [
        ...(component.url !== undefined ? [{ field: 'url' as const, text: component.url }] : []),
        ...Object.values(component.headers ?? {}).map(text => ({ field: 'headers' as const, text })),
      ],
    }
  }
  if (component.kind === 'hooks') return { kind: 'hook-command', texts: hookTexts(component) }
  return undefined
}

/**
 * The options a skill's or agent's text references as `${user_config.KEY}`: what its mount shows of them, so a saved
 * value remounts it. Unlike a hook or server, it never waits for one (`missingOptions`).
 */
export function contentReferences(component: ForeignComponent): string[] {
  if (component.kind === 'agent') return referencedOptions(component.body)
  if (component.kind !== 'skill') return []
  try {
    return referencedOptions(readFileSync(component.bodyPath, 'utf8'))
  } catch {
    return []
  }
}

/**
 * The options one part uses: `${user_config.KEY}` in the fields where its harness substitutes them (the runtime
 * table's `userConfig` fields), and, for a hook command, the `CLAUDE_PLUGIN_OPTION_<KEY>` it reads. `url` lists the
 * options a remote server's URL needs, which has no meaning without them ("URL is unset or invalid: a
 * `${user_config.*}` option that the URL uses isn't set",
 * https://code.claude.com/docs/en/plugins/troubleshooting.md).
 */
export function partOptions(plugin: Pick<ForeignPlugin, 'source'>, component: ForeignComponent, declared: readonly UserConfigOption[]): { readonly keys: string[]; readonly url: string[] } {
  const part = partTexts(component)
  if (part === undefined) return { keys: [], url: [] }
  const contract = partContract(environmentDialect(plugin.source), part.kind)
  const fields = contract.userConfig ?? []
  const keys = new Set<string>()
  const url = new Set<string>()
  for (const { field, text } of part.texts) {
    if (fields.includes(field)) {
      for (const key of referencedOptions(text)) {
        keys.add(key)
        if (field === 'url') url.add(key)
      }
    }
    if (contract.options === true) {
      for (const match of text.matchAll(OPTION_VARIABLE)) {
        const option = declared.find(candidate => candidate.key.toUpperCase() === match[1])
        if (option !== undefined) keys.add(option.key)
      }
    }
  }
  // A channel's option substitutes in its own server's `env` only.
  const usable = (key: string): boolean => {
    const option = declared.find(candidate => candidate.key === key)
    return option?.server === undefined || (component.kind === 'mcp' && (component.declaredName ?? component.name) === option.server)
  }
  return { keys: [...keys].filter(usable), url: [...url].filter(usable) }
}

/**
 * The options a part needs before it may start: the required ones it uses without a value, and those a remote
 * server's URL uses without a value. Empty when the part can start.
 */
export function missingOptions(plugin: Pick<ForeignPlugin, 'source'>, component: ForeignComponent, declared: readonly UserConfigOption[], saved: Readonly<Record<string, UserConfigValue>>): string[] {
  if (declared.length === 0) return []
  const { keys, url } = partOptions(plugin, component, declared)
  if (keys.length === 0) return []
  const unset = new Set(unsetRequired(declared, saved))
  const values = effectiveValues(declared, saved)
  return keys.filter(key => unset.has(key) || (url.includes(key) && ownValue(values, key) === undefined && declared.some(option => option.key === key)))
}
