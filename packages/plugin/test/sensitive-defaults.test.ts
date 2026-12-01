/**
 * A sensitive option's manifest default is a secret like a saved value: the Configure form never gets it, and a
 * message that quotes it is redacted wherever Harness Forge shows it.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { HarnessForge } from '../src/forge/service.js'
import { Workbench } from '../src/workbench/workbench.js'

const SENSITIVE_DEFAULT = 'SYNTHETIC-DEFAULT-7c1e'
const PLAIN_DEFAULT = 'eu-west'

const temporary: string[] = []
const forges: HarnessForge[] = []
afterEach(async () => {
  for (const forge of forges.splice(0)) await forge.dispose()
  for (const root of temporary.splice(0)) rmSync(root, { recursive: true, force: true })
})

function setup(mcp: boolean): { forge: HarnessForge; plugin: string } {
  const root = mkdtempSync(join(tmpdir(), 'hf-sensitive-default-'))
  temporary.push(root)
  const plugin = join(root, 'plugin')
  mkdirSync(join(plugin, '.claude-plugin'), { recursive: true })
  writeFileSync(join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({
    name: 'defaults',
    userConfig: {
      token: { type: 'string', title: 'Token', description: 'API token', sensitive: true, default: SENSITIVE_DEFAULT },
      region: { type: 'string', title: 'Region', description: 'Region', default: PLAIN_DEFAULT },
    },
  }))
  if (mcp) writeFileSync(join(plugin, '.mcp.json'), JSON.stringify({ mcpServers: { db: { command: 'node', env: { TOKEN: '${user_config.token}' } } } }))
  const forge = new HarnessForge({ get: () => undefined } as unknown as Context, join(root, 'state.json'), join(root, 'data'))
  forges.push(forge)
  return { forge, plugin }
}

it('Configure gets whether a sensitive option has a default, never the default', async () => {
  const { forge, plugin } = setup(false)
  await forge.install(plugin, 'claude-code')
  const shown = await forge.pluginConfig(forge.list()[0]!.id)
  expect(JSON.stringify(shown)).not.toContain(SENSITIVE_DEFAULT)
  const token = shown.options.find(option => option.key === 'token')!
  expect(token).toMatchObject({ set: false, hasDefault: true })
  expect(token).not.toHaveProperty('default')
  // A non-sensitive default is shown as before.
  expect(shown.options.find(option => option.key === 'region')).toMatchObject({ default: PLAIN_DEFAULT })
})

it('a server error quoting a sensitive default is redacted in Diagnostics, faults and the overview', async () => {
  const { forge, plugin } = setup(true)
  forge.registerMounter('mcp', { async mount({ userConfig }) { throw new Error(`failed with ${String(userConfig?.['token'])}`) } })
  await forge.install(plugin, 'claude-code')
  const workbench = new Workbench(forge)
  const shown = JSON.stringify([workbench.diagnostics(), await workbench.overview(), forge.faults()])
  expect(shown).toContain('failed with')
  expect(shown).not.toContain(SENSITIVE_DEFAULT)
})
