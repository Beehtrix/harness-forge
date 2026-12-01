/**
 * What the screens share: the overview's shapes as the Host sends them, the
 * translation function, plain-language verdicts and part rows.
 * @module @kirkchinese/harness-forge/client
 */
import type { ReactNode } from 'react'
import type zh from './locale/zh.json'
import { useText } from './paths.js'

export type Key = keyof typeof zh
export type TFn = (key: Key) => string

/** Replace `{name}` placeholders. */
export function fill(text: string, values: Record<string, string | number>): string {
  return text.replace(/\{(\w+)\}/gu, (whole, key: string) => (key in values ? String(values[key]) : whole))
}

export function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

export type PartState = 'works' | 'partial' | 'needs-port' | 'unsupported' | 'failed' | 'inactive' | 'off' | 'provided' | 'needs-settings' | 'needs-configuration'
export type ReasonCode = 'events-never-raised' | 'cannot-block' | 'handlers-inert' | 'output-style' | 'experimental-runtime' | 'no-equivalent-ui' | 'not-mapped' | 'hosted-connector' | 'unknown-transport' | 'disabled-in-plugin' | 'disabled-in-config' | 'disabled-in-claude-code' | 'needs-chatgpt-sign-in' | 'run-failed' | 'setup-failed' | 'unreadable' | 'folder-gone' | 'not-followed' | 'row-off' | 'needs-own-settings' | 'hook-server-missing' | 'skill-needs-own-settings' | 'skill-server-missing' | 'host-only-tool' | 'mentions-tools' | 'needs-configuration' | 'other' | 'no-url' | 'no-command' | 'user-config-undeclared'
/** A dialect id: `claude-code`, `codex`, `opencode`, or a common format such as `agent-skills`. */
export type Source = string

/**
 * Why a part is in its state; a `needs-own-settings` reason names the server and the settings that provide it, a
 * `host-only-tool` reason the tool and the harness that has it.
 */
export interface PartReason {
  readonly code: ReasonCode
  readonly detail: string
  readonly settings?: { readonly harness: Source; readonly file: string }
  readonly harness?: Source
}

export interface Part {
  readonly id: string
  readonly kind: string
  readonly name: string
  readonly state: PartState
  readonly checked: boolean
  readonly reasons: readonly PartReason[]
  /** What the person should know that does not change the state: tools a skill mentions that DSH may not have. */
  readonly notes?: readonly PartReason[]
  readonly portGap?: string
  readonly adapter?: string
  readonly providedBy?: { readonly name: string; readonly adapter?: string }
  /** It acts when a session starts: a session already open keeps what it started with. */
  readonly atStart?: true
}

export interface Item {
  readonly id: string
  readonly name: string
  readonly source: Source
  readonly root: string
  readonly own: boolean
  readonly installed: boolean
  readonly version?: string
  readonly parts: readonly Part[]
  /** Downloaded by Get plugins: removing it deletes its files. */
  readonly fetched?: true
  /** Not migrated and switched off in its own harness: "Migrate all" leaves it out. */
  readonly enabled?: false
  /** Not migrated, and whether its harness runs it cannot be told, with why: "Migrate all" leaves it out. */
  readonly enabledUnknown?: 'missing' | 'ambiguous' | 'dynamic' | 'escape'
  /** Migrated, but its harness no longer runs it: nothing of it runs until the person keeps or removes it. */
  readonly detached?: { readonly reason: 'uninstalled' | 'switched-off' | 'never-installed' | 'misread'; readonly harness: Source; readonly folderGone: boolean }
  /** The last update its harness made, which the migrated plugin followed. */
  readonly updated?: { readonly harness: Source; readonly from?: string; readonly to?: string; readonly at: string }
  /** It declares `userConfig` options: how many, and the required ones with no value yet. */
  readonly config?: { readonly options: number; readonly unset: readonly string[] }
}

/** How far applying migrated plugins has got (at startup, or after a harness changed some). */
export interface Applying {
  readonly done: number
  readonly total: number
}

/** A workspace of open sessions, with its trust and the project parts that wait for it. */
export interface Workspace {
  readonly workspace: string
  readonly trusted: boolean
  readonly sources: readonly string[]
  /** "Not now" was chosen: the banner stays hidden. */
  readonly dismissed: boolean
  readonly waiting: ReadonlyArray<{ readonly componentId: string; readonly kind: Part['kind']; readonly name: string; readonly does: string; readonly message: string }>
}

export interface Harness {
  readonly source: Source
  /** Product name; not translated. */
  readonly label: string
  readonly items: readonly Item[]
  readonly toMigrate: number
}

/** Product names of the built-in dialects; not translated. Others show their id. */
const HARNESS_NAMES: Readonly<Record<string, string>> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  'agent-plugins': 'Agent Plugins',
  'agent-skills': 'Agent Skills',
}

export function harnessName(source: Source): string {
  return HARNESS_NAMES[source] ?? source
}

export const STATE_COLOR: Record<PartState, string> = {
  works: 'var(--dsw-alias-state-success-primary)',
  partial: 'var(--dsw-alias-state-warn-primary)',
  'needs-port': 'var(--dsw-alias-state-business-primary)',
  unsupported: 'var(--dsw-alias-label-tertiary)',
  failed: 'var(--dsw-alias-state-error-primary)',
  inactive: 'var(--dsw-alias-label-tertiary)',
  off: 'var(--dsw-alias-label-tertiary)',
  provided: 'var(--dsw-alias-label-tertiary)',
  'needs-settings': 'var(--dsw-alias-state-warn-primary)',
  'needs-configuration': 'var(--dsw-alias-state-warn-primary)',
}

export const STATE_LABEL: Record<PartState, Key> = {
  works: 'stateWorks',
  partial: 'statePartial',
  'needs-port': 'stateNeedsPort',
  unsupported: 'stateUnsupported',
  failed: 'stateFailed',
  inactive: 'stateInactive',
  off: 'stateOff',
  provided: 'stateProvided',
  'needs-settings': 'stateNeedsSettings',
  'needs-configuration': 'stateNeedsConfiguration',
}

export const REASON_LABEL: Record<ReasonCode, Key | undefined> = {
  'events-never-raised': 'reasonEventsNeverRaised',
  'cannot-block': 'reasonCannotBlock',
  'handlers-inert': 'reasonHandlersInert',
  'output-style': 'reasonOutputStyle',
  'experimental-runtime': 'reasonExperimentalRuntime',
  'no-equivalent-ui': 'reasonNoEquivalentUi',
  'not-mapped': 'reasonNotMapped',
  'hosted-connector': 'reasonHostedConnector',
  'unknown-transport': 'reasonUnknownTransport',
  'disabled-in-plugin': 'reasonDisabledInPlugin',
  'disabled-in-config': 'reasonDisabledInConfig',
  'disabled-in-claude-code': 'reasonDisabledInClaudeCode',
  'needs-chatgpt-sign-in': 'reasonNeedsChatgptSignIn',
  'no-url': 'reasonNoUrl',
  'no-command': 'reasonNoCommand',
  'user-config-undeclared': 'reasonUserConfigUndeclared',
  'run-failed': 'reasonRunFailed',
  'setup-failed': 'reasonSetupFailed',
  unreadable: 'reasonUnreadable',
  'folder-gone': 'reasonFolderGone',
  'not-followed': 'reasonNotFollowed',
  'row-off': 'reasonRowOff',
  'needs-own-settings': 'reasonNeedsOwnSettings',
  'hook-server-missing': 'reasonHookServerMissing',
  'skill-needs-own-settings': 'reasonSkillNeedsOwnSettings',
  'skill-server-missing': 'reasonSkillServerMissing',
  'host-only-tool': 'reasonHostOnlyTool',
  'mentions-tools': 'noteMentionsTools',
  'needs-configuration': 'reasonNeedsConfiguration',
  other: undefined,
}

const KIND_LABEL: Record<string, Key> = {
  skill: 'kindSkill',
  command: 'kindCommand',
  agent: 'kindAgent',
  mcp: 'kindMcp',
  hooks: 'kindHooks',
  code: 'kindCode',
  ui: 'kindUi',
  settings: 'kindSettings',
  other: 'kindOther',
}

/** The Harness Forge rows by the name the Host gives them. */
export const ROW_TITLE: Record<string, Key> = {
  skills: 'rowSkills',
  commands: 'rowCommands',
  agents: 'rowAgents',
  hooks: 'rowHooks',
  mcp: 'rowMcp',
  mods: 'rowMods',
  opencode: 'rowOpencode',
  sessions: 'rowSessions',
  context: 'rowContext',
  porter: 'rowPorter',
}

export function kindLabel(kind: string, t: TFn): string {
  const key = KIND_LABEL[kind]
  return key !== undefined ? t(key) : kind
}

/** A migrated part that failed to start, as Diagnostics lists it: its kind, name and, for hooks, its events. */
export function mountLabel(mount: { readonly kind: string; readonly name: string; readonly events?: readonly string[] }, t: TFn): string {
  const kind = kindLabel(mount.kind, t)
  return mount.events !== undefined && mount.events.length > 0
    ? fill(t('diagMountEvents'), { kind, name: mount.name, events: mount.events.join(t('listSeparator')) })
    : fill(t('diagMountPart'), { kind, name: mount.name })
}

/** A part that can't fully run in DSH (the Gaps screen lists these). */
export function isGap(part: Part): boolean {
  return part.adapter === undefined && (part.state === 'partial' || part.state === 'needs-port' || part.state === 'unsupported' || part.state === 'failed')
}

/** The states in which a part runs: off, a row that is off, or a gap runs nothing. */
const RUNNING: ReadonlySet<PartState> = new Set(['works', 'partial'])
/** A name whose possessive takes a bare apostrophe in English (superpowers'). */
const ENDS_IN_S = /s$/iu

/** Whether a part acts at the start of a session and runs now. */
function startsWithSession(part: Part): boolean {
  return part.atStart === true && RUNNING.has(part.state)
}

/** The plugins with a running part that acts at the start of a session. */
function startingWithSession(items: readonly Item[]): Item[] {
  return items.filter(item => item.parts.some(startsWithSession))
}

/** Whether a plugin's parts other than those acting at the start of a session already run. */
function othersRun(item: Item): boolean {
  return item.parts.some(part => !startsWithSession(part) && RUNNING.has(part.state))
}

/**
 * That these plugins' SessionStart hooks run only when a new session starts, naming them: the sentence for one,
 * one line listing several. Nothing when none of them has one that runs.
 */
export function sessionStartNote(items: readonly Item[], t: TFn): string | undefined {
  const starting = startingWithSession(items)
  if (starting.length === 0) return undefined
  const others = starting.every(othersRun)
  if (starting.length === 1) {
    const name = itemName(starting[0]!, t)
    const owner = fill(t(ENDS_IN_S.test(name) ? 'possessiveEndingS' : 'possessive'), { name })
    return fill(t(others ? 'startsHookOne' : 'startsHookOneAlone'), { owner })
  }
  return fill(t(others ? 'startsHookMany' : 'startsHookManyAlone'), { names: starting.map(item => itemName(item, t)).join(t('listSeparator')) })
}

/** The plugins that are migrated now but were not before (`before`: the ids of those that were). */
export function newlyMigrated(before: ReadonlySet<string>, items: readonly Item[]): Item[] {
  return items.filter(item => item.installed && !before.has(item.id))
}

/** Parts the person or a row switched off don't count toward a verdict. */
function counted(item: Item): readonly Part[] {
  return item.parts.filter(part => part.state !== 'off' && part.state !== 'inactive' && part.state !== 'provided')
}

export type Verdict = 'works' | 'partly' | 'none'

export function verdictOf(item: Item): { verdict: Verdict; works: number; total: number } {
  const parts = counted(item)
  const works = parts.filter(part => part.state === 'works').length
  const partly = parts.filter(part => part.state === 'partial').length
  const total = parts.length
  const verdict: Verdict = total === 0 || works === total ? 'works' : works + partly === 0 ? 'none' : 'partly'
  return { verdict, works, total }
}

const VERDICT_COLOR: Record<Verdict, string> = {
  works: STATE_COLOR.works,
  partly: STATE_COLOR.partial,
  none: 'var(--dsw-alias-label-tertiary)',
}

/** The item's verdict in words with a bar of works / partly / not. */
export function VerdictBar({ item, t }: { item: Item; t: TFn }): JSX.Element {
  const { verdict, works, total } = verdictOf(item)
  const parts = counted(item)
  const partly = parts.filter(part => part.state === 'partial').length
  const label = verdict === 'works' ? t('verdictWorks') : verdict === 'partly' ? t('verdictPartly') : t('verdictNone')
  const title = verdict === 'works' ? t('verdictWorksDetail') : verdict === 'partly' ? fill(t('verdictPartlyDetail'), { works, total }) : t('verdictNoneDetail')
  const width = (n: number): string => `${total === 0 ? 0 : (n / total) * 100}%`
  return (
    <div className="hf-verdict" title={title}>
      <span className="hf-verdict-label"><span className="hf-dot" style={{ background: VERDICT_COLOR[verdict] }} />{label}</span>
      <span className="hf-bar" aria-hidden>
        <span style={{ width: width(works), background: STATE_COLOR.works }} />
        <span style={{ width: width(partly), background: STATE_COLOR.partial }} />
      </span>
    </div>
  )
}

/** Reasons whose specifics are worded into the sentence rather than shown after it. */
const SENTENCE_REASONS: ReadonlySet<ReasonCode> = new Set(['needs-own-settings', 'hook-server-missing', 'skill-needs-own-settings', 'skill-server-missing', 'host-only-tool', 'mentions-tools'])

/** A part's reasons in words, with the specifics in small monospace; then its notes. */
export function Reasons({ part, t }: { part: Pick<Part, 'reasons'> & Partial<Pick<Part, 'providedBy' | 'notes'>>; t: TFn }): JSX.Element | null {
  const shown = useText()
  const provider = part.providedBy
  if (provider !== undefined) return (
    <div className="hf-reason">
      {fill(t('providedBy'), { name: provider.name })}
      {provider.adapter !== undefined ? ` · ${fill(t('coveredBy'), { name: provider.adapter })}` : ''}
    </div>
  )
  const notes = part.notes ?? []
  if (part.reasons.length === 0 && notes.length === 0) return null
  return (
    <>
      {[...part.reasons, ...notes].map((reason, index) => {
        const lead = REASON_LABEL[reason.code]
        // A server or tool is worded into the sentence, with the harness and the file of the settings providing it.
        if (lead !== undefined && SENTENCE_REASONS.has(reason.code)) {
          const harness = harnessName(reason.settings?.harness ?? reason.harness ?? '')
          return <div key={index} className={reason.code === 'mentions-tools' ? 'hf-reason hf-muted' : 'hf-reason'}>{fill(t(lead), { server: reason.detail, tool: reason.detail, tools: reason.detail, harness, file: shown(reason.settings?.file ?? '') })}</div>
        }
        // A row-off detail names the row, which the screens word themselves; a not-followed one the harness, worded here.
        const detail = reason.code === 'row-off' || reason.code === 'not-followed' ? '' : shown(reason.detail)
        return (
          <div key={index} className="hf-reason">
            {lead !== undefined ? <span>{reason.code === 'not-followed' ? fill(t(lead), { harness: harnessName(reason.detail) }) : t(lead)} </span> : null}
            {detail.length > 0 ? <span className="hf-code">{detail}</span> : null}
          </div>
        )
      })}
    </>
  )
}

export function StateLabel({ state, t }: { state: PartState; t: TFn }): JSX.Element {
  return <span className="hf-part-state"><span className="hf-dot" style={{ background: STATE_COLOR[state] }} />{t(STATE_LABEL[state])}</span>
}

export function Chevron({ open }: { open: boolean }): JSX.Element {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden style={{ flex: 'none', transform: open ? 'rotate(90deg)' : 'none', transition: 'transform 120ms', opacity: 0.6 }}>
      <path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/** An item's display name: the person's own settings, or the plugin name. */
export function itemName(item: Item, t: TFn): string {
  return item.own ? t('ownSettings') : item.name
}

export function Notice({ kind = 'ok', children }: { kind?: 'ok' | 'error'; children: ReactNode }): JSX.Element {
  const shown = useText()
  return <div className="hf-notice" data-kind={kind} role={kind === 'error' ? 'alert' : 'status'}>{typeof children === 'string' ? shown(children) : children}</div>
}
