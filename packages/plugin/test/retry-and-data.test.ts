import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HarnessForge } from '../src/forge/service.js'
import { Workbench } from '../src/workbench/workbench.js'
import { HarnessRemoteService, REMOTE_METHODS } from '../src/workbench/remote.js'
import { pluginDataDir } from '../src/shared/plugin-environment.js'

const temporary: string[] = []
afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A Claude Code plugin with one MCP server, in a folder of its own. */
function claudePlugin(): { root: string; plugin: string } {
  const root = mkdtempSync(join(tmpdir(), 'harness-forge-retry-'))
  temporary.push(root)
  const plugin = join(root, 'plugin')
  mkdirSync(join(plugin, '.claude-plugin'), { recursive: true })
  writeFileSync(join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'demo', version: '1.0.0' }))
  writeFileSync(join(plugin, '.mcp.json'), JSON.stringify({ mcpServers: { db: { command: 'node', args: ['server.js'] } } }))
  return { root, plugin }
}

function forgeIn(root: string): HarnessForge {
  return new HarnessForge({ get: () => undefined } as never, join(root, 'state.json'), join(root, 'data'))
}

describe('Retry', () => {
  it('mounts a part that failed to start again through the same path, without restarting', async () => {
    const { root, plugin } = claudePlugin()
    const forge = forgeIn(root)
    let fail = true
    let tried = 0
    forge.registerMounter('mcp', {
      mount: async ({ component }) => {
        tried++
        if (fail) throw new Error('discovery failed: Connection closed; started again on its own, it exited with code 254')
        return { outcome: { componentId: component.id, status: 'mounted', level: 'L1b', evidence: 'source' }, disposer: async () => {} }
      },
    })
    await forge.install(plugin, 'claude-code')
    await forge.ready()
    const id = forge.list()[0]!.id
    const componentId = forge.list()[0]!.outcomes!.find(item => item.componentId.endsWith(':mcp:db'))!.componentId
    // Diagnostics name the part and offer Retry.
    const failed = (new Workbench(forge).diagnostics()['failedMounts'] as Array<Record<string, unknown>>)[0]
    expect(failed).toMatchObject({ componentId, retryable: true, error: expect.stringMatching(/exited with code 254/u) })
    // Still failing: the new reason is recorded.
    await expect(forge.retryPart(id, componentId)).resolves.toMatchObject({ status: 'failed' })
    expect(tried).toBe(2)
    fail = false
    await expect(forge.retryPart(id, componentId)).resolves.toMatchObject({ status: 'mounted' })
    expect(tried).toBe(3)
    // Mounted: nothing to retry, and diagnostics no longer list it.
    await expect(forge.retryPart(id, componentId)).rejects.toThrow(/nothing to retry/u)
    expect(new Workbench(forge).diagnostics()['failedMounts']).toEqual([])
    await forge.dispose()
  })

  it('mounts only that part: a running sibling is not disposed and another failed part is not tried again', async () => {
    const { root, plugin } = claudePlugin()
    writeFileSync(join(plugin, '.mcp.json'), JSON.stringify({ mcpServers: { db: { command: 'node' }, cache: { command: 'node' }, web: { command: 'node' } } }))
    const forge = forgeIn(root)
    const tried: Record<string, number> = { db: 0, cache: 0, web: 0 }
    let disposed = 0
    let dbFails = true
    forge.registerMounter('mcp', {
      mount: async ({ component }) => {
        const name = component.id.split(':').pop()!
        tried[name]!++
        if (name === 'cache' || (name === 'db' && dbFails)) throw new Error(`${name} exited with code 1`)
        return { outcome: { componentId: component.id, status: 'mounted', level: 'L1b', evidence: 'source' }, disposer: async () => { disposed++ } }
      },
    })
    await forge.install(plugin, 'claude-code')
    await forge.ready()
    const id = forge.list()[0]!.id
    const outcomeOf = (name: string) => forge.list()[0]!.outcomes!.find(item => item.componentId.endsWith(`:mcp:${name}`))!
    expect(tried).toEqual({ db: 1, cache: 1, web: 1 })
    dbFails = false
    await expect(forge.retryPart(id, outcomeOf('db').componentId)).resolves.toMatchObject({ status: 'mounted' })
    expect(tried).toEqual({ db: 2, cache: 1, web: 1 })
    expect(disposed).toBe(0)
    expect(outcomeOf('cache').status).toBe('failed')
    expect(outcomeOf('web').status).toBe('mounted')
    await forge.dispose()
  })

  it('keeps a switched-off part off', async () => {
    const { root, plugin } = claudePlugin()
    const forge = forgeIn(root)
    forge.registerMounter('mcp', { mount: async () => { throw new Error('broken') } })
    await forge.install(plugin, 'claude-code')
    const id = forge.list()[0]!.id
    const componentId = forge.list()[0]!.outcomes!.find(item => item.componentId.endsWith(':mcp:db'))!.componentId
    await forge.setPartEnabled(id, componentId, false)
    await expect(forge.retryPart(id, componentId)).rejects.toThrow(/nothing to retry/u)
    await forge.dispose()
  })

  it('is a Remote method the client mirrors', () => {
    const names = REMOTE_METHODS.map(([method]) => method)
    expect(names).toContain('retryPart')
    expect(names).toContain('pluginData')
    expect(typeof HarnessRemoteService.prototype.retryPart).toBe('function')
    expect(typeof HarnessRemoteService.prototype.pluginData).toBe('function')
  })
})

describe('Remove and the data directory', () => {
  it('deletes the plugin\'s data by default, as Claude Code\'s uninstall does, and keeps it when asked', async () => {
    for (const keepData of [false, true]) {
      const { root, plugin } = claudePlugin()
      const forge = forgeIn(root)
      forge.registerMounter('mcp', { mount: async ({ component }) => ({ outcome: { componentId: component.id, status: 'mounted', level: 'L1b', evidence: 'source' }, disposer: async () => {} }) })
      await forge.install(plugin, 'claude-code')
      const id = forge.list()[0]!.id
      const data = pluginDataDir(join(root, 'data'), id)
      mkdirSync(data, { recursive: true })
      writeFileSync(join(data, 'cache.bin'), Buffer.alloc(2048))
      expect(forge.pluginData(id)).toMatchObject({ path: data, exists: true, bytes: 2048, partial: false })
      await forge.uninstall(id, { keepData })
      expect(existsSync(data)).toBe(keepData)
      await forge.dispose()
    }
  })

  it('keeps it across an update: the new copy keeps the plugin\'s id', async () => {
    const { root, plugin } = claudePlugin()
    const forge = forgeIn(root)
    await forge.install(plugin, 'claude-code')
    const id = forge.list()[0]!.id
    const data = pluginDataDir(join(root, 'data'), id)
    mkdirSync(data, { recursive: true })
    const next = join(root, 'next')
    mkdirSync(join(next, '.claude-plugin'), { recursive: true })
    writeFileSync(join(next, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'demo', version: '1.1.0' }))
    writeFileSync(join(next, '.mcp.json'), JSON.stringify({ mcpServers: { db: { command: 'node', args: ['server.js'] } } }))
    await forge.ledger.exclusive(() => forge.ledger.rerootNow(id, next, 'claude-code'))
    expect(forge.list()[0]?.id).toBe(id)
    expect(existsSync(data)).toBe(true)
    await forge.dispose()
  })
})
