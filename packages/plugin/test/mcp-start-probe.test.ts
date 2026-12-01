/**
 * The start probe: after a stdio server failed to start, its command is
 * started once more on its own to tell why, only when the server itself ran
 * and ended, once per part and configuration, and never leaving a process
 * behind.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { McpComponent } from '@kirkchinese/harness-forge-core'
import { McpAuthStore } from '../src/mcp/auth.js'
import { mountMcp } from '../src/mcp/mount.js'
import { StartProbes, type ProbeSpawner } from '../src/mcp/startup.js'

const temporary: string[] = []
afterEach(() => {
  for (const root of temporary.splice(0)) rmSync(root, { recursive: true, force: true })
})

function temp(): string {
  const root = mkdtempSync(join(tmpdir(), 'hf-start-probe-'))
  temporary.push(root)
  return root
}

/** A spawner that records each start and answers with a process that exits with code 9 at once. */
function stubSpawner(): { spawner: ProbeSpawner; starts: string[][] } {
  const starts: string[][] = []
  const spawner: ProbeSpawner = (command, args) => {
    starts.push([command, ...args])
    const child = Object.assign(new EventEmitter(), { stderr: new EventEmitter(), pid: undefined, kill: () => true })
    setImmediate(() => child.emit('close', 9, null))
    return child as unknown as ChildProcess
  }
  return { spawner, starts }
}

function server(overrides: Partial<McpComponent> = {}): McpComponent {
  return { id: 'test:mcp:probe', kind: 'mcp', name: 'probe', transport: 'stdio', command: process.execPath, args: ['server.js'], ...overrides } as McpComponent
}

/** A host whose MCP client fails with `error`. */
function failingHost(error: unknown): Record<string, unknown> {
  return {
    get: () => undefined,
    plugin() {
      const failure = Promise.reject(error)
      failure.catch(() => {})
      return Object.assign(failure, { dispose: async () => {} })
    },
  }
}

/** A host whose MCP client reports, with the MCP SDK's code, that the server's connection closed. */
function closingHost(): Record<string, unknown> {
  return failingHost(Object.assign(new Error('Connection closed'), { code: 'CONNECTION_CLOSED' }))
}

/** A host whose capability catalog reports `problem` for the server. */
function catalogHost(problem: string): Record<string, unknown> {
  const catalog = { async addMcpServer() { return async () => {} } }
  const remote = { request: async () => ({ servers: [{ name: 'probe', problem }] }) }
  return { get: (name: string) => name === 'capabilityCatalogServers' ? catalog : name === 'capabilityCatalog' ? remote : undefined }
}

async function mountFails(ctx: Record<string, unknown>, component: McpComponent, root: string, probes: StartProbes): Promise<Error> {
  const vars = { pluginRoot: root, dataDir: join(root, 'data') }
  return mountMcp(ctx as unknown as Context, component, 'probe', vars, { auth: new McpAuthStore(root), onState() {} }, { probes }).then(
    () => { throw new Error('the mount succeeded') },
    (error: unknown) => error as Error,
  )
}

describe('when the server is started again', () => {
  it('not when the host cannot mount it (no MCP client), before anything is spawned', async () => {
    const { spawner, starts } = stubSpawner()
    const error = await mountFails({ get: () => undefined }, server(), temp(), new StartProbes({ spawner }))
    expect(error.message).toBeTruthy()
    expect(starts).toEqual([])
  })

  it('not when the capability catalog refuses it before starting it', async () => {
    const { spawner, starts } = stubSpawner()
    const catalog = { async addMcpServer() { throw new Error('catalog refused the server') } }
    const ctx = { get: (name: string) => name === 'capabilityCatalogServers' ? catalog : undefined }
    const error = await mountFails(ctx, server(), temp(), new StartProbes({ spawner }))
    expect(error.message).toMatch(/catalog refused/u)
    expect(starts).toEqual([])
  })

  it('not when it did not become ready in time: it was still running, which a second start would only repeat', async () => {
    const { spawner, starts } = stubSpawner()
    const ctx = { get: () => undefined, plugin: () => Object.assign(new Promise(() => {}), { dispose: async () => {} }) }
    const error = await mountFails(ctx, server({ startupTimeoutMs: 50 }), temp(), new StartProbes({ spawner }))
    expect(error.message).toMatch(/did not become ready/u)
    expect(starts).toEqual([])
  })

  it('when the catalog says its connection closed', async () => {
    const { spawner, starts } = stubSpawner()
    const catalog = { async addMcpServer() { return async () => {} } }
    const remote = { request: async () => ({ servers: [{ name: 'probe', problem: 'discovery failed: Connection closed' }] }) }
    const ctx = { get: (name: string) => name === 'capabilityCatalogServers' ? catalog : name === 'capabilityCatalog' ? remote : undefined }
    const error = await mountFails(ctx, server(), temp(), new StartProbes({ spawner }))
    expect(error.message).toMatch(/Connection closed.*exited with code 9/su)
    expect(starts).toHaveLength(1)
  })

  it('not when the catalog refuses it with an error from its own state file', async () => {
    const { spawner, starts } = stubSpawner()
    const catalog = { async addMcpServer() { throw Object.assign(new Error('EACCES: permission denied, open \'/state/toggles.json\''), { code: 'EACCES', syscall: 'open', path: '/state/toggles.json' }) } }
    const ctx = { get: (name: string) => name === 'capabilityCatalogServers' ? catalog : undefined }
    const error = await mountFails(ctx, server(), temp(), new StartProbes({ spawner }))
    expect(error.message).toMatch(/EACCES/u)
    expect(starts).toEqual([])
  })

  it('not when the catalog discovered the server but could not write its cache', async () => {
    const { spawner, starts } = stubSpawner()
    const catalog = { async addMcpServer() { return async () => {} } }
    const problem = 'discovery failed: EACCES: permission denied, open \'/state/mcp-probe.json.1.tmp\''
    const remote = { request: async () => ({ servers: [{ name: 'probe', problem }] }) }
    const ctx = { get: (name: string) => name === 'capabilityCatalogServers' ? catalog : name === 'capabilityCatalog' ? remote : undefined }
    const error = await mountFails(ctx, server(), temp(), new StartProbes({ spawner }))
    expect(error.message).toMatch(/EACCES/u)
    expect(starts).toEqual([])
  })

  it('never for a spawn error, whatever program it names: the check before the mount explains those', async () => {
    const { spawner, starts } = stubSpawner()
    const program = process.execPath
    const spawnError = (path: string): Error => Object.assign(new Error(`spawn ${path} EACCES`), { code: 'EACCES', errno: -13, syscall: `spawn ${path}`, path, spawnargs: ['server.js'] })
    // Another program, the server's own (absolute, relative, same name), and the catalog's text of one.
    for (const path of ['/usr/lib/host-helper', program, 'node', '/alternate/node']) {
      await mountFails(failingHost(spawnError(path)), server(), temp(), new StartProbes({ spawner }))
      const catalog = { async addMcpServer() { throw spawnError(path) } }
      await mountFails({ get: (name: string) => name === 'capabilityCatalogServers' ? catalog : undefined }, server({ command: 'node' }), temp(), new StartProbes({ spawner }))
    }
    await mountFails(catalogHost(`discovery failed: spawn ${program} EACCES`), server(), temp(), new StartProbes({ spawner }))
    expect(starts).toEqual([])
  })

  it('not when "Connection closed" is only part of another message, or has no code', async () => {
    const { spawner, starts } = stubSpawner()
    await mountFails(failingHost(new Error('host said Connection closed unexpectedly')), server(), temp(), new StartProbes({ spawner }))
    await mountFails(failingHost(new Error('MCP error -32000: Connection closed')), server(), temp(), new StartProbes({ spawner }))
    await mountFails(failingHost(new Error('Connection closed')), server(), temp(), new StartProbes({ spawner }))
    await mountFails(catalogHost('discovery failed: host said Connection closed unexpectedly'), server(), temp(), new StartProbes({ spawner }))
    await mountFails(catalogHost('discovery failed: Connection closed, then EACCES'), server(), temp(), new StartProbes({ spawner }))
    // Only the catalog's exact words: not with a space after them, nor in other case.
    await mountFails(catalogHost('discovery failed: Connection closed '), server(), temp(), new StartProbes({ spawner }))
    await mountFails(catalogHost('discovery failed: connection closed'), server(), temp(), new StartProbes({ spawner }))
    expect(starts).toEqual([])
  })

  it('not for a server program that is missing: the check before the mount names it', async () => {
    const { spawner, starts } = stubSpawner()
    const root = temp()
    const missing = join(root, 'no-such-server')
    const error = await mountFails(closingHost(), server({ command: missing }), root, new StartProbes({ spawner }))
    expect(error.message).toMatch(/not installed or not on PATH/u)
    expect(starts).toEqual([])
  })

  it('when the MCP SDK reports the transport closed after the start', async () => {
    const { spawner, starts } = stubSpawner()
    const ctx = {
      get: () => undefined,
      plugin() {
        const closed = Object.assign(new Error('Connection closed'), { code: 'CONNECTION_CLOSED' })
        const failure = Promise.reject(new Error('mcp-client(probe): initial connection or tool synchronization failed', { cause: closed }))
        failure.catch(() => {})
        return Object.assign(failure, { dispose: async () => {} })
      },
    }
    const error = await mountFails(ctx, server(), temp(), new StartProbes({ spawner }))
    expect(error.message).toMatch(/exited with code 9/u)
    expect(starts).toHaveLength(1)
  })

  it('a Retry allows one more start across configurations, not one per configuration', async () => {
    const { spawner, starts } = stubSpawner()
    const probes = new StartProbes({ spawner })
    const root = temp()
    await mountFails(closingHost(), server({ args: ['a.js'] }), root, probes)
    await mountFails(closingHost(), server({ args: ['b.js'] }), root, probes)
    probes.forget('test:mcp:probe')
    await mountFails(closingHost(), server({ args: ['b.js'] }), root, probes)
    await mountFails(closingHost(), server({ args: ['a.js'] }), root, probes)
    expect(starts).toHaveLength(3)
  })

  it('once per part and configuration, and once more after a Retry', async () => {
    const { spawner, starts } = stubSpawner()
    const probes = new StartProbes({ spawner })
    const root = temp()
    expect((await mountFails(closingHost(), server(), root, probes)).message).toMatch(/exited with code 9/u)
    expect((await mountFails(closingHost(), server(), root, probes)).message).not.toMatch(/exited with code 9/u)
    expect(starts).toHaveLength(1)
    // Another configuration of the same part is another server.
    await mountFails(closingHost(), server({ args: ['other.js'] }), root, probes)
    expect(starts).toHaveLength(2)
    probes.forget('test:mcp:probe')
    await mountFails(closingHost(), server(), root, probes)
    expect(starts).toHaveLength(3)
    await mountFails(closingHost(), server(), root, probes)
    expect(starts).toHaveLength(3)
  })
})

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function gone(pid: number): Promise<boolean> {
  for (let attempt = 0; attempt < 100 && alive(pid); attempt++) await new Promise(resolve => setTimeout(resolve, 20))
  return !alive(pid)
}

// The stubs are shell scripts; Windows ends the tree with `taskkill /T /F`.
describe.skipIf(process.platform === 'win32')('the process tree', () => {
  function script(root: string, body: string): string {
    const path = join(root, 'server.sh')
    writeFileSync(path, `#!/bin/sh\n${body}\n`)
    chmodSync(path, 0o755)
    return path
  }

  it('is ended whole when the server keeps running', async () => {
    const root = temp()
    const program = script(root, `sleep 60 </dev/null >/dev/null 2>&1 &\necho $! > "${join(root, 'grandchild')}"\necho $$ > "${join(root, 'child')}"\nexec sleep 60`)
    const said = await new StartProbes({ spawner: spawn, timeoutMs: 500 }).run({ cwd: root, args: [], env: {} }, program)
    expect(said).toMatch(/still running/u)
    expect(await gone(Number(readFileSync(join(root, 'child'), 'utf8')))).toBe(true)
    expect(await gone(Number(readFileSync(join(root, 'grandchild'), 'utf8')))).toBe(true)
  })

  it('is ended whole when the server exits and leaves a process behind', async () => {
    const root = temp()
    const program = script(root, `sleep 60 </dev/null >/dev/null 2>&1 &\necho $! > "${join(root, 'grandchild')}"\nexit 2`)
    const said = await new StartProbes({ spawner: spawn, timeoutMs: 10_000 }).run({ cwd: root, args: [], env: {} }, program)
    expect(said).toMatch(/exited with code 2/u)
    expect(existsSync(join(root, 'grandchild'))).toBe(true)
    expect(await gone(Number(readFileSync(join(root, 'grandchild'), 'utf8')))).toBe(true)
  })
})
