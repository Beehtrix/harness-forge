/**
 * Unit tests never start package launchers. A launcher (`npx`, `uvx`, …)
 * downloads and runs third-party code, so a test that reaches one runs a
 * plugin for real: an MCP part of a fixture that names `uvx arxiv-mcp-server`
 * once did, through the start probe. This global setup puts stubs of every
 * launcher first on PATH for the whole run; a stub records its arguments and
 * exits 127 (command not found) without running anything, and the run fails
 * at teardown, listing the calls, when any stub was called.
 *
 * A test that needs a real launcher takes it from a known path, never from
 * PATH. Every Vitest config of the workspace lists this file in
 * `globalSetup`; the DSH end-to-end run (`pnpm e2e`) does not use Vitest.
 */
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

/** The programs that fetch and run packages, or run containers, by name. */
export const LAUNCHERS = ['npx', 'uvx', 'uv', 'bunx', 'pipx', 'docker', 'pnpm', 'yarn', 'npm', 'bun', 'deno']

/** The exit code of a stub: the shell's "command not found", so a caller sees the launcher as missing. */
const NOT_FOUND = 127

/**
 * Calls that run no package code and so do not fail the run. The Workbench
 * looks for a Bun by asking `bun --version` (`findBun`); the stub answers
 * 127, so the overview sees no Bun, as on a machine without one.
 */
const HARMLESS = new Set(['bun --version'])

/** The variable that names the stub directory, so a test that needs a real launcher can look past it (`test/launchers.ts`). */
export const STUBS_VARIABLE = 'HF_LAUNCHER_STUBS'

/** Install the stubs; the returned teardown fails the run when one was called. */
export default function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'hf-launcher-tripwire-'))
  const log = join(dir, 'calls.log')
  for (const name of LAUNCHERS) {
    if (process.platform === 'win32') {
      writeFileSync(join(dir, `${name}.cmd`), `@echo off\r\n>>"${log}" echo ${name} %*\r\nexit /b ${String(NOT_FOUND)}\r\n`)
    } else {
      const stub = join(dir, name)
      writeFileSync(stub, `#!/bin/sh\nprintf '%s' '${name}' >> '${log}'\nfor arg in "$@"; do printf ' %s' "$arg" >> '${log}'; done\necho >> '${log}'\nexit ${String(NOT_FOUND)}\n`)
      chmodSync(stub, 0o755)
    }
  }
  // Windows spells the variable `Path`; the workers Vitest starts inherit this process's environment.
  const key = Object.keys(process.env).find(name => name.toUpperCase() === 'PATH') ?? 'PATH'
  process.env[key] = [dir, process.env[key] ?? ''].join(delimiter)
  process.env[STUBS_VARIABLE] = dir
  return () => {
    const calls = existsSync(log) ? readFileSync(log, 'utf8').split(/\r?\n/u).map(line => line.trim()).filter(line => line.length > 0 && !HARMLESS.has(line)) : []
    rmSync(dir, { recursive: true, force: true })
    if (calls.length > 0) {
      throw new Error(`Unit tests started package launchers (stubbed, nothing ran); give these tests stubs instead:\n${calls.map(call => `  ${call}`).join('\n')}`)
    }
  }
}
