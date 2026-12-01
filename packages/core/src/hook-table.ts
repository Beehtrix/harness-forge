/**
 * The one reader of a hooks value, shared by the scan (`HookComponent`'s events, handler types and servers) and the
 * runtime broker (which parses each handler's details on top of it), so the two can never disagree.
 *
 * Accepted shapes:
 * - a hooks file or Codex inline object, the event map wrapped in `hooks` (`{ "hooks": { "Stop": [...] } }`): Claude
 *   Code's `hooks/hooks.json` "wraps the event map in a top-level `hooks` key"
 *   (https://code.claude.com/docs/en/plugins-reference#hooks); Codex's `hooks.json` and the inline hooks objects of
 *   `.codex-plugin/plugin.json` (https://developers.openai.com/codex/hooks, "Plugin-bundled hooks") have the same
 *   shape, as OpenAI's bundled browser and chrome plugins write it;
 * - the bare event map (`{ "Stop": [...] }`): Claude Code's inline `plugin.json#hooks` object "is the event map
 *   itself, with no wrapper", as are `settings.json#hooks` and skill or agent frontmatter `hooks`;
 * - `modules`, beside the event map: the ES modules of a Claude mod's hooks file, which are code, not events.
 *
 * Each event holds matcher groups `{ matcher?, hooks: [handler…] }`; an event with no group is no event.
 * @module @kirkchinese/harness-forge-core
 */
import { isPlainObject } from './paths.js'
import type { ForeignPlugin, Gap, HookComponent, McpComponent } from './types.js'

/** One matcher group as written: its matcher and its handler objects, not yet interpreted. */
export interface HookEventGroup {
  readonly matcher?: string
  readonly handlers: ReadonlyArray<Readonly<Record<string, unknown>>>
}

/** A hooks value read: event name → matcher groups in configuration order, and the module paths written beside it. */
export interface HookEventTable {
  readonly events: ReadonlyMap<string, readonly HookEventGroup[]>
  readonly modules: readonly string[]
}

/** The key beside the event map that lists a mod's modules (see the module comment). */
const MODULES_KEY = 'modules'

/** Read any accepted hooks value (see the module comment); anything else is an empty table. */
export function readHookEventTable(raw: unknown): HookEventTable {
  const root = isPlainObject(raw) ? raw : {}
  const map = isPlainObject(root['hooks']) ? root['hooks'] : root
  const events = new Map<string, HookEventGroup[]>()
  for (const [event, value] of Object.entries(map)) {
    if (event === MODULES_KEY || !Array.isArray(value)) continue
    const groups: HookEventGroup[] = []
    for (const entry of value) {
      if (!isPlainObject(entry)) continue
      const handlers = Array.isArray(entry['hooks']) ? entry['hooks'].map(handler => (isPlainObject(handler) ? handler : {})) : []
      groups.push({ ...(typeof entry['matcher'] === 'string' ? { matcher: entry['matcher'] } : {}), handlers })
    }
    if (groups.length > 0) events.set(event, groups)
  }
  const modules = Array.isArray(root[MODULES_KEY]) ? root[MODULES_KEY].filter((item): item is string => typeof item === 'string') : []
  return { events, modules }
}

/** What a scan records of a table: its events, its handler types and the MCP servers its `mcp_tool` handlers call. */
export function hookTableSummary(table: HookEventTable): Pick<HookComponent, 'events' | 'handlerTypes' | 'mcpServers'> {
  const types = new Set<string>()
  const servers = new Set<string>()
  for (const groups of table.events.values()) {
    for (const group of groups) {
      for (const handler of group.handlers) {
        if (typeof handler['type'] === 'string') types.add(handler['type'])
        // As the runtime reads it: an `mcp_tool` handler names a server and a tool, else it is invalid and calls nothing.
        if (handler['type'] === 'mcp_tool' && typeof handler['server'] === 'string' && typeof handler['tool'] === 'string') servers.add(handler['server'])
      }
    }
  }
  return {
    events: [...table.events.keys()].sort(),
    handlerTypes: [...types].sort(),
    ...(servers.size > 0 ? { mcpServers: [...servers].sort() } : {}),
  }
}

/**
 * Claude Code's scoped hook server name `plugin:<plugin>:<server>`: "For a plugin-bundled server, this is the scoped
 * name `plugin:<plugin-name>:<server-name>`" (https://code.claude.com/docs/en/hooks#mcp-tool-hook-fields). Codex
 * documents only the bare name of "an already-connected MCP server" (https://developers.openai.com/codex/hooks).
 */
export const SCOPED_HOOK_SERVER = /^plugin:([^:]+):(.+)$/u

/** Who provides an MCP server a hook calls: its own plugin, the user's own settings of that harness, or no one. */
export type HookServerProvider = 'plugin' | 'settings' | 'none'

export interface HookServerNeed {
  /** The server as the hook writes it. */
  readonly server: string
  readonly provider: HookServerProvider
  /** For `settings`: the server part of the user's own settings. */
  readonly component?: McpComponent
}

/**
 * Where each server a hooks part calls comes from, in the order the hooks row resolves it at run time
 * (`McpApi.hookServer`): the plugin's own servers by the name it declared them under, then the user's own servers of
 * that harness (Codex `config.toml` `[mcp_servers]`, Claude Code's user MCP servers). A scoped name stays within the
 * plugin it names; one naming another plugin depends on that plugin, which is not judged here.
 * @param settings - the user's own assets of the plugin's harness (`<harness>:user`), when there are any.
 */
export function hookServerNeeds(plugin: ForeignPlugin, hooks: HookComponent, settings: ForeignPlugin | undefined): HookServerNeed[] {
  const servers = (owner: ForeignPlugin | undefined): McpComponent[] =>
    (owner?.components ?? []).filter((component): component is McpComponent => component.kind === 'mcp')
  const declared = (component: McpComponent): string => component.declaredName ?? component.name
  const needs: HookServerNeed[] = []
  for (const server of hooks.mcpServers ?? []) {
    const scoped = SCOPED_HOOK_SERVER.exec(server)
    if (scoped !== null && scoped[1] !== plugin.name) continue
    const name = scoped?.[2] ?? server
    if (servers(plugin).some(component => declared(component) === name)) {
      needs.push({ server, provider: 'plugin' })
      continue
    }
    const fromSettings = scoped === null && settings !== undefined && settings.id !== plugin.id
      ? servers(settings).find(component => declared(component) === name)
      : undefined
    needs.push(fromSettings !== undefined ? { server, provider: 'settings', component: fromSettings } : { server, provider: 'none' })
  }
  return needs
}

/** The gap of a server a hooks part calls that neither its plugin nor the user's settings provide. */
export function missingHookServerGap(hooks: HookComponent, server: string): Gap {
  return {
    id: `${hooks.id}:server:${server}`,
    componentId: hooks.id,
    // Nothing DSH or an adapter writes can stand in for a server the person never configured.
    kind: 'external-requirement',
    summary: `Hooks call the MCP server ${server}, which neither the plugin nor your settings provide`,
    detail: 'These hooks fail until an MCP server of that name is configured.',
    suggestedAction: 'skip',
  }
}
