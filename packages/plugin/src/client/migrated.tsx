/**
 * Migrated: everything active in DSH, per plugin and per part, with a switch
 * for each part and Remove for the plugin; parts a Harness Forge row does
 * not run because it is off say which row.
 * @module @kirkchinese/harness-forge/client
 */
import { useState } from 'react'
import { call } from './typert.js'
import { usePath } from './paths.js'
import { ConfigureForm } from './configure.js'
import { Chevron, fill, harnessName, isGap, itemName, kindLabel, messageOf, Notice, Reasons, ROW_TITLE, sessionStartNote, StateLabel, type Item, type Key, type Part, type TFn, type Workspace } from './shared.js'

/** Whether a part failed to start, so Retry mounts it again without restarting DSH. */
export function canRetry(part: Pick<Part, 'state' | 'reasons'>): boolean {
  return part.state === 'failed' && part.reasons.some(reason => reason.code === 'setup-failed')
}

/**
 * A data directory's size for the Remove dialog: whole kilobytes below a megabyte (any byte rounds up to one), else
 * megabytes to one decimal; nothing is "empty", never a kilobyte.
 */
export function dataSize(bytes: number, partial: boolean, t: TFn): string {
  if (bytes === 0 && !partial) return t('sizeEmpty')
  const size = bytes < 1024 * 1024 ? fill(t('sizeKb'), { n: bytes === 0 ? 0 : Math.max(1, Math.ceil(bytes / 1024)) }) : fill(t('sizeMb'), { n: (bytes / (1024 * 1024)).toFixed(1) })
  return partial ? fill(t('sizeMore'), { size }) : size
}

/**
 * The Remove dialog's option to delete the plugin's data, as `pluginData` answers: none for a folder that is missing
 * or holds nothing, which the removal deletes anyway.
 */
export function dataOption(data: PluginData | undefined, t: TFn): string | undefined {
  if (data?.exists !== true || (data.bytes === 0 && !data.partial)) return undefined
  return fill(t('removeDeleteData'), { size: dataSize(data.bytes, data.partial, t) })
}

function PartRow({ item, part, t, onToggle, onRetry, busy }: { item: Item; part: Part; t: TFn; onToggle: (item: Item, part: Part, enabled: boolean) => void; onRetry: (item: Item, part: Part) => void; busy: boolean }): JSX.Element {
  const on = part.state !== 'off'
  const row = part.reasons.find(reason => reason.code === 'row-off')?.detail
  const rowTitle = row !== undefined && ROW_TITLE[row] !== undefined ? t(ROW_TITLE[row]) : row
  return (
    <div className="hf-part">
      {part.state === 'provided' ? null : <button
        className="hf-switch"
        role="switch"
        aria-checked={on}
        aria-label={fill(t('switchLabel'), { name: part.name })}
        disabled={busy || item.detached !== undefined}
        onClick={() => { onToggle(item, part, !on) }}
      />}
      <div className="hf-part-main">
        <span className="hf-part-kind">{kindLabel(part.kind, t)}</span>
        <span className="hf-part-name">{part.name}</span>
        {part.state === 'off'
          ? <div className="hf-reason">{t('partOffByYou')}</div>
          : part.state === 'inactive' && row !== undefined
            ? (
              <>
                <div className="hf-reason">{fill(t('partInactiveRow'), { row: rowTitle ?? '' })}</div>
                {rowTitle !== undefined && rowTitle.length > 0 ? <div className="hf-muted">{fill(t('partInactiveHint'), { row: rowTitle })}</div> : null}
              </>
            )
            : <Reasons part={part} t={t} />}
      </div>
      {canRetry(part) && item.detached === undefined ? <button className="hf-btn" disabled={busy} onClick={() => { onRetry(item, part) }}>{t('retry')}</button> : null}
      {part.state === 'off' || part.state === 'inactive' ? null : <StateLabel state={part.state} t={t} />}
    </div>
  )
}

/** Why a migrated plugin's harness no longer runs it, by `Item.detached.reason`. */
const DETACHED_TEXT: Record<NonNullable<Item['detached']>['reason'], Key> = {
  uninstalled: 'detachedUninstalled',
  'switched-off': 'detachedSwitchedOff',
  'never-installed': 'detachedNeverInstalled',
  misread: 'detachedMisread',
}

/** What a plugin whose harness no longer runs it says, with what the person can do: keep it as their own, or remove it. */
function Detached({ item, t, onKeep, onRemove, busy }: { item: Item; t: TFn; onKeep: (item: Item) => void; onRemove: () => void; busy: boolean }): JSX.Element | null {
  const detached = item.detached
  if (detached === undefined) return null
  return (
    <div style={{ padding: '0 8px 10px 34px' }}>
      <div className="hf-notice hf-notice-row" style={{ marginTop: 0 }} role="status">
        <span>
          {fill(t(DETACHED_TEXT[detached.reason]), { harness: harnessName(detached.harness) })}
          {' '}{fill(t(detached.folderGone ? 'detachedFolderGone' : 'detachedChoose'), { harness: harnessName(detached.harness) })}
        </span>
        <span style={{ display: 'flex', gap: 8 }}>
          {detached.folderGone ? null : <button className="hf-btn" disabled={busy} onClick={() => { onKeep(item) }}>{t('keep')}</button>}
          <button className="hf-btn hf-btn-danger" disabled={busy} onClick={onRemove}>{t('remove')}</button>
        </span>
      </div>
    </div>
  )
}

/** An installed plugin's data directory, as `pluginData` answers. */
interface PluginData {
  readonly exists: boolean
  readonly bytes: number
  readonly partial: boolean
}

function PluginRow({ item, t, onToggle, onRetry, onRemove, onKeep, onConfigured, busy }: {
  item: Item
  t: TFn
  onConfigured: (item: Item, unset: readonly string[]) => void
  onToggle: (item: Item, part: Part, enabled: boolean) => void
  onRetry: (item: Item, part: Part) => void
  onRemove: (item: Item, keepData: boolean) => void
  onKeep: (item: Item) => void
  busy: boolean
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const [confirming, setConfirmingState] = useState(false)
  const [data, setData] = useState<PluginData | undefined>(undefined)
  const [deleteData, setDeleteData] = useState(true)
  const [configuring, setConfiguring] = useState(false)
  // Opening the dialog reads the data directory's size; its option starts checked, as Claude Code deletes the data.
  const setConfirming = (value: boolean): void => {
    setConfirmingState(value)
    if (!value) return
    setDeleteData(true)
    setData(undefined)
    void call<PluginData>('pluginData', { id: item.id }).then(setData, () => { setData(undefined) })
  }
  const shown = usePath()
  const attention = item.parts.filter(part => isGap(part) || part.state === 'inactive' || part.state === 'needs-settings' || part.state === 'needs-configuration').length
  const updated = item.updated
  const startNote = sessionStartNote([item], t)
  const option = dataOption(data, t)
  return (
    <li className="hf-item" data-open={open}>
      <div className="hf-item-head">
        <button className="hf-row-button" aria-expanded={open} onClick={() => { setOpen(value => !value) }}>
          <Chevron open={open} />
          <span className="hf-item-main">
            <span className="hf-item-title">{itemName(item, t)}<span className="hf-tag">{harnessName(item.source)}</span></span>
            <span className="hf-item-desc">{item.version !== undefined ? `${item.version} · ` : ''}{shown(item.root)}</span>
            {startNote !== undefined ? <span className="hf-item-desc">{startNote}</span> : null}
            {updated !== undefined ? <span className="hf-item-desc">{fill(t('updatedBy'), { harness: harnessName(updated.harness), from: updated.from ?? '?', to: updated.to ?? '?' })}</span> : null}
          </span>
        </button>
        <span className="hf-verdict-label" style={{ flex: 'none' }}>
          <span className="hf-dot" style={{ background: attention === 0 && item.detached === undefined ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-state-warn-primary)' }} />
          {item.detached !== undefined ? t('detachedLabel') : attention === 0 ? t('ready') : fill(t('attention'), { n: attention })}
        </span>
        {item.config !== undefined && item.detached === undefined ? <button className="hf-btn" disabled={busy} onClick={() => { setConfiguring(value => !value) }}>{t('configure')}</button> : null}
        <button className="hf-btn hf-btn-danger" disabled={busy} onClick={() => { setConfirming(true) }}>{t('remove')}</button>
      </div>
      {configuring ? <ConfigureForm pluginId={item.id} name={itemName(item, t)} t={t} onClose={() => { setConfiguring(false) }} onSaved={(unset) => { setConfiguring(false); onConfigured(item, unset) }} /> : null}
      <Detached item={item} t={t} onKeep={onKeep} onRemove={() => { setConfirming(true) }} busy={busy} />
      {confirming ? (
        <div style={{ padding: '0 8px 10px 34px' }}>
          <div className="hf-notice hf-notice-row" style={{ marginTop: 0 }}>
            <span>
              {fill(t(item.fetched === true ? 'removeConfirmFetched' : 'removeConfirm'), { name: itemName(item, t) })}
              {option !== undefined ? (
                <label style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 6 }} title={t('removeDeleteDataHint')}>
                  <input type="checkbox" checked={deleteData} onChange={(event) => { setDeleteData(event.target.checked) }} />
                  {option}
                </label>
              ) : null}
            </span>
            <span style={{ display: 'flex', gap: 8 }}>
              <button className="hf-btn" onClick={() => { setConfirming(false) }}>{t('cancel')}</button>
              <button className="hf-btn hf-btn-danger" disabled={busy} onClick={() => { setConfirming(false); onRemove(item, option !== undefined && !deleteData) }}>{t('remove')}</button>
            </span>
          </div>
        </div>
      ) : null}
      {open ? (
        <div className="hf-parts">
          {item.parts.map(part => <PartRow key={part.id} item={item} part={part} t={t} onToggle={onToggle} onRetry={onRetry} busy={busy} />)}
        </div>
      ) : null}
    </li>
  )
}

/** What `retryPart` answers: the part's outcome after. */
export interface RetryResult {
  readonly outcome: { readonly status: string; readonly message?: string } | null
}

/** What a retry tells the person: started, or why it still does not. */
export function retryMessage(result: RetryResult, name: string, t: TFn): string {
  return result.outcome?.status === 'failed'
    ? fill(t('retryFailed'), { name, reason: result.outcome.message ?? '' })
    : fill(t('retryWorked'), { name })
}

function SignIns({ t, waiting }: { t: TFn; waiting: readonly string[] }): JSX.Element | null {
  const [error, setError] = useState<string | undefined>(undefined)
  const [notice, setNotice] = useState<string | undefined>(undefined)
  if (waiting.length === 0) return null
  const signIn = async (server: string): Promise<void> => {
    setError(undefined)
    try {
      const started = await call<{ signInUrl: string }>('signIn', { server })
      setNotice(`${t('signInOpened')} ${started.signInUrl}`)
    } catch (cause: unknown) {
      setError(messageOf(cause))
    }
  }
  return (
    <section className="hf-section hf-card">
      <h2 className="hf-section-title">{t('signInTitle')}</h2>
      <p className="hf-lead" style={{ margin: '2px 0 10px' }}>{t('signInLead')}</p>
      <div className="hf-form">
        {waiting.map(server => <button key={server} className="hf-btn" onClick={() => { void signIn(server) }}>{t('signIn')} · {server}</button>)}
      </div>
      {error !== undefined ? <Notice kind="error">{error}</Notice> : null}
      {notice !== undefined ? <Notice>{notice}</Notice> : null}
    </section>
  )
}

/**
 * One banner per workspace whose project parts wait for trust: they run code
 * (hooks, MCP servers, shell lines) and stay off until the person trusts the
 * folder. "Not now" hides the banner for that workspace for good (Settings →
 * Trust settings brings it back).
 */
export function TrustBanners({ t, workspaces, reload }: { t: TFn; workspaces: readonly Workspace[]; reload: () => Promise<void> }): JSX.Element | null {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const folderOf = usePath()
  const shown = workspaces.filter(item => !item.trusted && !item.dismissed && item.waiting.length > 0)
  if (shown.length === 0 && error === undefined) return null
  const decide = async (workspace: string, method: 'trustWorkspace' | 'dismissTrust'): Promise<void> => {
    setBusy(true)
    setError(undefined)
    try {
      await call(method, method === 'trustWorkspace' ? { cwd: workspace, trusted: true } : { cwd: workspace, dismissed: true })
      await reload()
    } catch (cause: unknown) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      {shown.map(item => (
        <section key={item.workspace} className="hf-section hf-card" role="region" aria-label={t('trustTitle')}>
          <h2 className="hf-section-title">{t('trustTitle')}</h2>
          <p className="hf-lead" style={{ margin: '2px 0 6px' }}>{fill(t('trustLead'), { folder: folderOf(item.workspace) })}</p>
          <ul className="hf-muted" style={{ margin: '0 0 10px', paddingLeft: 18 }}>
            {item.waiting.map(part => <li key={part.componentId}>{kindLabel(part.kind, t)} {part.name} — {t('trustWaiting')}</li>)}
          </ul>
          <div className="hf-form">
            <button className="hf-btn" disabled={busy} onClick={() => { void decide(item.workspace, 'trustWorkspace') }}>{t('trustButton')}</button>
            <button className="hf-btn" disabled={busy} onClick={() => { void decide(item.workspace, 'dismissTrust') }}>{t('trustNotNow')}</button>
          </div>
        </section>
      ))}
      {error !== undefined ? <Notice kind="error">{error}</Notice> : null}
    </>
  )
}

export function MigratedScreen({ t, items, signInWaiting, reload }: { t: TFn; items: readonly Item[]; signInWaiting: readonly string[]; reload: () => Promise<void> }): JSX.Element {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const [notice, setNotice] = useState<string | undefined>(undefined)

  const run = async (work: () => Promise<string | undefined>): Promise<void> => {
    setBusy(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const message = await work()
      if (message !== undefined) setNotice(message)
      await reload()
    } catch (cause: unknown) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  const toggle = (item: Item, part: Part, enabled: boolean): void => {
    void run(async () => {
      await call('setPartEnabled', { pluginId: item.id, componentId: part.id, enabled })
      return undefined
    })
  }

  const keep = (item: Item): void => {
    void run(async () => {
      await call('keepPlugin', { id: item.id })
      return fill(t('kept'), { name: itemName(item, t) })
    })
  }

  const remove = (item: Item, keepData: boolean): void => {
    void run(async () => {
      await call('removePlugin', { id: item.id, keepData })
      return fill(t(keepData ? 'removedKeptData' : 'removed'), { name: itemName(item, t) })
    })
  }

  // Saving has already mounted the parts again: what is left is to say so and show the new states.
  const configured = (item: Item, unset: readonly string[]): void => {
    void run(async () => fill(t(unset.length > 0 ? 'configureStillUnset' : 'configureSaved'), { name: itemName(item, t), keys: unset.join(', ') }))
  }

  const retry = (item: Item, part: Part): void => {
    void run(async () => retryMessage(await call<RetryResult>('retryPart', { pluginId: item.id, componentId: part.id }), part.name, t))
  }

  return (
    <div>
      <p className="hf-lead" style={{ marginTop: 0 }}>{t('migratedLead')}</p>
      {error !== undefined ? <Notice kind="error">{error}</Notice> : null}
      {notice !== undefined ? <Notice>{notice}</Notice> : null}
      <div style={{ height: 8 }} />
      <SignIns t={t} waiting={signInWaiting} />
      {items.length === 0
        ? <div className="hf-empty">{t('migratedEmpty')}</div>
        : (
          <ul className="hf-list">
            {items.map(item => <PluginRow key={item.id} item={item} t={t} onToggle={toggle} onRetry={retry} onRemove={remove} onKeep={keep} onConfigured={configured} busy={busy} />)}
          </ul>
        )}
    </div>
  )
}
