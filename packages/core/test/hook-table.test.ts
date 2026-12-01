import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { scanPlugin } from '../src/manifest.js'
import { hookServerNeeds, readHookEventTable } from '../src/hook-table.js'
import type { ForeignPlugin, HookComponent } from '../src/types.js'

/**
 * Every shape a hooks value takes, read the one way the scan and the runtime share:
 * - Claude Code: a hooks file wraps the event map in `hooks`; an inline `plugin.json#hooks` object "is the event map
 *   itself, with no wrapper" (https://code.claude.com/docs/en/plugins-reference#hooks).
 * - Codex: a manifest `hooks` entry is "a ./-prefixed path, an array of ./-prefixed paths, an inline hooks object, or
 *   an array of inline hooks objects" (https://developers.openai.com/codex/hooks, "Plugin-bundled hooks"); OpenAI's
 *   own bundled browser and chrome plugins write the inline object with the `hooks` wrapper.
 */

const temporary: string[] = []
afterEach(() => {
  for (const root of temporary.splice(0)) rmSync(root, { recursive: true, force: true })
})

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'harness-forge-hook-table-'))
  temporary.push(root)
  return root
}

function write(path: string, value: unknown): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, JSON.stringify(value), 'utf8')
}

const BROWSER = fileURLToPath(new URL('./fixtures/codex-browser-hooks', import.meta.url))
const stop = { Stop: [{ hooks: [{ type: 'mcp_tool', server: 'node_repl', tool: 'turn_ended', input: {} }] }] }

function hooksOf(plugin: ForeignPlugin): HookComponent[] {
  return plugin.components.filter((component): component is HookComponent => component.kind === 'hooks')
}

describe('one hook table for the scan and the runtime', () => {
  it('reads the inline hooks of OpenAI\'s bundled browser plugin, wrapper and all', () => {
    const { plugin } = scanPlugin(BROWSER, { source: 'codex' })
    const [hooks] = hooksOf(plugin)
    expect(hooks).toMatchObject({ name: 'inline', events: ['Interrupt', 'Stop', 'SubagentStop'], handlerTypes: ['mcp_tool'], mcpServers: ['node_repl'] })
    expect(plugin.warnings.map(warning => warning.code)).not.toContain('hooks-invalid')
  })

  it('reads a bare inline table, as Claude Code writes it in plugin.json', () => {
    const root = tempRoot()
    write(join(root, '.claude-plugin', 'plugin.json'), { name: 'bare', hooks: stop })
    const { plugin } = scanPlugin(root, { source: 'claude-code' })
    expect(hooksOf(plugin)).toEqual([expect.objectContaining({ events: ['Stop'], handlerTypes: ['mcp_tool'], mcpServers: ['node_repl'] })])
    expect(plugin.warnings).toEqual([])
  })

  it('reads a hooks file with the wrapper, and keeps the modules beside it', () => {
    const root = tempRoot()
    write(join(root, '.claude-plugin', 'plugin.json'), { name: 'wrapped' })
    write(join(root, 'hooks', 'hooks.json'), { description: 'demo', modules: ['./register.js'], hooks: { ...stop, PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'true' }] }] } })
    writeFileSync(join(root, 'hooks', 'register.js'), '')
    const [hooks] = hooksOf(scanPlugin(root, { source: 'claude-code' }).plugin)
    expect(hooks).toMatchObject({ events: ['PreToolUse', 'Stop'], handlerTypes: ['command', 'mcp_tool'], mcpServers: ['node_repl'], modules: [join(root, 'hooks', 'register.js')] })
  })

  it('names no servers for hooks that call none, and puts no undefined field in the manifest', () => {
    const root = tempRoot()
    write(join(root, '.codex-plugin', 'plugin.json'), { name: 'plain', hooks: { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'true' }] }] } } })
    const { plugin } = scanPlugin(root, { source: 'codex' })
    expect(hooksOf(plugin)[0]).not.toHaveProperty('mcpServers')
    expect(Object.entries(plugin.manifest).filter(([, value]) => value === undefined).map(([key]) => key)).toEqual([])
  })

  it('reads matcher groups and their handlers, skipping what is not a group', () => {
    const table = readHookEventTable({ hooks: { Stop: [{ matcher: 'x', hooks: [{ type: 'command' }] }, 'junk'], Empty: [], modules: ['a.js'] } })
    expect([...table.events]).toEqual([['Stop', [{ matcher: 'x', handlers: [{ type: 'command' }] }]]])
  })
})

describe('the MCP servers hooks call', () => {
  const plugin = (name: string, servers: readonly string[], hooks?: HookComponent): ForeignPlugin => ({
    id: `codex:${name}`, name, source: 'codex', root: '/x', manifest: {}, warnings: [], fingerprint: '',
    components: [
      ...servers.map(server => ({ id: `codex:${name}:mcp:${server}`, kind: 'mcp' as const, name: server, declaredName: server, transport: 'stdio' as const, command: 'node' })),
      ...(hooks !== undefined ? [hooks] : []),
    ],
  } as unknown as ForeignPlugin)
  const hooks = (servers: readonly string[]): HookComponent => ({ id: 'codex:p:hooks:inline', kind: 'hooks', name: 'inline', configPath: '', events: ['Stop'], handlerTypes: ['mcp_tool'], modules: [], mcpServers: servers })

  it('finds each server in the plugin first, then in the user\'s own settings, else nowhere', () => {
    const part = hooks(['own', 'node_repl', 'gone'])
    const settings = plugin('user', ['node_repl', 'own'])
    expect(hookServerNeeds(plugin('p', ['own'], part), part, settings)).toEqual([
      { server: 'own', provider: 'plugin' },
      { server: 'node_repl', provider: 'settings', component: settings.components[0] },
      { server: 'gone', provider: 'none' },
    ])
  })

  it('reads Claude Code\'s scoped name plugin:<plugin>:<server> within that plugin only', () => {
    const part = hooks(['plugin:p:own', 'plugin:p:node_repl'])
    expect(hookServerNeeds(plugin('p', ['own'], part), part, plugin('user', ['node_repl']))).toEqual([
      { server: 'plugin:p:own', provider: 'plugin' },
      { server: 'plugin:p:node_repl', provider: 'none' },
    ])
  })
})
