/**
 * What a skill needs beyond its own files: the MCP servers it declares
 * (Codex `agents/openai.yaml` `dependencies.tools`), and, when it declares
 * nothing, the tools its body tells the model to call.
 *
 * Declarations are facts; mentions are read from prose, so they are taken
 * only in the shapes that say "call this tool": a backticked name after
 * call/invoke, a backticked name followed by the word tool, and an
 * `mcp__server__tool` name. Code blocks are skipped, and so are names no
 * harness gives a tool (`parseArgs`, a file name, a shell command).
 *
 * Claude Code's `allowed-tools` is not read as a dependency: it lists
 * "Tools Claude can use without asking permission" (a grant;
 * https://code.claude.com/docs/en/skills#frontmatter-reference), and the
 * Agent Skills spec calls it "pre-approved tools the skill may use"
 * (https://agentskills.io/specification#allowed-tools-field). The spec's
 * `compatibility` field is free text and is not read either.
 * @module @kirkchinese/harness-forge-core
 */
import { codexSkillPolicy, type CodexToolDependency } from './dialects/codex/skill-policy.js'
import { readMarkdownAsset } from './frontmatter.js'
import type { HookServerNeed } from './hook-table.js'
import type { ForeignPlugin, McpComponent, SkillComponent } from './types.js'

/** The dependency type Codex installs and checks; it skips every other type (codex-rs/core/src/mcp_skill_dependencies.rs). */
const MCP_DEPENDENCY = 'mcp'

/** The MCP servers a skill declares in `agents/openai.yaml`. */
export function declaredSkillServers(skill: Pick<SkillComponent, 'resourceBase'>): CodexToolDependency[] {
  return (codexSkillPolicy(skill.resourceBase).dependencies ?? []).filter(dependency => dependency.type.toLowerCase() === MCP_DEPENDENCY)
}

/**
 * Who provides each MCP server a skill declares: the plugin, the person's own settings of that harness, or no one.
 * A server counts as the declared one by its name, or, as Codex matches an installed server, by its URL or command.
 */
export function skillServerNeeds(plugin: ForeignPlugin, skill: Pick<SkillComponent, 'resourceBase'>, settings: ForeignPlugin | undefined): HookServerNeed[] {
  const servers = (owner: ForeignPlugin | undefined): McpComponent[] =>
    (owner?.components ?? []).filter((component): component is McpComponent => component.kind === 'mcp')
  const matches = (dependency: CodexToolDependency) => (component: McpComponent): boolean =>
    (component.declaredName ?? component.name) === dependency.value
    || (dependency.url !== undefined && component.url === dependency.url)
    || (dependency.command !== undefined && component.command === dependency.command)
  return declaredSkillServers(skill).map((dependency): HookServerNeed => {
    if (servers(plugin).some(matches(dependency))) return { server: dependency.value, provider: 'plugin' }
    const fromSettings = settings !== undefined && settings.id !== plugin.id ? servers(settings).find(matches(dependency)) : undefined
    return fromSettings !== undefined ? { server: dependency.value, provider: 'settings', component: fromSettings } : { server: dependency.value, provider: 'none' }
  })
}

/** Tool and package names a skill's body tells the model to use, in the order first mentioned. */
export interface SkillMentions {
  readonly tools: readonly string[]
  /** Backticked scoped npm packages (`@scope/name`). */
  readonly packages: readonly string[]
}

/** Fenced code blocks: examples, not instructions. */
const FENCED_BLOCK = /^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\1[ \t]*$/gmu
/** "call `x`", "invoke the `x`". */
const CALL_MENTION = /\b(?:call|calls|calling|invoke|invokes|invoking)\s+(?:the\s+)?`([A-Za-z][A-Za-z0-9_]*)`/giu
/** "the `x` tool", "`x` tool call". */
const TOOL_MENTION = /`([A-Za-z][A-Za-z0-9_]*)`\s+tools?\b/giu
/** An MCP tool as Claude Code and Codex name it to the model (https://code.claude.com/docs/en/mcp). */
const MCP_TOOL = /\bmcp__[A-Za-z0-9_-]+?__[A-Za-z0-9_-]+/gu
const SCOPED_PACKAGE = /`(@[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*)`/gu

/**
 * Whether a name has a shape harnesses give tools: snake_case (`web_search`, `create_spaces_artifact`) or PascalCase
 * (`Bash`, `SendUserFile`). camelCase (`parseArgs`) and single lowercase words (`main`) are what code examples name.
 */
function toolShaped(name: string): boolean {
  return name.includes('_') || /^[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]*)*$/u.test(name)
}

/** The tools and packages a skill body tells the model to use. */
export function skillMentions(body: string): SkillMentions {
  const prose = body.replace(FENCED_BLOCK, '')
  const tools: string[] = []
  const add = (name: string): void => {
    if (!tools.includes(name)) tools.push(name)
  }
  const found: Array<{ readonly at: number; readonly name: string }> = []
  for (const pattern of [CALL_MENTION, TOOL_MENTION]) {
    for (const match of prose.matchAll(pattern)) if (toolShaped(match[1]!)) found.push({ at: match.index, name: match[1]! })
  }
  for (const match of prose.matchAll(MCP_TOOL)) found.push({ at: match.index, name: match[0] })
  for (const { name } of found.sort((a, b) => a.at - b.at)) add(name)
  const packages = [...new Set([...prose.matchAll(SCOPED_PACKAGE)].map(match => match[1]!))]
  return { tools, packages }
}

/** The mentions of a skill's `SKILL.md`; none when it cannot be read. */
export function skillBodyMentions(skill: Pick<SkillComponent, 'bodyPath'>): SkillMentions {
  const asset = readMarkdownAsset(skill.bodyPath)
  return asset === undefined ? { tools: [], packages: [] } : skillMentions(asset.body)
}
