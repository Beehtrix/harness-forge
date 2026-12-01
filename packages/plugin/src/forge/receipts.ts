/**
 * Receipt persistence. A receipt is the durable record of what apply actually
 * did; it is small, JSON-serializable and safe to expose in diagnostics.
 *
 * Only undo reads receipts, and only those its plugin's live record lists
 * (`InstalledPluginRecord.receipts`): restoring the ledger, recovering a lost
 * or damaged one and Diagnostics never do. So a receipt can be pruned once no
 * record needs it for undo ({@link receiptsToPrune}).
 * @module @kirkchinese/harness-forge
 */
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Receipt } from '@kirkchinese/harness-forge-core'

/**
 * How long a receipt no undo needs is kept anyway, as a record of what recently happened: a week covers the
 * sessions in which someone notices a change and asks what Harness Forge did.
 */
export const RECEIPT_RETENTION_MS = 7 * 86_400_000

/**
 * The most receipts of one plugin kept beyond those undo needs. Every first start of a new version writes about a
 * dozen per plugin (one per row that starts), and every switch toggled on one more; twenty keeps one such start and
 * a few changes after it, and bounds what a long-lived profile accumulates.
 */
export const MAX_RECEIPTS_PER_PLUGIN = 20

/** Write one receipt atomically under `dir/<id>.json`. */
export function writeReceipt(receipt: Receipt, dir: string): string {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${receipt.id}.json`)
  const temporary = `${path}.tmp`
  writeFileSync(temporary, `${JSON.stringify(receipt, null, 2)}\n`, 'utf8')
  renameSync(temporary, path)
  return path
}

/** The statuses a receipt may have (`Receipt['status']`). */
const RECEIPT_STATUSES: ReadonlySet<unknown> = new Set(['applied', 'partial', 'failed', 'undone', 'removed'])

/**
 * Read one receipt file, `dir/<id>.json`, or undefined when it is absent or is not a receipt of that name: it does not
 * parse, lacks a field the format requires (`Receipt`), has a time that does not read, or holds another id (a backup
 * copy, a file renamed by hand). Only what reads here is undone, retired or pruned, so nothing else is ever deleted.
 */
export function readReceipt(id: string, dir: string): Receipt | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(receiptPath(id, dir), 'utf8'))
    return isReceipt(value) && value.id === id ? value : undefined
  } catch {
    return undefined
  }
}

/** Whether `value` has every field a receipt requires, with times that read. */
function isReceipt(value: unknown): value is Receipt {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const receipt = value as Record<string, unknown>
  const text = (key: string): boolean => typeof receipt[key] === 'string'
  const time = (key: string): boolean => text(key) && !Number.isNaN(Date.parse(receipt[key] as string))
  const actionsRead = Array.isArray(receipt['actions']) && receipt['actions'].every((action: unknown) => typeof action === 'object' && action !== null
    && typeof (action as Record<string, unknown>)['actionId'] === 'string' && typeof (action as Record<string, unknown>)['status'] === 'string')
  return text('id') && text('planId') && text('pluginId') && text('root') && RECEIPT_STATUSES.has(receipt['status'])
    && time('startedAt') && (receipt['finishedAt'] === undefined || time('finishedAt'))
    && actionsRead && Array.isArray(receipt['components'])
    && typeof receipt['achieved'] === 'object' && receipt['achieved'] !== null && !Array.isArray(receipt['achieved'])
}

/** The statuses of one action (`ReceiptAction['status']`). */
const ACTION_STATUSES: ReadonlySet<unknown> = new Set(['applied', 'skipped', 'failed', 'undone'])
/** The states of one component (`ComponentOutcomeStatus`). */
const COMPONENT_STATUSES: ReadonlySet<unknown> = new Set(['declared', 'mounted', 'verified', 'failed', 'skipped', 'inactive'])
/** The levels a component or a dimension reaches (`CompatibilityLevel`). */
const LEVELS: ReadonlySet<unknown> = new Set(['L0', 'L1a', 'L1b', 'L2', 'L3', 'L4'])
/** The dimensions of `achieved` (`CompatibilityLevels`). */
const DIMENSIONS = ['discovery', 'assets', 'declarativeRuntime', 'codeRuntime', 'interaction'] as const

/**
 * Whether a receipt that reads ({@link readReceipt}) is, down to every action and component, one this version writes,
 * and so one pruning may delete. Undo reads receipts more leniently, so it still undoes what an earlier version
 * recorded; pruning deletes only what it fully understands, and keeps anything else (a damaged file, or a receipt of a
 * later version after a downgrade).
 */
export function isPrunable(receipt: Receipt): boolean {
  const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
  const text = (value: Record<string, unknown>, key: string): boolean => typeof value[key] === 'string'
  const achieved: unknown = receipt.achieved
  return receipt.actions.every(action => record(action) && text(action, 'actionId') && text(action, 'kind') && text(action, 'name') && ACTION_STATUSES.has(action['status']))
    && receipt.components.every(component => record(component) && text(component, 'componentId') && COMPONENT_STATUSES.has(component['status']) && LEVELS.has(component['level']))
    && record(achieved) && DIMENSIONS.every(dimension => LEVELS.has(achieved[dimension]))
}

/**
 * The names, without `.json`, of every receipt file in `dir`, or undefined when the directory cannot be read (a missing
 * one has none). A file that does not read as a receipt of its name is still listed: it is never pruned.
 */
export function receiptIds(dir: string): string[] | undefined {
  try {
    return readdirSync(dir).filter(name => name.endsWith('.json')).map(name => name.slice(0, -'.json'.length))
  } catch (error: unknown) {
    return (error as { code?: unknown }).code === 'ENOENT' ? [] : undefined
  }
}

/** Delete one receipt file, the path its receipt was read from; one already gone is fine. */
export function deleteReceipt(id: string, dir: string): void {
  rmSync(receiptPath(id, dir), { force: true })
}

/** The file {@link readReceipt} reads receipt `id` from. */
export function receiptPath(id: string, dir: string): string {
  return join(dir, `${id}.json`)
}

/**
 * Mark every receipt of a removed plugin `removed`, as undo marks its own `undone`: none of them reads as live any
 * more. Those undone already stay so.
 * @returns the ids marked.
 */
export function retireReceipts(pluginId: string, dir: string, at = new Date().toISOString()): string[] {
  const marked: string[] = []
  for (const id of receiptIds(dir) ?? []) {
    const receipt = readReceipt(id, dir)
    if (receipt === undefined || receipt.pluginId !== pluginId || receipt.status === 'undone' || receipt.status === 'removed') continue
    writeReceipt({ ...receipt, status: 'removed', finishedAt: at }, dir)
    marked.push(id)
  }
  return marked
}

/**
 * The receipts undo still needs among those a live record lists, oldest first: the newest that applied each action
 * (undo withdraws by action, so an older receipt of the same action undoes nothing the newer one does not), and the
 * newest of all, the plugin's last apply.
 */
export function neededForUndo(listed: readonly string[], read: (id: string) => Receipt | undefined): Set<string> {
  const needed = new Set<string>()
  const newestOf = new Map<string, string>()
  for (const id of listed) {
    const receipt = read(id)
    if (receipt === undefined) continue
    for (const action of receipt.actions) if (action.status === 'applied') newestOf.set(action.actionId, id)
  }
  for (const id of newestOf.values()) needed.add(id)
  const last = listed.at(-1)
  if (last !== undefined) needed.add(last)
  return needed
}

/**
 * The receipts to delete: per plugin, every one but those `keep` names (what undo needs) and, newest first, those
 * younger than {@link RECEIPT_RETENTION_MS} up to {@link MAX_RECEIPTS_PER_PLUGIN} in all. A receipt whose time does not
 * read is never deleted ({@link readReceipt} reads none such).
 */
export function receiptsToPrune(receipts: readonly Receipt[], keep: ReadonlySet<string>, now = Date.now()): string[] {
  const byPlugin = new Map<string, Receipt[]>()
  for (const receipt of receipts) if (!Number.isNaN(Date.parse(receipt.startedAt))) byPlugin.set(receipt.pluginId, [...byPlugin.get(receipt.pluginId) ?? [], receipt])
  const pruned: string[] = []
  for (const group of byPlugin.values()) {
    const time = (receipt: Receipt): number => Date.parse(receipt.startedAt)
    let kept = group.filter(receipt => keep.has(receipt.id)).length
    for (const receipt of [...group].sort((a, b) => time(b) - time(a))) {
      if (keep.has(receipt.id)) continue
      if (now - time(receipt) < RECEIPT_RETENTION_MS && kept < MAX_RECEIPTS_PER_PLUGIN) {
        kept++
        continue
      }
      pruned.push(receipt.id)
    }
  }
  return pruned
}
