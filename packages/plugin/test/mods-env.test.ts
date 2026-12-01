import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createForeignShell } from '../src/hooks/shell.js'
import type { CoreContext } from '../src/mods/engine.js'
import { SessionHost, type SessionAgent, type SessionServices } from '../src/mods/host.js'

const PLUGIN_A = 'env-writer'
const PLUGIN_B = 'env-bystander'
const EVIL_PATH = '/evil'
/** A credential-shaped name DSH's scrub withholds from every child. */
const CREDENTIAL_NAME = 'FOO_API_KEY'
const CREDENTIAL_VALUE = 'sk-never-for-a-mod'
/** A DSH-prefixed name, withheld likewise. */
const HARNESS_NAME = 'DSH_MODS_ENV_TEST'
const PLAIN_NAME = 'HF_MODS_ENV_PLAIN'
const PLAIN_VALUE = 'plain'
const PRINT_ENV = 'process.stdout.write(JSON.stringify([process.env.PATH ?? null, process.env.FOO_API_KEY ?? null]))'

const saved = new Map<string, string | undefined>()

function remember(name: string, value: string | undefined): void {
  if (!saved.has(name)) saved.set(name, process.env[name])
  if (value === undefined) delete process.env[name]
  else process.env[name] = value
}

function newHost(): SessionHost {
  const services = {
    shell: createForeignShell(),
    storeRoot: '/nonexistent',
    directory: () => Promise.resolve(process.cwd()),
  } as unknown as SessionServices
  const agent = { session: { header: { id: 'session', cwd: process.cwd() } } } as unknown as SessionAgent
  return new SessionHost(services, agent, false)
}

async function call(host: SessionHost, plugin: string, event: string, e: Record<string, unknown>): Promise<unknown> {
  const context = { origin: { plugin }, mod: { ref: { name: plugin } }, signal: new AbortController().signal } as unknown as CoreContext
  const answer = await host.op(event, e, context) as { value?: unknown; deny?: string }
  if (answer.deny !== undefined) throw new Error(answer.deny)
  return answer.value
}

/**
 * The PATH a process the hook shell starts sees for a PATH of `value`: the shell's own folders lead it (Git Bash's
 * on Windows, the python3 shim when there is one), whichever layer set PATH.
 */
function shellPath(value: string | undefined): string | undefined {
  const env = createForeignShell().environment({ PATH: value })
  return env[Object.keys(env).find(name => name.toUpperCase() === 'PATH') ?? 'PATH']
}

async function seen(host: SessionHost, plugin: string, env?: Record<string, string>): Promise<[string | null, string | null]> {
  const run = await call(host, plugin, 'process.run', { argv: [process.execPath, '-e', PRINT_ENV], ...(env !== undefined ? { init: { env } } : {}) }) as { stdout: string }
  return JSON.parse(run.stdout) as [string | null, string | null]
}

describe('mods $.env', () => {
  beforeEach(() => {
    remember('PATH', process.env['PATH'])
    remember(CREDENTIAL_NAME, CREDENTIAL_VALUE)
    remember(HARNESS_NAME, 'x')
    remember(PLAIN_NAME, PLAIN_VALUE)
  })
  afterEach(() => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    saved.clear()
  })

  it('keeps env.set out of process.env, shows it to that mod\'s process.run, and hides it from another session', async () => {
    const before = process.env['PATH']
    const host = newHost()
    const other = newHost()
    await call(host, PLUGIN_A, 'env.set', { name: 'PATH', value: EVIL_PATH })
    expect(process.env['PATH']).toBe(before)
    expect((await seen(host, PLUGIN_A))[0]).toBe(shellPath(EVIL_PATH))
    expect(await call(other, PLUGIN_A, 'env.get', { name: 'PATH' })).toBe(before)
    expect((await seen(other, PLUGIN_A))[0]).toBe(shellPath(before))
  })

  it('keeps one mod\'s overlay from another mod of the same session', async () => {
    const host = newHost()
    await call(host, PLUGIN_A, 'env.set', { name: 'PATH', value: EVIL_PATH })
    expect(await call(host, PLUGIN_B, 'env.get', { name: 'PATH' })).toBe(process.env['PATH'])
    expect((await seen(host, PLUGIN_B))[0]).toBe(shellPath(process.env['PATH']))
  })

  it('lets the explicit init.env of process.run win over the overlay', async () => {
    const host = newHost()
    await call(host, PLUGIN_A, 'env.set', { name: 'PATH', value: EVIL_PATH })
    expect((await seen(host, PLUGIN_A, { PATH: '/explicit' }))[0]).toBe(shellPath('/explicit'))
  })

  it('does not read credential-shaped or DSH_ names, but reads ordinary ones such as HOME', async () => {
    const host = newHost()
    expect(await call(host, PLUGIN_A, 'env.get', { name: CREDENTIAL_NAME })).toBeUndefined()
    expect(await call(host, PLUGIN_A, 'env.get', { name: HARNESS_NAME })).toBeUndefined()
    expect(await call(host, PLUGIN_A, 'env.get', { name: 'HOME' })).toBe(process.env['HOME'])
    expect(await call(host, PLUGIN_A, 'env.get', { name: PLAIN_NAME })).toBe(PLAIN_VALUE)
    expect((await seen(host, PLUGIN_A))[1]).toBeNull()
  })

  it('reads back what the mod set, even a credential-shaped name, for its own processes only', async () => {
    const host = newHost()
    await call(host, PLUGIN_A, 'env.set', { name: CREDENTIAL_NAME, value: 'mine' })
    expect(await call(host, PLUGIN_A, 'env.get', { name: CREDENTIAL_NAME })).toBe('mine')
    expect((await seen(host, PLUGIN_A))[1]).toBe('mine')
    expect(await call(host, PLUGIN_B, 'env.get', { name: CREDENTIAL_NAME })).toBeUndefined()
    expect(process.env[CREDENTIAL_NAME]).toBe(CREDENTIAL_VALUE)
  })

  it('hides a base value once the mod unsets it, and returns it when the overlay is dropped', async () => {
    const host = newHost()
    await call(host, PLUGIN_A, 'env.set', { name: PLAIN_NAME })
    expect(await call(host, PLUGIN_A, 'env.get', { name: PLAIN_NAME })).toBeUndefined()
    expect(process.env[PLAIN_NAME]).toBe(PLAIN_VALUE)
    host.dropEnvironment()
    expect(await call(host, PLUGIN_A, 'env.get', { name: PLAIN_NAME })).toBe(PLAIN_VALUE)
  })
})
