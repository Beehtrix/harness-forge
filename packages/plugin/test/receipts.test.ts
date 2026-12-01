import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Receipt } from '@kirkchinese/harness-forge-core'
import { HarnessForge } from '../src/forge/service.js'
import { readReceipt, writeReceipt } from '../src/forge/receipts.js'
import { readState } from '../src/forge/state.js'

const temporary: string[] = []
afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A Claude Code plugin with two MCP servers, in a folder of its own. */
function claudePlugin(name = 'demo'): { root: string; plugin: string } {
  const root = mkdtempSync(join(tmpdir(), 'harness-forge-receipts-'))
  temporary.push(root)
  const plugin = join(root, name)
  mkdirSync(join(plugin, '.claude-plugin'), { recursive: true })
  writeFileSync(join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ name, version: '1.0.0' }))
  writeFileSync(join(plugin, '.mcp.json'), JSON.stringify({ mcpServers: { db: { command: 'node' }, web: { command: 'node' } } }))
  return { root, plugin }
}

function forgeIn(root: string): HarnessForge {
  const forge = new HarnessForge({ get: () => undefined } as never, join(root, 'state.json'), join(root, 'data'))
  forge.registerMounter('mcp', { mount: async ({ component }) => ({ outcome: { componentId: component.id, status: 'mounted', level: 'L1b', evidence: 'source' }, disposer: async () => {} }) })
  return forge
}

function receiptsIn(root: string): Receipt[] {
  const dir = join(root, 'receipts')
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter(file => file.endsWith('.json')).map(file => JSON.parse(readFileSync(join(dir, file), 'utf8')) as Receipt)
}

describe('receipts of a removed plugin', () => {
  it('are marked removed, and nothing brings the plugin back from them: not undo, not a restart, not a new install', async () => {
    const { root, plugin } = claudePlugin()
    const forge = forgeIn(root)
    const first = await forge.install(plugin, 'claude-code')
    const id = first.plugin.id
    const db = forge.list()[0]!.outcomes!.find(outcome => outcome.componentId.endsWith(':mcp:db'))!.componentId
    await forge.setPartEnabled(id, db, false)
    await forge.setPartEnabled(id, db, true)
    expect(receiptsIn(root).filter(receipt => receipt.status === 'applied').length).toBeGreaterThan(1)
    expect(await forge.uninstall(id)).toBe(true)

    // Nothing of it reads as live.
    const after = receiptsIn(root)
    expect(after.length).toBeGreaterThan(1)
    expect(after.every(receipt => receipt.pluginId === id && receipt.status === 'removed')).toBe(true)
    // Undo answers none of them, and restarting restores nothing.
    expect(await forge.undo(first.receipt.id)).toBe(false)
    await forge.dispose()
    const restarted = forgeIn(root)
    await restarted.start()
    expect(restarted.list()).toEqual([])
    // Installed again, it starts a record of its own: the old receipts are not its to undo.
    await restarted.install(plugin, 'claude-code')
    expect(restarted.list()[0]!.receipts).not.toContain(first.receipt.id)
    expect(await restarted.undo(first.receipt.id)).toBe(false)
    expect(restarted.list()).toHaveLength(1)
    await restarted.dispose()
  })

  it('a disposal (DSH closing) leaves them as they are', async () => {
    const { root, plugin } = claudePlugin()
    const forge = forgeIn(root)
    await forge.install(plugin, 'claude-code')
    await forge.dispose()
    expect(receiptsIn(root).map(receipt => receipt.status)).toEqual(['applied'])
  })
})

const DAY_MS = 86_400_000

/** What a receipt that mounted nothing achieved. */
const NOTHING: Receipt['achieved'] = { discovery: 'L0', assets: 'L0', declarativeRuntime: 'L0', codeRuntime: 'L0', interaction: 'L0' }

describe('pruning receipts', () => {
  it('keeps what undo needs and the recent ones, bounded per plugin, out of 500', async () => {
    const { root, plugin } = claudePlugin()
    const forge = forgeIn(root)
    const installed = await forge.install(plugin, 'claude-code')
    const id = installed.plugin.id
    const record = forge.list()[0]!
    const actions = installed.receipt.actions
    const dbAction = actions.find(action => action.actionId.endsWith(':mcp:db'))!
    const dir = join(root, 'receipts')
    const now = Date.now()
    // 250 old receipts of the installed plugin (the oldest applied both servers), then the install, then 250 of a removed plugin.
    const synthetic: Receipt[] = []
    for (let index = 0; index < 250; index++) {
      const at = new Date(now - (300 - index) * DAY_MS).toISOString()
      synthetic.push({ ...installed.receipt, id: `old-${String(index)}`, startedAt: at, finishedAt: at, actions: index === 0 ? actions : actions.map(action => ({ ...action, status: 'skipped' as const })) })
    }
    for (let index = 0; index < 250; index++) {
      const at = new Date(now - (index % 20) * 3_600_000 - (index < 200 ? 30 * DAY_MS : 0)).toISOString()
      synthetic.push({ ...installed.receipt, id: `gone-${String(index)}`, pluginId: 'claude-code:gone', status: 'removed', startedAt: at, finishedAt: at })
    }
    for (const receipt of synthetic) writeReceipt(receipt, dir)
    // The installed plugin lists its old receipts before the install's own, as applies append them.
    const live = forge.ledger.live.get(id)!
    live.record = { ...live.record, receipts: [...synthetic.filter(receipt => receipt.pluginId === id).map(receipt => receipt.id), ...record.receipts ?? []] }
    // The newest receipt to apply db is this toggle's.
    const db = live.plan!.actions.find(action => action.id === dbAction.actionId)!.componentId!
    await forge.setPartEnabled(id, db, false)
    await forge.setPartEnabled(id, db, true)
    const toggledOn = forge.list()[0]!.receipts!.at(-1)!
    expect(readdirSync(dir)).toHaveLength(502)

    await forge.ledger.exclusive(() => forge.ledger.pruneReceiptsNow(now))
    const left = receiptsIn(root)
    const mine = left.filter(receipt => receipt.pluginId === id).map(receipt => receipt.id)
    const gone = left.filter(receipt => receipt.pluginId === 'claude-code:gone')
    // Undo still has what it needs: the newest receipt that applied each part, and the plugin's latest.
    expect(mine).toContain(installed.receipt.id)
    expect(mine).toContain(toggledOn)
    // The oldest synthetic receipt applied web, but a newer one (the install) did too: it goes.
    expect(mine).not.toContain('old-0')
    expect(mine.filter(receipt => receipt.startsWith('old-'))).toEqual([])
    // A removed plugin's: only recent ones, at most the cap.
    expect(gone.length).toBeGreaterThan(0)
    expect(gone.length).toBeLessThanOrEqual(20)
    expect(gone.every(receipt => Date.parse(receipt.startedAt) > now - 7 * DAY_MS)).toBe(true)
    // The ledger lists only receipts that are still there, and undo works on the kept one.
    const listed = readState(join(root, 'state.json')).plugins[0]!.receipts!
    expect(listed.every(receipt => mine.includes(receipt))).toBe(true)
    expect(listed).toContain(toggledOn)
    expect(await forge.undo(toggledOn)).toBe(true)
    await forge.dispose()
  })

  it('deletes only a file named after the receipt it holds: a stale backup of today\'s receipt leaves both as they are', async () => {
    const root = mkdtempSync(join(tmpdir(), 'harness-forge-receipts-'))
    temporary.push(root)
    const dir = join(root, 'receipts')
    const forge = forgeIn(root)
    const receipt: Receipt = { id: 'original', planId: 'p', pluginId: 'claude-code:old', root, status: 'removed', startedAt: new Date().toISOString(), actions: [], components: [], achieved: NOTHING }
    writeReceipt(receipt, dir)
    writeFileSync(join(dir, 'old-backup.json'), JSON.stringify({ ...receipt, startedAt: '2000-01-01' }))
    expect(await forge.ledger.exclusive(() => forge.ledger.pruneReceiptsNow())).toEqual([])
    expect(readdirSync(dir).sort()).toEqual(['old-backup.json', 'original.json'])
    await forge.dispose()
  })

  it('keeps a receipt that lacks a field the format requires, or does not parse, however old', async () => {
    const root = mkdtempSync(join(tmpdir(), 'harness-forge-receipts-'))
    temporary.push(root)
    const dir = join(root, 'receipts')
    mkdirSync(dir, { recursive: true })
    const forge = forgeIn(root)
    const complete: Receipt = { id: 'complete', planId: 'p', pluginId: 'claude-code:old', root, status: 'removed', startedAt: '2000-01-01T00:00:00.000Z', actions: [], components: [], achieved: NOTHING }
    writeReceipt(complete, dir)
    writeFileSync(join(dir, 'incomplete.json'), JSON.stringify({ id: 'incomplete', pluginId: 'claude-code:old' }))
    writeFileSync(join(dir, 'undated.json'), JSON.stringify({ ...complete, id: 'undated', startedAt: 'yesterday' }))
    writeFileSync(join(dir, 'broken.json'), '{')
    expect(await forge.ledger.exclusive(() => forge.ledger.pruneReceiptsNow())).toEqual(['complete'])
    expect(readdirSync(dir).sort()).toEqual(['broken.json', 'incomplete.json', 'undated.json'])
    await forge.dispose()
  })

  it('keeps an old receipt whose actions, components or levels are not those this version writes, and undo still reads it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'harness-forge-receipts-'))
    temporary.push(root)
    const dir = join(root, 'receipts')
    mkdirSync(dir, { recursive: true })
    const forge = forgeIn(root)
    const old = '2000-01-01T00:00:00.000Z'
    const base: Receipt = { id: 'complete', planId: 'p', pluginId: 'claude-code:old', root, status: 'removed', startedAt: old, actions: [], components: [], achieved: NOTHING }
    writeReceipt(base, dir)
    const odd = {
      'no-kind': { ...base, id: 'no-kind', actions: [{ actionId: 'a', status: 'applied' }] },
      'null-component': { ...base, id: 'null-component', components: [null] },
      'empty-achieved': { ...base, id: 'empty-achieved', achieved: {} },
      'later-status': { ...base, id: 'later-status', actions: [{ actionId: 'a', kind: 'mount', name: 'x', status: 'deferred' }] },
    }
    for (const [name, receipt] of Object.entries(odd)) writeFileSync(join(dir, `${name}.json`), JSON.stringify(receipt))
    expect(await forge.ledger.exclusive(() => forge.ledger.pruneReceiptsNow())).toEqual(['complete'])
    expect(readdirSync(dir).sort()).toEqual(Object.keys(odd).map(name => `${name}.json`).sort())
    // Undo reads leniently: a receipt an earlier version wrote is still there for it.
    expect(readReceipt('no-kind', dir)?.id).toBe('no-kind')
    await forge.dispose()
  })

  it('runs on its own after startup, off the hot path', async () => {
    const { root, plugin } = claudePlugin()
    const first = forgeIn(root)
    await first.install(plugin, 'claude-code')
    await first.dispose()
    const old = new Date(Date.now() - 60 * DAY_MS).toISOString()
    for (let index = 0; index < 30; index++) writeReceipt({ id: `stale-${String(index)}`, planId: 'p', pluginId: 'claude-code:gone', root, status: 'removed', startedAt: old, actions: [], components: [], achieved: NOTHING }, join(root, 'receipts'))
    const forge = forgeIn(root)
    forge.ledger.pruneDelayMs = 0
    await forge.start()
    await forge.ledger.pendingPrune
    expect(receiptsIn(root).filter(receipt => receipt.pluginId === 'claude-code:gone')).toEqual([])
    expect(receiptsIn(root).filter(receipt => receipt.pluginId !== 'claude-code:gone')).toHaveLength(2)
    await forge.dispose()
  })
})
