import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { isRemoteJsonValue } from '@deepseek-ai/dsh-typert-protocol'
import { dialectIds } from '@kirkchinese/harness-forge-core'
import { HarnessForge } from '../src/forge/service.js'
import { registerModelTools } from '../src/workbench/model-tools.js'
import { plainJson } from '../src/shared/plain-json.js'
import { HarnessRemoteService } from '../src/workbench/remote.js'

type Execute = (args: unknown, exec?: unknown) => Promise<unknown>
interface Definition { name: string; parameters: { properties: Record<string, { description?: string }> }; execute: Execute }

const PLUGIN_NAME = 'fixture-plugin'
const SKILL_NAME = 'greet'
const COMMAND_NAME = 'hello'
const SIGN_IN_URL = 'http://127.0.0.1/sign-in'
const SERVER_NAME = 'plugin_demo_server'
/** A model tool whose answer carries a field JSON drops, to prove the normalization does not rest on the scanned plugin. */
const UNDEFINED_FIELD = 'optional'
const UNKNOWN_SOURCE = 'vscode'
const BARE_STRING = 'plain text answer'

const temporary: string[] = []
beforeEach(() => {
  vi.stubEnv('HOME', tempDir())
  vi.stubEnv('USERPROFILE', tempDir())
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'harness-forge-model-tools-'))
  temporary.push(dir)
  return dir
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, JSON.stringify(value))
}

function writeText(path: string, text: string): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
}

/** A Claude Code plugin: manifest, one skill, one command. */
function claudePlugin(): string {
  const root = join(tempDir(), 'claude-plugin')
  writeJson(join(root, '.claude-plugin', 'plugin.json'), { name: PLUGIN_NAME, version: '1.0.0' })
  writeText(join(root, 'skills', SKILL_NAME, 'SKILL.md'), `---\nname: ${SKILL_NAME}\ndescription: Say hi\n---\nSay hi.\n`)
  writeText(join(root, 'commands', `${COMMAND_NAME}.md`), 'Say hello.\n')
  return root
}

/** A Codex plugin: its manifest only in `.codex-plugin/plugin.json`, plus a skill and an MCP server. */
function codexPlugin(): string {
  const root = join(tempDir(), 'codex-plugin')
  writeJson(join(root, '.codex-plugin', 'plugin.json'), { name: PLUGIN_NAME, version: '1.0.0', skills: './skills/' })
  writeText(join(root, 'skills', SKILL_NAME, 'SKILL.md'), `---\nname: ${SKILL_NAME}\ndescription: Say hi\n---\nSay hi.\n`)
  writeJson(join(root, '.mcp.json'), { mcpServers: { demo: { command: 'node', args: ['server.mjs'] } } })
  return root
}

/** A folder no dialect recognizes. */
function unknownFolder(): string {
  const root = join(tempDir(), 'unknown')
  writeText(join(root, 'notes.txt'), 'not a plugin\n')
  return root
}

function stubCtx(definitions: Definition[]): Context {
  const tools = { register(definition: Definition) { definitions.push(definition); return () => {} } }
  return {
    get: (name: string) => name === 'tools' ? tools : undefined,
    on: () => () => {},
    effect: <T>(run: () => T): T => run(),
    inject: () => ({ dispose() {} }),
    plugin: () => Object.assign(Promise.resolve(), { dispose: async () => {} }),
  } as unknown as Context
}

function registered(forge: HarnessForge | Record<string, unknown>): Map<string, Definition> {
  const definitions: Definition[] = []
  registerModelTools(stubCtx(definitions), forge as HarnessForge)
  return new Map(definitions.map(definition => [definition.name, definition]))
}

function realForge(): HarnessForge {
  const root = tempDir()
  const ctx = stubCtx([])
  return new HarnessForge(ctx as never, join(root, 'state.json'), join(root, 'data'))
}

describe('model tools', () => {
  it('registers the harness_* family and unregisters it', () => {
    const definitions: Array<Record<string, unknown>> = []
    const ctx = {
      get(name: string) {
        return name === 'tools'
          ? { register(definition: Record<string, unknown>) { definitions.push(definition); return () => {} } }
          : undefined
      },
    }
    const service = {} as HarnessForge
    const dispose = registerModelTools(ctx as unknown as Context, service)
    expect(definitions.map(definition => definition['name'])).toEqual([
      'harness_status',
      'harness_discover',
      'harness_capabilities',
      'harness_scan',
      'harness_plan',
      'harness_mcp_login',
      'harness_install',
      'harness_verify_port',
    ])
    dispose()
  })

  it('answers lossless JSON from every tool, for a Claude plugin, a Codex plugin and an unknown folder', async () => {
    const forge = realForge()
    const tools = registered(forge)
    vi.spyOn(forge, 'lookup').mockImplementation(((name: string) => name === 'mcp'
      ? { startSignIn: () => SIGN_IN_URL, pendingSignIns: () => [] }
      : undefined) as never)
    const claude = claudePlugin()
    const codex = codexPlugin()
    const unknown = unknownFolder()
    const calls: Array<[string, unknown]> = [
      ['harness_status', {}],
      ['harness_discover', {}],
      ['harness_capabilities', {}],
      ['harness_scan', { path: claude }],
      ['harness_scan', { path: claude, source: 'claude-code' }],
      ['harness_scan', { path: codex }],
      ['harness_scan', { path: codex, source: 'codex' }],
      ['harness_plan', { path: claude }],
      ['harness_plan', { path: codex }],
      ['harness_mcp_login', { server: SERVER_NAME }],
      ['harness_install', { path: claude }],
      ['harness_install', { path: codex }],
      ['harness_status', {}],
    ]
    const covered = new Set<string>()
    for (const [name, args] of calls) {
      const answer = await tools.get(name)!.execute(args)
      expect(isRemoteJsonValue(answer), `${name} ${JSON.stringify(args)}`).toBe(true)
      covered.add(name)
    }
    // The unknown folder is refused by the tools that read a root, with a message the model can act on.
    for (const name of ['harness_scan', 'harness_plan', 'harness_install']) {
      await expect(tools.get(name)!.execute({ path: unknown })).rejects.toThrow(dialectIds().join(', '))
      covered.add(name)
    }
    // harness_verify_port answers a missing plugin with an error, never with a non-JSON value.
    await expect(tools.get('harness_verify_port')!.execute({ pluginId: 'none', componentId: 'none' })).rejects.toThrow()
    covered.add('harness_verify_port')
    expect([...covered].sort()).toEqual([...tools.keys()].sort())
  })

  it('normalizes what a tool answers: a dropped field, a list hole, and a string left as a string', async () => {
    const answers = [{ kept: 1, [UNDEFINED_FIELD]: undefined, list: [undefined, -0] }, BARE_STRING]
    const forge = {
      list: () => answers[0],
      scan: () => answers[0],
      plan: () => answers[1],
    }
    const tools = registered(forge)
    const scanned = await tools.get('harness_scan')!.execute({ path: codexPlugin(), source: 'codex' })
    expect(scanned).toEqual({ kept: 1, list: [null, 0] })
    expect(Object.keys(scanned as object)).not.toContain(UNDEFINED_FIELD)
    await expect(tools.get('harness_plan')!.execute({ path: codexPlugin(), source: 'codex' })).resolves.toBe(BARE_STRING)
  })

  it('refuses a tool answer JSON cannot carry, naming where it sits', async () => {
    const tools = registered({ scan: () => ({ deep: { count: Number.NaN } }) })
    await expect(tools.get('harness_scan')!.execute({ path: codexPlugin(), source: 'codex' })).rejects.toThrow('harness_scan.deep.count')
  })

  it('detects the source of a Codex plugin when the model omits it', async () => {
    const tools = registered(realForge())
    const plugin = await tools.get('harness_scan')!.execute({ path: codexPlugin() }) as { source: string; components: Array<{ kind: string }> }
    expect(plugin.source).toBe('codex')
    const kinds = plugin.components.map(component => component.kind)
    expect(kinds).toContain('skill')
    expect(kinds).toContain('mcp')
    const plan = await tools.get('harness_plan')!.execute({ path: codexPlugin() }) as { plugin?: { source: string }; pluginId?: string }
    expect(JSON.stringify(plan)).toContain('codex:')
  })

  it('detects a Claude plugin, and passes an explicit source through', async () => {
    const tools = registered(realForge())
    const plugin = await tools.get('harness_scan')!.execute({ path: claudePlugin() }) as { source: string; components: unknown[] }
    expect(plugin.source).toBe('claude-code')
    expect(plugin.components.length).toBeGreaterThan(0)
  })

  it('fails with the accepted sources when nothing can be detected, never assuming Claude Code', async () => {
    const tools = registered(realForge())
    await expect(tools.get('harness_scan')!.execute({ path: unknownFolder() })).rejects.toThrow(/pass source.*claude-code/su)
    await expect(tools.get('harness_scan')!.execute({})).rejects.toThrow('path is required')
    await expect(tools.get('harness_scan')!.execute({ path: codexPlugin(), source: UNKNOWN_SOURCE })).rejects.toThrow(`unknown source "${UNKNOWN_SOURCE}"`)
  })

  it('describes the source parameter as detected when omitted', () => {
    for (const name of ['harness_scan', 'harness_plan', 'harness_install']) {
      expect(registered(realForge()).get(name)!.parameters.properties['source']!.description).toMatch(/omit.*detect/iu)
    }
  })

  it('answers a Remote method through the same helper as the tools', async () => {
    const remote = Object.create(HarnessRemoteService.prototype) as HarnessRemoteService
    Object.defineProperty(remote, 'forge', { value: { lookup: () => undefined, uninstall: async () => true } })
    const guard = (remote as unknown as { guard: (operation: string, run: () => unknown) => Promise<unknown> }).guard.bind(remote)
    const answer = { kept: 1, [UNDEFINED_FIELD]: undefined }
    await expect(guard('operation', () => answer)).resolves.toEqual(plainJson(answer, 'operation'))
    await expect(guard('operation', () => ({ n: Infinity }))).rejects.toThrow('operation.n')
  })
})
