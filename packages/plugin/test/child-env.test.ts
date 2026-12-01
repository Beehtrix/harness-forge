/**
 * Plugin processes start from DSH's scrubbed environment: no credential-shaped
 * name (KEY, PASSWORD, SECRET, TOKEN) and no `DSH_*` name reaches them unless a
 * layer names it explicitly.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { McpComponent } from '@kirkchinese/harness-forge-core'
import { childBaseEnv, childEnvSource } from '../src/shared/child-env.js'
import { createForeignShell } from '../src/hooks/shell.js'
import { renderBody } from '../src/shared/render.js'
import { McpAuthStore } from '../src/mcp/auth.js'
import { mountMcp } from '../src/mcp/mount.js'
import { StartProbes } from '../src/mcp/startup.js'

const LEAKS = { FOO_API_KEY: 'leak-foo', DSH_TOKEN: 'leak-dsh', GITHUB_TOKEN: 'leak-github', dsh_lower: 'leak-lower', MY_PASSWORD: 'leak-pass' }
const temporary: string[] = []

beforeEach(() => {
  for (const [name, value] of Object.entries(LEAKS)) vi.stubEnv(name, value)
})
afterEach(() => {
  vi.unstubAllEnvs()
  for (const root of temporary.splice(0)) rmSync(root, { recursive: true, force: true })
})

function temp(): string {
  const root = mkdtempSync(join(tmpdir(), 'hf-child-env-'))
  temporary.push(root)
  return root
}

/** A Node program that writes its environment to `out` and exits with `code`. */
function envDumper(root: string, code = 0): string {
  const script = join(root, 'dump-env.cjs')
  writeFileSync(script, `require('node:fs').writeFileSync(process.argv[2], JSON.stringify(process.env)); process.exit(${String(code)})\n`)
  return script
}

function leaked(env: Record<string, unknown>): string[] {
  return Object.keys(LEAKS).filter(name => Object.keys(env).some(key => key.toUpperCase() === name.toUpperCase()))
}

describe('childBaseEnv', () => {
  it('is DSH\'s own scrub, which drops credential-shaped and DSH_* names and keeps the rest', () => {
    // DSH's MCP client is installed beside Harness Forge in this workspace, and with it dsh-subprocess.
    expect(childEnvSource()).toBe('dsh')
    const env = childBaseEnv()
    expect(leaked(env)).toEqual([])
    expect(env['PATH'] ?? env['Path']).toBeTruthy()
  })
})

describe('plugin processes', () => {
  it('a hook command does not see credentials, and does see what a layer names', async () => {
    const root = temp()
    const out = join(root, 'env.json')
    const outcome = await createForeignShell().runExec(process.execPath, [envDumper(root), out], { cwd: root, env: { CLAUDE_PLUGIN_OPTION_API_KEY: 'given' } })
    expect(outcome.exitCode).toBe(0)
    const env = JSON.parse(readFileSync(out, 'utf8')) as Record<string, string>
    expect(leaked(env)).toEqual([])
    expect(env['CLAUDE_PLUGIN_OPTION_API_KEY']).toBe('given')
  })

  it.skipIf(createForeignShell().bash === undefined)('a command\'s ! line does not see credentials', async () => {
    const rendered = await renderBody('Seen: !`echo "[$FOO_API_KEY][$DSH_TOKEN][$GITHUB_TOKEN]"`', { rawArguments: '', argumentNames: [], cwd: temp(), shell: createForeignShell() })
    expect(rendered.text).toContain('Seen: [][][]')
  })

  it('an MCP server started again on its own gets the client\'s environment: scrubbed, with its declared ${GITHUB_TOKEN}', async () => {
    const root = temp()
    const out = join(root, 'env.json')
    const ctx = {
      get: () => undefined,
      plugin() {
        const failure = Promise.reject(Object.assign(new Error('Connection closed'), { code: 'CONNECTION_CLOSED' }))
        failure.catch(() => {})
        return Object.assign(failure, { dispose: async () => {} })
      },
    }
    const server = { id: 'test:mcp:env', kind: 'mcp', name: 'env', transport: 'stdio', command: process.execPath, args: [envDumper(root, 3), out], env: { GITHUB_TOKEN: '${GITHUB_TOKEN}' } } as McpComponent
    const error = await mountMcp(ctx as unknown as Context, server, 'env', { pluginRoot: root, dataDir: join(root, 'data') }, { auth: new McpAuthStore(root), onState() {} }, { probes: new StartProbes() })
      .catch((caught: unknown) => caught as Error)
    expect(error.message).toMatch(/exited with code 3/u)
    const env = JSON.parse(readFileSync(out, 'utf8')) as Record<string, string>
    expect(leaked(env)).toEqual(['GITHUB_TOKEN'])
    expect(env['GITHUB_TOKEN']).toBe('leak-github')
  })
})
