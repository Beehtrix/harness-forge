/**
 * The Configure form of a plugin's `userConfig` options, generated from what
 * the plugin declares: each option's title, its description beneath it
 * ("Each option appears in a dialog with its `title` as the label and its
 * `description` beneath it", https://code.claude.com/docs/en/plugins/components.md),
 * its type, default and whether it is required. A sensitive option is a
 * masked field that never shows its value: it says whether one is set, and
 * an empty field keeps it. Saving mounts the parts that use the options
 * again (`configurePlugin`).
 * @module @kirkchinese/harness-forge/client
 */
import { useEffect, useState } from 'react'
import { call } from './typert.js'
import { fill, messageOf, Notice, type TFn } from './shared.js'

/** One option as `pluginConfig` answers. */
export interface ConfigOption {
  readonly key: string
  readonly type: 'string' | 'number' | 'boolean' | 'directory' | 'file'
  readonly title: string
  readonly description: string
  readonly required: boolean
  readonly sensitive: boolean
  readonly default?: string | number | boolean | readonly string[]
  readonly options?: readonly string[]
  readonly multiple?: boolean
  readonly min?: number
  readonly max?: number
  readonly set: boolean
  readonly value?: string | number | boolean | readonly string[]
}

/** What the form holds per option: text as typed, a box ticked, or choices picked. */
type Draft = string | boolean | readonly string[]

function draftOf(option: ConfigOption): Draft {
  const value = option.sensitive ? undefined : option.value
  if (option.type === 'boolean') return value === true || (value === undefined && option.default === true)
  if (option.multiple === true) return Array.isArray(value) ? value : []
  return value === undefined ? '' : String(value)
}

/**
 * The values to send: every option whose field changed, a sensitive one only when something was typed (or it was
 * cleared), a list typed one per line.
 */
export function changedValues(options: readonly ConfigOption[], initial: Readonly<Record<string, Draft>>, drafts: Readonly<Record<string, Draft>>, cleared: ReadonlySet<string>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const option of options) {
    if (cleared.has(option.key)) {
      out[option.key] = null
      continue
    }
    const draft = drafts[option.key]
    if (draft === undefined || JSON.stringify(draft) === JSON.stringify(initial[option.key])) continue
    if (option.sensitive && draft === '') continue
    out[option.key] = draft === '' ? null : draft
  }
  return out
}

/** The form of one installed plugin; `onSaved` runs after a save, with the required options still unset. */
export function ConfigureForm({ pluginId, name, t, onSaved, onClose }: { pluginId: string; name: string; t: TFn; onSaved: (unset: readonly string[]) => void; onClose: () => void }): JSX.Element {
  const [options, setOptions] = useState<readonly ConfigOption[] | undefined>(undefined)
  const [initial, setInitial] = useState<Record<string, Draft>>({})
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [cleared, setCleared] = useState<ReadonlySet<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)

  useEffect(() => {
    let live = true
    call<{ options: ConfigOption[] }>('pluginConfig', { id: pluginId }).then((result) => {
      if (!live) return
      const start = Object.fromEntries(result.options.map(option => [option.key, draftOf(option)]))
      setOptions(result.options)
      setInitial(start)
      setDrafts(start)
    }, (cause: unknown) => { if (live) setError(messageOf(cause)) })
    return () => { live = false }
  }, [pluginId])

  const save = async (): Promise<void> => {
    if (options === undefined) return
    setBusy(true)
    setError(undefined)
    try {
      const result = await call<{ unset: string[] }>('configurePlugin', { id: pluginId, values: changedValues(options, initial, drafts, cleared) })
      onSaved(result.unset)
    } catch (cause: unknown) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  const set = (key: string, value: Draft): void => { setDrafts(previous => ({ ...previous, [key]: value })) }

  return (
    <div className="hf-card" style={{ margin: '0 8px 10px 34px' }} role="group" aria-label={fill(t('configureTitle'), { name })}>
      <div className="hf-section-title">{fill(t('configureTitle'), { name })}</div>
      <p className="hf-muted" style={{ margin: '2px 0 10px' }}>{t('configureLead')}</p>
      {options === undefined && error === undefined ? <div className="hf-muted">{t('loading')}</div> : null}
      <form onSubmit={(event) => { event.preventDefault(); void save() }}>
        {(options ?? []).map((option) => {
          const id = `hf-option-${pluginId}-${option.key}`
          const draft = drafts[option.key]
          const placeholder = option.sensitive
            ? (option.set && !cleared.has(option.key) ? t('configureSecretSet') : t('configureSecretUnset'))
            : option.default !== undefined ? fill(t('configureDefault'), { value: String(option.default) }) : ''
          return (
            <div key={option.key} style={{ marginBottom: 10 }}>
              <label htmlFor={id} style={{ display: 'block', fontWeight: 500 }}>
                {option.title}{option.required ? <span aria-label={t('configureRequired')} title={t('configureRequired')}> *</span> : null}
                <span className="hf-code" style={{ marginLeft: 6 }}>{option.key}</span>
              </label>
              {option.description.length > 0 ? <div className="hf-muted">{option.description}</div> : null}
              {option.type === 'boolean' ? (
                <input id={id} type="checkbox" checked={draft === true} onChange={(event) => { set(option.key, event.target.checked) }} />
              ) : option.options !== undefined && option.multiple === true ? (
                <div role="group" aria-labelledby={id}>
                  {option.options.map(choice => (
                    <label key={choice} style={{ marginRight: 10 }}>
                      <input type="checkbox" checked={(draft as readonly string[]).includes(choice)} onChange={(event) => { set(option.key, event.target.checked ? [...draft as readonly string[], choice] : (draft as readonly string[]).filter(item => item !== choice)) }} /> {choice}
                    </label>
                  ))}
                </div>
              ) : option.options !== undefined ? (
                <select id={id} className="hf-input" value={draft as string} onChange={(event) => { set(option.key, event.target.value) }}>
                  <option value="">{placeholder}</option>
                  {option.options.map(choice => <option key={choice} value={choice}>{choice}</option>)}
                </select>
              ) : option.multiple === true ? (
                <textarea id={id} className="hf-input" rows={3} value={(draft as readonly string[]).join('\n')} placeholder={t('configureOnePerLine')} onChange={(event) => { set(option.key, event.target.value.split('\n').map(line => line.trim()).filter(line => line.length > 0)) }} />
              ) : (
                <span style={{ display: 'flex', gap: 6 }}>
                  <input
                    id={id}
                    className="hf-input"
                    type={option.sensitive ? 'password' : option.type === 'number' ? 'number' : 'text'}
                    autoComplete={option.sensitive ? 'new-password' : 'off'}
                    value={draft as string}
                    placeholder={placeholder}
                    {...(option.min !== undefined ? { min: option.min } : {})}
                    {...(option.max !== undefined ? { max: option.max } : {})}
                    onChange={(event) => {
                      set(option.key, event.target.value)
                      if (cleared.has(option.key)) setCleared(previous => new Set([...previous].filter(key => key !== option.key)))
                    }}
                  />
                  {option.sensitive && option.set && !option.required && !cleared.has(option.key)
                    ? <button type="button" className="hf-btn" onClick={() => { setCleared(previous => new Set([...previous, option.key])); set(option.key, '') }}>{t('configureClear')}</button>
                    : null}
                </span>
              )}
            </div>
          )
        })}
        {error !== undefined ? <Notice kind="error">{error}</Notice> : null}
        <div className="hf-form">
          <button className="hf-btn hf-btn-primary" type="submit" disabled={busy || options === undefined}>{t('configureSave')}</button>
          <button className="hf-btn" type="button" onClick={onClose}>{t('cancel')}</button>
        </div>
      </form>
    </div>
  )
}
