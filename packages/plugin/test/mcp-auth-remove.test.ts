import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HarnessForge } from '../src/forge/service.js'
import { McpAuthStore } from '../src/mcp/auth.js'

const SERVER_URL = 'https://mcp.draw.io/mcp'

const temporary: string[] = []
afterEach(() => {
  vi.unstubAllEnvs()
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'harness-forge-mcp-auth-'))
  temporary.push(root)
  // Nothing here reads the person's own folders.
  vi.stubEnv('HOME', join(root, 'home'))
  vi.stubEnv('USERPROFILE', join(root, 'home'))
  mkdirSync(join(root, 'home'), { recursive: true })
  return root
}

/** A Claude Code plugin whose one MCP server is the remote `url`. */
function remotePlugin(root: string, name: string, url = SERVER_URL): string {
  const plugin = join(root, name)
  mkdirSync(join(plugin, '.claude-plugin'), { recursive: true })
  writeFileSync(join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ name, version: '1.0.0' }))
  writeFileSync(join(plugin, '.mcp.json'), JSON.stringify({ mcpServers: { [name]: { type: 'http', url } } }))
  return plugin
}

/** The forge with an MCP mounter that connects nothing, and the sign-in store its MCP row keeps. */
function forgeIn(root: string): { forge: HarnessForge; auth: McpAuthStore; files: () => string[] } {
  const forge = new HarnessForge({ get: () => undefined } as never, join(root, 'state.json'), join(root, 'data'))
  forge.registerMounter('mcp', { mount: async ({ component }) => ({ outcome: { componentId: component.id, status: 'mounted', level: 'L1b', evidence: 'source' }, disposer: async () => {} }) })
  const dir = join(root, 'data', 'mcp-auth')
  const auth = new McpAuthStore(dir)
  const files = (): string[] => { try { return readdirSync(dir) } catch { return [] } }
  return { forge, auth, files }
}

function signIn(auth: McpAuthStore, url = SERVER_URL): void {
  auth.provider(url, () => {}).saveTokens({ access_token: 'secret-token', token_type: 'Bearer' })
}

describe('Remove and a plugin\'s MCP sign-in', () => {
  it('deletes the sign-in of a server only that plugin used, and keeps one of another server', async () => {
    const root = tempRoot()
    const { forge, auth, files } = forgeIn(root)
    const report = await forge.install(remotePlugin(root, 'drawio'), 'claude-code')
    signIn(auth)
    signIn(auth, 'https://other.example/mcp')
    expect(files()).toHaveLength(2)
    expect(await forge.uninstall(report.plugin.id)).toBe(true)
    expect(files()).toEqual([expect.stringMatching(/^other\.example-/u)])
    await forge.dispose()
  })

  it('keeps it while another installed plugin uses the same server', async () => {
    const root = tempRoot()
    const { forge, auth, files } = forgeIn(root)
    const report = await forge.install(remotePlugin(root, 'drawio'), 'claude-code')
    await forge.install(remotePlugin(root, 'diagrams'), 'claude-code')
    signIn(auth)
    await forge.uninstall(report.plugin.id)
    expect(files()).toHaveLength(1)
    await forge.dispose()
  })

  it('keeps it while the person\'s own migrated settings use the same server', async () => {
    const root = tempRoot()
    const home = join(root, 'home')
    mkdirSync(join(home, '.claude'), { recursive: true })
    writeFileSync(join(home, '.claude.json'), JSON.stringify({ mcpServers: { drawio: { type: 'http', url: SERVER_URL } } }))
    const { forge, auth, files } = forgeIn(root)
    const own = await forge.install(join(home, '.claude'), 'claude-code')
    expect(own.plugin.id).toBe('claude-code:user')
    const report = await forge.install(remotePlugin(root, 'drawio'), 'claude-code')
    signIn(auth)
    await forge.uninstall(report.plugin.id)
    expect(files()).toHaveLength(1)
    // Once nothing uses it, removing the last one deletes it.
    await forge.uninstall(own.plugin.id)
    expect(files()).toEqual([])
    await forge.dispose()
  })

  it('keeps it while another plugin\'s folder has moved, so which servers it uses is not known', async () => {
    const root = tempRoot()
    const { forge, auth, files } = forgeIn(root)
    const report = await forge.install(remotePlugin(root, 'drawio'), 'claude-code')
    const other = remotePlugin(root, 'diagrams')
    await forge.install(other, 'claude-code')
    renameSync(other, `${other}-moved`)
    signIn(auth)
    await forge.uninstall(report.plugin.id)
    expect(files()).toHaveLength(1)
    await forge.dispose()
  })

  it('keeps it while another plugin\'s MCP config no longer reads', async () => {
    const root = tempRoot()
    const { forge, auth, files } = forgeIn(root)
    const report = await forge.install(remotePlugin(root, 'drawio'), 'claude-code')
    const other = remotePlugin(root, 'diagrams')
    await forge.install(other, 'claude-code')
    writeFileSync(join(other, '.mcp.json'), '{invalid JSON')
    signIn(auth)
    await forge.uninstall(report.plugin.id)
    expect(files()).toHaveLength(1)
    await forge.dispose()
  })

  it('deletes it when every other plugin scans as recorded and none uses that server', async () => {
    const root = tempRoot()
    const { forge, auth, files } = forgeIn(root)
    const report = await forge.install(remotePlugin(root, 'drawio'), 'claude-code')
    await forge.install(remotePlugin(root, 'diagrams', 'https://other.example/mcp'), 'claude-code')
    signIn(auth)
    await forge.uninstall(report.plugin.id)
    expect(files()).toEqual([])
    await forge.dispose()
  })
})
