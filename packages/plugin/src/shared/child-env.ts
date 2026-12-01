/**
 * The environment every process of plugin code starts from: DSH's own rule
 * for its children. DSH starts each child from `scrubbedParentEnv()` of
 * `@deepseek-ai/dsh-subprocess`, "the ambient parent environment minus
 * credential-shaped names and minus all `DSH_*` names", to which "a
 * deliberately supplied entry survives because explicit env layers merge
 * after the scrub"; it is exported "so spawners that cannot route through the
 * service … share the one scrub definition" (dsh-subprocess 0.2.2-rc.3,
 * `lib/index.js`). DSH's MCP client starts stdio servers from it.
 *
 * Harness Forge uses DSH's function when the DSH it runs in has one, and a
 * copy of the same rule otherwise. A spawner merges its explicit layers after
 * this base: the plugin environment a harness exports, the part's declared
 * `env`, `user_config` values and Forge's own `HF_*` variables.
 * @module @kirkchinese/harness-forge
 */
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

/** Credential-shaped names DSH does not pass to a child implicitly (`SENSITIVE_ENV_PATTERN` of dsh-subprocess). */
export const SENSITIVE_ENV_PATTERN = /KEY|PASSWORD|SECRET|TOKEN/iu
/** The prefix of DSH's own variables, which no child gets implicitly; matched case-insensitively, as Windows names are. */
const HARNESS_PREFIX = 'DSH_'

type Scrub = () => NodeJS.ProcessEnv

/**
 * DSH's `scrubbedParentEnv`, found where DSH's MCP client finds it:
 * `@deepseek-ai/dsh-subprocess` is a dependency of `@deepseek-ai/dsh-mcp-client`,
 * which Harness Forge resolves from the DSH it runs in. Resolving it through
 * the client, rather than declaring it, keeps one copy of it in the process,
 * whatever the DSH release.
 */
async function loadDshScrub(): Promise<Scrub | undefined> {
  try {
    const client = createRequire(import.meta.url).resolve('@deepseek-ai/dsh-mcp-client')
    const subprocess = createRequire(client).resolve('@deepseek-ai/dsh-subprocess')
    const module = await import(pathToFileURL(subprocess).href) as { scrubbedParentEnv?: unknown }
    return typeof module.scrubbedParentEnv === 'function' ? module.scrubbedParentEnv as Scrub : undefined
  } catch {
    return undefined
  }
}

const dshScrub = await loadDshScrub()

/**
 * The same rule where DSH has no `scrubbedParentEnv`. DSH also sets the proxy
 * it resolved for the child; here the proxy variables of the environment pass
 * as they are.
 */
export function localScrubbedEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !SENSITIVE_ENV_PATTERN.test(key) && !key.toUpperCase().startsWith(HARNESS_PREFIX)) env[key] = value
  }
  return env
}

/** Whether {@link childBaseEnv} is DSH's own function or the copy of its rule. */
export function childEnvSource(): 'dsh' | 'local' {
  return dshScrub !== undefined ? 'dsh' : 'local'
}

/** A fresh base environment for a process of plugin code, read from the environment now. */
export function childBaseEnv(): NodeJS.ProcessEnv {
  return dshScrub?.() ?? localScrubbedEnv()
}
