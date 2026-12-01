// The real plugin corpus check: reads the plugins of Forge's default marketplaces and of a few multi-harness
// repositories (scripts/corpus-check/sources.json) with Forge's own fetcher, scanner, planner, hook parser and MCP
// config builder, and checks invariants that catch whole classes of compatibility bugs (scripts/corpus-check/checks.ts).
// Fixtures written by us never exercise real-world layouts; this does.
//
//   node scripts/corpus-check.mjs [--sandbox] [--strict] [--external all|none|<n>] [--source <label>]… [--entry <name>]…
//                                 [--cache <dir>] [--out <dir>] [--concurrency <n>] [--keep-external]
//                                 [--packages <dir>] [--compare <dir>] [--pins <pins.json>]
//
// `--packages` checks another build (a `packages` directory with built `core/lib` and `plugin/lib`; this repository's
// by default). `--compare <dir>` also reads every plugin with that older or newer build and lists each plugin whose
// components (kind:name) or MCP server count changed, grouped by likely cause, to review a scanner change. Each run
// writes the commits it read to `pins.json` beside the report; `--pins` reads that file to scan the same commits again.
//
// Static checks read files only. `--sandbox` also mounts and starts the MCP servers of the allowlisted plugins
// (sources.json `allowlist`, nothing else) with a temporary HOME, DSH_HOME and data root, a timeout, and the process
// group killed afterwards. Everything fetched or written goes under the cache directory (a temporary directory by
// default), never into the repository. Run `pnpm build` first: the check loads the built packages.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import * as checks from './corpus-check/checks.ts'

const ROOT = resolve(import.meta.dirname, '..')

/**
 * The Forge parts the check runs, from one build: a `packages` directory whose `core/lib` and `plugin/lib` are built
 * (this repository's by default, or another checkout's, to check or compare an older or newer Forge).
 */
async function loadForge(packages) {
  const load = path => import(pathToFileURL(join(packages, path)).href)
  if (!existsSync(join(packages, 'core', 'lib', 'index.js'))) throw new Error(`no built Forge under ${packages}: run pnpm build there first`)
  const protocol = createRequire(join(packages, 'plugin', 'package.json')).resolve('@deepseek-ai/dsh-typert-protocol')
  return {
    packages,
    core: await load('core/lib/index.js'),
    ...await load('plugin/lib/forge/remote/fetch.js'),
    ...await load('plugin/lib/forge/remote/archive.js'),
    ...await load('plugin/lib/forge/remote/service.js'),
    mcp: await load('plugin/lib/mcp/mount.js'),
    hookConfig: await load('plugin/lib/hooks/config.js'),
    // The foreign tool names DSH maps to its own (AskUserQuestion → ask_user_question), which a skill may name.
    vocabulary: existsSync(join(packages, 'plugin', 'lib', 'hooks', 'vocabulary.js')) ? await load('plugin/lib/hooks/vocabulary.js') : undefined,
    // The runtime variable table (since the runtime contract); a build before it is checked against the documented list.
    environment: existsSync(join(packages, 'plugin', 'lib', 'shared', 'plugin-environment.js')) ? await load('plugin/lib/shared/plugin-environment.js') : undefined,
    isRemoteJsonValue: (await import(pathToFileURL(protocol).href)).isRemoteJsonValue,
  }
}

/** How long one sandboxed server may take to answer `initialize` and `tools/list` (a first `npx`/`uvx` downloads it). */
const START_TIMEOUT_MS = 240_000
/** Waits before fetching a repository again after GitHub turned the fetch away (throttling). */
const FETCH_RETRIES = [10_000, 30_000, 60_000]
/** How long a stopped server's process group gets between SIGTERM and SIGKILL. */
const KILL_GRACE_MS = 2_000
/** Lines of a stack a `scan-error` keeps. */
const STACK_LINES = 4

const { values: options } = parseArgs({
  options: {
    strict: { type: 'boolean', default: false },
    sandbox: { type: 'boolean', default: false },
    external: { type: 'string', default: 'all' },
    source: { type: 'string', multiple: true },
    entry: { type: 'string', multiple: true },
    cache: { type: 'string', default: join(tmpdir(), 'harness-forge-corpus') },
    out: { type: 'string' },
    concurrency: { type: 'string', default: '6' },
    'keep-external': { type: 'boolean', default: false },
    packages: { type: 'string' },
    pins: { type: 'string' },
    compare: { type: 'string' },
  },
})
const forge = await loadForge(resolve(options.packages ?? join(ROOT, 'packages')))
const { core, RemoteFetcher, copyTree, RemotePlugins, mcp, hookConfig, isRemoteJsonValue, environment, vocabulary } = forge
/** The variables each harness gives each kind of part: the build's own table, so the check cannot drift from it. */
const variableTable = environment?.PLUGIN_ENVIRONMENT ?? checks.DOCUMENTED_VARIABLES
/** The variables that stand for the plugin's data directory. */
const dataVariables = environment !== undefined
  ? Object.entries(environment.PLUGIN_VARIABLES).filter(([, spec]) => spec.data === true).map(([name]) => name)
  : ['CLAUDE_PLUGIN_DATA', 'PLUGIN_DATA']
/** The build `--compare` scans every plugin with as well, to list what a scanner change adds or drops. */
const base = options.compare === undefined ? undefined : await loadForge(resolve(options.compare))
const cache = resolve(options.cache)
if (cache === ROOT || cache.startsWith(`${ROOT}/`)) throw new Error(`the cache must be outside the repository: ${cache}`)
const out = resolve(options.out ?? join(cache, 'report'))
const sourcesFile = JSON.parse(readFileSync(join(import.meta.dirname, 'corpus-check', 'sources.json'), 'utf8'))
const fetcher = new RemoteFetcher(join(cache, 'fetch'))
mkdirSync(cache, { recursive: true })
// A run's own staging folder: runs sharing a cache must not remove each other's copies.
const stageRoot = mkdtempSync(join(cache, 'stage-'))
let stageCount = 0

/** @type {import('./corpus-check/checks.ts').Finding[]} */
const findings = []
const sources = []
const externals = []
const sandboxRuns = []
const compareChanges = []
const scanned = new Set()

const log = message => process.stderr.write(`${message}\n`)
const wanted = label => options.source === undefined || options.source.some(part => label.includes(part))

/** Commits fetched, by source: written beside the report; `--pins <file>` reads them back to scan the same commits. */
const pins = options.pins === undefined ? {} : JSON.parse(readFileSync(resolve(options.pins), 'utf8'))
const pinOf = key => (typeof pins[key] === 'string' && /^[0-9a-f]{40}$/u.test(pins[key]) ? pins[key] : undefined)

/** A fetch, tried again after GitHub turned it away (it answers bursts of anonymous fetches with a login prompt). */
async function retried(fetchOnce) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetchOnce()
    } catch (error) {
      if (attempt >= FETCH_RETRIES.length || !/could not read Username|unexpectedly|远端意外挂断|flush/u.test(error instanceof Error ? error.message : String(error))) throw error
      await new Promise(resolveWait => setTimeout(resolveWait, FETCH_RETRIES[attempt]))
    }
  }
}

// --- sources -------------------------------------------------------------------------------------------------------

/** The marketplaces and repositories to read, each once (openai/plugins is both). */
function sourceList() {
  const list = []
  const seen = new Set()
  for (const market of core.DEFAULT_MARKETPLACES) {
    if (seen.has(market.input)) continue
    seen.add(market.input)
    list.push({ label: market.id, input: market.input })
  }
  for (const repo of sourcesFile.repos) {
    if (seen.has(repo)) continue
    seen.add(repo)
    list.push({ label: repo, input: repo })
  }
  return list.filter(source => wanted(source.label) || wanted(source.input))
}

/** Whether the sandbox may start this plugin's servers: sources.json `allowlist`, nothing else. */
function allowed(input, entryName) {
  return sourcesFile.allowlist.some(rule => rule.repo === input && (rule.entry === undefined || rule.entry === entryName))
}

/** The component fields a Claude marketplace entry adds to a plugin's manifest (Forge's `COMPONENT_FIELDS`). */
const ENTRY_COMPONENTS = ['commands', 'agents', 'skills', 'hooks', 'outputStyles', 'themes']

const applyEntry = (root, entry, dialect, index) => RemotePlugins.prototype.applyEntry.call(undefined, root, entry, dialect, index)

/**
 * A copy of a plugin folder, as Forge stages one before it scans it, with its marketplace entries applied. `copy`:
 * the checkout's links and the folder they may lead into (the marketplace for its own entries), as Forge copies.
 */
function stage(from, boundary, entries, copy = {}) {
  const root = join(stageRoot, String(stageCount++), 'plugin')
  mkdirSync(join(root, '..'), { recursive: true })
  const skipped = copyTree(from, root, boundary, undefined, copy)
  for (const { entry, harness, index } of entries) applyEntry(root, entry, harness, index)
  return { root, links: linksOf(from, skipped) }
}

/**
 * What Forge's copy left out (`copyTree` names them, with a reason since links are copied), with whether each link
 * stays inside the plugin. Special files are not links.
 */
function linksOf(from, skipped) {
  const real = realpathSync(from)
  return skipped.filter(item => typeof item === 'string' || item.reason !== 'special').map((item) => {
    // A build that copies links says why it left one out: only a link to a folder holding it stays inside. A checkout's
    // links are then in its link table, not on disk.
    if (typeof item !== 'string') return { path: item.path, inside: item.reason === 'cycle' }
    const path = item
    let inside = false
    try {
      const target = realpathSync(join(from, path))
      inside = target === real || target.startsWith(`${real}/`)
    } catch {
      // A dangling link leads nowhere inside.
    }
    return { path, inside }
  })
}

function marketplaceFiles(dir) {
  return [join(dir, '.claude-plugin', 'marketplace.json'), join(dir, '.agents', 'plugins', 'marketplace.json')].filter(path => existsSync(path))
}

/** The plugins of one fetched repository: its marketplace entries, or the repository itself when it is a plugin. */
function enumerate(source, dir) {
  const local = new Map()
  const skipped = { npm: 0, archive: 0, command: 0, unknown: 0, refused: 0 }
  for (const file of marketplaceFiles(dir)) {
    const index = core.readMarketplace(file)
    const harness = file.includes(`${join('.agents', 'plugins')}`) ? 'codex' : 'claude-code'
    for (const entry of index.entries) {
      const kind = entry.source.kind
      if (kind === 'path') {
        if (!existsSync(entry.source.path)) {
          skipped.missing = (skipped.missing ?? 0) + 1
          externals.push({ source: source.label, entry: entry.name, refused: `its folder ${relative(dir, entry.source.path)} is not in the marketplace` })
          continue
        }
        const real = realpathSync(entry.source.path)
        // Entries that make a manifest of their own (a Claude entry with no plugin.json, or one adding components) are
        // plugins of their own, each staged apart; any other entry naming the same folder is the same plugin.
        const own = harness === 'claude-code' && (!existsSync(join(real, '.claude-plugin', 'plugin.json')) || ENTRY_COMPONENTS.some(key => entry.fields[key] !== undefined))
        const key = own ? `${real}#${file}#${entry.name}` : real
        const target = local.get(key) ?? { name: `${source.label}!${entry.name}`, from: entry.source.path, entries: [], allowed: false, skillsReplaceDefault: false }
        target.entries.push({ entry, harness, index })
        target.allowed ||= allowed(source.input, entry.name)
        // Claude Code: an entry at the marketplace root that lists skills loads only those, not skills/.
        target.skillsReplaceDefault ||= harness === 'claude-code' && real === realpathSync(index.root) && entry.fields['skills'] !== undefined
        local.set(key, target)
      } else if (kind === 'git') {
        const spec = core.specOfSource(entry.source)
        const problem = spec === undefined ? 'not a source Forge fetches' : core.marketplaceProblem(spec)
        if (problem !== undefined) {
          skipped.refused++
          externals.push({ source: source.label, entry: entry.name, refused: problem })
          continue
        }
        externals.push({ source: source.label, entry: entry.name, url: spec.url, subpath: spec.subpath, pending: { spec, entry, harness, allowed: allowed(source.input, entry.name) } })
      } else {
        skipped[kind] = (skipped[kind] ?? 0) + 1
      }
    }
  }
  // A repository that is a plugin and names itself in no entry (or has no marketplace) is read at its root.
  const real = realpathSync(dir)
  const markets = marketplaceFiles(dir).length > 0
  if (![...local.keys()].some(key => key === real || key.startsWith(`${real}#`)) && (!markets || core.isPluginRoot(dir, true))) {
    local.set(real, { name: source.label, from: dir, entries: [], allowed: allowed(source.input, undefined), skillsReplaceDefault: false })
  }
  return { targets: [...local.values()].map(target => ({ ...target, boundary: dir })), skipped }
}

// --- scanning and the static checks -------------------------------------------------------------------------------

/** The dialects a plugin root is read as: its marketplace's harness, the detected one, and each one whose manifest it ships. */
function dialectsOf(root, harnesses) {
  const out = new Set(harnesses)
  // A root no marketplace names is read as Forge reads a pasted source: the detected dialect, else the fallback.
  if (out.size === 0) out.add(typeof core.detectSource === 'function' ? core.detectSource(root) : (core.detectDialect(root)?.id ?? core.FALLBACK_SOURCE))
  const detected = core.detectDialect(root)
  if (detected !== undefined) out.add(detected.id)
  if (existsSync(join(root, '.claude-plugin', 'plugin.json'))) out.add('claude-code')
  if (existsSync(join(root, '.codex-plugin', 'plugin.json'))) out.add('codex')
  const portable = core.detectManifest(root, join(root, 'plugin.json'))
  if (portable?.kind === 'agent-plugins') out.add('agent-plugins')
  if (existsSync(join(root, 'opencode.json')) || existsSync(join(root, 'opencode.jsonc'))) out.add('opencode')
  return [...out]
}

function stackOf(error) {
  return error instanceof Error ? (error.stack ?? error.message).split('\n').slice(0, STACK_LINES).map(line => line.trim()).join(' ← ') : String(error)
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/u, ''))
  } catch {
    return undefined
  }
}

/** The texts a plugin's parts read `${…}` in: MCP launch fields and hook handler fields, with their part kind and field. */
function partTexts(plugin) {
  const texts = []
  const push = (component, kind, field, text) => {
    if (typeof text === 'string') texts.push({ file: component.path, part: component.id, kind, field, text })
  }
  for (const component of plugin.components) {
    if (component.kind === 'mcp') {
      const kind = component.transport === 'stdio' ? 'mcp-stdio' : 'mcp-remote'
      push(component, kind, 'command', component.command)
      for (const arg of component.args ?? []) push(component, kind, 'args', arg)
      for (const value of Object.values(component.env ?? {})) push(component, kind, 'env', value)
      push(component, kind, 'cwd', component.cwd)
      push(component, kind, 'url', component.url)
      for (const value of Object.values(component.headers ?? {})) push(component, kind, 'headers', value)
    } else if (component.kind === 'hooks') {
      const raw = component.configPath.length > 0 ? readJson(component.configPath) : component.inline
      for (const groups of core.readHookEventTable(raw).events.values()) {
        for (const group of groups) {
          for (const handler of group.handlers) {
            for (const field of ['command', 'commandWindows', 'command_windows']) push(component, 'hook-command', 'command', handler[field])
            for (const arg of Array.isArray(handler['args']) ? handler['args'] : []) push(component, 'hook-command', 'args', arg)
          }
        }
      }
    }
  }
  return texts
}

/** A server's variables as the loaded build makes them (`mcpVariablesOf` since the runtime contract, before it by hand). */
function varsOf(plugin, dataDir) {
  return typeof mcp.mcpVariablesOf === 'function'
    ? mcp.mcpVariablesOf(plugin, dataDir)
    : { pluginRoot: plugin.root, dataDir, provided: mcp.harnessVariables(plugin) }
}

/**
 * Forge's expansion for a plugin's MCP fields, with no environment: what the plugin itself names. Hook commands are
 * expanded by the hooks row; with the table, by `expandField` and the hook contract, before it by the MCP expansion.
 */
function expanderOf(plugin) {
  const vars = varsOf(plugin, '<data>')
  const places = { pluginRoot: plugin.root, dataDir: '<data>', projectDir: '<project>' }
  return (text, kind = 'mcp-stdio') => {
    if (kind === 'hook-command' && environment !== undefined) return environment.expandField(text, environment.partContract(environment.environmentDialect(plugin.source), 'hook-command'), places, { env: {} })
    return kind === 'mcp-remote' && environment !== undefined ? mcp.expandVariables(text, vars, {}, 'mcp-remote') : mcp.expandVariables(text, vars, {})
  }
}

/** Where the scan and the runtime read the same parts differently. */
function runtimeAgreement(plugin) {
  const drafts = []
  for (const component of plugin.components) {
    if (component.kind !== 'hooks') continue
    let table
    try {
      // What the hooks row runs (packages/plugin/src/hooks/row.ts): the file, or the inline object.
      table = component.configPath.length > 0 ? hookConfig.readHookTable(component.configPath) : hookConfig.parseHookTable(component.inline ?? {})
    } catch (error) {
      drafts.push({ check: 'scan-runtime-agree', severity: 'fail', kind: 'hook-unreadable', file: component.path, detail: `the scan read ${component.id}, the runtime cannot: ${error instanceof Error ? error.message : String(error)}` })
      continue
    }
    for (const draft of checks.compareHooks(component, table)) drafts.push({ ...draft, file: component.path ?? '(inline)', detail: `${component.id}: ${draft.detail}` })
  }
  const names = new Map()
  for (const component of plugin.components) {
    if (component.kind !== 'mcp' || component.notStarted !== undefined) continue
    const serverName = mcp.mcpServerName(mcp.foreignServerName(plugin, component.name))
    names.set(serverName, [...names.get(serverName) ?? [], component.id])
    if (component.transport === 'sse') continue
    try {
      mcp.mcpClientConfig(component, serverName, varsOf(plugin, join(cache, 'data-probe')))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      // A variable the person's environment would set is theirs to provide, not a disagreement.
      const env = /which DSH does not provide/u.test(message)
      drafts.push({ check: 'scan-runtime-agree', severity: env ? 'info' : 'fail', kind: env ? 'mcp-needs-env' : 'mcp-config', file: component.path, detail: `the plan mounts ${component.id}, the runtime's config builder refuses it: ${message}` })
    }
  }
  for (const [serverName, ids] of names) {
    if (ids.length > 1) drafts.push({ check: 'scan-runtime-agree', severity: 'fail', kind: 'server-name-collision', detail: `${ids.join(', ')} all mount as server ${serverName}` })
  }
  return drafts
}

/** The bodies of a plugin's skills, as the model reads them. */
function skillBodies(plugin) {
  return plugin.components.filter(component => component.kind === 'skill' && component.bodyPath.length > 0).map((component) => {
    try {
      return { path: component.path, body: readFileSync(component.bodyPath, 'utf8') }
    } catch {
      return { path: component.path, body: '' }
    }
  })
}

/** What a plugin's skills may call without naming someone else's tool. */
function vocabularyOf(plugin) {
  const servers = plugin.components.filter(component => component.kind === 'mcp').map(component => component.declaredName ?? component.name)
  return {
    dsh: new Set(sourcesFile.dshTools),
    otherHarness: new Set(sourcesFile.otherHarnessTools.filter(name => !sourcesFile.dshTools.includes(name))),
    servers: new Set(servers),
    own: new Set(plugin.components.filter(component => component.kind !== 'mcp').map(component => component.name)),
    ...(vocabulary !== undefined ? { mapped: name => vocabulary.dshToolsFor(name).length > 0 } : {}),
  }
}

/** Claude Code's component keys whose values are paths (or inline objects, for hooks and servers). */
const PATH_KEYS = ['skills', 'commands', 'agents', 'hooks', 'mcpServers', 'lspServers', 'outputStyles']
/** The standard layout's files and folders other than skills (manifest-reference.md#standard-layout). */
const LAYOUT_FILES = ['hooks/hooks.json', '.lsp.json', 'monitors/monitors.json', 'settings.json', '.app.json']
const LAYOUT_MARKDOWN = ['commands', 'agents', 'output-styles']
/** Where OpenCode reads a project's parts (its config keys, and the folders its scan reads). */
const OPENCODE_KEYS = ['mcp', 'plugin', 'agent', 'command', 'mode']
const OPENCODE_FOLDERS = ['.opencode', '.claude/skills', '.agents/skills']

const isDir = path => { try { return statSync(path).isDirectory() } catch { return false } }
const isFileAt = path => { try { return statSync(path).isFile() } catch { return false } }
const childrenOf = path => { try { return readdirSync(path) } catch { return [] } }
const markdownIn = (path, depth = 2) => childrenOf(path).some(child => child.endsWith('.md') ? isFileAt(join(path, child)) : depth > 0 && isDir(join(path, child)) && markdownIn(join(path, child), depth - 1))
const skillFoldersIn = path => childrenOf(path).filter(child => isFileAt(join(path, child, 'SKILL.md')))
const serversIn = path => {
  const data = readJson(path)
  const servers = data?.mcpServers ?? data
  return servers !== null && typeof servers === 'object' && Object.keys(servers).length > 0
}

/**
 * What a root holds that its harness would load, and why what is there is not (checks.RootFacts): a plugin Forge reads
 * as nothing fails only when this finds something.
 */
function rootFacts(root, dialect, manifest, context) {
  const loadable = []
  const notes = []
  if (dialect === 'opencode') {
    const config = readJson(join(root, 'opencode.json')) ?? {}
    for (const key of OPENCODE_KEYS) if (config[key] !== undefined) loadable.push(`opencode.json ${key}`)
    for (const folder of OPENCODE_FOLDERS) if (isDir(join(root, folder)) && childrenOf(join(root, folder)).length > 0) loadable.push(folder)
    if (loadable.length === 0 && (isDir(join(root, 'skills')) || isFileAt(join(root, '.claude-plugin', 'plugin.json')))) notes.push('a Claude Code layout, which OpenCode does not read from a project')
  } else {
    for (const folder of skillFoldersIn(join(root, 'skills'))) loadable.push(`skills/${folder}/SKILL.md`)
    const rootSkill = isFileAt(join(root, 'SKILL.md')) ? checks.rootSkillNotLoaded(dialect, { skillsFolder: isDir(join(root, 'skills')), skillsKey: manifest?.skills !== undefined }) : null
    if (rootSkill === undefined) loadable.push('SKILL.md')
    else if (rootSkill !== null) notes.push(`SKILL.md at the root is not loaded: ${rootSkill}`)
    for (const folder of LAYOUT_MARKDOWN) if (markdownIn(join(root, folder))) loadable.push(`${folder}/`)
    for (const file of LAYOUT_FILES) if (isFileAt(join(root, file))) loadable.push(file)
    if (isFileAt(join(root, '.mcp.json')) && serversIn(join(root, '.mcp.json'))) loadable.push('.mcp.json')
    if (isDir(join(root, 'bin')) && childrenOf(join(root, 'bin')).length > 0) loadable.push('bin/')
    for (const key of PATH_KEYS) {
      const value = manifest?.[key]
      for (const item of value === undefined ? [] : Array.isArray(value) ? value : [value]) {
        if (typeof item !== 'string') {
          if (item !== null && typeof item === 'object' && (key === 'hooks' || key === 'mcpServers' || key === 'lspServers') && Object.keys(item).length > 0) loadable.push(`manifest ${key}`)
          else notes.push(`the manifest's ${key} are written as objects, not paths`)
          continue
        }
        const path = join(root, item)
        if (!existsSync(path)) notes.push(`the manifest's ${key} path ${item} does not exist`)
        else if (key === 'skills' && isFileAt(path)) notes.push(`skills lists the file ${item}; Claude Code wants the folder holding SKILL.md`)
        else if (key === 'skills' ? isFileAt(join(path, 'SKILL.md')) || skillFoldersIn(path).length > 0 : key === 'mcpServers' ? serversIn(path) : isFileAt(path) || markdownIn(path)) loadable.push(`${key}: ${item}`)
      }
    }
    if (isDir(join(root, 'skills')) && skillFoldersIn(join(root, 'skills')).length === 0) {
      notes.push(markdownIn(join(root, 'skills'), 0) ? 'skills/ holds loose .md files; a skill is a <name>/SKILL.md folder' : 'skills/ holds no <name>/SKILL.md folder')
    }
    if (isDir(join(root, 'hooks')) && !isFileAt(join(root, 'hooks', 'hooks.json'))) notes.push('hooks/ has no hooks.json')
  }
  const nested = childrenOf(root).filter(child => !child.startsWith('.') && isDir(join(root, child)) && (isFileAt(join(root, child, '.claude-plugin', 'plugin.json')) || isDir(join(root, child, 'skills')) || isFileAt(join(root, child, 'SKILL.md'))))
  if (nested.length > 0) notes.push(`the plugin is in ${nested.map(child => `${child}/`).join(', ')}, not at the root the entry names`)
  if (isDir(join(root, '.claude')) && dialect !== 'opencode') notes.push('.claude/ is project configuration, which a plugin does not load')
  if (/(?:^|\/)\.claude-plugin\/?$/u.test(context.subpath ?? '')) notes.push('the entry names the .claude-plugin folder itself as the plugin root')
  const outside = context.outsideLinks ?? []
  if (outside.length > 0) notes.push(`${outside.slice(0, 3).join(', ')}${outside.length > 3 ? ', …' : ''} link outside the plugin, which Claude Code rejects`)
  return { loadable, notes }
}

/** Whether a root read as nothing is a marketplace (Claude Code's or Codex's marketplace.json at its root). */
function isMarketplace(root) {
  return marketplaceFiles(root).length > 0
}

/** Scan one root as every dialect it speaks and run the static checks; returns the scans for the sandbox. */
function checkRoot(name, root, harnesses, context = {}) {
  const scans = []
  for (const dialect of dialectsOf(root, harnesses)) {
    const add = draft => findings.push({ plugin: name, dialect, ...draft })
    let plugin
    try {
      plugin = core.dialectOf(dialect).scan(root)
      const plan = core.planPlugin(plugin)
      for (const [what, value] of [['scan', plugin], ['plan', plan]]) {
        if (!isRemoteJsonValue(value)) add({ check: 'lossless-json', severity: 'fail', kind: what, detail: `the ${what} is not lossless JSON at ${checks.firstNonJsonPath(value) ?? '(unknown path)'}` })
      }
    } catch (error) {
      add({ check: 'scan-error', severity: 'fail', kind: plugin === undefined ? 'scan' : 'plan', detail: stackOf(error) })
      continue
    }
    try {
      const expand = expanderOf(plugin)
      for (const draft of checks.duplicateServers(plugin, expand)) add(draft)
      for (const draft of checks.foreignFiles(plugin, dialect, context)) add(draft)
      for (const draft of checks.unknownVariables(partTexts(plugin), dialect, variableTable, plugin.manifest, expand)) add(draft)
      for (const draft of checks.zeroComponents(plugin, isMarketplace(root), plugin.components.length === 0 ? rootFacts(root, dialect, plugin.manifest, context) : undefined)) add(draft)
      for (const draft of checks.rootSkill(existsSync(join(root, 'SKILL.md')), plugin.components, checks.rootSkillNotLoaded(dialect, { skillsFolder: core.isDirectory(join(root, 'skills')), skillsKey: plugin.manifest?.skills !== undefined }))) add(draft)
      for (const draft of checks.hostToolMentions(skillBodies(plugin), vocabularyOf(plugin))) add(draft)
      for (const draft of runtimeAgreement(plugin)) add(draft)
    } catch (error) {
      add({ check: 'scan-error', severity: 'fail', kind: 'check', detail: stackOf(error) })
    }
    scans.push({ dialect, plugin })
    if (base !== undefined) compareWithBase(name, root, dialect, plugin)
  }
  scanned.add(name)
  return scans
}

/** `--compare`: read the same root as the same dialect with the base build and record what differs. */
function compareWithBase(name, root, dialect, plugin) {
  const dialectOfBase = base.core.dialectOf(dialect)
  if (dialectOfBase === undefined) {
    compareChanges.push({ plugin: name, dialect, error: `the base build has no ${dialect} dialect` })
    return
  }
  let before
  try {
    before = dialectOfBase.scan(root)
  } catch (error) {
    compareChanges.push({ plugin: name, dialect, error: `the base build cannot scan it: ${stackOf(error)}` })
    return
  }
  const change = checks.componentDiff(before.components, plugin.components)
  if (change !== undefined) compareChanges.push({ plugin: name, dialect, change, before: checks.partsOf(before.components), after: checks.partsOf(plugin.components) })
}

// --- the allowlist sandbox ----------------------------------------------------------------------------------------

/** An environment with nothing of the person's: a temporary HOME, DSH_HOME and caches; PATH so `npx`/`uvx` are found. */
function sandboxEnv(dir) {
  const shared = join(cache, 'sandbox-cache')
  const env = {
    PATH: process.env['PATH'] ?? '',
    LANG: process.env['LANG'] ?? 'C.UTF-8',
    HOME: join(dir, 'home'),
    USERPROFILE: join(dir, 'home'),
    DSH_HOME: join(dir, 'dsh'),
    TMPDIR: join(dir, 'tmp'),
    XDG_CONFIG_HOME: join(dir, 'home', '.config'),
    XDG_DATA_HOME: join(dir, 'home', '.local', 'share'),
    // Downloads are shared between runs (a first `npx` or `uvx` is slow); they hold packages, not the person's files.
    XDG_CACHE_HOME: join(shared, 'xdg'),
    npm_config_cache: join(shared, 'npm'),
    UV_CACHE_DIR: join(shared, 'uv'),
  }
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy']) if (process.env[key] !== undefined) env[key] = process.env[key]
  for (const path of [env.HOME, env.DSH_HOME, env.TMPDIR, env.XDG_CONFIG_HOME, env.XDG_DATA_HOME, env.XDG_CACHE_HOME]) mkdirSync(path, { recursive: true })
  return env
}

/** Run `fn` with `process.env` replaced (Forge's mount code reads it), then put it back. */
async function withEnv(env, fn) {
  const saved = { ...process.env }
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, env)
  try {
    return await fn()
  } finally {
    for (const key of Object.keys(process.env)) delete process.env[key]
    Object.assign(process.env, saved)
  }
}

/** Stop a server's whole process group: SIGTERM, then SIGKILL for what is left after a grace period. */
async function killGroup(child, exited) {
  if (child.pid === undefined) return
  const signal = (name) => {
    try {
      process.kill(-child.pid, name)
    } catch {
      // Already gone.
    }
  }
  signal('SIGTERM')
  await Promise.race([exited, new Promise(resolveWait => setTimeout(resolveWait, KILL_GRACE_MS))])
  signal('SIGKILL')
  // Children of the group may still be writing to the sandbox as they die.
  await new Promise(resolveWait => setTimeout(resolveWait, KILL_GRACE_MS))
}

/** Remove a sandbox; a file a dying process still writes is retried, and what cannot go is reported, not fatal. */
function removeSandbox(dir) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch (error) {
    log(`  could not remove ${dir}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** Start a stdio MCP server, answer `initialize` and count `tools/list`; the process group is killed either way. */
async function probeStdio(config, env, timeoutMs) {
  const child = spawn(String(config.command), (config.args ?? []).map(String), { cwd: config.cwd, env: { ...env, ...config.env }, detached: true, stdio: ['pipe', 'pipe', 'pipe'] })
  let stderr = ''
  let buffer = ''
  const pending = new Map()
  child.stderr.on('data', data => { stderr = `${stderr}${data}`.slice(-4000) })
  child.stdout.on('data', (data) => {
    buffer += data
    for (let index = buffer.indexOf('\n'); index >= 0; index = buffer.indexOf('\n')) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      try {
        const message = JSON.parse(line)
        pending.get(message.id)?.(message)
      } catch {
        // Not a protocol line.
      }
    }
  })
  child.stdin.on('error', () => {})
  const exited = new Promise(resolveExit => child.on('exit', resolveExit))
  const ended = new Promise((_resolve, reject) => {
    child.on('error', error => reject(error))
    child.on('exit', (code, signal) => reject(new Error(`exited (${code ?? signal}) before answering: ${stderr.trim().split('\n').slice(-3).join(' | ')}`)))
  })
  ended.catch(() => {})
  let timer
  const deadline = new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error(`no answer within ${timeoutMs / 1000}s: ${stderr.trim().split('\n').slice(-2).join(' | ')}`)), timeoutMs) })
  deadline.catch(() => {})
  const request = (id, method, params) => Promise.race([new Promise((resolveAnswer) => {
    pending.set(id, resolveAnswer)
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  }), ended, deadline])
  try {
    const init = await request(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'harness-forge-corpus-check', version: '0' } })
    if (init.error !== undefined) throw new Error(`initialize failed: ${JSON.stringify(init.error)}`)
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)
    const list = await request(2, 'tools/list', {})
    if (list.error !== undefined) throw new Error(`tools/list failed: ${JSON.stringify(list.error)}`)
    return list.result?.tools?.length ?? 0
  } finally {
    clearTimeout(timer)
    await killGroup(child, exited)
  }
}

/** The same over Streamable HTTP. */
async function probeHttp(url, headers, timeoutMs) {
  const signal = AbortSignal.timeout(timeoutMs)
  let session
  const post = async (body) => {
    const response = await fetch(url, { method: 'POST', signal, body: JSON.stringify(body), headers: { ...headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(session !== undefined ? { 'mcp-session-id': session } : {}) } })
    session ??= response.headers.get('mcp-session-id') ?? undefined
    const text = await response.text()
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${text.slice(0, 200)}`)
    if (body.id === undefined) return undefined
    if ((response.headers.get('content-type') ?? '').includes('event-stream')) {
      for (const line of text.split('\n')) {
        if (!line.startsWith('data:')) continue
        const message = JSON.parse(line.slice(5))
        if (message.id === body.id) return message
      }
      throw new Error('no answer in the event stream')
    }
    return JSON.parse(text)
  }
  const init = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'harness-forge-corpus-check', version: '0' } } })
  if (init.error !== undefined) throw new Error(`initialize failed: ${JSON.stringify(init.error)}`)
  await post({ jsonrpc: '2.0', method: 'notifications/initialized' })
  const list = await post({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
  return list.result?.tools?.length ?? 0
}

/**
 * Mount each MCP server of an allowlisted plugin through Forge's real `mountMcp` (with a stand-in for the host, which
 * records the `mcp-client` configuration and whether the data directory exists at the moment the server would
 * start), then start it as configured, initialize, count its tools and kill it.
 */
async function sandbox(name, scans) {
  for (const { dialect, plugin } of scans) {
    for (const component of plugin.components) {
      if (component.kind !== 'mcp' || component.notStarted !== undefined) continue
      const serverName = mcp.mcpServerName(mcp.foreignServerName(plugin, component.name))
      const run = { plugin: name, dialect, server: serverName, transport: component.transport, file: component.path }
      sandboxRuns.push(run)
      const dir = mkdtempSync(join(cache, 'sandbox-'))
      try {
        const env = sandboxEnv(dir)
        if (component.transport === 'streamable-http') {
          run.dataDir = 'n/a'
          const expand = expanderOf(plugin)
          try {
            run.tools = await probeHttp(expand(component.url), Object.fromEntries(Object.entries(component.headers ?? {}).map(([key, value]) => [key, expand(value)])), START_TIMEOUT_MS)
            run.start = 'ok'
          } catch (error) {
            run.start = `failed: ${error instanceof Error ? error.message : String(error)}`
          }
          continue
        }
        if (component.transport !== 'stdio') {
          run.start = `not started: ${component.transport} transport`
          continue
        }
        const dataDir = mcp.pluginDataDir(join(dir, 'data'), plugin.id)
        const contract = environment?.partContract(environment.environmentDialect(plugin.source), 'mcp-stdio')
        const references = checks.referencesDataDir(component, dataVariables, contract)
        let captured
        const host = {
          plugin(_module, config) {
            captured = { config, dataDirExists: existsSync(dataDir) }
            return Object.assign(Promise.resolve(), { dispose: async () => {} })
          },
        }
        try {
          await withEnv(env, async () => {
            const mounted = await mcp.mountMcp(host, component, serverName, varsOf(plugin, dataDir), undefined, { catalog: false })
            await mounted.dispose()
          })
        } catch (error) {
          run.start = `mount refused: ${error instanceof Error ? error.message : String(error)}`
          continue
        }
        run.dataDir = !references ? 'n/a' : captured.dataDirExists ? 'ready' : 'missing'
        if (run.dataDir === 'missing') {
          findings.push({ check: 'data-dir-ready', severity: 'fail', plugin: name, dialect, kind: 'missing', file: component.path, detail: `${component.id} references the plugin data directory, which does not exist when Forge starts it (${relative(dir, dataDir)})` })
        }
        try {
          run.tools = await probeStdio(captured.config, env, START_TIMEOUT_MS)
          run.start = 'ok'
        } catch (error) {
          run.start = `failed: ${error instanceof Error ? error.message : String(error)}`
          if (run.dataDir === 'missing') {
            // The same start with the directory made: whether its absence is what failed it.
            mkdirSync(dataDir, { recursive: true })
            try {
              run.toolsWithDataDir = await probeStdio(captured.config, env, START_TIMEOUT_MS)
              run.start += ` | with the data directory created: ok, ${run.toolsWithDataDir} tools`
            } catch (retry) {
              run.start += ` | with the data directory created: failed: ${retry instanceof Error ? retry.message : String(retry)}`
            }
          }
        }
      } finally {
        removeSandbox(dir)
        log(`  sandbox ${name} [${dialect}] ${serverName}: data dir ${run.dataDir ?? '-'}, ${run.start}${run.tools !== undefined ? `, ${run.tools} tools` : ''}`)
      }
    }
  }
}

// --- the run --------------------------------------------------------------------------------------------------------

async function pool(items, size, worker) {
  let next = 0
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) await worker(items[next++])
  }))
}

const started = new Date()
const allowlistScans = []
for (const source of sourceList()) {
  const record = { label: source.label, input: source.input, kind: 'repository' }
  sources.push(record)
  try {
    const checkout = await retried(() => fetcher.checkout(core.parseRemoteInput(source.input), fetcher.context('user'), pinOf(source.input)))
    record.sha = checkout.sha
    pins[source.input] = checkout.sha
    const { targets, skipped } = enumerate(source, checkout.dir)
    record.skipped = skipped
    record.plugins = 0
    for (const target of targets) {
      let root
      let links
      try {
        ({ root, links } = stage(target.from, target.boundary, target.entries, { linkRoot: target.boundary, ...(checkout.links !== undefined ? { links: checkout.links } : {}) }))
      } catch (error) {
        record.skipped.copyFailed = (record.skipped.copyFailed ?? 0) + 1
        findings.push({ check: 'scan-error', severity: 'fail', plugin: target.name, dialect: '-', kind: 'stage', detail: stackOf(error) })
        continue
      }
      const scans = checkRoot(target.name, root, target.entries.map(item => item.harness), { skillsReplaceDefault: target.skillsReplaceDefault, outsideLinks: links.filter(link => !link.inside).map(link => link.path) })
      for (const draft of checks.droppedLinks(links)) findings.push({ plugin: target.name, dialect: '-', ...draft })
      record.plugins++
      if (target.allowed) allowlistScans.push({ name: target.name, scans })
    }
    log(`${source.label} ${checkout.sha.slice(0, 12)}: ${record.plugins} local plugins, ${externals.filter(item => item.source === source.label && item.pending !== undefined).length} in other repositories`)
  } catch (error) {
    record.error = stackOf(error)
    log(`${source.label}: ${record.error}`)
  }
}

for (const base of sourcesFile.fixtures) {
  const dir = join(ROOT, base)
  if (!existsSync(dir) || !wanted('fixtures')) continue
  const record = { label: `fixtures:${base}`, kind: 'fixtures', plugins: 0, skipped: {} }
  sources.push(record)
  for (const child of core.childDirectories(dir)) {
    const root = join(dir, child)
    if (!core.isPluginRoot(root, true)) continue
    const name = `fixtures/${relative(ROOT, root)}`
    // The repository's own files are read in place: nothing writes to them.
    const scans = checkRoot(name, root, [])
    record.plugins++
    if (sourcesFile.allowlist.some(rule => rule.fixtures === true)) allowlistScans.push({ name, scans })
  }
}

const pendingExternals = externals.filter(item => item.pending !== undefined && (options.entry === undefined || options.entry.includes(item.entry)))
const limit = options.external === 'all' ? pendingExternals.length : options.external === 'none' ? 0 : Number(options.external)
const fetchedExternals = pendingExternals.slice(0, limit)
for (const item of pendingExternals.slice(limit)) item.skipped = 'not fetched (--external)'
let done = 0
await pool(fetchedExternals, Number(options.concurrency), async (item) => {
  const { spec, entry, harness } = item.pending
  const pinKey = `${spec.url}//${spec.subpath ?? ''}`
  try {
    const fetchOnce = async () => {
      try {
        return await fetcher.checkout(spec, RemoteFetcher.as(fetcher.context('user'), 'marketplace'), pinOf(pinKey))
      } catch (error) {
        // A marketplace may not send Forge to a non-public address; behind a fake-IP proxy (198.18.0.0/15) github.com
        // is one. Fetched as a person's own paste instead, so the corpus is still read; the report counts these.
        if (!/may not send Harness Forge to/u.test(error instanceof Error ? error.message : String(error))) throw error
        item.trust = 'user (marketplace trust refused a non-public address)'
        return await fetcher.checkout(spec, fetcher.context('user'), pinOf(pinKey))
      }
    }
    const checkout = await retried(fetchOnce)
    item.sha = checkout.sha
    pins[pinKey] = checkout.sha
    try {
      const from = RemoteFetcher.inside(checkout.dir, spec.subpath, checkout.links)
      const { root, links } = stage(from, checkout.dir, [{ entry, harness }], checkout.links !== undefined ? { links: checkout.links } : {})
      const name = `${item.source}!${entry.name}`
      const scans = checkRoot(name, root, [harness], { outsideLinks: links.filter(link => !link.inside).map(link => link.path), subpath: spec.subpath })
      for (const draft of checks.droppedLinks(links)) findings.push({ plugin: name, dialect: '-', ...draft })
      if (item.pending.allowed) allowlistScans.push({ name, scans })
      else rmSync(join(root, '..'), { recursive: true, force: true })
    } finally {
      if (!options['keep-external']) rmSync(checkout.dir, { recursive: true, force: true })
    }
  } catch (error) {
    item.error = error instanceof Error ? error.message.split('\n')[0] : String(error)
  }
  if (++done % 100 === 0) log(`external: ${done}/${fetchedExternals.length}`)
})
for (const source of sources) {
  const own = externals.filter(item => item.source === source.label)
  if (own.length === 0) continue
  source.external = {
    entries: own.length,
    scanned: own.filter(item => item.sha !== undefined && item.error === undefined).length,
    fetchFailed: own.filter(item => item.error !== undefined).length,
    refused: own.filter(item => item.refused !== undefined).length,
    notFetched: own.filter(item => item.skipped !== undefined).length,
    userTrust: own.filter(item => item.trust !== undefined).length,
  }
}

if (options.sandbox) {
  log(`sandbox: ${allowlistScans.length} allowlisted plugins`)
  for (const { name, scans } of allowlistScans) {
    try {
      await sandbox(name, scans)
    } catch (error) {
      sandboxRuns.push({ plugin: name, start: `sandbox failed: ${stackOf(error)}` })
    }
  }
}

const summary = checks.summarize(findings)
const report = {
  meta: {
    commit: (() => {
      try {
        return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim()
      } catch {
        return 'unknown'
      }
    })(),
    started: started.toISOString(),
    finished: new Date().toISOString(),
    plugins: scanned.size,
    sandbox: options.sandbox,
    examplesPerCheck: checks.EXAMPLES_PER_CHECK,
    packages: forge.packages,
  },
  sources,
  summary,
  environment: checks.environmentVariables(findings),
  sandbox: sandboxRuns,
  findings,
  externals: externals.map(({ pending, ...rest }) => rest),
  ...(base !== undefined ? {
    compare: {
      base: base.packages,
      changed: compareChanges.filter(item => item.change !== undefined).length,
      groups: checks.groupChanges(compareChanges.filter(item => item.change !== undefined)),
      errors: compareChanges.filter(item => item.error !== undefined),
      plugins: compareChanges.filter(item => item.change !== undefined).map(({ plugin, dialect, change }) => ({ plugin, dialect, ...change })),
    },
  } : {}),
}
mkdirSync(out, { recursive: true })
writeFileSync(join(out, 'corpus-report.json'), `${JSON.stringify(report, null, 2)}\n`)
writeFileSync(join(out, 'corpus-report.md'), checks.renderMarkdown(report))
writeFileSync(join(out, 'pins.json'), `${JSON.stringify(pins, null, 2)}\n`)
rmSync(stageRoot, { recursive: true, force: true })
log(`${scanned.size} plugins; report: ${join(out, 'corpus-report.md')}`)
for (const check of summary) log(`  ${check.id}: ${check.pluginsFailing} plugins, ${check.failing} failing, ${check.info} info`)
if (report.compare !== undefined) {
  log(`compared with ${report.compare.base}: ${report.compare.changed} plugin reads changed, ${report.compare.errors.length} not comparable`)
  for (const group of report.compare.groups) log(`  ${group.group}: ${group.plugins} plugins, ${group.parts} parts`)
}
if (options.strict && summary.some(check => check.failing > 0)) process.exitCode = 1
