/**
 * Read-only marketplace indexes. Harness Forge intentionally supports the
 * common local/relative and git/npm declarations first; unsupported source
 * kinds are reported instead of guessed.
 * @module @kirkchinese/harness-forge-core
 */
import { writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { HarnessError } from './contracts.js'
import { CLAUDE_MARKETPLACE_ENTRY, layoutContract } from './dialects/layout-contract.js'
import { isFile, isInside, isPlainObject, readJsonObject } from './paths.js'

/** A marketplace index source kind. */
export type MarketplaceSourceKind = 'path' | 'git' | 'npm' | 'archive' | 'command' | 'unknown'

/** Where one marketplace entry's plugin lives. */
export interface MarketplaceSource {
  readonly kind: MarketplaceSourceKind
  /** Absolute local path for `path` sources. */
  readonly path?: string
  /** Repository URL for `git` sources. */
  readonly url?: string
  /** Subdirectory inside a git repository. */
  readonly subpath?: string
  readonly ref?: string
  readonly sha?: string
  /** npm package name. */
  readonly package?: string
  readonly version?: string
  /** npm registry URL. */
  readonly registry?: string
  /** Zip URL of an `archive` source is `url`; this is its pinned digest. */
  readonly sha256?: string
  /** Original declaration for diagnostics. */
  readonly raw: unknown
}

/** One entry in a marketplace index. */
export interface MarketplaceEntry {
  readonly name: string
  readonly description?: string
  readonly version?: string
  readonly license?: string
  readonly category?: string
  readonly tags: readonly string[]
  readonly source: MarketplaceSource
  /** The entry as written: with no `plugin.json` of its own, the plugin's manifest (Claude Code's rule). */
  readonly fields: Readonly<Record<string, unknown>>
}

/** A parsed marketplace index. */
export interface MarketplaceIndex {
  readonly name: string
  readonly description?: string
  readonly owner?: string
  readonly root: string
  readonly manifestPath: string
  readonly entries: readonly MarketplaceEntry[]
  readonly warnings: readonly string[]
}

/** Marketplace parsing failure with a stable code. */
export class MarketplaceError extends HarnessError {
  constructor(
    code: 'manifest-not-found' | 'manifest-invalid' | 'plugins-missing' | 'entry-not-found' | 'unsupported-source',
    message: string,
  ) {
    super(code, message)
    this.name = 'MarketplaceError'
  }
}

/** Candidate manifest names, in Claude-then-Codex order. */
const MANIFESTS = [
  join('.claude-plugin', 'marketplace.json'),
  join('.agents', 'plugins', 'marketplace.json'),
  'marketplace.json',
] as const

/**
 * Read a marketplace index from a directory or a direct manifest path.
 * @param path - directory or JSON manifest.
 * @returns parsed index.
 * @throws {MarketplaceError} when no manifest or invalid JSON is found.
 */
export function readMarketplace(path: string): MarketplaceIndex {
  const absolute = resolve(path)
  const manifestPath = isFile(absolute)
    ? absolute
    : MANIFESTS.map(candidate => join(absolute, candidate)).find(candidate => isFile(candidate))
  if (manifestPath === undefined) {
    throw new MarketplaceError('manifest-not-found', `no marketplace.json found under ${absolute}`)
  }
  const data = readJsonObject(manifestPath)
  if (data === undefined) {
    throw new MarketplaceError('manifest-invalid', `cannot parse marketplace manifest ${manifestPath}`)
  }
  return parseMarketplace(data, marketplaceRoot(manifestPath), manifestPath)
}

/** The marketplace root is the directory containing the manifest's owner
 * directory (`.claude-plugin` or `.agents/plugins`), not that directory. */
function marketplaceRoot(manifestPath: string): string {
  const normalized = manifestPath.replace(/\\/gu, '/')
  if (normalized.endsWith('/.claude-plugin/marketplace.json')) return dirname(dirname(manifestPath))
  if (normalized.endsWith('/.agents/plugins/marketplace.json')) return dirname(dirname(dirname(manifestPath)))
  return dirname(manifestPath)
}

/** Options of {@link parseMarketplace}. */
export interface ParseMarketplaceOptions {
  /**
   * False for a `marketplace.json` fetched by URL: there are no files beside it,
   * so its relative entries cannot be installed (Claude Code's rule).
   */
  readonly filesAvailable?: boolean
}

/** Parse a marketplace document rooted at `root`. */
export function parseMarketplace(
  data: Record<string, unknown>,
  root: string,
  manifestPath = join(root, 'marketplace.json'),
  options: ParseMarketplaceOptions = {},
): MarketplaceIndex {
  const warnings: string[] = []
  const name = typeof data['name'] === 'string' && data['name'].trim().length > 0 ? data['name'].trim() : 'unnamed-marketplace'
  const description = typeof data['description'] === 'string'
    ? data['description']
    : isPlainObject(data['metadata']) && typeof data['metadata']['description'] === 'string' ? data['metadata']['description'] : undefined
  const owner = isPlainObject(data['owner']) && typeof data['owner']['name'] === 'string'
    ? data['owner']['name']
    : undefined
  const metadata = isPlainObject(data['metadata']) ? data['metadata'] : {}
  const pluginRoot = typeof metadata['pluginRoot'] === 'string' ? metadata['pluginRoot'] : undefined
  const context: SourceContext = { root, warnings, filesAvailable: options.filesAvailable !== false, ...(pluginRoot !== undefined ? { pluginRoot } : {}) }
  const plugins = data['plugins']
  if (!Array.isArray(plugins)) throw new MarketplaceError('plugins-missing', `marketplace ${name} has no plugins array`)
  const entries: MarketplaceEntry[] = []
  for (const [index, raw] of plugins.entries()) {
    if (!isPlainObject(raw)) {
      warnings.push(`entry ${index + 1} is not an object`)
      continue
    }
    const entryName = typeof raw['name'] === 'string' ? raw['name'].trim() : ''
    if (entryName.length === 0) {
      warnings.push(`entry ${index + 1} has no name`)
      continue
    }
    const source = parseSource(raw['source'], context, entryName)
    if (source === undefined) continue
    entries.push({
      name: entryName,
      ...(typeof raw['description'] === 'string' ? { description: raw['description'] } : {}),
      ...(typeof raw['version'] === 'string' ? { version: raw['version'] } : {}),
      ...(typeof raw['license'] === 'string' ? { license: raw['license'] } : {}),
      ...(typeof raw['category'] === 'string' ? { category: raw['category'] } : {}),
      tags: Array.isArray(raw['tags']) ? raw['tags'].filter((tag): tag is string => typeof tag === 'string') : [],
      source,
      fields: raw,
    })
  }
  return { name, ...(description !== undefined ? { description } : {}), ...(owner !== undefined ? { owner } : {}), root, manifestPath, entries, warnings }
}

interface SourceContext {
  readonly root: string
  readonly warnings: string[]
  readonly filesAvailable: boolean
  readonly pluginRoot?: string
}

/** A relative entry path inside the marketplace root, or undefined (with a warning) when it leaves it. */
function insideRoot(declared: string, context: SourceContext, entryName: string, raw: unknown): MarketplaceSource | undefined {
  if (!context.filesAvailable) {
    context.warnings.push(`entry ${entryName} uses a relative path, which a marketplace.json fetched by URL cannot provide`)
    return { kind: 'unknown', raw }
  }
  const path = resolve(context.root, declared)
  if (!isInside(context.root, path)) {
    context.warnings.push(`entry ${entryName} source escapes the marketplace root: ${declared}`)
    return undefined
  }
  return { kind: 'path', path, raw }
}

function parseSource(raw: unknown, context: SourceContext, entryName: string): MarketplaceSource | undefined {
  const { warnings } = context
  if (typeof raw === 'string') {
    if (raw.startsWith('.') || isAbsolute(raw)) return insideRoot(raw, context, entryName, raw)
    // A bare name resolves under metadata.pluginRoot (Claude Code v2.1.239+).
    if (context.pluginRoot !== undefined && /^[^/\\]+$/u.test(raw)) return insideRoot(join(context.pluginRoot, raw), context, entryName, raw)
    warnings.push(`entry ${entryName} has an unsupported relative source: ${raw}`)
    return { kind: 'unknown', raw }
  }
  if (!isPlainObject(raw)) {
    warnings.push(`entry ${entryName} has no source`)
    return undefined
  }
  const type = typeof raw['source'] === 'string' ? raw['source'] : ''
  if (type === 'local' || type === 'path' || type === '') {
    const declared = typeof raw['path'] === 'string' ? raw['path'] : undefined
    if (declared === undefined) {
      warnings.push(`entry ${entryName} local source has no path`)
      return { kind: 'unknown', raw }
    }
    return insideRoot(declared, context, entryName, raw)
  }
  const pins = {
    ...(typeof raw['ref'] === 'string' ? { ref: raw['ref'] } : {}),
    ...(typeof raw['sha'] === 'string' ? { sha: raw['sha'] } : {}),
  }
  if (type === 'github') {
    const repo = typeof raw['repo'] === 'string' ? raw['repo'] : undefined
    if (repo === undefined) return { kind: 'unknown', raw }
    return { kind: 'git', url: `https://github.com/${repo}.git`, ...pins, raw }
  }
  if (type === 'url' || type === 'git' || type === 'git-subdir') {
    const url = typeof raw['url'] === 'string' ? raw['url'] : undefined
    if (url === undefined) return { kind: 'unknown', raw }
    const subpath = typeof raw['path'] === 'string' ? raw['path'].replace(/^\.\//u, '') : undefined
    if (subpath !== undefined && (subpath.split(/[\\/]/u).includes('..') || isAbsolute(subpath))) {
      warnings.push(`entry ${entryName} source path escapes its repository: ${subpath}`)
      return undefined
    }
    // git-subdir takes GitHub owner/repo shorthand; url and git take a full URL.
    const full = type === 'git-subdir' && /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/u.test(url) ? `https://github.com/${url}.git` : url
    return { kind: 'git', url: full, ...(subpath !== undefined && subpath.length > 0 && subpath !== '.' ? { subpath } : {}), ...pins, raw }
  }
  if (type === 'npm') {
    const pkg = typeof raw['package'] === 'string' ? raw['package'] : undefined
    if (pkg === undefined) return { kind: 'unknown', raw }
    return {
      kind: 'npm',
      package: pkg,
      ...(typeof raw['version'] === 'string' ? { version: raw['version'] } : {}),
      ...(typeof raw['registry'] === 'string' ? { registry: raw['registry'] } : {}),
      raw,
    }
  }
  if (type === 'archive') {
    return {
      kind: 'archive',
      ...(typeof raw['url'] === 'string' ? { url: raw['url'] } : {}),
      ...(typeof raw['sha256'] === 'string' ? { sha256: raw['sha256'] } : {}),
      raw,
    }
  }
  if (type === 'command') return { kind: 'command', raw }
  return { kind: 'unknown', raw }
}

// ---------------------------------------------------------------------------
// A Claude Code marketplace entry read as a manifest
// ---------------------------------------------------------------------------

/** The marketplace entry a Claude Code plugin was installed from: what the scanner combines with its `plugin.json`. */
export interface EntryManifest {
  readonly name: string
  /** The entry as written in `marketplace.json`. */
  readonly fields: Readonly<Record<string, unknown>>
  /** Whether the entry's source is the marketplace root (`"./"`, `"."`): then its `skills` are the only skills. */
  readonly atMarketplaceRoot: boolean
}

/** A problem combining an entry, worded as Claude Code words it. */
export interface EntryProblem {
  readonly code: 'entry-conflict' | 'entry-hooks-unsupported'
  readonly message: string
}

/** The manifest a plugin is read with after its marketplace entry is combined in. */
export interface CombinedManifest {
  readonly manifest: Record<string, unknown>
  /** The entry lists skills from the marketplace root: the default `skills/` is not scanned. */
  readonly skillsReplaceDefault: boolean
  /** Hook events whose manifest matchers the entry's replace ("the entry's matchers for an event replace the manifest's"). */
  readonly replacedHookEvents: readonly string[]
  /** Set when the plugin does not load (a `strict: false` conflict). */
  readonly conflict?: string
  readonly problems: readonly EntryProblem[]
}

/** Harness Forge's record, in its own copy of a plugin, of the marketplace entry the copy was installed from. */
export const ENTRY_RECORD_FILE = join('.claude-plugin', 'harness-forge-entry.json')

/** The entry of `index` as a manifest, with whether its source is the marketplace root. */
export function entryManifestOf(index: Pick<MarketplaceIndex, 'root'>, entry: MarketplaceEntry): EntryManifest {
  return { name: entry.name, fields: entry.fields, atMarketplaceRoot: entry.source.kind === 'path' && entry.source.path !== undefined && resolve(entry.source.path) === resolve(index.root) }
}

/** The manifest an entry is with no `plugin.json`: every field but the entry's own ("the entry is the manifest"). */
export function entryAsManifest(entry: EntryManifest): Record<string, unknown> {
  const manifest: Record<string, unknown> = { name: entry.name }
  for (const [key, value] of Object.entries(entry.fields)) if (!CLAUDE_MARKETPLACE_ENTRY.entryOnly.includes(key) && key !== 'name') manifest[key] = value
  return manifest
}

/** Whether the entry declares any of the six component fields. */
function declaredComponents(entry: EntryManifest): string[] {
  return CLAUDE_MARKETPLACE_ENTRY.componentKeys.filter(key => entry.fields[key] !== undefined)
}

const listOf = (value: unknown): unknown[] => value === undefined ? [] : Array.isArray(value) ? value : [value]
/** One spelling of a relative path, to read a path appended twice once. */
const pathKey = (value: unknown): unknown => typeof value === 'string' ? value.replace(/^\.\//u, '').replace(/\/+$/u, '') || '.' : value

/**
 * Combine a Claude Code marketplace entry with the plugin's own `plugin.json` (undefined when there is none), as
 * {@link CLAUDE_MARKETPLACE_ENTRY} documents.
 */
export function combineEntry(ownManifest: Record<string, unknown> | undefined, entry: EntryManifest, options: { readonly forgeCopy?: boolean } = {}): CombinedManifest {
  const contract = CLAUDE_MARKETPLACE_ENTRY
  // A plugin.json that is the entry itself, as earlier Harness Forge versions wrote it into their copy, is no plugin.json.
  // Only in such a copy. Anywhere else an identical plugin.json is the plugin's own, and the strict-mode row applies as
  // Claude Code reads it (marketplace-reference.md#strict-mode): `strict: false` with plugin.json present and the entry
  // declaring components is a conflict, "the plugin fails to load".
  const own = options.forgeCopy === true && ownManifest !== undefined && writtenFromEntry(ownManifest, entry) ? undefined : ownManifest
  const problems: EntryProblem[] = []
  const entryHooks = entry.fields['hooks']
  const hooksOk = entryHooks === undefined || isPlainObject(entryHooks)
  if (!hooksOk) problems.push({ code: 'entry-hooks-unsupported', message: `marketplace entry ${entry.name} declares hooks as a path or array: ${contract.hooksUnsupported}` })
  const skillsReplaceDefault = entry.atMarketplaceRoot && entry.fields['skills'] !== undefined
  if (own === undefined) {
    const manifest = entryAsManifest(entry)
    if (!hooksOk) delete manifest['hooks']
    return { manifest, skillsReplaceDefault, replacedHookEvents: [], problems }
  }
  const declared = declaredComponents(entry)
  const strict = typeof entry.fields['strict'] === 'boolean' ? entry.fields['strict'] : contract.strictDefault
  if (declared.length === 0) return { manifest: own, skillsReplaceDefault: false, replacedHookEvents: [], problems }
  if (!strict) {
    const conflict = `Plugin ${entry.name} ${contract.conflict}`
    return { manifest: own, skillsReplaceDefault: false, replacedHookEvents: [], conflict, problems: [...problems, { code: 'entry-conflict', message: conflict }] }
  }
  const manifest: Record<string, unknown> = { ...own }
  const rules = layoutContract('claude-code').parts
  for (const key of contract.appended) {
    if (entry.fields[key] === undefined) continue
    // A key whose manifest value replaces its default folder: plugin.json without it reads that folder, which stays.
    const rule = rules[key]
    const base = own[key] !== undefined ? listOf(own[key]) : rule?.combine === 'replace' ? rule.defaults.map(location => `./${location}`) : []
    const seen = new Set(base.map(pathKey))
    manifest[key] = [...base, ...listOf(entry.fields[key]).filter(value => !seen.has(pathKey(value)) && (seen.add(pathKey(value)), true))]
  }
  let replacedHookEvents: string[] = []
  if (hooksOk && isPlainObject(entryHooks)) {
    replacedHookEvents = Object.keys(entryHooks)
    const kept = listOf(own['hooks']).map(value => isPlainObject(value) ? Object.fromEntries(Object.entries(value).filter(([event]) => !replacedHookEvents.includes(event))) : value)
      .filter(value => !isPlainObject(value) || Object.keys(value).length > 0)
    manifest['hooks'] = kept.length === 0 ? entryHooks : [...kept, entryHooks]
  }
  return { manifest, skillsReplaceDefault, replacedHookEvents, problems }
}

/** Write the entry a copy was installed from into Harness Forge's own copy, for every later read of it. */
export function recordEntry(root: string, entry: EntryManifest): void {
  writeFileSync(join(root, ENTRY_RECORD_FILE), `${JSON.stringify({ name: entry.name, atMarketplaceRoot: entry.atMarketplaceRoot, fields: entry.fields }, null, 2)}\n`, 'utf8')
}

function recordedEntry(root: string): EntryManifest | undefined {
  const data = readJsonObject(join(root, ENTRY_RECORD_FILE))
  if (data === undefined || typeof data['name'] !== 'string' || !isPlainObject(data['fields'])) return undefined
  return { name: data['name'], fields: data['fields'], atMarketplaceRoot: data['atMarketplaceRoot'] === true }
}

/** The marketplace index in a folder, or undefined when there is none or it does not parse. */
function marketplaceAt(root: string): MarketplaceIndex | undefined {
  const file = join(root, '.claude-plugin', 'marketplace.json')
  if (!isFile(file)) return undefined
  try {
    return readMarketplace(file)
  } catch {
    return undefined
  }
}

/** The `.claude/plugins` folder a path is under, with the path's segments below it. */
function claudePluginsOf(root: string): { readonly plugins: string; readonly below: string[] } | undefined {
  const parts = resolve(root).split(sep)
  for (let index = parts.length - 2; index >= 1; index--) {
    if (parts[index] === '.claude' && parts[index + 1] === 'plugins') return { plugins: parts.slice(0, index + 2).join(sep) || sep, below: parts.slice(index + 2) }
  }
  return undefined
}

/** Where Claude Code keeps a marketplace's local copy: `known_marketplaces.json`, else `plugins/marketplaces/<name>`. */
function claudeMarketplaceRoot(plugins: string, market: string): string {
  const known = readJsonObject(join(plugins, 'known_marketplaces.json'))?.[market]
  const location = isPlainObject(known) && typeof known['installLocation'] === 'string' ? known['installLocation'] : undefined
  return location ?? join(plugins, 'marketplaces', market)
}

/**
 * The marketplace entry a Claude Code plugin folder is read with, or undefined for a folder loaded as it is (Claude
 * Code "doesn't read `marketplace.json`" for `--plugin-dir`):
 * 1. the entry Harness Forge recorded in its own copy ({@link ENTRY_RECORD_FILE});
 * 2. a version in Claude Code's install cache, `plugins/cache/<marketplace>/<entry>/<version>`: that entry of the
 *    marketplace's local copy ("the entry name in `marketplace.json` … is what the cache directory is named after");
 * 3. a folder inside a marketplace's local copy, `plugins/marketplaces/<marketplace>/…`: the entry whose source is it;
 * 4. a copy Harness Forge made before it recorded entries, recognized by the `plugin.json` it wrote: the entry itself.
 * @param name - the plugin's name, to choose among several entries with the same folder.
 * @param options.forgeCopy - the root is a copy in Harness Forge's own store, where step 4 applies; elsewhere a
 *   `plugin.json` that equals an entry is just the plugin's own.
 */
export function entryOfPluginRoot(root: string, name?: string, options: { readonly forgeCopy?: boolean } = {}): EntryManifest | undefined {
  const recorded = recordedEntry(root)
  if (recorded !== undefined) return recorded
  const claude = claudePluginsOf(root)
  if (claude?.below[0] === 'cache' && claude.below.length === 4) {
    const [, market, entryName] = claude.below as [string, string, string, string]
    const index = marketplaceAt(claudeMarketplaceRoot(claude.plugins, market))
    const entry = index?.entries.find(item => item.name === entryName)
    return index !== undefined && entry !== undefined ? entryManifestOf(index, entry) : undefined
  }
  if (claude?.below[0] === 'marketplaces' && claude.below.length >= 2) {
    const index = marketplaceAt(join(claude.plugins, 'marketplaces', claude.below[1]!))
    if (index !== undefined) return pick(index, root, name)
  }
  if (options.forgeCopy !== true) return undefined
  const index = marketplaceAt(root)
  const own = readJsonObject(join(root, '.claude-plugin', 'plugin.json'))
  if (index === undefined || own === undefined) return undefined
  const entry = pick(index, root, stringOf(own['name']) ?? name)
  return entry !== undefined && writtenFromEntry(own, entry) ? entry : undefined
}

/** Entry fields earlier Harness Forge versions copied into the plugin.json it wrote for an entry ("dependencies" too). */
const LEGACY_KEPT = ['dependencies']

/** Whether a plugin.json is the entry itself, as Harness Forge writes or once wrote it into its copy. */
function writtenFromEntry(own: Record<string, unknown>, entry: EntryManifest): boolean {
  const manifest = entryAsManifest(entry)
  const legacy = { ...manifest, ...Object.fromEntries(LEGACY_KEPT.filter(key => entry.fields[key] !== undefined).map(key => [key, entry.fields[key]])) }
  return sameJson(own, manifest) || sameJson(own, legacy)
}

function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

/** The entry of `index` whose source is `root`: the one named `name`, else the only one. */
function pick(index: MarketplaceIndex, root: string, name: string | undefined): EntryManifest | undefined {
  const here = index.entries.filter(entry => entry.source.kind === 'path' && entry.source.path !== undefined && resolve(entry.source.path) === resolve(root))
  const entry = (name !== undefined ? here.find(item => item.name === name) : undefined) ?? (here.length === 1 ? here[0] : undefined)
  return entry !== undefined ? entryManifestOf(index, entry) : undefined
}

function sameJson(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => sameJson(item, b[index]))
  if (isPlainObject(a) && isPlainObject(b)) {
    const keys = Object.keys(a)
    return keys.length === Object.keys(b).length && keys.every(key => key in b && sameJson(a[key], b[key]))
  }
  return a === b
}

/**
 * Whether a folder is a marketplace and not a plugin: it has a `marketplace.json` (Claude Code's or Codex's) and no
 * plugin part was read from it. Claude Code reading such a folder as a plugin "doesn't read `marketplace.json`, so a
 * plugin under `plugins/` doesn't load" (troubleshooting, "--plugin-dir at a marketplace root").
 */
export function isMarketplaceOnly(root: string, partCount: number): boolean {
  return partCount === 0 && MARKETPLACE_FILES.some(file => isFile(join(root, file)))
}

/** The marketplace files a folder that is a marketplace has. */
const MARKETPLACE_FILES = [join('.claude-plugin', 'marketplace.json'), join('.agents', 'plugins', 'marketplace.json')] as const

/** Where Claude Code documents that a marketplace root is not a plugin. */
export const MARKETPLACE_NOT_PLUGIN_DOC = 'https://code.claude.com/docs/en/plugins/troubleshooting#--plugin-dir-at-a-marketplace-root-doesnt-load-the-plugins-under-plugins'
