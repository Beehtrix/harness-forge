import { describe, expect, it } from 'vitest'
import { dataOption, dataSize } from '../src/client/migrated.js'
import type { Key, TFn } from '../src/client/shared.js'
import english from '../src/client/locale/en.json' with { type: 'json' }
import chinese from '../src/client/locale/zh.json' with { type: 'json' }

const tIn = (strings: Record<string, string>): TFn => (key: Key) => strings[key] ?? key

describe('Remove\'s data option', () => {
  it('is not offered for an empty or missing folder, which the live test showed as "1 KB"', () => {
    for (const t of [tIn(english), tIn(chinese)]) {
      expect(dataOption({ exists: true, bytes: 0, partial: false }, t)).toBeUndefined()
      expect(dataOption({ exists: false, bytes: 0, partial: false }, t)).toBeUndefined()
      expect(dataOption(undefined, t)).toBeUndefined()
    }
  })

  it('says the real size otherwise, in English and Chinese', () => {
    expect(dataOption({ exists: true, bytes: 300, partial: false }, tIn(english))).toBe('Delete its data (1 KB)')
    expect(dataOption({ exists: true, bytes: 2048, partial: false }, tIn(english))).toBe('Delete its data (2 KB)')
    expect(dataOption({ exists: true, bytes: 3 * 1024 * 1024, partial: false }, tIn(chinese))).toBe('删除它的数据（3.0 MB）')
    // Only part of it could be read: what was read is a lower bound, even when it is nothing.
    expect(dataOption({ exists: true, bytes: 0, partial: true }, tIn(english))).toBe('Delete its data (more than 0 KB)')
  })

  it('never rounds nothing up to a kilobyte', () => {
    expect(dataSize(0, false, tIn(english))).toBe('empty')
    expect(dataSize(0, false, tIn(chinese))).toBe('空')
  })
})
