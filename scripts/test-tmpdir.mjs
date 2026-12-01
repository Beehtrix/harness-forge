/**
 * Unit tests leave nothing in the temporary folder. A test that makes a
 * folder with `mkdtempSync(join(tmpdir(), …))` and does not remove it, or a
 * worker Vitest ends before its cleanup runs, would otherwise leave it there
 * for good. This global setup points the temporary folder of the whole run
 * (`TMPDIR`, and `TEMP` and `TMP` on Windows, which `os.tmpdir()` reads) at a
 * folder of its own, which the workers Vitest starts inherit, and removes
 * that folder when the run ends. Every Vitest config of the workspace lists
 * this file in `globalSetup`.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** The variables `os.tmpdir()` reads: `TMPDIR` on POSIX, `TEMP` then `TMP` on Windows. */
const TEMPORARY_VARIABLES = ['TMPDIR', 'TEMP', 'TMP']

/** Point the run's temporary folder at a folder of its own; the returned teardown removes it. */
export default function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'hf-test-run-'))
  const before = Object.fromEntries(TEMPORARY_VARIABLES.map(name => [name, process.env[name]]))
  for (const name of TEMPORARY_VARIABLES) process.env[name] = dir
  return () => {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}
