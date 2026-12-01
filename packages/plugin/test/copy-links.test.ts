import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { copyTree, extractTarGz, treeDigest } from '../src/forge/remote/archive.js'
import { recordGitLinks, RemoteFetcher } from '../src/forge/remote/fetch.js'
import { HarnessForge } from '../src/forge/service.js'

// Links are made with symlinkSync, which needs privileges on Windows; the copy itself is checked there through
// `core.symlinks=false` stubs, which is what a Windows checkout holds.
const POSIX = process.platform !== 'win32'

const temporary: string[] = []
function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'harness-forge-links-'))
  temporary.push(root)
  return root
}
const forges: HarnessForge[] = []
afterEach(async () => {
  for (const forge of forges.splice(0)) await forge.dispose()
  for (const root of temporary.splice(0)) rmSync(root, { recursive: true, force: true })
})

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=T', ...args], { cwd, encoding: 'utf8' }).trim()
}

function write(root: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }
}

const skill = (name: string, body: string): string => `---\nname: ${name}\ndescription: ${name} skill\n---\n\n${body}\n`

/** The links of the fixture plugin, as `path -> target` inside `plugin/`. */
const LINKS: Record<string, string> = {
  'CLAUDE.md': 'real.md',
  skills: 'docs',
  out: '../outside.txt',
  shared: '../shared',
  loop1: 'loop2',
  loop2: 'loop1',
  'docs/up': '..',
  abs: '/etc/hostname',
  dangling: 'nothing.md',
}

/** A repository with a plugin in `plugin/` holding every kind of link, committed as git links (mode 120000). */
function fixtureRepo(): { dir: string; url: string } {
  const dir = tempRoot()
  git(dir, 'init', '-q', '-b', 'main')
  write(dir, {
    'outside.txt': 'OUTSIDE',
    'shared/skills/s/SKILL.md': skill('s', 'SHARED'),
    'plugin/.claude-plugin/plugin.json': '{"name":"linked"}',
    'plugin/real.md': 'REAL',
    'plugin/docs/a/SKILL.md': skill('a', 'A'),
    'plugin/docs/deep/b.md': 'B',
  })
  git(dir, 'add', '.')
  // Written as git objects, so the repository holds the same links on every platform.
  for (const [path, target] of Object.entries(LINKS)) {
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: dir, input: target, encoding: 'utf8' }).trim()
    git(dir, 'update-index', '--add', '--cacheinfo', `120000,${blob},plugin/${path}`)
  }
  git(dir, 'commit', '-qm', 'links')
  return { dir, url: pathToFileURL(dir).href }
}

/** Every path under `dir`, with what it is: no link may be among them. */
function kinds(dir: string, prefix = ''): string[] {
  return readdirSync(dir).sort().flatMap((name) => {
    const stat = lstatSync(join(dir, name))
    const path = `${prefix}${name}`
    if (stat.isSymbolicLink()) return [`${path} LINK`]
    return stat.isDirectory() ? [`${path}/`, ...kinds(join(dir, name), `${path}/`)] : [path]
  })
}

const EXPECTED_TREE = [
  '.claude-plugin/', '.claude-plugin/plugin.json',
  'CLAUDE.md',
  'docs/', 'docs/a/', 'docs/a/SKILL.md', 'docs/deep/', 'docs/deep/b.md',
  'real.md',
  'skills/', 'skills/a/', 'skills/a/SKILL.md', 'skills/deep/', 'skills/deep/b.md',
]

const EXPECTED_LEFT_OUT = [
  { path: 'abs', reason: 'outside' },
  { path: 'dangling', reason: 'missing' },
  { path: 'docs/up', reason: 'cycle' },
  { path: 'loop1', reason: 'loop' },
  { path: 'loop2', reason: 'loop' },
  { path: 'out', reason: 'outside' },
  { path: 'shared', reason: 'outside' },
  { path: 'skills/up', reason: 'cycle' },
]

const byPath = (items: ReadonlyArray<{ path: string; reason: string }>): Array<{ path: string; reason: string }> => items.map(({ path, reason }) => ({ path, reason })).sort((a, b) => a.path.localeCompare(b.path))

describe('links inside a fetched plugin', { timeout: 60_000 }, () => {
  it('copies links that stay inside the plugin as regular files and folders, and names every other one with its reason', async () => {
    const source = fixtureRepo()
    const fetcher = new RemoteFetcher(tempRoot())
    const checkout = await fetcher.checkout({ kind: 'git', url: source.url, subpath: 'plugin' })
    const from = RemoteFetcher.inside(checkout.dir, 'plugin', checkout.links)
    const dest = join(tempRoot(), 'copy')
    const leftOut = copyTree(from, dest, checkout.dir, undefined, { links: checkout.links })
    expect(kinds(dest)).toEqual(EXPECTED_TREE)
    expect(readFileSync(join(dest, 'CLAUDE.md'), 'utf8')).toBe('REAL')
    expect(readFileSync(join(dest, 'skills/a/SKILL.md'), 'utf8')).toContain('A')
    expect(byPath(leftOut)).toEqual(EXPECTED_LEFT_OUT)
    // The checkout itself holds no link and no `core.symlinks=false` stub, whatever the platform.
    expect(existsSync(join(checkout.dir, 'plugin', 'CLAUDE.md'))).toBe(false)
  })

  it.skipIf(!POSIX)('gives the same copy from real links and from core.symlinks=false text stubs', async () => {
    const source = fixtureRepo()
    const fetcher = new RemoteFetcher(tempRoot())
    const checkout = await fetcher.checkout({ kind: 'git', url: source.url, subpath: 'plugin' })
    const fetched = join(tempRoot(), 'fetched')
    copyTree(RemoteFetcher.inside(checkout.dir, 'plugin', checkout.links), fetched, checkout.dir, undefined, { links: checkout.links })

    // Linux and macOS: git writes real links, read from the file system.
    const real = join(tempRoot(), 'real')
    execFileSync('git', ['clone', '-q', '-c', 'core.symlinks=true', source.url, real])
    expect(lstatSync(join(real, 'plugin/skills')).isSymbolicLink()).toBe(true)
    const fromReal = join(tempRoot(), 'from-real')
    const realLeftOut = copyTree(join(real, 'plugin'), fromReal, real)

    // Windows without the privilege: git writes each link as a text file holding its target.
    const stubs = join(tempRoot(), 'stubs')
    execFileSync('git', ['clone', '-q', '-c', 'core.symlinks=false', source.url, stubs])
    expect(readFileSync(join(stubs, 'plugin/skills'), 'utf8')).toBe('docs')
    const table = recordGitLinks(stubs, execFileSync('git', ['ls-tree', '-r', '-z', 'HEAD'], { cwd: stubs, encoding: 'utf8' }))
    const fromStubs = join(tempRoot(), 'from-stubs')
    const stubLeftOut = copyTree(join(stubs, 'plugin'), fromStubs, stubs, undefined, { links: table })

    expect(treeDigest(fromReal)).toBe(treeDigest(fetched))
    expect(treeDigest(fromStubs)).toBe(treeDigest(fetched))
    expect(byPath(realLeftOut)).toEqual(EXPECTED_LEFT_OUT)
    expect(byPath(stubLeftOut)).toEqual(EXPECTED_LEFT_OUT)
  })

  it('counts what links copy against the copy\'s size and file budgets', async () => {
    const dir = tempRoot()
    write(dir, { 'plugin/big/one.txt': 'x'.repeat(100) })
    const links = new Map(Array.from({ length: 20 }, (_, index) => [join(dir, 'plugin', `alias${String(index)}`), 'big'] as const))
    expect(() => copyTree(join(dir, 'plugin'), join(tempRoot(), 'bytes'), dir, { maxBytes: 1000, maxEntries: 1000 }, { links })).toThrow(/larger than/u)
    expect(() => copyTree(join(dir, 'plugin'), join(tempRoot(), 'entries'), dir, { maxBytes: 1_000_000, maxEntries: 30 }, { links })).toThrow(/larger than/u)
  })

  it('keeps a link to elsewhere in the marketplace when the link root is the marketplace', () => {
    const dir = tempRoot()
    write(dir, { 'shared/skills/s/SKILL.md': skill('s', 'SHARED'), 'plugins/x/.claude-plugin/plugin.json': '{"name":"x"}' })
    const links = new Map([[join(dir, 'plugins/x/skills'), '../../shared/skills']])
    const asPlugin = copyTree(join(dir, 'plugins/x'), join(tempRoot(), 'plugin'), dir, undefined, { links })
    expect(byPath(asPlugin)).toEqual([{ path: 'skills', reason: 'outside' }])
    const dest = join(tempRoot(), 'market')
    expect(copyTree(join(dir, 'plugins/x'), dest, dir, undefined, { links, linkRoot: dir })).toEqual([])
    expect(readFileSync(join(dest, 'skills/s/SKILL.md'), 'utf8')).toContain('SHARED')
  })

  it('never copies a .git folder, reached through a link to a file in it or to the folder itself', () => {
    const dir = tempRoot()
    write(dir, {
      '.git/config': '[remote "origin"]\n\turl = https://user:secret-token@example.invalid/repo.git\n',
      'plugins/x/.claude-plugin/plugin.json': '{"name":"x"}',
      'plugins/x/skills/s/SKILL.md': skill('s', 'OWN'),
    })
    const links = new Map([
      [join(dir, 'plugins/x/skills/s/config.md'), '../../../../.git/config'],
      [join(dir, 'plugins/x/history'), '../../.git'],
    ])
    const dest = join(tempRoot(), 'market')
    expect(byPath(copyTree(join(dir, 'plugins/x'), dest, dir, undefined, { links, linkRoot: dir }))).toEqual([
      { path: 'history', reason: 'git' },
      { path: 'skills/s/config.md', reason: 'git' },
    ])
    expect(existsSync(join(dest, 'skills/s/config.md'))).toBe(false)
    expect(existsSync(join(dest, 'history'))).toBe(false)
    expect(readFileSync(join(dest, 'skills/s/SKILL.md'), 'utf8')).toContain('OWN')
  })

  it('records the links of a GitHub tarball instead of refusing it, when asked to', async () => {
    const pad = (data: Buffer): Buffer => Buffer.concat([data, Buffer.alloc((512 - data.length % 512) % 512)])
    const header = (name: string, size: number, type: string, linkname = ''): Buffer => {
      const block = Buffer.alloc(512)
      block.write(name, 0, 100)
      block.write('0000644\0', 100)
      block.write(`${size.toString(8).padStart(11, '0')}\0`, 124)
      block.write(type, 156)
      block.write(linkname, 157, 100)
      block.write('ustar\0', 257)
      return block
    }
    const body = Buffer.from('REAL')
    const tar = gzipSync(Buffer.concat([header('root/real.md', body.length, '0'), pad(body), header('root/CLAUDE.md', 0, '2', 'real.md'), Buffer.alloc(1024)]))
    await expect(extractTarGz(tar, join(tempRoot(), 'refused'), { strip: 1 })).rejects.toThrow(/link or special file/u)
    const dest = join(tempRoot(), 'out')
    const links = new Map<string, string>()
    await extractTarGz(tar, dest, { strip: 1, links })
    expect([...links]).toEqual([['CLAUDE.md', 'real.md']])
    expect(readdirSync(dest)).toEqual(['real.md'])
  })
})

describe.skipIf(!POSIX)('links in a marketplace on this computer', { timeout: 60_000 }, () => {
  it('copies a plugin\'s links into the marketplace as files, and names the ones leading out of it', async () => {
    const market = tempRoot()
    const outside = tempRoot()
    write(outside, { 'secret.txt': 'SECRET' })
    write(market, {
      '.claude-plugin/marketplace.json': JSON.stringify({ name: 'home-market', plugins: [{ name: 'x', source: './plugins/x' }] }),
      'plugins/x/.claude-plugin/plugin.json': '{"name":"x"}',
      'plugins/x/README.md': 'README',
      'shared/skills/s/SKILL.md': skill('s', 'SHARED'),
    })
    symlinkSync('../../shared/skills', join(market, 'plugins/x/skills'), 'dir')
    symlinkSync('README.md', join(market, 'plugins/x/CLAUDE.md'))
    symlinkSync(join(outside, 'secret.txt'), join(market, 'plugins/x/leak.txt'))
    const forge = new HarnessForge({ get: () => undefined } as never, join(tempRoot(), 'state.json'), join(tempRoot(), 'data'))
    forges.push(forge)
    await forge.start()
    const plan = await forge.remote.prepare(market, 'x')
    expect(plan.parts.map(part => part.name)).toEqual(['s'])
    expect(plan.warnings.join('\n')).toMatch(/leak\.txt \(leads outside/u)
    await forge.remote.install(plan.token)
    const [record] = forge.list()
    // The copy also keeps the marketplace entry it came from, which says what of the plugin loads.
    expect(kinds(record!.root)).toEqual(['.claude-plugin/', '.claude-plugin/harness-forge-entry.json', '.claude-plugin/plugin.json', 'CLAUDE.md', 'README.md', 'skills/', 'skills/s/', 'skills/s/SKILL.md'])
    expect(readFileSync(join(record!.root, 'CLAUDE.md'), 'utf8')).toBe('README')
  })
})
