import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { McpComponent } from '@kirkchinese/harness-forge-core'
import { mcpClientConfig } from '../src/mcp/mount.js'
import { HandlerRunner } from '../src/hooks/runner.js'
import type { ForeignShell } from '../src/hooks/shell.js'
import { renderBody } from '../src/shared/render.js'
import { expandRule } from '../src/shared/invocation.js'
import {
  ensurePluginData,
  PLUGIN_ENVIRONMENT,
  PLUGIN_VARIABLES,
  pluginDataDir,
  variableValue,
  type EnvironmentDialect,
  type PartContract,
  type PartKind,
  type PluginVariable,
} from '../src/shared/plugin-environment.js'

const temporary: string[] = []
afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'harness-forge-env-'))
  temporary.push(dir)
  return dir
}

const VARIABLES = Object.keys(PLUGIN_VARIABLES) as PluginVariable[]

/** No variable of the table comes from the environment the tests run in. */
const saved = new Map<string, string | undefined>()
beforeEach(() => {
  for (const name of VARIABLES) {
    saved.set(name, process.env[name])
    delete process.env[name]
  }
})
afterEach(() => {
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
})

/** Every place a part can have, each its own directory. */
function places(): { pluginRoot: string; dataDir: string; projectDir: string; skillDir: string; sessionId: string } {
  const root = tempDir()
  for (const name of ['plugin', 'project', 'skill']) mkdirSync(join(root, name))
  return { pluginRoot: join(root, 'plugin'), dataDir: join(root, 'data'), projectDir: join(root, 'project'), skillDir: join(root, 'skill'), sessionId: 'session-1' }
}

/** What `${NAME}` should read in a field of this contract: its value, the provided default, empty text, or the reference as written. */
function expected(contract: PartContract, variable: PluginVariable, at: ReturnType<typeof places>, slashes: 'native' | 'forward' = 'native'): string {
  if (contract.resolves.includes(variable)) return variableValue(variable, at, slashes) ?? `\${${variable}}`
  if (contract.environment !== true) return `\${${variable}}`
  if (contract.provides?.includes(variable) === true) return variableValue(variable, at) ?? ''
  return ''
}

/** The table's own variables among an environment's names. */
function ownNames(env: Readonly<Record<string, unknown>>): string[] {
  return Object.keys(env).filter(name => (VARIABLES as string[]).includes(name)).sort()
}

const runs = (Object.entries(PLUGIN_ENVIRONMENT) as Array<[EnvironmentDialect, Partial<Record<PartKind, PartContract>>]>)
  .flatMap(([dialect, kinds]) => (Object.entries(kinds) as Array<[PartKind, PartContract]>).filter(([, contract]) => contract.runs).map(([kind, contract]) => ({ dialect, kind, contract })))

function mcp(overrides: Partial<McpComponent>): McpComponent {
  return { id: 'test:mcp:demo', kind: 'mcp', name: 'demo', ...overrides } as McpComponent
}

/** A shell that records what it would run. */
function recordingShell(): ForeignShell & { readonly runs: Array<{ file: string; args: readonly string[]; env: Record<string, string | undefined> }> } {
  const recorded: Array<{ file: string; args: readonly string[]; env: Record<string, string | undefined> }> = []
  const outcome = { exitCode: 0, stdout: '', stderr: '', durationMs: 0, timedOut: false, cancelled: false, suspectCapture: false }
  return {
    runs: recorded,
    defaultKind: 'bash',
    powershell: 'pwsh',
    environment: extra => ({ ...extra }) as NodeJS.ProcessEnv,
    async runExec(file, args, options) {
      recorded.push({ file, args, env: { ...options.env } })
      return outcome as never
    },
    async runShell(command, _kind, options) {
      recorded.push({ file: command, args: [], env: { ...options.env } })
      return outcome as never
    },
  } as ForeignShell & { runs: typeof recorded }
}

describe('the runtime environment contract', () => {
  it('declares a source for every kind and only known variables', () => {
    for (const { contract } of runs) {
      expect(contract.source).toMatch(/^https:\/\//u)
      for (const variable of [...contract.resolves, ...contract.exports, ...contract.provides ?? []]) expect(VARIABLES).toContain(variable)
    }
  })

  describe.each(runs)('$dialect $kind', ({ dialect, kind, contract }) => {
    it.each(VARIABLES)('expands and exports %s as declared', async (variable) => {
      const at = places()
      const reference = `\${${variable}}`
      if (kind === 'mcp-stdio') {
        const config = mcpClientConfig(mcp({ transport: 'stdio', command: 'node', args: contract.resolves.includes(variable) ? [reference] : [], env: { PROBE: reference }, cwd: '.' }), 'demo', { ...at, dialect })
        if (contract.resolves.includes(variable)) expect((config['args'] as string[])[0]).toBe(expected(contract, variable, at))
        expect((config['env'] as Record<string, string>)['PROBE']).toBe(contract.fields.includes('env') ? expected(contract, variable, at) : reference)
        const { PROBE: _probe, ...exported } = config['env'] as Record<string, string>
        expect(ownNames(exported)).toEqual([...contract.exports].sort())
        for (const name of contract.exports) expect(exported[name]).toBe(variableValue(name, at))
      } else if (kind === 'mcp-remote') {
        const config = mcpClientConfig(mcp({ transport: 'streamable-http', url: `https://example.com/${reference}`, headers: { Probe: reference } }), 'demo', { ...at, dialect })
        expect(config['url']).toBe(`https://example.com/${contract.fields.includes('url') ? expected(contract, variable, at) : reference}`)
        expect((config['headers'] as Record<string, string>)['Probe']).toBe(contract.fields.includes('headers') ? expected(contract, variable, at) : reference)
      } else if (kind === 'hook-command') {
        const shell = recordingShell()
        const runner = new HandlerRunner({ get: () => undefined } as unknown as Context, shell)
        const request = { event: 'PreToolUse', dialect: dialect === 'codex' ? 'codex' as const : 'claude-code' as const, payload: {}, places: { ...at, cwd: at.projectDir, options: { api_token: 't' } }, signal: new AbortController().signal }
        await runner.command({ type: 'command', command: 'node', args: [reference] }, request)
        expect(shell.runs[0]?.args[0]).toBe(expected(contract, variable, at))
        expect(ownNames(shell.runs[0]?.env ?? {})).toEqual([...contract.exports].sort())
        expect(shell.runs[0]?.env['CLAUDE_PLUGIN_OPTION_API_TOKEN']).toBe(contract.options === true ? 't' : undefined)
        // A hook process starts with the data directory there whenever it is given it.
        expect(existsSync(at.dataDir)).toBe(contract.exports.some(name => PLUGIN_VARIABLES[name].data === true))
      } else if (kind === 'content') {
        const rendered = await renderBody(`value ${reference} end`, { rawArguments: '', argumentNames: [], cwd: at.projectDir, pluginRoot: at.pluginRoot, dataDir: at.dataDir, skillDir: at.skillDir, sessionId: at.sessionId, shell: recordingShell() })
        expect(rendered.text).toBe(`value ${expected(contract, variable, at, 'forward')} end`)
      } else if (kind === 'content-shell') {
        const shell = recordingShell()
        await renderBody('!`node x.js`', { rawArguments: '', argumentNames: [], cwd: at.projectDir, pluginRoot: at.pluginRoot, dataDir: at.dataDir, skillDir: at.skillDir, sessionId: at.sessionId, shell })
        expect(ownNames(shell.runs[0]?.env ?? {})).toEqual([...contract.exports].sort())
        if (contract.exports.includes(variable)) expect(shell.runs[0]?.env[variable]).toBe(variableValue(variable, at, 'forward'))
        expect(existsSync(at.dataDir)).toBe(true)
      } else if (kind === 'invocation-rule') {
        expect(expandRule(`Read(${reference}/**)`, at)).toBe(`Read(${expected(contract, variable, at, 'forward')}/**)`)
      } else {
        // A part whose harness gives it no variables: nothing resolves and nothing is exported.
        expect(contract.fields).toEqual([])
        expect(contract.exports).toEqual([])
      }
    })
  })
})

describe('the data directory', () => {
  it('names it as Claude Code names its own, under Harness Forge\'s data area', () => {
    expect(pluginDataDir('/forge/data', 'claude-code:chrome-devtools-mcp')).toBe(join('/forge/data', 'claude-code-chrome-devtools-mcp'))
    expect(pluginDataDir('/forge/data', 'codex:a.b c')).toBe(join('/forge/data', 'codex-a-b-c'))
  })

  it('creates it once, private to the person on POSIX, and leaves it as it is after', () => {
    const dir = join(tempDir(), 'claude-code-demo')
    ensurePluginData(dir)
    writeFileSync(join(dir, 'kept'), 'x')
    ensurePluginData(dir)
    expect(existsSync(join(dir, 'kept'))).toBe(true)
    if (process.platform !== 'win32') expect(statSync(dir).mode & 0o777).toBe(0o700)
  })
})
