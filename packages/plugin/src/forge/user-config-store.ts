/**
 * Where the `userConfig` values a person gives a plugin are kept, the DSH way.
 *
 * Claude Code: "Non-sensitive values are saved under `pluginConfigs` in the user's `settings.json`. Sensitive values
 * go to the platform's secure credential store instead"
 * (https://code.claude.com/docs/en/plugins/manifest-reference.md#where-values-are-stored).
 *
 * Here:
 * - non-sensitive values: `<dataRoot>/user-config/options.json`, keyed by plugin id with an `options` field as
 *   `pluginConfigs` has it, written with mode 0600;
 * - sensitive values: DSH's credential store when the profile has one (`ctx.credentials`, "Store secrets … as
 *   `ctx.credentials.modifyRecord()` records, not configuration", dsh-doc `references/configuration.md`), one record
 *   `harness-compat/<plugin>` of kind `api-key` whose `env` maps option keys to values; a profile without one keeps
 *   them in `<dataRoot>/user-config/secrets.json`, mode 0600, beside nothing else.
 *
 * Neither file is the ledger, and no value is ever logged: every sensitive value is added to the redaction set
 * (`shared/secret-values.ts`), which Diagnostics, the overview, outcomes and faults pass through.
 *
 * Removing a plugin deletes both ("When you uninstall a plugin … Claude Code also deletes the plugin's stored options
 * and secrets", https://code.claude.com/docs/en/plugins/cli-reference.md#plugin-uninstall); an update keeps them, less
 * the options the new version no longer declares.
 * @module @kirkchinese/harness-forge
 */
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { shortHash } from '@kirkchinese/harness-forge-core'
import { forgetSecrets, rememberSecrets } from '../shared/secret-values.js'
import { ownValue, setOwn, valueMap, type UserConfigValue } from '../shared/user-config.js'

/** Mode of the files that hold values: only the person's own account reads them. Windows ignores it. */
const PRIVATE_FILE_MODE = 0o600
/** Mode of their folder. */
const PRIVATE_DIRECTORY_MODE = 0o700
/** The version of both files' format. */
const STORE_VERSION = 1
/** The credential scope: Harness Forge's registered plugin name, which owns the records (`CredentialKey`). */
export const CREDENTIAL_SCOPE = 'harness-compat'
/** A credential key segment: "a lowercase hyphenated identifier" (`credentialKey`). */
const SEGMENT_PATTERN = /^[a-z][a-z0-9-]*$/u
/** Characters of a plugin id kept in its record's segment, before the hash that keeps it unique. */
const SEGMENT_NAME_LENGTH = 48
/** Hex characters of that hash. */
const SEGMENT_HASH_LENGTH = 10

/** The slice of DSH's credential service the store uses (`@deepseek-ai/dsh-credentials`). */
export interface CredentialRecords {
  readRecord(key: string): Promise<{ readonly kind: string; readonly env?: Readonly<Record<string, string>> } | undefined>
  modifyRecord(key: string, mutation: (current: unknown) => Promise<unknown> | unknown): Promise<unknown>
  deleteRecord(key: string): Promise<void>
}

/** The record key of one plugin's sensitive values: `harness-compat/<name>-<hash>`. */
export function credentialKeyOf(pluginId: string): string {
  const name = pluginId.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, SEGMENT_NAME_LENGTH).replace(/-+$/u, '')
  const segment = `plugin-${name.length > 0 ? `${name}-` : ''}${shortHash(pluginId, SEGMENT_HASH_LENGTH)}`
  if (!SEGMENT_PATTERN.test(segment)) throw new Error(`no credential key for ${pluginId}`)
  return `${CREDENTIAL_SCOPE}/${segment}`
}

type Values = Record<string, UserConfigValue>
interface OptionsFile { version: number; plugins: Record<string, { options: Values }> }
interface SecretsFile { version: number; plugins: Record<string, Record<string, string>> }

function readJson<T>(path: string, empty: T): T {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return empty
  }
  // A file that does not parse is never overwritten with less: the person's values may be in it.
  const parsed = JSON.parse(text) as T
  return typeof parsed === 'object' && parsed !== null ? parsed : empty
}

function writePrivate(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true, mode: PRIVATE_DIRECTORY_MODE })
  const temporary = `${path}.${process.pid}.tmp`
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: PRIVATE_FILE_MODE })
  chmodSync(temporary, PRIVATE_FILE_MODE)
  renameSync(temporary, path)
}

/** The values of every plugin; sensitive ones are read once per plugin ({@link ensure}) and kept in memory. */
export class UserConfigStore {
  private readonly optionsPath: string
  private readonly secretsPath: string
  private options: OptionsFile | undefined
  /** Sensitive values read so far, by plugin. */
  private readonly secrets = new Map<string, Record<string, string>>()

  /**
   * @param dir - `<dataRoot>/user-config`.
   * @param credentials - DSH's credential service, when the profile has one, looked up at each use.
   */
  constructor(dir: string, private readonly credentials: () => CredentialRecords | undefined) {
    this.optionsPath = join(dir, 'options.json')
    this.secretsPath = join(dir, 'secrets.json')
  }

  private optionsFile(): OptionsFile {
    this.options ??= readJson<OptionsFile>(this.optionsPath, { version: STORE_VERSION, plugins: {} })
    this.options.plugins ??= {}
    return this.options
  }

  /** Read one plugin's sensitive values, once; before that {@link saved} has its non-sensitive ones only. */
  async ensure(pluginId: string): Promise<void> {
    if (this.secrets.has(pluginId)) return
    const store = this.credentials()
    let values: Record<string, string>
    if (store !== undefined) {
      const record = await store.readRecord(credentialKeyOf(pluginId))
      values = valueMap(Object.entries(record?.kind === 'api-key' ? record.env ?? {} : {}))
    } else {
      values = valueMap(Object.entries(ownValue(readJson<SecretsFile>(this.secretsPath, { version: STORE_VERSION, plugins: {} }).plugins, pluginId) ?? {}))
    }
    this.secrets.set(pluginId, values)
    rememberSecrets(pluginId, Object.values(values))
  }

  /** One plugin's saved values, sensitive ones included once read. */
  saved(pluginId: string): Values {
    return valueMap<UserConfigValue>([...Object.entries(this.plainOf(pluginId)), ...Object.entries(this.secrets.get(pluginId) ?? {})])
  }

  /** One plugin's non-sensitive values, a copy. */
  private plainOf(pluginId: string): Values {
    return valueMap(Object.entries(ownValue(this.optionsFile().plugins, pluginId)?.options ?? {}))
  }

  /** Whether a sensitive option has a value, without the value. */
  hasSecret(pluginId: string, key: string): boolean {
    return (ownValue(this.secrets.get(pluginId), key) ?? '').length > 0
  }

  /**
   * Save values: `set` replaces, `clear` removes, every other saved value stays. `sensitive` names the options whose
   * values go to the secret store; a value given for one is never written to the options file.
   */
  async save(pluginId: string, set: Readonly<Values>, clear: readonly string[], sensitive: ReadonlySet<string>): Promise<void> {
    await this.ensure(pluginId)
    const plain = this.plainOf(pluginId)
    const secret = valueMap(Object.entries(this.secrets.get(pluginId) ?? {}))
    for (const key of clear) {
      delete plain[key]
      delete secret[key]
    }
    for (const [key, value] of Object.entries(set)) {
      if (sensitive.has(key)) {
        setOwn(secret, key, typeof value === 'string' ? value : JSON.stringify(value))
        delete plain[key]
      } else {
        setOwn(plain, key, value)
        delete secret[key]
      }
    }
    await this.write(pluginId, plain, secret)
  }

  /**
   * One plugin's saved values as its declaration reads them: a sensitive option's from the secret store only, any
   * other's from the options file only. A value is never read from the store the declaration does not name.
   */
  savedAs(pluginId: string, sensitive: ReadonlySet<string>): Values {
    const secret = this.secrets.get(pluginId) ?? valueMap<string>()
    return valueMap<UserConfigValue>([
      ...Object.entries(this.plainOf(pluginId)).filter(([key]) => !sensitive.has(key)),
      ...Object.entries(secret).filter(([key]) => sensitive.has(key)),
    ])
  }

  /**
   * Keep only the options a plugin still declares (an update that drops one drops its value), each in the store its
   * declaration names: `declared` maps each key to whether it is sensitive. An option that became sensitive moves from
   * the options file into the secret store; one that stopped being sensitive loses its secret, and is asked for again
   * in plain view: a secret is never moved into plain storage.
   */
  async retain(pluginId: string, declared: ReadonlyMap<string, boolean>): Promise<void> {
    await this.ensure(pluginId)
    const plain = this.plainOf(pluginId)
    const secret = this.secrets.get(pluginId) ?? valueMap<string>()
    const keptPlain = valueMap<UserConfigValue>()
    const keptSecret = valueMap<string>()
    for (const [key, value] of Object.entries(plain)) {
      const sensitive = declared.get(key)
      if (sensitive === true) setOwn(keptSecret, key, typeof value === 'string' ? value : JSON.stringify(value))
      else if (sensitive === false) setOwn(keptPlain, key, value)
    }
    for (const [key, value] of Object.entries(secret)) if (declared.get(key) === true) setOwn(keptSecret, key, value)
    const same = (a: Record<string, unknown>, b: Record<string, unknown>): boolean => Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(key => Object.hasOwn(b, key))
    if (same(plain, keptPlain) && same(secret, keptSecret)) return
    await this.write(pluginId, keptPlain, keptSecret)
  }

  /** Delete every value of a plugin. */
  async remove(pluginId: string): Promise<void> {
    await this.write(pluginId, {}, {}, true)
    this.secrets.delete(pluginId)
  }

  private async write(pluginId: string, plain: Values, secret: Record<string, string>, removing = false): Promise<void> {
    const store = this.credentials()
    const hadSecrets = Object.keys(this.secrets.get(pluginId) ?? {}).length > 0 || removing
    if (store !== undefined) {
      const key = credentialKeyOf(pluginId)
      if (Object.keys(secret).length > 0) await store.modifyRecord(key, () => ({ kind: 'api-key', env: secret }))
      else if (hadSecrets) await store.deleteRecord(key)
    }
    if (store === undefined || removing) {
      const file = readJson<SecretsFile>(this.secretsPath, { version: STORE_VERSION, plugins: {} })
      const plugins = valueMap(Object.entries(file.plugins ?? {}))
      if (Object.keys(secret).length > 0) setOwn(plugins, pluginId, secret)
      else delete plugins[pluginId]
      if (Object.keys(plugins).length > 0) writePrivate(this.secretsPath, { version: STORE_VERSION, plugins })
      else rmSync(this.secretsPath, { force: true })
    }
    const options = this.optionsFile()
    if (Object.keys(plain).length > 0) setOwn(options.plugins, pluginId, { options: plain })
    else delete options.plugins[pluginId]
    writePrivate(this.optionsPath, options)
    forgetSecrets(pluginId)
    if (!removing) {
      this.secrets.set(pluginId, secret)
      rememberSecrets(pluginId, Object.values(secret))
    }
  }
}
