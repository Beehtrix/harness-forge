/**
 * How each harness lays a plugin out on disk, as that harness documents it:
 * one declarative contract per dialect. The scanner (`manifest.ts`) reads a
 * plugin only through its dialect's contract, so a plugin read as Claude Code
 * never picks up a Codex manifest, an Agent Plugins `mcp.json` or a Gemini
 * extension that happens to sit beside it.
 *
 * Every part names where its files are by default, the manifest key that can
 * point elsewhere and the shapes that key accepts, and how the key combines
 * with the default:
 *
 * | combine | meaning |
 * | --- | --- |
 * | `replace` | a manifest value is read instead of the default location |
 * | `add` | the default location is read, then the manifest's |
 * | `merge` | the default file is read first, then each manifest value in order; a name declared later replaces an earlier one |
 * | `fixed` | only the default location exists; there is no key |
 *
 * A part a contract does not list is not read for that dialect. Where a
 * harness does not document a rule, the rule carries `undocumented` saying
 * why it was chosen.
 * @module @kirkchinese/harness-forge-core
 */
import type { ManifestKind } from '../types.js'

/** How a manifest key combines with the part's default location (see the module table). */
export type CombineMode = 'replace' | 'add' | 'merge' | 'fixed'

/** The plugin parts a layout contract can describe. */
export type LayoutPart =
  | 'skills'
  | 'commands'
  | 'agents'
  | 'hooks'
  | 'mcpServers'
  | 'lspServers'
  | 'apps'
  | 'outputStyles'
  | 'workflows'
  | 'themes'
  | 'monitors'

/**
 * What a manifest key may hold: one path, an array of paths, a map of name to
 * entry (Claude's `commands` object map), an inline configuration object, an
 * array mixing paths and inline objects, or an MCP bundle (`.mcpb`/`.dxt`).
 */
export type ManifestShape = 'path' | 'paths' | 'map' | 'inline' | 'mixed-array' | 'bundle'

/** One part's rule in a dialect's layout. */
export interface LayoutRule {
  /** Default locations, relative to the plugin root, read in this order. */
  readonly defaults: readonly string[]
  /** Manifest keys (dotted for nested ones) that declare the part, the first one present winning. Empty for a fixed location. */
  readonly keys: readonly string[]
  readonly shapes: readonly ManifestShape[]
  readonly combine: CombineMode
  /** Where the harness documents the rule. */
  readonly doc: string
  /** Set when the harness does not document the rule: why this one was chosen. */
  readonly undocumented?: string
}

/** The contracts there are: one per dialect, plus Codex reading a portable Agent Plugins package. */
export type LayoutId = 'claude-code' | 'codex' | 'codex-portable' | 'agent-plugins' | 'agent-skills' | 'opencode'

/** One dialect's plugin layout. */
export interface LayoutContract {
  readonly id: LayoutId
  /** Product name, for warnings; not translated. */
  readonly label: string
  /** The manifest files of this dialect, relative to the root, in the order the harness looks for them. */
  readonly manifests: readonly string[]
  readonly doc: string
  readonly parts: Readonly<Partial<Record<LayoutPart, LayoutRule>>>
  /** Whether a `SKILL.md` at the root makes the root itself one skill, and what wins when a skills folder is there too. */
  readonly rootSkill?: RootSkillRule
}

/** The file that makes a directory a skill: "A skill is a directory containing, at minimum, a `SKILL.md` file". */
export const SKILL_FILE = 'SKILL.md'

/**
 * Claude Code's error for a manifest `skills` path that names a `SKILL.md` file: "`skills` entries must be
 * directories", and such an entry is "reported as `path is a file; skills entries must be directories containing
 * SKILL.md`" (https://code.claude.com/docs/en/plugins/troubleshooting#plugin-loads-but-its-skills-are-missing).
 */
export const SKILL_PATH_IS_FILE = 'path is a file; skills entries must be directories containing SKILL.md'

/**
 * A root `SKILL.md`: the root is one skill. `wins` says what is read when the root also has a skills folder: the
 * root skill alone (its folders are its own files), or the skills folder alone (the root file is not read).
 */
export interface RootSkillRule {
  readonly wins: 'root' | 'skills-folder'
  readonly doc: string
  readonly undocumented?: string
}

const CLAUDE_MANIFEST_DOC = 'https://code.claude.com/docs/en/plugins/manifest-reference'
const CLAUDE_COMBINE_DOC = `${CLAUDE_MANIFEST_DOC}#how-each-key-combines-with-its-default-location`
const CLAUDE_LAYOUT_DOC = `${CLAUDE_MANIFEST_DOC}#standard-layout`
const CODEX_DOC = 'https://developers.openai.com/plugins/build/plugins'
/** Codex's plugin loader, where the user docs are silent (default `.mcp.json`, `skills`, `commands`, `.app.json`). */
const CODEX_LOADER = 'https://github.com/openai/codex/blob/main/codex-rs/core-plugins/src/loader.rs'
const CODEX_MANIFEST_SOURCE = 'https://github.com/openai/codex/blob/main/codex-rs/core-plugins/src/manifest.rs'
const AGENT_PLUGINS_DOC = 'https://agent-plugins.org/client-implementers/loading-and-discovery'
const AGENT_SKILLS_DOC = 'https://agentskills.io/specification'
const OPENCODE_DOC = 'https://opencode.ai/docs/config/'

/** Claude Code: `.claude-plugin/plugin.json` and the standard layout. */
const CLAUDE_CODE: LayoutContract = {
  id: 'claude-code',
  label: 'Claude Code',
  manifests: ['.claude-plugin/plugin.json'],
  doc: CLAUDE_MANIFEST_DOC,
  parts: {
    // "Adds to the default: skills. The skills/ directory is still scanned." "`skills` entries must be directories"
    // (Path-only fields): a listed directory holding SKILL.md is one skill ("skills": ["./extra-skills/", "."]), any
    // other is read for its `<name>/SKILL.md` children; a loose .md file is never a skill.
    skills: { defaults: ['skills'], keys: ['skills'], shapes: ['path', 'paths'], combine: 'add', doc: CLAUDE_COMBINE_DOC },
    // "Replaces the default: commands, agents, outputStyles, workflows, experimental.themes, experimental.monitors."
    commands: { defaults: ['commands'], keys: ['commands'], shapes: ['path', 'paths', 'map'], combine: 'replace', doc: CLAUDE_COMBINE_DOC },
    agents: { defaults: ['agents'], keys: ['agents'], shapes: ['path', 'paths'], combine: 'replace', doc: CLAUDE_COMBINE_DOC },
    outputStyles: { defaults: ['output-styles'], keys: ['outputStyles'], shapes: ['path', 'paths'], combine: 'replace', doc: CLAUDE_COMBINE_DOC },
    workflows: { defaults: ['workflows'], keys: ['workflows'], shapes: ['path', 'paths'], combine: 'replace', doc: CLAUDE_COMBINE_DOC },
    // "A top-level themes key still loads" (Fields table), after `experimental.themes`.
    themes: { defaults: ['themes'], keys: ['experimental.themes', 'themes'], shapes: ['path', 'paths'], combine: 'replace', doc: CLAUDE_COMBINE_DOC },
    monitors: { defaults: ['monitors/monitors.json'], keys: ['experimental.monitors', 'monitors'], shapes: ['path', 'inline'], combine: 'replace', doc: CLAUDE_COMBINE_DOC },
    // "Merges: hooks, mcpServers, lspServers. The default file loads first, and what the manifest declares merges into it."
    hooks: { defaults: ['hooks/hooks.json'], keys: ['hooks'], shapes: ['path', 'inline', 'mixed-array'], combine: 'merge', doc: `${CLAUDE_MANIFEST_DOC}#hooks` },
    // "Claude Code loads .mcp.json at the plugin root first, then each declared shape in order. A server name declared later replaces an earlier one."
    mcpServers: { defaults: ['.mcp.json'], keys: ['mcpServers'], shapes: ['path', 'bundle', 'inline', 'mixed-array'], combine: 'merge', doc: `${CLAUDE_MANIFEST_DOC}#mcpservers` },
    lspServers: { defaults: ['.lsp.json'], keys: ['lspServers'], shapes: ['path', 'inline', 'mixed-array'], combine: 'merge', doc: `${CLAUDE_MANIFEST_DOC}#lspservers` },
  },
  // "A plugin with SKILL.md at its root, no skills/, and no skills key loads as a single skill".
  rootSkill: { wins: 'skills-folder', doc: `${CLAUDE_MANIFEST_DOC}.md#standard-layout` },
}

/** Codex's compatibility manifest `.codex-plugin/plugin.json` (or a Claude/Cursor manifest Codex falls back to). */
const CODEX: LayoutContract = {
  id: 'codex',
  label: 'Codex',
  manifests: ['.codex-plugin/plugin.json'],
  doc: CODEX_DOC,
  parts: {
    // `plugin_skill_roots`: the manifest's paths when it declares any, else `skills/`.
    skills: { defaults: ['skills'], keys: ['skills'], shapes: ['path', 'paths'], combine: 'replace', doc: CODEX_LOADER, undocumented: 'the Codex docs only say the scaffold declares skills: "./skills/"; the loader reads the declared paths instead of skills/' },
    // `load_plugin_command_paths`: Codex turns a legacy plugin's commands into skills.
    commands: { defaults: ['commands'], keys: ['commands'], shapes: ['path', 'paths'], combine: 'replace', doc: CODEX_MANIFEST_SOURCE, undocumented: 'not in the Codex docs; the manifest loader reads `commands` paths, and the default commands/ folder like Claude Code, whose manifests Codex also reads' },
    // "An explicit value replaces default-file discovery; it doesn't add to hooks/hooks.json."
    hooks: { defaults: ['hooks/hooks.json'], keys: ['hooks'], shapes: ['path', 'paths', 'inline', 'mixed-array'], combine: 'replace', doc: `${CODEX_DOC}#bundled-mcp-servers-and-lifecycle-hooks` },
    // `plugin_mcp_config_paths`: a declared path or object is read instead of `.mcp.json`; a later name overwrites an earlier one.
    mcpServers: { defaults: ['.mcp.json'], keys: ['mcpServers'], shapes: ['path', 'inline'], combine: 'replace', doc: CODEX_LOADER, undocumented: 'the Codex docs say the manifest "references these files when requested"; the loader reads the declared value instead of .mcp.json' },
    apps: { defaults: ['.app.json'], keys: ['apps'], shapes: ['path'], combine: 'replace', doc: `${CODEX_DOC}#path-rules` },
  },
}

/** Agent Plugins: root `plugin.json` with the agent-plugins.org schema; components only in their fixed locations. */
const AGENT_PLUGINS: LayoutContract = {
  id: 'agent-plugins',
  label: 'Agent Plugins',
  manifests: ['plugin.json'],
  doc: AGENT_PLUGINS_DOC,
  parts: {
    // "Skills: skills/ — immediate child directories containing a regular SKILL.md. MCP servers: mcp.json."
    skills: { defaults: ['skills'], keys: [], shapes: [], combine: 'fixed', doc: `${AGENT_PLUGINS_DOC}#discover-supported-components` },
    mcpServers: { defaults: ['mcp.json'], keys: [], shapes: [], combine: 'fixed', doc: `${AGENT_PLUGINS_DOC}#discover-supported-components` },
  },
}

/**
 * Codex reading a portable package: root identity and portable components stay canonical ("Root identity and
 * portable components remain canonical in either case"); hooks and apps come from `extensions.com.openai`, or the
 * `.codex-plugin/plugin.json` overlay when that object is absent.
 */
const CODEX_PORTABLE: LayoutContract = {
  id: 'codex-portable',
  label: 'Codex',
  manifests: ['plugin.json', '.codex-plugin/plugin.json'],
  doc: `${CODEX_DOC}#add-openai-specific-metadata`,
  parts: {
    ...AGENT_PLUGINS.parts,
    hooks: CODEX.parts.hooks!,
    apps: CODEX.parts.apps!,
  },
}

/** A folder of Agent Skills read as one plugin: no harness documents an MCP file beside them. */
const AGENT_SKILLS: LayoutContract = {
  id: 'agent-skills',
  label: 'Agent Skills',
  manifests: [],
  doc: AGENT_SKILLS_DOC,
  parts: {
    skills: { defaults: [], keys: ['skills'], shapes: ['paths'], combine: 'replace', doc: AGENT_SKILLS_DOC, undocumented: 'the folder has no manifest; the scanner lists the skill folders it found' },
    mcpServers: {
      defaults: ['.mcp.json', 'mcp.json'],
      keys: [],
      shapes: [],
      combine: 'merge',
      doc: AGENT_SKILLS_DOC,
      undocumented: 'no harness defines MCP servers beside bare skills; both common file names are read, .mcp.json first, and a name in mcp.json replaces the same name, as Claude Code merges',
    },
  },
  // "A skill is a directory containing, at minimum, a SKILL.md file", which may hold "Any additional files or
  // directories": a root SKILL.md makes the folder one skill, and a skills/ inside it is that skill's own files.
  rootSkill: { wins: 'root', doc: `${AGENT_SKILLS_DOC}#directory-structure` },
}

/** OpenCode: `opencode.json(c)` and its `.opencode/` folders; read by its own scanner (`opencode/scan.ts`). */
const OPENCODE: LayoutContract = {
  id: 'opencode',
  label: 'OpenCode',
  manifests: ['opencode.json', 'opencode.jsonc'],
  doc: OPENCODE_DOC,
  parts: {
    skills: { defaults: ['.opencode/skills'], keys: [], shapes: [], combine: 'fixed', doc: 'https://opencode.ai/docs/skills/' },
    commands: { defaults: ['.opencode/commands'], keys: ['command'], shapes: ['map'], combine: 'add', doc: 'https://opencode.ai/docs/commands/' },
    agents: { defaults: ['.opencode/agents'], keys: ['agent'], shapes: ['map'], combine: 'add', doc: 'https://opencode.ai/docs/agents/' },
    // "Add MCP servers under mcp in your OpenCode config"; `mcpServers` is not an OpenCode key.
    mcpServers: { defaults: [], keys: ['mcp'], shapes: ['inline'], combine: 'replace', doc: 'https://opencode.ai/docs/mcp-servers/' },
  },
}

/**
 * A Claude Code marketplace entry is also a manifest. What it may carry and how it combines with the plugin's own
 * `plugin.json` ("How entry fields combine with plugin.json", and the marketplace reference's "Strict mode"):
 *
 * | `plugin.json` | `strict` | entry component fields | result |
 * | --- | --- | --- | --- |
 * | absent | any | any | the entry is the manifest (`asManifest`) |
 * | present | `true` (default) | any | `plugin.json`, with the entry's `appended` keys appended and its `hooks` matchers replacing the manifest's per event |
 * | present | `false` | none | `plugin.json` |
 * | present | `false` | one or more | conflict: the plugin fails to load |
 *
 * An entry whose source is the marketplace root and that lists `skills` loads only those: `skills/` is not scanned.
 */
export interface MarketplaceEntryContract {
  /** "the entry's six component fields, `commands`, `agents`, `skills`, `hooks`, `outputStyles`, and `themes`". */
  readonly componentKeys: readonly LayoutPart[]
  /** The component keys appended to `plugin.json`'s ("appends the entry's `commands`, `agents`, `skills`, `outputStyles`, and `themes`"). */
  readonly appended: readonly LayoutPart[]
  /** "Entry `mcpServers`, `lspServers`, `userConfig`, and `channels` don't apply" when `plugin.json` is present. */
  readonly manifestOnly: readonly string[]
  /** The entry's own fields (marketplace-reference "Plugin entries"), never part of the manifest it stands for. */
  readonly entryOnly: readonly string[]
  /** "Default `true`." */
  readonly strictDefault: boolean
  /** "Write entry `hooks` as an inline object …": a path or an array in an entry never runs. */
  readonly hooksShape: ManifestShape
  /** The error Claude Code gives for entry hooks in another shape. */
  readonly hooksUnsupported: string
  /** The error Claude Code gives a `strict: false` entry with component fields and a `plugin.json`. */
  readonly conflict: string
  readonly doc: string
  readonly rootSkillsDoc: string
  /** Choices the docs leave open. */
  readonly undocumented: string
}

const CLAUDE_MARKETPLACE_DOC = 'https://code.claude.com/docs/en/plugins/marketplace-reference'

/** Claude Code's marketplace entry contract. */
export const CLAUDE_MARKETPLACE_ENTRY: MarketplaceEntryContract = {
  componentKeys: ['commands', 'agents', 'skills', 'hooks', 'outputStyles', 'themes'],
  appended: ['commands', 'agents', 'skills', 'outputStyles', 'themes'],
  manifestOnly: ['mcpServers', 'lspServers', 'userConfig', 'channels'],
  entryOnly: ['source', 'strict', 'category', 'tags', 'policy', 'relevance', 'metadata', 'headers', 'headersHelper', 'defaultEnabled', 'engines', 'dependencies'],
  strictDefault: true,
  hooksShape: 'inline',
  hooksUnsupported: 'not yet supported in a marketplace entry',
  conflict: 'has conflicting manifests: both plugin.json and marketplace entry specify components',
  doc: `${CLAUDE_MANIFEST_DOC}#how-entry-fields-combine-with-plugin-json`,
  rootSkillsDoc: `${CLAUDE_MANIFEST_DOC}#how-entry-fields-combine-with-plugin-json`,
  undocumented: 'appending to a plugin.json that does not set a key whose manifest value replaces its default folder (commands, agents, …) keeps that folder, which plugin.json alone would read; a path appended twice is read once',
}

/** The marketplace reference, for the entry's own fields and strict mode. */
export const CLAUDE_MARKETPLACE_STRICT_DOC = `${CLAUDE_MARKETPLACE_DOC}#strict-mode`

const CONTRACTS: Readonly<Record<LayoutId, LayoutContract>> = {
  'claude-code': CLAUDE_CODE,
  codex: CODEX,
  'codex-portable': CODEX_PORTABLE,
  'agent-plugins': AGENT_PLUGINS,
  'agent-skills': AGENT_SKILLS,
  opencode: OPENCODE,
}

/** Every contract, for tests and documentation. */
export function layoutContracts(): readonly LayoutContract[] {
  return Object.values(CONTRACTS)
}

/** One contract by id. */
export function layoutContract(id: LayoutId): LayoutContract {
  return CONTRACTS[id]
}

/**
 * The contract a plugin is read through: its manifest's dialect, or, for a folder without one (or a bare
 * `package.json`), the dialect that asked for the scan. Codex reading a portable root `plugin.json` is its own
 * contract. A source with no layout of its own (a community dialect) reads the portable one.
 */
export function layoutFor(manifestKind: ManifestKind, source: string, portableRoot = false): LayoutContract {
  if (source === 'codex' && portableRoot) return CODEX_PORTABLE
  if (manifestKind === 'claude-code' || manifestKind === 'codex' || manifestKind === 'agent-plugins' || manifestKind === 'agent-skills' || manifestKind === 'opencode') return CONTRACTS[manifestKind]
  if (source === 'claude-code' || source === 'codex' || source === 'agent-skills' || source === 'opencode') return CONTRACTS[source]
  return AGENT_PLUGINS
}

/**
 * Manifests other harnesses read, by file, with the harness's name. A plugin that ships several is read through one;
 * the others are named in an info note so the person knows they were seen and left alone.
 */
export const HARNESS_MANIFESTS: ReadonlyArray<{ readonly path: string; readonly label: string }> = [
  { path: '.claude-plugin/plugin.json', label: 'Claude Code' },
  { path: '.codex-plugin/plugin.json', label: 'Codex' },
  // https://cursor.com/docs/plugins — Cursor's plugin manifest.
  { path: '.cursor-plugin/plugin.json', label: 'Cursor' },
  // https://docs.github.com/copilot/how-tos/copilot-cli/customize-copilot/plugins-creating — Copilot CLI plugins.
  { path: '.github/plugin/plugin.json', label: 'GitHub Copilot' },
  { path: '.kimi-code-plugin/plugin.json', label: 'Kimi Code' },
  // https://geminicli.com/docs/extensions/ — a Gemini CLI extension's manifest.
  { path: 'gemini-extension.json', label: 'Gemini CLI' },
  { path: 'plugin.json', label: 'Agent Plugins' },
  { path: 'opencode.json', label: 'OpenCode' },
]
