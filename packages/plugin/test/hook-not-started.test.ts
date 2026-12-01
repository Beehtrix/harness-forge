import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { planPlugin, scanPlugin } from '@kirkchinese/harness-forge-core'
import { mountKindOf } from '../src/forge/contract.js'

const roots: string[] = []
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }) })

function hooksPlugin(manifest: object): ReturnType<typeof scanPlugin>['plugin'] {
  const root = mkdtempSync(join(tmpdir(), 'hf-hook-not-started-'))
  roots.push(root)
  mkdirSync(join(root, '.claude-plugin'), { recursive: true })
  mkdirSync(join(root, 'hooks'), { recursive: true })
  writeFileSync(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify(manifest))
  writeFileSync(join(root, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node', args: ['run.js', '${user_config.token}'] }] }] } }))
  return scanPlugin(root, { source: 'claude-code' }).plugin
}

describe('mounting hooks that use an undeclared ${user_config.KEY}', () => {
  const mountOf = (plugin: ReturnType<typeof hooksPlugin>): ReturnType<typeof mountKindOf> => {
    const action = planPlugin(plugin).actions.find(item => item.kind === 'mount-hooks')!
    return mountKindOf(action, plugin.components.find(component => component.id === action.componentId)!)
  }

  it('leaves them unmounted, with the reason, as it does an MCP server', () => {
    expect(mountOf(hooksPlugin({ name: 'p' }))).toEqual({ skipped: expect.stringContaining('${user_config.token}') })
  })

  it('mounts them when the option is declared', () => {
    expect(mountOf(hooksPlugin({ name: 'p', userConfig: { token: { type: 'string', title: 'T', description: 'T' } } }))).toBe('hooks')
  })
})
