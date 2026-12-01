import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { McpComponent } from '@kirkchinese/harness-forge-core'
import { HarnessForge } from '../src/forge/service.js'
import { startMcp } from '../src/mcp/row.js'
import { mcpClientConfig, mcpVariablesOf } from '../src/mcp/mount.js'
import { Workbench } from '../src/workbench/workbench.js'
import { HarnessRemoteService, REMOTE_METHODS } from '../src/workbench/remote.js'
import { expandField, exportedEnvironment, optionVariable, partContract, pluginDataDir } from '../src/shared/plugin-environment.js'
import { effectiveValues, missingOptions, unsetRequired, userConfigOptions, validateUserConfig } from '../src/shared/user-config.js'
import { credentialKeyOf } from '../src/forge/user-config-store.js'
import { REDACTED } from '../src/shared/secret-values.js'

const temporary: string[] = []
afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'harness-forge-user-config-'))
  temporary.push(dir)
  return dir
}

const PASSWORD = 'pa55-W0rd-alloydb-secret'

/**
 * A plugin shaped like claude-plugins-official's alloydb: a stdio MCP server whose arguments and `env` come from
 * `userConfig`, one option sensitive, one with a default. The server is a stub that writes what it was started with.
 */
function alloydbPlugin(root: string, options: { readonly fail?: boolean; readonly version?: string; readonly dropRegion?: boolean } = {}): string {
  const plugin = join(root, options.version ?? 'plugin')
  mkdirSync(join(plugin, '.claude-plugin'), { recursive: true })
  writeFileSync(join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({
    name: 'alloydb',
    version: options.version ?? '1.0.0',
    userConfig: {
      project_id: { type: 'string', title: 'Project ID', description: 'Google Cloud project', required: true },
      password: { type: 'string', title: 'Database password', description: 'The user\'s password', required: true, sensitive: true },
      ...(options.dropRegion === true ? {} : { region: { type: 'string', title: 'Region', description: 'Cluster region', default: 'us-central1' } }),
    },
  }))
  writeFileSync(join(plugin, 'stub.cjs'), [
    "const fs = require('node:fs')",
    "const at = process.argv.indexOf('--out')",
    "fs.mkdirSync(require('node:path').dirname(process.argv[at + 1]), { recursive: true })",
    "fs.writeFileSync(process.argv[at + 1], JSON.stringify({ argv: process.argv.slice(2), env: { ALLOYDB_PASSWORD: process.env.ALLOYDB_PASSWORD, ALLOYDB_REGION: process.env.ALLOYDB_REGION, OPTION: process.env.CLAUDE_PLUGIN_OPTION_PASSWORD } }))",
    ...(options.fail === true ? ["process.stderr.write('auth failed for password ' + process.env.ALLOYDB_PASSWORD + '\\n')", 'process.exit(3)'] : []),
  ].join('\n'))
  writeFileSync(join(plugin, '.mcp.json'), JSON.stringify({
    mcpServers: {
      alloydb: {
        command: process.execPath,
        args: ['${CLAUDE_PLUGIN_ROOT}/stub.cjs', '--project', '${user_config.project_id}', '--out', '${CLAUDE_PLUGIN_DATA}/seen.json'],
        env: { ALLOYDB_PASSWORD: '${user_config.password}', ALLOYDB_REGION: '${user_config.region}' },
      },
    },
  }))
  return plugin
}

/** A host whose MCP client starts the program as DSH's would, and fails the mount when it exits with an error. */
function hostIn(root: string, credentials?: unknown): { forge: HarnessForge; stop: () => unknown } {
  const ctx = {
    get: (name: string) => (name === 'credentials' ? credentials : undefined),
    on: () => () => {},
    effect: <T>(run: () => T): T => run(),
    inject: () => ({ dispose() {} }),
    plugin(_module: unknown, config: { command: string; args: string[]; env: Record<string, string> }) {
      const status = spawnSync(config.command, config.args, { env: { ...process.env, ...config.env } }).status
      const started = status === 0 ? Promise.resolve() : Promise.reject(Object.assign(new Error('Connection closed'), { code: 'CONNECTION_CLOSED' }))
      started.catch(() => {})
      return Object.assign(started, { dispose: async () => {} })
    },
  }
  const forge = new HarnessForge(ctx as never, join(root, 'state.json'), join(root, 'data'))
  return { forge, stop: startMcp(ctx as unknown as Context, forge) }
}

/** Every file under a folder, as text. */
function filesUnder(dir: string): string {
  if (!existsSync(dir)) return ''
  return readdirSync(dir, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => readFileSync(join(entry.parentPath, entry.name), 'utf8')).join('\n')
}

describe('userConfig of an alloydb-shaped plugin', () => {
  it('waits for the required options, then starts the server with them; the sensitive one is shown nowhere', async () => {
    const root = tempDir()
    const { forge, stop } = hostIn(root)
    const plugin = alloydbPlugin(root)
    await forge.install(plugin, 'claude-code')
    await forge.ready()
    const id = forge.list()[0]!.id
    const seen = join(pluginDataDir(join(root, 'data'), id), 'seen.json')
    const workbench = new Workbench(forge)
    const server = () => forge.list()[0]!.outcomes!.find(outcome => outcome.componentId.endsWith(':mcp:alloydb'))!

    // Before the values: not started, and the overview says what it waits for.
    expect(existsSync(seen)).toBe(false)
    expect(server()).toMatchObject({ status: 'skipped', skippedBy: 'needs-configuration', message: 'needs configuration: project_id, password' })
    const before = (await workbench.overview()).harnesses.flatMap(harness => harness.items).find(item => item.id === id)!
    expect(before.config).toEqual({ options: 3, unset: ['project_id', 'password'] })
    expect(before.parts.find(part => part.kind === 'mcp')).toMatchObject({ state: 'needs-configuration', reasons: [{ code: 'needs-configuration', detail: 'project_id, password' }] })
    expect(before.parts.find(part => part.kind === 'other')).toMatchObject({ state: 'needs-configuration' })

    // A value refused saves nothing.
    await expect(forge.configure(id, { project_id: 'p', nope: 'x' })).rejects.toThrow(/"nope" isn't declared/u)
    await expect(forge.pluginConfig(id)).resolves.toMatchObject({ unset: ['project_id', 'password'] })

    // The values: the server starts with them, the default fills the rest.
    await expect(forge.configure(id, { project_id: 'proj-1', password: PASSWORD })).resolves.toEqual({ saved: ['project_id', 'password'], unset: [] })
    expect(server().status).toBe('mounted')
    const started = JSON.parse(readFileSync(seen, 'utf8')) as { argv: string[]; env: Record<string, string | undefined> }
    expect(started.argv).toEqual(expect.arrayContaining(['--project', 'proj-1']))
    expect(started.env).toEqual({ ALLOYDB_PASSWORD: PASSWORD, ALLOYDB_REGION: 'us-central1' })

    // The form gets the non-sensitive values and only whether the sensitive one is set.
    const form = await forge.pluginConfig(id)
    expect(form.options.find(option => option.key === 'project_id')).toMatchObject({ set: true, value: 'proj-1' })
    expect(form.options.find(option => option.key === 'password')).toEqual(expect.objectContaining({ set: true, sensitive: true }))
    expect(form.options.find(option => option.key === 'password')).not.toHaveProperty('value')

    // Stored apart: the options file has no secret, the secret file is the person's alone.
    const store = join(root, 'data', 'user-config')
    expect(readFileSync(join(store, 'options.json'), 'utf8')).toContain('proj-1')
    expect(readFileSync(join(store, 'options.json'), 'utf8')).not.toContain(PASSWORD)
    if (process.platform !== 'win32') expect(statSync(join(store, 'secrets.json')).mode & 0o777).toBe(0o600)

    const after = await workbench.overview()
    expect(after.harnesses.flatMap(harness => harness.items).find(item => item.id === id)!.parts.find(part => part.kind === 'mcp')?.state).toBe('works')
    for (const shown of [JSON.stringify(after), JSON.stringify(workbench.diagnostics()), JSON.stringify(form), readFileSync(join(root, 'state.json'), 'utf8'), filesUnder(join(root, 'receipts'))]) {
      expect(shown).not.toContain(PASSWORD)
    }
    await forge.dispose()
    await stop()
  })

  it('keeps what a failing server writes about the sensitive value out of its error, Diagnostics and the ledger', async () => {
    const root = tempDir()
    const { forge, stop } = hostIn(root)
    await forge.install(alloydbPlugin(root, { fail: true }), 'claude-code')
    const id = forge.list()[0]!.id
    await forge.configure(id, { project_id: 'proj-1', password: PASSWORD })
    const failed = forge.list()[0]!.outcomes!.find(outcome => outcome.componentId.endsWith(':mcp:alloydb'))!
    expect(failed.status).toBe('failed')
    expect(failed.message).toContain(`auth failed for password ${REDACTED}`)
    const diagnostics = JSON.stringify(new Workbench(forge).diagnostics())
    expect(diagnostics).toContain('auth failed')
    for (const shown of [diagnostics, JSON.stringify(forge.faults()), JSON.stringify(await new Workbench(forge).overview()), readFileSync(join(root, 'state.json'), 'utf8')]) {
      expect(shown).not.toContain(PASSWORD)
    }
    await forge.dispose()
    await stop()
  })

  it('keeps sensitive values in DSH\'s credential store when the profile has one', async () => {
    const root = tempDir()
    const records = new Map<string, unknown>()
    const credentials = {
      readRecord: async (key: string) => records.get(key),
      modifyRecord: async (key: string, mutation: (current: unknown) => unknown) => { records.set(key, await mutation(records.get(key))) },
      deleteRecord: async (key: string) => { records.delete(key) },
    }
    const { forge, stop } = hostIn(root, credentials)
    await forge.install(alloydbPlugin(root), 'claude-code')
    const id = forge.list()[0]!.id
    await forge.configure(id, { project_id: 'proj-1', password: PASSWORD })
    expect(credentialKeyOf(id)).toMatch(/^harness-compat\/[a-z][a-z0-9-]*$/u)
    expect(records.get(credentialKeyOf(id))).toEqual({ kind: 'api-key', env: { password: PASSWORD } })
    expect(existsSync(join(root, 'data', 'user-config', 'secrets.json'))).toBe(false)
    // A restart reads it back from the store.
    await forge.dispose()
    await stop()
    const again = hostIn(root, credentials)
    await again.forge.start()
    await again.forge.ready()
    expect(again.forge.list()[0]!.outcomes!.find(outcome => outcome.componentId.endsWith(':mcp:alloydb'))?.status).toBe('mounted')
    // Remove deletes the record too.
    await again.forge.uninstall(id)
    expect(records.size).toBe(0)
    await again.forge.dispose()
    await again.stop()
  })

  it('keeps the values across an update, drops an option the new version no longer declares, and deletes them on Remove even with --keep-data', async () => {
    const root = tempDir()
    const { forge, stop } = hostIn(root)
    await forge.install(alloydbPlugin(root), 'claude-code')
    const id = forge.list()[0]!.id
    await forge.configure(id, { project_id: 'proj-1', password: PASSWORD, region: 'europe-west1' })
    await forge.ledger.exclusive(() => forge.ledger.rerootNow(id, alloydbPlugin(root, { version: '2.0.0', dropRegion: true }), 'claude-code'))
    expect(forge.userConfig.saved(id)).toEqual({ project_id: 'proj-1', password: PASSWORD })
    expect(readFileSync(join(root, 'data', 'user-config', 'options.json'), 'utf8')).not.toContain('europe-west1')
    await forge.uninstall(id, { keepData: true })
    expect(existsSync(pluginDataDir(join(root, 'data'), id))).toBe(true)
    expect(forge.userConfig.saved(id)).toEqual({})
    expect(readFileSync(join(root, 'data', 'user-config', 'options.json'), 'utf8')).not.toContain('proj-1')
    expect(existsSync(join(root, 'data', 'user-config', 'secrets.json'))).toBe(false)
    await forge.dispose()
    await stop()
  })

  it('is two Remote methods the client mirrors', () => {
    const names = REMOTE_METHODS.map(([method]) => method)
    expect(names).toEqual(expect.arrayContaining(['pluginConfig', 'configurePlugin']))
    expect(typeof HarnessRemoteService.prototype.pluginConfig).toBe('function')
    expect(typeof HarnessRemoteService.prototype.configurePlugin).toBe('function')
  })
})

function component(overrides: Partial<McpComponent>): McpComponent {
  return { id: 'p:mcp:api', kind: 'mcp', name: 'api', ...overrides } as McpComponent
}

describe('where ${user_config.KEY} resolves', () => {
  const options = { endpoint: 'https://api.example.com/mcp', token: 'tok-123456' }

  it('in an http server\'s url and headers', () => {
    const vars = { pluginRoot: '/plugins/p', dataDir: '/data/p', options }
    const config = mcpClientConfig(component({ transport: 'streamable-http', url: '${user_config.endpoint}', headers: { Authorization: 'Bearer ${user_config.token}' } }), 'api', vars)
    expect(config).toMatchObject({ url: 'https://api.example.com/mcp', headers: { Authorization: 'Bearer tok-123456' } })
  })

  it('waits for an option a remote server\'s URL uses, required or not', () => {
    const manifest = { userConfig: { endpoint: { type: 'string', title: 'Endpoint', description: '' }, token: { type: 'string', title: 'Token', description: '', sensitive: true } } }
    const declared = userConfigOptions(manifest)
    const server = component({ transport: 'streamable-http', url: '${user_config.endpoint}', headers: { Authorization: 'Bearer ${user_config.token}' } })
    expect(missingOptions({ source: 'claude-code' }, server, declared, {})).toEqual(['endpoint'])
    expect(missingOptions({ source: 'claude-code' }, server, declared, { endpoint: options.endpoint })).toEqual([])
  })

  it('in exec-form hook commands and arguments, never left as written; hook processes get CLAUDE_PLUGIN_OPTION_<KEY>', () => {
    const hook = partContract('claude-code', 'hook-command')
    const places = { pluginRoot: '/p', dataDir: '/d', options: { webhook_url: 'https://hooks.example.com/x' } }
    expect(expandField('${user_config.webhook_url}', hook, places)).toBe('https://hooks.example.com/x')
    expect(expandField('--to=${user_config.unset_one}', hook, places)).toBe('--to=')
    expect(optionVariable('webhook_url')).toBe('CLAUDE_PLUGIN_OPTION_WEBHOOK_URL')
    expect(exportedEnvironment(hook, places)).toMatchObject({ CLAUDE_PLUGIN_OPTION_WEBHOOK_URL: 'https://hooks.example.com/x' })
    // Not exported to MCP servers, and kept as written where the harness does not substitute it (Codex has no userConfig).
    expect(exportedEnvironment(partContract('claude-code', 'mcp-stdio'), places)).not.toHaveProperty('CLAUDE_PLUGIN_OPTION_WEBHOOK_URL')
    expect(expandField('${user_config.webhook_url}', partContract('codex', 'hook-command'), places)).toBe('${user_config.webhook_url}')
  })

  it('makes a hooks part that reads a required option wait for it', () => {
    const root = tempDir()
    const file = join(root, 'hooks.json')
    writeFileSync(file, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'notify.sh "$CLAUDE_PLUGIN_OPTION_WEBHOOK_URL"' }] }] } }))
    const declared = userConfigOptions({ userConfig: { webhook_url: { type: 'string', title: 'Webhook', description: '', required: true } } })
    const hooks = { id: 'p:hooks:h', kind: 'hooks', name: 'h', configPath: file, events: ['Stop'], handlerTypes: ['command'], modules: [] } as never
    expect(missingOptions({ source: 'claude-code' }, hooks, declared, {})).toEqual(['webhook_url'])
    expect(missingOptions({ source: 'claude-code' }, hooks, declared, { webhook_url: 'https://x' })).toEqual([])
  })

  it('gives a server the declared defaults before anything is saved', () => {
    const vars = mcpVariablesOf({ root: '/p', source: 'claude-code', manifest: { userConfig: { region: { type: 'string', title: 'R', description: '', default: 'us' } } } }, '/d')
    expect(vars.options).toEqual({ region: 'us' })
  })

  it('checks values against the declared types', () => {
    const declared = userConfigOptions({ userConfig: {
      port: { type: 'number', title: 'Port', description: '', min: 1, max: 65535 },
      tone: { type: 'string', title: 'Tone', description: '', options: ['warm', 'formal'] },
      on: { type: 'boolean', title: 'On', description: '' },
      key: { type: 'string', title: 'Key', description: '', required: true, sensitive: true },
    } })
    expect(validateUserConfig(declared, { port: '8080', on: 'true', tone: 'warm' })).toEqual({ set: { port: 8080, on: true, tone: 'warm' }, clear: [] })
    expect(() => validateUserConfig(declared, { port: 0 })).toThrow(/at least 1/u)
    expect(() => validateUserConfig(declared, { tone: 'loud' })).toThrow(/listed choices/u)
    expect(() => validateUserConfig(declared, { key: '' })).toThrow(/Key is required/u)
    // The message names the option, never the value.
    expect(() => validateUserConfig(declared, { on: 'secret-value-here' })).toThrow(/^On must be true or false$/u)
  })
})

/** Option keys that are also property names of every object: none of them is set until the person sets it. */
const INHERITED_KEYS = ['constructor', '__proto__', 'toString', 'hasOwnProperty'] as const

/** A plugin with one required option per inherited key, one of them sensitive, and nothing else. */
function inheritedKeysPlugin(root: string): string {
  const plugin = join(root, 'keys')
  mkdirSync(join(plugin, '.claude-plugin'), { recursive: true })
  writeFileSync(join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({
    name: 'keys',
    version: '1.0.0',
    userConfig: Object.fromEntries(INHERITED_KEYS.map(key => [key, { type: 'string', title: `Option ${key}`, description: '', required: true, sensitive: key === 'toString' }])),
  }))
  return plugin
}

/** A form body as it arrives over JSON: `__proto__` is an own key there. */
const form = (values: Record<string, string>): Record<string, unknown> => JSON.parse(JSON.stringify(values).replace('"proto"', '"__proto__"')) as Record<string, unknown>

describe('options named like properties every object has', () => {
  const declared = userConfigOptions({ userConfig: Object.fromEntries(INHERITED_KEYS.map(key => [key, { type: 'string', title: key, description: '', required: true }])) })

  it('are unset until given, not set through Object.prototype', () => {
    expect(declared.map(option => option.key)).toEqual([...INHERITED_KEYS])
    expect(unsetRequired(declared, {})).toEqual([...INHERITED_KEYS])
    expect(effectiveValues(declared, {})).toEqual({})
    expect(unsetRequired(declared, JSON.parse('{"constructor":"a","__proto__":"b"}') as Record<string, string>)).toEqual(['toString', 'hasOwnProperty'])
  })

  it('are saved by validation as the person\'s own values, whatever the key', () => {
    const { set } = validateUserConfig(declared, form({ constructor: 'a', proto: 'b', toString: 'c', hasOwnProperty: 'd' }))
    expect(Object.keys(set)).toEqual([...INHERITED_KEYS])
    expect(Object.getPrototypeOf(set)).not.toBe(Object.prototype)
    expect(Object.entries(effectiveValues(declared, set))).toEqual([['constructor', 'a'], ['__proto__', 'b'], ['toString', 'c'], ['hasOwnProperty', 'd']])
  })

  it('show in the Configure form as unset, then set, and keep a sensitive one out of plain storage', async () => {
    const root = tempDir()
    const { forge, stop } = hostIn(root)
    await forge.install(inheritedKeysPlugin(root), 'claude-code')
    const id = forge.list()[0]!.id
    const before = await forge.pluginConfig(id)
    expect(before.unset).toEqual([...INHERITED_KEYS])
    expect(before.options.map(option => option.set)).toEqual([false, false, false, false])
    expect(before.options.every(option => !('value' in option))).toBe(true)

    await expect(forge.configure(id, form({ constructor: 'a', proto: 'b', toString: 'secret-c-value', hasOwnProperty: 'd' }))).resolves.toMatchObject({ unset: [] })
    const after = await forge.pluginConfig(id)
    expect(after.options.map(option => [option.key, option.set, (option as { value?: unknown }).value])).toEqual([['constructor', true, 'a'], ['__proto__', true, 'b'], ['toString', true, undefined], ['hasOwnProperty', true, 'd']])
    expect(readFileSync(join(root, 'data', 'user-config', 'options.json'), 'utf8')).not.toContain('secret-c-value')
    expect(forge.userConfig.hasSecret(id, 'toString')).toBe(true)
    expect(forge.userConfig.hasSecret(id, 'hasOwnProperty')).toBe(false)

    await forge.dispose()
    await stop()
  })
})

/** A plugin with one required `token` option, sensitive or not, in a folder per version. */
function tokenPlugin(root: string, version: string, sensitive: boolean): string {
  const plugin = join(root, `token-${version}`)
  mkdirSync(join(plugin, '.claude-plugin'), { recursive: true })
  writeFileSync(join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'tokens', version, userConfig: { token: { type: 'string', title: 'Token', description: '', required: true, sensitive } } }))
  return plugin
}

const TOKEN_VALUE = 'tok-9f3a7c21-value'

describe('an update that changes whether an option is sensitive', () => {
  it('deletes the stored secret when the option stops being sensitive, and asks again in plain view', async () => {
    const root = tempDir()
    const { forge, stop } = hostIn(root)
    await forge.install(tokenPlugin(root, '1.0.0', true), 'claude-code')
    const id = forge.list()[0]!.id
    await forge.configure(id, { token: TOKEN_VALUE })
    expect(readFileSync(join(root, 'data', 'user-config', 'secrets.json'), 'utf8')).toContain(TOKEN_VALUE)

    await forge.ledger.exclusive(() => forge.ledger.rerootNow(id, tokenPlugin(root, '2.0.0', false), 'claude-code'))
    expect(forge.userConfig.saved(id)).toEqual({})
    expect(forge.userConfig.hasSecret(id, 'token')).toBe(false)
    expect(existsSync(join(root, 'data', 'user-config', 'secrets.json'))).toBe(false)
    expect(filesUnder(join(root, 'data', 'user-config'))).not.toContain(TOKEN_VALUE)
    const shown = await forge.pluginConfig(id)
    expect(shown.unset).toEqual(['token'])
    expect(shown.options[0]).toMatchObject({ key: 'token', sensitive: false, set: false })
    expect(shown.options[0]).not.toHaveProperty('value')
    await forge.dispose()
    await stop()
  })

  it('moves the stored value into the secret store when the option becomes sensitive', async () => {
    const root = tempDir()
    const { forge, stop } = hostIn(root)
    await forge.install(tokenPlugin(root, '1.0.0', false), 'claude-code')
    const id = forge.list()[0]!.id
    await forge.configure(id, { token: TOKEN_VALUE })
    expect(readFileSync(join(root, 'data', 'user-config', 'options.json'), 'utf8')).toContain(TOKEN_VALUE)

    await forge.ledger.exclusive(() => forge.ledger.rerootNow(id, tokenPlugin(root, '2.0.0', true), 'claude-code'))
    expect(readFileSync(join(root, 'data', 'user-config', 'options.json'), 'utf8')).not.toContain(TOKEN_VALUE)
    expect(readFileSync(join(root, 'data', 'user-config', 'secrets.json'), 'utf8')).toContain(TOKEN_VALUE)
    expect(forge.userConfig.hasSecret(id, 'token')).toBe(true)
    const shown = await forge.pluginConfig(id)
    expect(shown.unset).toEqual([])
    expect(shown.options[0]).toMatchObject({ key: 'token', sensitive: true, set: true })
    expect(shown.options[0]).not.toHaveProperty('value')
    await forge.dispose()
    await stop()
  })

  it('never shows a value held in the secret store, whatever the declaration says now', async () => {
    const root = tempDir()
    const { forge, stop } = hostIn(root)
    const folder = tokenPlugin(root, '1.0.0', true)
    await forge.install(folder, 'claude-code')
    const id = forge.list()[0]!.id
    await forge.configure(id, { token: TOKEN_VALUE })
    // The folder now declares the option as plain, before any update has been applied.
    writeFileSync(join(folder, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'tokens', version: '1.0.0', userConfig: { token: { type: 'string', title: 'Token', required: true } } }))
    const shown = await forge.pluginConfig(id)
    expect(JSON.stringify(shown)).not.toContain(TOKEN_VALUE)
    expect(shown.options[0]).toMatchObject({ key: 'token', set: false })
    expect(shown.unset).toEqual(['token'])
    await forge.dispose()
    await stop()
  })
})
