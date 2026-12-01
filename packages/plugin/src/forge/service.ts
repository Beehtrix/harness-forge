/**
 * The shared service every Harness Forge row reaches as `harnessForge`: the
 * ledger and its mounters, runtime evidence, the imported settings and the
 * turn-scoped effects of invoked skills and commands (both read by several
 * rows), per-session project assets, and the optional APIs rows offer each
 * other. It holds no DSH listener of its own; the `harness-forge` row does.
 * @module @kirkchinese/harness-forge
 */
import { join, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import {
  detectSource,
  dialectOf,
  HarnessError,
  type ComponentOutcome,
  type ForeignPlugin,
  type Observation,
  type Plan,
  scanRoot as scanForeignRoot,
} from '@kirkchinese/harness-forge-core'
import { createForeignShell, type ForeignShell } from '../hooks/shell.js'
import { Invocations } from '../shared/invocation.js'
import { sessionDirectory } from '../dsh/host.js'
import { receiptsDirectory, type InstalledPluginRecord } from './state.js'
import { retireReceipts } from './receipts.js'
import { loggerOf, messageOf } from '../shared/util.js'
import type { Disposer, MountKind, Mounter, RowApis } from './contract.js'
import { Ledger, type ApplyProgress, type ApplyResult, type InstallReport } from './ledger.js'
import { ProjectAssets } from './projects.js'
import { WorkspaceTrust } from './trust.js'
import { ImportedSettings } from './settings.js'
import { RemotePlugins } from './remote/service.js'
import type { FetchDeps, FetchLimits } from './remote/fetch.js'
import { ownSettingsOf, type OwnSettings } from './hook-dependency.js'
import { pluginDataDir, pluginDataSize, removePluginData } from '../shared/plugin-environment.js'
import { UserConfigStore, type CredentialRecords } from './user-config-store.js'
import { contentReferences, effectiveValues, ownValue, partOptions, unsetRequired, userConfigOptions, validateUserConfig, type UserConfigInput, type UserConfigOption, type UserConfigValue } from '../shared/user-config.js'
import { needsConfiguration } from './ledger.js'
import { forgetSensitiveDefaults, redactSecrets } from '../shared/secret-values.js'
import { startProbes } from '../mcp/startup.js'
import { forgetSignIns, MCP_AUTH_DIRECTORY } from '../mcp/auth.js'
import { mcpVariablesOf, remoteServerUrl } from '../mcp/mount.js'

export type { AgentReport, ApplyResult, HookReport, InstallReport, McpReport } from './ledger.js'

/** The service name the `harness-forge` row provides. */
export const FORGE_SERVICE = 'harnessForge'

declare module '@deepseek-ai/cordis' {
  interface Context {
    harnessForge: HarnessForge
  }
}

/** A failure of one row's listener or part, kept for the workbench. */
export interface RowFault {
  readonly row: string
  readonly at: string
  readonly message: string
}

const MAX_FAULTS = 50

/** The shared service. */
export class HarnessForge {
  /** The shell imported hooks, commands and mods run in. */
  readonly shell: ForeignShell
  readonly settings: ImportedSettings
  /** Turn-scoped effects of invoked skills and commands (`allowed-tools`, `model`, `context: fork`, ...). */
  readonly invocations: Invocations
  /** Claude Code and Codex project assets per session. */
  readonly projects: ProjectAssets
  readonly ledger: Ledger
  /** Plugins fetched from the network into `<dataRoot>/remote`. */
  readonly remote: RemotePlugins
  /** The `userConfig` values people gave their plugins (see `user-config-store.ts`). */
  readonly userConfig: UserConfigStore
  private readonly apis = new Map<keyof RowApis, unknown>()
  private readonly watchers = new Map<keyof RowApis, Set<{ use: (api: never) => Disposer | void; release?: Disposer | void }>>()
  private readonly recentFaults: RowFault[] = []

  /**
   * @param ctx - the `harness-forge` row's context.
   * @param statePath - the ledger file.
   * @param dataRoot - profile-local writable directory (shims, OAuth state, mod store).
   */
  /** `remote`: what plugins from the network are fetched with (tests replace git, npm, fetch and the resolver). */
  constructor(readonly ctx: Context, readonly statePath: string, readonly dataRoot: string, options: { readonly remote?: { readonly deps?: FetchDeps; readonly limits?: FetchLimits } } = {}) {
    this.shell = createForeignShell(dataRoot, (path) => {
      const message = `could not remove the hook input file ${path}`
      loggerOf(ctx)?.warn?.(`harness-forge: ${message}`)
      this.fault('hooks', new Error(message))
    })
    this.invocations = new Invocations(ctx, name => this.lookup('agents')?.presetOf(name), (agent, signal) => sessionDirectory(ctx, agent, signal))
    this.settings = new ImportedSettings(sessionId => this.invocations.rules(sessionId))
    this.ledger = new Ledger(ctx, statePath, dataRoot, error => this.fault('ledger', error))
    this.userConfig = new UserConfigStore(join(dataRoot, 'user-config'), () => (typeof ctx.get === 'function' ? ctx.get('credentials') as CredentialRecords | undefined : undefined))
    this.ledger.userConfig = this.userConfig
    this.projects = new ProjectAssets(this.ledger, dataRoot, new WorkspaceTrust(statePath), error => this.fault('projects', error))
    this.remote = new RemotePlugins(join(dataRoot, 'remote'), {
      scan: (root, source, replacing) => {
        // The new copy of an installed plugin keeps its name, which the installed copy otherwise holds.
        if (replacing !== undefined && this.ledger.live.has(replacing)) {
          const plain = scanForeignRoot(root, source)
          if (plain.id === replacing) return plain
        }
        return this.scan(root, source)
      },
      install: async (root, source) => {
        const report = await this.install(root, source)
        return { pluginId: report.plugin.id, report }
      },
      reroot: (pluginId, root, source) => this.ledger.exclusive(() => this.ledger.rerootNow(pluginId, root, source)),
      installed: pluginId => this.ledger.live.has(pluginId),
      ownSettings: source => this.ownSettings(source),
    }, options.remote?.deps, options.remote?.limits)
    this.ledger.forgeCopy = root => this.remote.holds(root)
    this.ledger.registerMounter('settings', {
      mount: async ({ component, scope }) => {
        if (component.kind !== 'settings') throw new HarnessError('component-failed', `action expects settings: ${component.id}`)
        const dispose = this.settings.apply(component, scope.sessionId)
        return {
          outcome: { componentId: component.id, status: 'mounted', level: 'L1b', evidence: 'source', ...(component.description !== undefined ? { message: component.description } : {}) },
          disposer: async () => { dispose() },
        }
      },
    })
    // The plugin's options themselves: set up once every required one has a value. Nothing is live, so each apply
    // says again how they stand.
    this.ledger.registerMounter('user-config', {
      mount: async ({ component, plugin }) => {
        const declared = userConfigOptions(plugin.manifest)
        const unset = unsetRequired(declared, this.userConfig.saved(plugin.id))
        if (unset.length > 0) return { outcome: needsConfiguration(component.id, unset) }
        return { outcome: { componentId: component.id, status: 'mounted', level: 'L1b', evidence: 'source', message: `${declared.length} option(s), asked for in the workbench` } }
      },
    })
  }

  /** The `userConfig` values a plugin's parts get now: saved (sensitive ones once read), else the declared default. */
  userConfigValues(plugin: Pick<ForeignPlugin, 'id' | 'manifest'>): Record<string, string> {
    return effectiveValues(userConfigOptions(plugin.manifest), this.userConfig.saved(plugin.id))
  }

  /** The scanned plugin of an installed id. */
  private installedPlugin(id: string): ForeignPlugin {
    const record = this.ledger.live.get(id)?.record
    if (record === undefined) throw new HarnessError('not-installed', `no installed plugin ${id}`)
    return this.ledger.scan(record.root, record.source)
  }

  /**
   * A plugin's options as the Configure form shows them: each declared option with whether it has a value, and the
   * value of a non-sensitive one. A sensitive value never leaves the Host ("never the text of a sensitive one", as
   * `claude plugin configure --json` puts it), nor does its manifest default: a sensitive option says only whether it
   * has a value (`set`) and a default (`hasDefault`).
   */
  async pluginConfig(id: string): Promise<{ readonly options: ReadonlyArray<UserConfigOption & { readonly set: boolean; readonly value?: UserConfigValue; readonly hasDefault?: boolean }>; readonly unset: readonly string[] }> {
    const plugin = this.installedPlugin(id)
    await this.userConfig.ensure(id)
    const declared = userConfigOptions(plugin.manifest)
    // Each value as the declaration reads it: a sensitive option's from the secret store, any other's from the options file.
    // A value in the store the declaration does not name (an update not applied yet) counts as unset and is never shown.
    const saved = this.userConfig.savedAs(id, new Set(declared.filter(option => option.sensitive).map(option => option.key)))
    return {
      options: declared.map(option => {
        if (option.sensitive) {
          const { default: fallback, ...shown } = option
          return { ...shown, set: this.userConfig.hasSecret(id, option.key), hasDefault: fallback !== undefined }
        }
        const value = ownValue(saved, option.key)
        return { ...option, set: value !== undefined, ...(value !== undefined ? { value } : {}) }
      }),
      unset: unsetRequired(declared, saved),
    }
  }

  /**
   * Save values for an installed plugin's options, then mount the parts that use them again so they start with the
   * new values (the path Retry and startup take). Every value is checked first; one refused saves nothing.
   * @returns the keys saved or cleared, and the options still required and unset.
   */
  configure(id: string, input: UserConfigInput): Promise<{ readonly saved: readonly string[]; readonly unset: readonly string[] }> {
    return this.ledger.exclusive(async () => {
      const plugin = this.installedPlugin(id)
      const declared = userConfigOptions(plugin.manifest)
      const { set, clear } = validateUserConfig(declared, input)
      await this.userConfig.save(id, set, clear, new Set(declared.filter(option => option.sensitive).map(option => option.key)))
      const changed = new Set([...Object.keys(set), ...clear])
      // The parts that use a changed option (skills and agents show it in their text), every hooks part (its processes get every option as
      // `CLAUDE_PLUGIN_OPTION_<KEY>`), and the options' own part.
      const affected = new Set(plugin.components.filter(component =>
        component.kind === 'hooks'
        || contentReferences(component).some(key => changed.has(key))
        || (component.kind === 'other' && component.originalKind === 'user-config')
        || (component.kind === 'code' && component.runtime === 'claude-mod')
        || partOptions(plugin, component, declared).keys.some(key => changed.has(key))).map(component => component.id))
      await this.ledger.remountNow(id, affected)
      return { saved: [...changed], unset: unsetRequired(declared, this.userConfig.savedAs(id, new Set(declared.filter(option => option.sensitive).map(option => option.key)))) }
    })
  }

  /**
   * The person's own settings of a harness as they are now, and whether they are migrated (with the parts switched
   * off there): what decides whether the hooks of its plugins find the MCP servers they call from those settings.
   */
  ownSettings(source: string): OwnSettings {
    return ownSettingsOf(source, id => this.ledger.live.get(id)?.record)
  }

  /** A session's working directory, as hooks and commands see it. */
  directory(agent: unknown, signal: AbortSignal): Promise<string> {
    return sessionDirectory(this.ctx, agent, signal)
  }

  // ---------------------------------------------------------------------------
  // Rows
  // ---------------------------------------------------------------------------

  /** Register the mounter of one kind of component; see {@link Ledger.registerMounter}. */
  registerMounter(kind: MountKind, mounter: Mounter): Disposer {
    return this.ledger.registerMounter(kind, mounter)
  }

  /** Offer a row's API to the other rows while the row runs. */
  provide<K extends keyof RowApis>(name: K, api: RowApis[K]): Disposer {
    if (this.apis.has(name)) throw new Error(`the ${name} row's API is already provided`)
    this.apis.set(name, api)
    for (const watcher of this.watchers.get(name) ?? []) watcher.release = this.use(name, watcher.use as (api: RowApis[K]) => Disposer | void, api)
    return () => {
      if (this.apis.get(name) !== api) return
      this.apis.delete(name)
      for (const watcher of this.watchers.get(name) ?? []) {
        const release = watcher.release
        watcher.release = undefined
        this.release(name, release)
      }
    }
  }

  /** A row's API, or undefined while that row is off. */
  lookup<K extends keyof RowApis>(name: K): RowApis[K] | undefined {
    return this.apis.get(name) as RowApis[K] | undefined
  }

  /**
   * Use a row's API whenever it is there: `use` runs now if the row runs, and
   * again each time it starts; what `use` returns is released when the row
   * stops or the returned disposer runs.
   */
  watch<K extends keyof RowApis>(name: K, use: (api: RowApis[K]) => Disposer | void): Disposer {
    const watcher: { use: (api: never) => Disposer | void; release?: Disposer | void } = { use: use as (api: never) => Disposer | void }
    const watchers = this.watchers.get(name) ?? new Set()
    this.watchers.set(name, watchers)
    watchers.add(watcher)
    const api = this.lookup(name)
    if (api !== undefined) watcher.release = this.use(name, use, api)
    return () => {
      watchers.delete(watcher)
      this.release(name, watcher.release)
    }
  }

  private use<K extends keyof RowApis>(name: K, use: (api: RowApis[K]) => Disposer | void, api: RowApis[K]): Disposer | void {
    try {
      return use(api)
    } catch (error: unknown) {
      this.fault(name, error)
      return undefined
    }
  }

  private release(name: keyof RowApis, release: Disposer | void): void {
    try {
      release?.()
    } catch (error: unknown) {
      this.fault(name, error)
    }
  }

  /** Record a row's failure (a listener that threw, a part that did not start) for the workbench. */
  fault(row: string, error: unknown): void {
    this.recentFaults.push({ row, at: new Date().toISOString(), message: redactSecrets(messageOf(error)) })
    if (this.recentFaults.length > MAX_FAULTS) this.recentFaults.splice(0, this.recentFaults.length - MAX_FAULTS)
  }

  /** The latest row failures, oldest first. */
  faults(): readonly RowFault[] {
    return [...this.recentFaults]
  }

  /** Runtime evidence for one component. */
  observe(componentId: string, signal: string, ok: boolean, detail: string): void {
    this.ledger.observe(componentId, { signal, ok, at: new Date().toISOString(), detail } satisfies Observation)
  }

  /** Withdraw a condition that no longer holds, such as a sign-in that completed. */
  clearObservation(componentId: string, signal: string): void {
    this.ledger.observe(componentId, { clear: signal })
  }

  // ---------------------------------------------------------------------------
  // Ledger
  // ---------------------------------------------------------------------------

  /**
   * Restore the durable ledger, then install `preload` roots. An entry may
   * name the dialect to read a multi-harness root as: `codex:<path>`. It
   * takes the ledger's queue at once, so no install or removal can run
   * before the ledger is restored (and write a ledger without its records).
   */
  start(preload: readonly string[] = []): Promise<void> {
    return this.ledger.exclusive(async () => {
      await this.ledger.restoreNow()
      for (const entry of preload) {
        const prefix = /^([a-z][a-z0-9-]*):(.+)$/u.exec(entry)
        const dialect = prefix !== null && dialectOf(prefix[1]!) !== undefined ? prefix : undefined
        const root = dialect?.[2] ?? entry
        try {
          await this.ledger.applyNow(this.ledger.planNow(root, dialect?.[1] ?? detectSource(resolve(root))))
        } catch (error: unknown) {
          loggerOf(this.ctx)?.warn?.(`harness-forge: preload failed for ${root}: ${messageOf(error)}`)
        }
      }
    })
  }

  /** Settles once every queued install, restore and re-apply (a row that just started mounting) is done. */
  async ready(): Promise<void> {
    let queue: Promise<unknown>
    do {
      queue = this.ledger.queue
      await queue
    } while (queue !== this.ledger.queue)
  }

  /** Build a pure plan for one plugin. */
  plan(root: string, source?: string): Plan {
    return this.ledger.planNow(root, source)
  }

  /** Apply a plan previously returned by {@link plan}. */
  applyById(planId: string): Promise<ApplyResult> {
    const plan = this.ledger.plans.get(planId)
    if (plan === undefined) {
      return Promise.reject(new HarnessError('plan-not-found', `no plan with id ${planId}`, { suggestion: 'Scan again and review the new plan.' }))
    }
    return this.apply(plan)
  }

  /** Apply one reviewed plan. Re-scans the root and refuses a changed source. */
  apply(plan: Plan): Promise<ApplyResult> {
    return this.ledger.exclusive(() => this.ledger.applyNow(plan))
  }

  /** Plan and apply one plugin root. */
  async install(root: string, source?: string): Promise<InstallReport> {
    const result = await this.ledger.exclusive(() => this.ledger.applyNow(this.ledger.planNow(root, source)))
    return this.ledger.report(result)
  }

  /** Undo the actions of one receipt and remove its live registrations. */
  undo(receiptId: string): Promise<boolean> {
    return this.ledger.exclusive(() => this.ledger.undoNow(receiptId))
  }

  /** Switch one part of an installed plugin off or on again; it stays so across restarts. */
  setPartEnabled(pluginId: string, componentId: string, enabled: boolean): Promise<boolean> {
    return this.ledger.exclusive(() => this.ledger.setEnabledNow(pluginId, componentId, enabled))
  }

  /**
   * Remove one installation and every registration it owns. Its data directory goes too, as Claude Code deletes a
   * plugin's `${CLAUDE_PLUGIN_DATA}` on uninstall, unless `keepData`; its `userConfig` values always go. An update or
   * a harness move keeps the plugin's id, so neither reaches here and both stay.
   */
  uninstall(id: string, options: { readonly keepData?: boolean } = {}): Promise<boolean> {
    return this.ledger.exclusive(async () => {
      // Its servers' URLs as they mounted, read while its options still give them.
      let signedIn: string[] | undefined
      try {
        signedIn = this.remoteServerUrls(id)
      } catch (error: unknown) {
        this.fault('mcp', error)
      }
      if (!await this.ledger.teardown(id)) return false
      this.ledger.persist()
      // Its MCP sign-ins go too, as Claude Code's uninstall deletes "the plugin's stored options and secrets"; one kept
      // per server URL stays while what is still installed, or a project's live server, uses that server.
      try {
        if (signedIn !== undefined && signedIn.length > 0) {
          const inUse = [...this.ledger.live.keys()].map(other => this.remoteServerUrls(other))
          if (!inUse.includes(undefined)) forgetSignIns(join(this.dataRoot, MCP_AUTH_DIRECTORY), signedIn, [...inUse.flatMap(urls => urls ?? []), ...this.lookup('mcp')?.remoteUrls() ?? []])
        }
      } catch (error: unknown) {
        this.fault('mcp', error)
      }
      // Its receipts read as what they are: nothing of it is live, and undo answers none of them.
      try {
        retireReceipts(id, receiptsDirectory(this.statePath))
      } catch (error: unknown) {
        this.fault('ledger', error)
      }
      // Its options and secrets go whatever `keepData` says, as Claude Code's uninstall deletes them.
      try {
        await this.userConfig.remove(id)
      } catch (error: unknown) {
        this.fault('ledger', error)
      }
      forgetSensitiveDefaults(id)
      if (options.keepData !== true) {
        // A failure there leaves the removal done.
        try {
          removePluginData(pluginDataDir(this.dataRoot, id))
        } catch (error: unknown) {
          this.fault('ledger', error)
        }
      }
      // A plugin fetched from the network takes its files with it; a failure there leaves the removal done.
      try {
        this.remote.released(id)
      } catch (error: unknown) {
        this.fault('remote', error)
      }
      return true
    })
  }

  /**
   * The URLs an installed plugin's remote MCP servers connect to, as declared and as mounted (expanded with its options
   * and environment): what their sign-ins are kept under. Both what a fresh scan finds and what the ledger recorded at
   * install count. Undefined when which servers it uses is not known: it no longer scans, the scan finds fewer MCP
   * servers than the ledger recorded (its folder moved, its MCP config no longer reads), or a remote server's URL is
   * unknown. A sign-in file is deleted only when that is proven, so unknown keeps it.
   */
  private remoteServerUrls(id: string): string[] | undefined {
    const record = this.ledger.live.get(id)?.record
    if (record === undefined) return []
    const recorded = record.components.filter(component => component.kind === 'mcp')
    let plugin: ForeignPlugin
    try {
      plugin = this.ledger.scan(record.root, record.source)
    } catch {
      return recorded.length > 0 ? undefined : []
    }
    const fresh = plugin.components.filter(component => component.kind === 'mcp')
    if (fresh.length < recorded.length) return undefined
    if (fresh.some(component => (component.transport === 'streamable-http' || component.transport === 'sse') && component.url === undefined)) return undefined
    const vars = mcpVariablesOf(plugin, pluginDataDir(this.dataRoot, plugin.id), this.settings.env(), this.userConfigValues(plugin))
    const declared = [
      ...fresh.flatMap(component => component.transport !== 'stdio' && component.url !== undefined ? [component.url] : []),
      ...recorded.flatMap(component => component.url !== undefined ? [component.url] : []),
    ]
    return [...new Set(declared.flatMap(url => [url, remoteServerUrl({ url }, vars)]))]
  }

  /** An installed plugin's data directory: where it is, whether it exists, and its size (see `pluginDataSize`). */
  pluginData(id: string): { readonly path: string; readonly exists: boolean; readonly bytes: number; readonly partial: boolean } {
    const path = pluginDataDir(this.dataRoot, id)
    return { path, ...pluginDataSize(path) }
  }

  /**
   * Mount a part that failed to mount again, the way it mounted at startup: its row, its switch and the workspace's
   * trust decide as they did. Returns its outcome after.
   */
  retryPart(pluginId: string, componentId: string): Promise<ComponentOutcome | undefined> {
    // The person asked for this start: a stdio server that fails again may be started once more on its own to tell why.
    startProbes.forget(componentId)
    return this.ledger.exclusive(() => this.ledger.retryNow(pluginId, componentId))
  }

  /** Keep a plugin its harness no longer runs as the person's own copy: it mounts again and follows no harness. */
  keep(id: string): Promise<ApplyResult> {
    return this.ledger.exclusive(() => this.ledger.keepNow(id))
  }

  /** Follow the harnesses' updates and removals of migrated plugins; see `follow.ts`. Settles once applied. */
  follow(): Promise<void> {
    return this.ledger.follow()
  }

  /** How far applying the ledger's records has got, while some still are (at startup, after a harness change). */
  applying(): ApplyProgress | undefined {
    return this.ledger.applying()
  }

  /** Scan one plugin without writing anything. */
  scan(root: string, source?: string): ForeignPlugin {
    return this.ledger.scan(root, source)
  }

  /** List current installations in stable name order. */
  list(): readonly InstalledPluginRecord[] {
    return this.ledger.list()
  }

  /** Drop every runtime registration without rewriting the durable ledger. */
  async dispose(): Promise<void> {
    const ledger = this.ledger
    if (ledger.disposed) return
    ledger.disposed = true
    ledger.cancelPrune()
    await ledger.queue.catch(() => undefined)
    if (ledger.persistTimer !== undefined) {
      clearTimeout(ledger.persistTimer)
      ledger.persistTimer = undefined
      ledger.persist()
    }
    // A withdrawal that fails here is recorded as a fault; the others still go.
    for (const id of [...ledger.live.keys()]) await ledger.teardown(id).catch(() => undefined)
    await this.projects.dispose()
  }
}

