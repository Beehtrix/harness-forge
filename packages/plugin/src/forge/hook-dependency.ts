/**
 * Whether the MCP servers a hooks part calls, or a skill declares (Codex `agents/openai.yaml`), are there: the
 * plugin's own, or the person's own settings of that harness, migrated with the server switched on. A part that needs
 * a server from those settings while they are not migrated needs them (the overview's `needs-settings`); one that
 * needs a server no one provides has a gap. A skill that declares nothing is read for the tools its body tells the
 * model to call (`skillMentions`): a documented host-only tool (`host-tools.ts`) is a gap too, any other name DSH
 * may not have is a note, unless the plugin's own MCP servers may provide it (`ownServerTools`). The overview, the Get plugins confirmation and the hooks row all ask this one place, so
 * what they say agrees.
 * @module @kirkchinese/harness-forge
 */
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { declaredSkillServers, dialectOf, hookServerNeeds, pluginId, skillBodyMentions, skillServerNeeds, type ForeignPlugin, type HookComponent, type HookServerNeed, type McpComponent, type SkillComponent } from '@kirkchinese/harness-forge-core'
import { dshToolsFor } from '../hooks/vocabulary.js'
import { hostOnlyTool, hostPrivatePackage } from './host-tools.js'

/** The person's own settings of one harness (`<harness>:user`), as found now, and their migration when migrated. */
export interface OwnSettings {
  readonly plugin: ForeignPlugin | undefined
  /** Present when they are migrated: the parts switched off there. */
  readonly migrated?: { readonly disabled?: readonly string[] }
}

/** What stands between a part and what it uses: a hooks part's `mcp_tool` handlers and their servers, or a skill's tools. */
export interface HookDependency {
  /** Servers in the person's own settings, which are not migrated, or where that server is off or not started. */
  readonly needsSettings: readonly string[]
  /** Servers neither the plugin nor the person's settings provide. */
  readonly missing: readonly string[]
  /** The harness whose settings provide {@link needsSettings}. */
  readonly harness: string
  /** The file those servers are configured in, for the reason the person reads. */
  readonly file: string
  /** A skill: the documented host-only tools its body tells the model to call, each with the harness that has it. */
  readonly hostOnly?: ReadonlyArray<{ readonly tool: string; readonly harness: string }>
  /** A skill: other tools (and host-private packages) its body names that DSH may not have; a note, not a verdict. */
  readonly mentions?: readonly string[]
}

/** The same model for any part; hooks were the first to have it. */
export type PartDependency = HookDependency

/**
 * Where each harness keeps the user's MCP servers, from the root of its own assets: Codex's `config.toml`
 * `[mcp_servers]` in `$CODEX_HOME` (https://developers.openai.com/codex/config-reference), Claude Code's
 * `~/.claude.json` `mcpServers` beside `~/.claude` (https://code.claude.com/docs/en/mcp, "user" scope).
 */
const SERVERS_FILE: Readonly<Record<string, (root: string) => string>> = {
  codex: root => join(root, 'config.toml'),
  'claude-code': root => join(dirname(root), '.claude.json'),
}

/** The id of a harness's own-settings item. */
export function ownSettingsId(source: string): string {
  return pluginId(source, 'user')
}

/**
 * The person's own settings of a plugin's harness as found now, read the way discovery reads them
 * (`dialect.user.scan`); undefined for a harness that has none.
 */
export function scanOwnSettings(source: string, home = homedir()): ForeignPlugin | undefined {
  try {
    return dialectOf(source)?.user?.scan(home)
  } catch {
    // Unreadable settings provide nothing.
    return undefined
  }
}

/**
 * The person's own settings of a harness as they are now, and whether they are migrated (with the parts switched off
 * there), from the ledger's installs: read where the harness keeps them, whether or not discovery lists that folder.
 */
export function ownSettingsOf(source: string, installed: (id: string) => { readonly disabled?: readonly string[] } | undefined, home = homedir()): OwnSettings {
  const record = installed(ownSettingsId(source))
  return { plugin: scanOwnSettings(source, home), ...(record !== undefined ? { migrated: record.disabled !== undefined ? { disabled: record.disabled } : {} } : {}) }
}

/**
 * What a hooks part's servers wait for; undefined when every one is there (or it calls none).
 * A settings server counts as there once the settings are migrated with that server's part on and started, which
 * is when the MCP row mounts it at user level for every plugin's hooks (`McpApi.hookServer`).
 */
export function hookDependency(plugin: ForeignPlugin, hooks: HookComponent, settings: OwnSettings): HookDependency | undefined {
  if ((hooks.mcpServers ?? []).length === 0) return undefined
  return serverDependency(plugin, hookServerNeeds(plugin, hooks, settings.plugin), settings)
}

/** What the servers a part needs wait for; undefined when every one is there. */
function serverDependency(plugin: ForeignPlugin, needs: readonly HookServerNeed[], settings: OwnSettings): HookDependency | undefined {
  const disabled = new Set(settings.migrated?.disabled ?? [])
  const needsSettings = needs.filter(need => need.provider === 'settings'
    && (settings.migrated === undefined || need.component === undefined || disabled.has(need.component.id) || need.component.notStarted !== undefined))
    .map(need => need.server)
  const missing = needs.filter(need => need.provider === 'none').map(need => need.server)
  if (needsSettings.length === 0 && missing.length === 0) return undefined
  return { needsSettings, missing, harness: plugin.source, file: serversFile(plugin.source, settings.plugin?.root ?? '') }
}

/**
 * What a skill's tools wait for; undefined when nothing is missing or doubtful. The MCP servers it declares are judged
 * like a hooks part's. A skill that declares none is read for the tools its body tells the model to call: DSH's own
 * tools (by any harness's name for them) and the MCP servers of the plugin and the person's settings are there; a
 * documented host-only tool is missing; any other name, and a package of a host's private npm scope, is a note.
 */
export function skillDependency(plugin: ForeignPlugin, skill: SkillComponent, settings: OwnSettings, serverTools: ServerTools = NOTHING_KNOWN): HookDependency | undefined {
  if (declaredSkillServers(skill).length > 0) return serverDependency(plugin, skillServerNeeds(plugin, skill, settings.plugin), settings)
  const mentioned = skillBodyMentions(skill)
  const dialect: 'claude-code' | 'codex' | undefined = plugin.source === 'claude-code' ? 'claude-code' : plugin.source === 'codex' ? 'codex' : undefined
  const provided = ownServerTools(plugin, serverTools)
  const hostOnly: Array<{ readonly tool: string; readonly harness: string }> = []
  const mentions: string[] = []
  for (const tool of mentioned.tools) {
    const host = hostOnlyTool(tool)
    if (host !== undefined) hostOnly.push({ tool, harness: host.harness })
    else if (!knownTool(tool, plugin, settings.plugin, dialect) && !provided(tool)) mentions.push(tool)
  }
  mentions.push(...mentioned.packages.filter(hostPrivatePackage))
  if (hostOnly.length === 0 && mentions.length === 0) return undefined
  return {
    needsSettings: [],
    missing: [],
    harness: plugin.source,
    file: '',
    ...(hostOnly.length > 0 ? { hostOnly } : {}),
    ...(mentions.length > 0 ? { mentions } : {}),
  }
}

/** The tools a plugin's mounted MCP server registered, by its component; undefined while not known (see `McpApi.serverTools`). */
export type ServerTools = (componentId: string) => readonly string[] | undefined

/** No server's tools known: a plugin not migrated, or no MCP row to ask. */
const NOTHING_KNOWN: ServerTools = () => undefined

/**
 * Whether a bare tool name may be one of the plugin's own MCP servers' tools: one a server registered, or any name
 * while some server's tools are not known yet (not started, or served through the capability catalog), as a skill's
 * unresolved names are likely its own server's. A plugin without MCP servers provides none; an `mcp__<server>__` name
 * says which server it is and is judged by that ({@link knownTool}).
 */
function ownServerTools(plugin: ForeignPlugin, serverTools: ServerTools): (name: string) => boolean {
  const servers = plugin.components.filter((component): component is McpComponent => component.kind === 'mcp')
  if (servers.length === 0) return () => false
  const lists = servers.map(server => serverTools(server.id))
  if (lists.includes(undefined)) return name => MCP_TOOL_SERVER.exec(name) === null
  const registered = new Set(lists.flatMap(list => list ?? []))
  return name => registered.has(name)
}

/** `mcp__<server>__<tool>`: the server part (Claude Code names a plugin's server `plugin_<plugin>_<server>`). */
const MCP_TOOL_SERVER = /^mcp__(.+?)__/u

/**
 * A server name as it appears in a tool name: the harnesses replace what a tool name may not hold with `_`
 * (`openai-api-key-local-confirmation` → `mcp__openai_api_key_local_confirmation__…`).
 */
function toolNameOf(server: string): string {
  return server.replace(/[^A-Za-z0-9_]/gu, '_')
}

/**
 * Whether DSH has a tool of this name: one of its own, or a tool of an MCP server the plugin or the settings bring
 * (by its `mcp__<server>__` prefix, or a bare name its configuration lists in `enabled_tools`).
 */
function knownTool(name: string, plugin: ForeignPlugin, settings: ForeignPlugin | undefined, dialect: 'claude-code' | 'codex' | undefined): boolean {
  const servers = [plugin, settings].flatMap(owner => (owner?.components ?? []).filter((component): component is McpComponent => component.kind === 'mcp'))
  const server = MCP_TOOL_SERVER.exec(name)?.[1]
  if (server === undefined) return dshToolsFor(name, dialect).length > 0 || servers.some(component => component.enabledTools?.includes(name) === true)
  return servers.some(component => {
    const declared = toolNameOf(component.declaredName ?? component.name)
    return server === declared || server === `plugin_${toolNameOf(plugin.name)}_${declared}`
  })
}

function serversFile(source: string, root: string): string {
  return SERVERS_FILE[source]?.(root) ?? root
}

/** The file the person's own MCP servers of a harness are configured in, for a log line or a reason. */
export function ownSettingsFile(source: string, home = homedir()): string {
  return serversFile(source, dialectOf(source)?.user?.root(home) ?? '')
}
