/**
 * Real package launchers for the few tests that need one. Unit tests run with
 * stubs of every launcher first on PATH (`scripts/launcher-tripwire.mjs`), so a
 * test that legitimately runs one, such as Forge's own `npm install` against a
 * local registry, names it here and gets the real program from past the stubs.
 */
import { existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

/** Set by the tripwire: the directory of the launcher stubs. */
const STUBS_VARIABLE = 'HF_LAUNCHER_STUBS'

function pathKey(): string {
  return Object.keys(process.env).find(name => name.toUpperCase() === 'PATH') ?? 'PATH'
}

/**
 * The real program `name` on PATH, past the stubs; for `bun` also `BUN_PATH`
 * and `~/.bun/bin`, where its installer puts it.
 * @returns its path, or undefined when this machine has none.
 */
export function realLauncher(name: string): string | undefined {
  const stubs = process.env[STUBS_VARIABLE]
  const extensions = process.platform === 'win32' ? ['.exe', '.cmd'] : ['']
  const dirs = (process.env[pathKey()] ?? '').split(delimiter).filter(dir => dir.length > 0 && dir !== stubs)
  const named = name === 'bun' ? [process.env['BUN_PATH'], join(homedir(), '.bun', 'bin', `bun${process.platform === 'win32' ? '.exe' : ''}`)] : []
  const candidates = [...named.filter((path): path is string => path !== undefined), ...dirs.flatMap(dir => extensions.map(extension => join(dir, `${name}${extension}`)))]
  return candidates.find(candidate => existsSync(candidate))
}

/**
 * Put the real `name` before the stubs on PATH, alone in a directory of its
 * own, so no other launcher comes with it.
 * @returns a function that restores PATH; undefined when there is no real `name`.
 */
export function useRealLauncher(name: string): (() => void) | undefined {
  const real = realLauncher(name)
  if (real === undefined) return undefined
  const dir = mkdtempSync(join(tmpdir(), 'hf-real-launcher-'))
  symlinkSync(real, join(dir, process.platform === 'win32' && real.endsWith('.cmd') ? `${name}.cmd` : name))
  const key = pathKey()
  const saved = process.env[key]
  process.env[key] = [dir, saved ?? ''].join(delimiter)
  return () => {
    if (saved === undefined) delete process.env[key]
    else process.env[key] = saved
    rmSync(dir, { recursive: true, force: true })
  }
}
