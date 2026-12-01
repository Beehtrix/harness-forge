import { closeSync, mkdirSync, mkdtempSync, openSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

/** Reads of a whole directory at once, by path: what the size walk must not do before it applies its entry cap. */
const wholeReads = vi.hoisted(() => [] as string[])
vi.mock('node:fs', async importOriginal => {
  const real = await importOriginal<typeof import('node:fs')>()
  return { ...real, readdirSync: ((path: string, ...rest: unknown[]) => { wholeReads.push(String(path)); return (real.readdirSync as (...args: unknown[]) => unknown)(path, ...rest) }) as typeof real.readdirSync }
})
const { DATA_SIZE_MAX_ENTRIES, pluginDataSize } = await import('../src/shared/plugin-environment.js')

const temporary: string[] = []
afterEach(() => {
  wholeReads.length = 0
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** Files past the cap in one flat folder: `readdirSync` of it would hold every name before counting any. */
const PAST_THE_CAP = 10
/** A deadline already passed, to see the walk give up on time alone. */
const NO_TIME = 0

function dataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'hf-data-size-'))
  temporary.push(dir)
  return dir
}

describe('the size of a plugin\'s data directory', () => {
  it('counts a large flat folder as it reads it and stops at the entry cap, without listing it whole first', () => {
    const dir = dataDir()
    for (let index = 0; index < DATA_SIZE_MAX_ENTRIES + PAST_THE_CAP; index++) closeSync(openSync(join(dir, `f${index}`), 'w'))
    expect(pluginDataSize(dir)).toEqual({ exists: true, bytes: 0, partial: true })
    expect(wholeReads).not.toContain(dir)
  })

  it('gives up when its time is spent, and says the size is partial', () => {
    const dir = dataDir()
    writeFileSync(join(dir, 'a'), 'abc')
    expect(pluginDataSize(dir, NO_TIME)).toMatchObject({ exists: true, partial: true })
  })

  it('adds up files in nested folders and does not follow links', () => {
    const dir = dataDir()
    const outside = dataDir()
    writeFileSync(join(outside, 'big'), 'x'.repeat(1000))
    mkdirSync(join(dir, 'sub'))
    writeFileSync(join(dir, 'a'), 'abc')
    writeFileSync(join(dir, 'sub', 'b'), 'de')
    symlinkSync(outside, join(dir, 'link'), 'dir')
    expect(pluginDataSize(dir)).toMatchObject({ exists: true, partial: false })
    expect(pluginDataSize(dir).bytes).toBeLessThan(1000)
    expect(pluginDataSize(join(dir, 'missing'))).toEqual({ exists: false, bytes: 0, partial: false })
  })
})
