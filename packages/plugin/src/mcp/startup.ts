/**
 * Why a stdio MCP server does not start, told in full. Neither path that
 * starts one keeps what the server says: DSH's `mcp-client` leaves its
 * stderr to the DSH process and the capability catalog drops it
 * (`stderr: 'ignore'`), so both report only the transport's "Connection
 * closed". Two cheap steps fill that in:
 *
 * - a preflight before the mount: the working directory exists, and every
 *   directory a path variable in the command, arguments or working directory
 *   names exists (the plugin's data directory has been created by then);
 * - after a start that failed because the server's transport closed after it
 *   started, the same command started once more on its own, bounded in time,
 *   for its exit code or signal and the last lines of its stderr
 *   ({@link StartProbes}).
 * @module @kirkchinese/harness-forge/mcp
 */
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { createHash } from 'node:crypto'
import { statSync } from 'node:fs'
import { PLUGIN_VARIABLES, referencedVariables, variableValue, type PartContract, type PartPlaces } from '../shared/plugin-environment.js'
import { scrub } from '../forge/remote/fetch.js'
import { redactSecrets } from '../shared/secret-values.js'
import { childBaseEnv } from '../shared/child-env.js'
import { killProcessTree } from '../hooks/process.js'

/** The most stderr kept from a failed server, from its end: a reason, not a log. */
export const STDERR_TAIL_BYTES = 4096
/** The most stderr lines a reason quotes: npm's `ENOENT` report, say, takes about eight. */
export const STDERR_TAIL_LINES = 12
/**
 * How long the server started again on its own may run: a server that exits
 * at once (a missing directory, a bad argument) has by then, and one that
 * keeps running has started and failed later, in the MCP handshake.
 */
export const START_PROBE_MS = 5000

/**
 * What stands in the way of starting a server, before it is started: a
 * working directory or a directory-valued variable that does not exist.
 * @returns the findings, empty when none.
 */
export function preflight(config: Record<string, unknown>, texts: readonly string[], contract: PartContract, places: PartPlaces): string[] {
  const findings: string[] = []
  const cwd = String(config['cwd'])
  if (!isDirectory(cwd)) findings.push(`its working directory ${cwd} does not exist`)
  const named = new Set(texts.flatMap(text => referencedVariables(text, contract)))
  for (const variable of named) {
    if (!PLUGIN_VARIABLES[variable].directory) continue
    const value = variableValue(variable, places)
    if (value !== undefined && !isDirectory(value)) findings.push(`\${${variable}} is ${value}, which does not exist`)
  }
  return findings
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** The last {@link STDERR_TAIL_LINES} non-empty lines of a stderr tail, with credentials in URLs and sensitive option values removed. */
export function stderrTail(text: string): string {
  const lines = text.split(/\r?\n/u).map(line => line.trimEnd()).filter(line => line.length > 0)
  return redactSecrets(scrub(lines.slice(-STDERR_TAIL_LINES).join('\n')))
}

/** How a probe starts its process: `child_process.spawn`, or a stub in tests. */
export type ProbeSpawner = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess

/** The MCP SDK's code for a transport that closed after the server started (`SdkErrorCode.ConnectionClosed`). */
const SDK_CONNECTION_CLOSED = 'CONNECTION_CLOSED'
/**
 * The capability catalog's whole problem text for the same (`McpSource.start`): it keeps only the message, so that
 * message, exactly, is the evidence.
 */
const CATALOG_CONNECTION_CLOSED = 'discovery failed: Connection closed'
/**
 * Errors that show the server was still running when the wait for it ended. A
 * second start would only run for {@link START_PROBE_MS} and say it kept
 * running, so it is not made.
 */
const STILL_RUNNING = /\btimed? ?out\b|\bdid not become ready\b/iu

/** The most links of a `cause` chain read. */
const MAX_CAUSES = 16

/** An error and its causes. */
function chain(error: unknown): unknown[] {
  const found: unknown[] = []
  for (let current: unknown = error; current !== undefined && found.length < MAX_CAUSES; current = current instanceof Error ? current.cause : undefined) {
    found.push(current)
    if (!(current instanceof Error)) break
  }
  return found
}

/**
 * Whether one error shows the server's transport closed after the host started the server: the MCP SDK's error with
 * the code {@link SDK_CONNECTION_CLOSED}, or the catalog's problem text equal to {@link CATALOG_CONNECTION_CLOSED}.
 * Nothing else does. A spawn error is not: the check before the mount already names a program that cannot be found
 * or run, and a second start would add nothing. Neither host gives the server's exit code or signal.
 */
function transportClosed(item: unknown): boolean {
  if (typeof item !== 'object' || item === null) return false
  const fields = item as { code?: unknown; catalogProblem?: unknown }
  // The catalog's text exactly as it words it, untrimmed: nothing near it counts.
  return fields.code === SDK_CONNECTION_CLOSED || fields.catalogProblem === CATALOG_CONNECTION_CLOSED
}

/** Whether a failed start shows the server ran and ended (see {@link transportClosed}). */
export function serverRanAndEnded(error: unknown): boolean {
  const links = chain(error)
  if (links.some(link => STILL_RUNNING.test(link instanceof Error ? link.message : String(link)))) return false
  return links.some(transportClosed)
}

/**
 * Starting a failed stdio server once more on its own, to tell why it failed.
 *
 * The probe runs the plugin's own command, which may be a package launcher
 * that downloads and runs third-party code (`npx`, `uvx`), so it runs only
 * when that tells something the error did not ({@link serverRanAndEnded}), and
 * at most once per part and configuration while Harness Forge runs: a part
 * that fails at every Forge start, every session or every reload is not
 * started a second time for the same answer. A Retry the person asks for
 * ({@link forget}) allows one more, for the configuration that Retry starts.
 */
export class StartProbes {
  /** Part id and configuration fingerprint of every probe made. */
  private readonly made = new Set<string>()
  /** Parts a Retry allowed one more probe, used by their next failed start whatever its configuration. */
  private readonly retried = new Set<string>()
  private readonly spawner: ProbeSpawner
  private readonly timeoutMs: number

  constructor(options: { readonly spawner?: ProbeSpawner; readonly timeoutMs?: number } = {}) {
    this.spawner = options.spawner ?? spawn
    this.timeoutMs = options.timeoutMs ?? START_PROBE_MS
  }

  /**
   * Why a failed start failed, from a second start, when one is worth making.
   * @param program - the program as it was resolved on PATH.
   * @returns what the second start showed, or undefined when none was made.
   */
  async explain(partId: string, config: Record<string, unknown>, program: string, error: unknown): Promise<string | undefined> {
    // The Retry's allowance goes to the start that Retry made, whether or not it is worth a probe.
    const retried = this.retried.delete(partId)
    if (!serverRanAndEnded(error)) return undefined
    const key = `${partId}\0${fingerprint(config, program)}`
    if (this.made.has(key) && !retried) return undefined
    this.made.add(key)
    return this.run(config, program)
  }

  /**
   * Allow one more probe of a part, as a Retry the person asked for: its next
   * failed start only, in the configuration it starts with. Other
   * configurations probed before stay probed, so alternating between them
   * allows no more probes than Retries.
   */
  forget(partId: string): void {
    this.retried.add(partId)
  }

  /**
   * Start the server's command once more on its own, as DSH's MCP client
   * starts it: its arguments, working directory and DSH's scrubbed environment
   * with its configured `env` over it (`buildChildEnv` of dsh-mcp-client). Tell
   * what happened within the probe's time: its exit code or signal, or that it
   * kept running, with the end of its stderr. Its stdin stays open and silent,
   * so a server waits there as it would for a client. A command that cannot be
   * spawned at all is told by the spawn error. Whatever it started is ended
   * with it, on every platform.
   * @param program - the program as it was resolved on PATH.
   */
  run(config: Record<string, unknown>, program: string): Promise<string> {
    const args = (config['args'] as readonly string[] | undefined) ?? []
    const shim = /\.(cmd|bat)$/iu.test(program)
    const command = shim ? process.env['ComSpec'] ?? 'cmd.exe' : program
    const argv = shim ? ['/d', '/s', '/c', program, ...args] : [...args]
    return new Promise((resolve) => {
      let tail = Buffer.alloc(0)
      let settled = false
      let child: ChildProcess | undefined
      const finish = (what: string): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        // A launcher that exited may have left what it started (npx leaves the package's node): the tree goes too.
        if (child !== undefined) killProcessTree(child)
        const said = stderrTail(tail.toString('utf8'))
        resolve(said.length > 0 ? `${what}; its last stderr lines:\n${said}` : `${what}, writing nothing to stderr`)
      }
      const timer = setTimeout(() => {
        finish(`started again on its own, it was still running after ${String(this.timeoutMs / 1000)}s, so it starts but did not complete the MCP handshake`)
      }, this.timeoutMs)
      try {
        child = this.spawner(command, argv, {
          cwd: String(config['cwd']),
          env: { ...childBaseEnv(), ...(config['env'] as Record<string, string> | undefined) },
          stdio: ['pipe', 'ignore', 'pipe'],
          windowsHide: true,
          // Its own process group on POSIX, which `killProcessTree` ends whole.
          detached: process.platform !== 'win32',
        })
      } catch (error: unknown) {
        finish(`started again on its own, it could not start: ${error instanceof Error ? error.message : String(error)}`)
        return
      }
      child.stderr?.on('data', (chunk: Buffer) => {
        tail = Buffer.concat([tail, chunk])
        if (tail.length > STDERR_TAIL_BYTES) tail = tail.subarray(tail.length - STDERR_TAIL_BYTES)
      })
      child.on('error', (error) => { finish(`started again on its own, it could not start: ${error.message}`) })
      child.on('close', (code, signal) => {
        finish(signal !== null ? `started again on its own, it was ended by ${signal}` : `started again on its own, it exited with code ${String(code)}`)
      })
    })
  }
}

/** A configuration's identity, without keeping its values (its `env` may hold credentials). */
function fingerprint(config: Record<string, unknown>, program: string): string {
  return createHash('sha256').update(JSON.stringify([program, config['args'], config['cwd'], config['env']])).digest('hex')
}

/** The probes of this Harness Forge process: the MCP row and agent profiles mount through it, a Retry clears it. */
export const startProbes = new StartProbes()
