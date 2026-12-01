/**
 * A ledger written by a Harness Forge that read every MCP file of a plugin holds two copies of one server
 * (`mcp:arxiv` and `mcp:arxiv-86f4883c`). Loaded again, each plugin is read from its folder through its dialect's
 * layout contract: the copy its harness would have replaced leaves the record, the surviving id stays, and what the
 * person switched off stays off for the parts that remain.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fingerprintPlugin, scanRoot } from '@kirkchinese/harness-forge-core'
import { TestHarness } from './harness.js'

const temporary: string[] = []
afterAll(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function write(path: string, content: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content))
}

let home: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'hf-rederive-'))
  temporary.push(home)
  vi.stubEnv(process.platform === 'win32' ? 'USERPROFILE' : 'HOME', home)
  vi.stubEnv('CODEX_HOME', join(home, '.codex'))
})
afterEach(() => {
  vi.unstubAllEnvs()
})

/** blazickjp/arxiv-mcp-server as Get plugins fetched it: a Claude manifest with only a name, `.mcp.json` and `mcp.json`. */
function arxivAt(root: string): string {
  write(join(root, '.claude-plugin', 'plugin.json'), { name: 'arxiv-mcp-server', version: '0.4.4' })
  write(join(root, '.mcp.json'), { mcpServers: { arxiv: { type: 'stdio', command: 'uvx', args: ['arxiv-mcp-server'] } } })
  write(join(root, 'mcp.json'), { mcpServers: { arxiv: { command: 'uvx', args: ['arxiv-mcp-server'] } } })
  write(join(root, 'skills', 'arxiv-mcp-server', 'SKILL.md'), '---\nname: arxiv-mcp-server\ndescription: arXiv\n---\n\nSearch.\n')
  return root
}

/** ChromeDevTools/chrome-devtools-mcp: an inline server in the Claude manifest, and a portable `mcp.json` beside it. */
function chromeAt(root: string): string {
  write(join(root, '.claude-plugin', 'plugin.json'), { name: 'chrome-devtools-mcp', mcpServers: { 'chrome-devtools': { command: 'npx', args: ['--prefix', '${CLAUDE_PLUGIN_DATA}', 'chrome-devtools-mcp@1.14.0'] } } })
  write(join(root, 'plugin.json'), { $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name: 'chrome-devtools-mcp' })
  write(join(root, 'mcp.json'), { mcpServers: { 'chrome-devtools': { type: 'stdio', command: 'npx', args: ['--prefix', '${PLUGIN_DATA}', 'chrome-devtools-mcp@1.14.0'] } } })
  return root
}

const ARXIV = 'claude-code:arxiv-mcp-server'
const CHROME = 'claude-code:chrome-devtools-mcp'

/** Records shaped like the owner's web profile: each server twice, the second with a hash suffix. */
function ownersLedger(arxiv: string, chrome: string, arxivFingerprint: unknown): void {
  const outcome = (componentId: string, status = 'mounted'): Record<string, unknown> => ({ componentId, status, level: 'L1a', evidence: 'source' })
  write(join(home, 'state.json'), {
    schemaVersion: 2,
    plugins: [
      {
        id: ARXIV, source: 'claude-code', name: 'arxiv-mcp-server', root: arxiv, version: '0.4.4', installedAt: '2026-11-29T00:00:00.000Z',
        fingerprint: arxivFingerprint,
        components: [
          { kind: 'skill', name: 'arxiv-mcp-server', path: 'skills/arxiv-mcp-server/SKILL.md' },
          { kind: 'mcp', name: 'plugin_arxiv-mcp-server_arxiv', path: 'mcp.json' },
          { kind: 'mcp', name: 'plugin_arxiv-mcp-server_86f4883c', path: '.mcp.json' },
        ],
        outcomes: [outcome(`${ARXIV}:skill:arxiv-mcp-server`), outcome(`${ARXIV}:mcp:arxiv`, 'verified'), outcome(`${ARXIV}:mcp:arxiv-86f4883c`)],
        // The person switched the duplicate and the skill off.
        disabled: [`${ARXIV}:mcp:arxiv-86f4883c`, `${ARXIV}:skill:arxiv-mcp-server`],
      },
      {
        id: CHROME, source: 'claude-code', name: 'chrome-devtools-mcp', root: chrome, installedAt: '2026-11-29T00:00:00.000Z',
        fingerprint: { root: chrome, manifestPath: join(chrome, '.claude-plugin', 'plugin.json'), manifestDigest: 'old', contentDigest: 'old', digest: 'old' },
        components: [{ kind: 'mcp', name: 'chrome-devtools', path: 'mcp.json' }, { kind: 'mcp', name: 'chrome-devtools-47bc17d2', path: 'plugin.json' }],
        outcomes: [outcome(`${CHROME}:mcp:chrome-devtools`, 'failed'), outcome(`${CHROME}:mcp:chrome-devtools-47bc17d2`, 'failed')],
      },
    ],
  })
}

function harness(): TestHarness {
  const service = new TestHarness({ get: () => undefined } as never, join(home, 'state.json'), join(home, 'data'))
  vi.spyOn(service.workbench, 'enabledAdapters').mockResolvedValue([])
  return service
}

describe('a ledger with duplicate MCP servers, loaded again', () => {
  for (const fingerprint of ['changed', 'unchanged'] as const) {
    it(`keeps one server per name and the surviving id, the folder's content ${fingerprint}`, async () => {
      const remote = join(home, '.dsh', 'profiles', 'web', '.harness-forge', 'data', 'remote', 'plugins')
      const arxiv = arxivAt(join(remote, '5f43c59ca23ccab7a12a21659013558e', 'arxiv-mcp-server'))
      const chrome = chromeAt(join(remote, 'ffe106614160c290721dc9d9daeacba6', 'chrome-devtools-mcp'))
      // Unchanged: the stored fingerprint is what the folder reads as now, so the stored outcomes are carried over.
      const stored = fingerprint === 'unchanged'
        ? fingerprintPlugin(scanRoot(arxiv, 'claude-code'))
        : { root: arxiv, manifestPath: join(arxiv, '.claude-plugin', 'plugin.json'), manifestDigest: 'old', contentDigest: 'old', digest: 'old' }
      ownersLedger(arxiv, chrome, stored)

      const service = harness()
      await service.start()
      const records = new Map(service.list().map(record => [record.id, record]))
      const arxivRecord = records.get(ARXIV)
      expect(arxivRecord?.components.filter(component => component.kind === 'mcp').map(component => component.path)).toEqual(['.mcp.json'])
      expect(arxivRecord?.outcomes?.map(outcome => outcome.componentId).sort()).toEqual([`${ARXIV}:mcp:arxiv`, `${ARXIV}:skill:arxiv-mcp-server`])
      expect(arxivRecord?.disabled).toEqual([`${ARXIV}:skill:arxiv-mcp-server`])
      expect(arxivRecord?.rederived?.dropped).toEqual([`${ARXIV}:mcp:arxiv-86f4883c`])

      const chromeRecord = records.get(CHROME)
      expect(chromeRecord?.components.filter(component => component.kind === 'mcp').map(component => component.path)).toEqual(['.claude-plugin/plugin.json'])
      expect(chromeRecord?.outcomes?.map(outcome => outcome.componentId)).toEqual([`${CHROME}:mcp:chrome-devtools`])
      expect(chromeRecord?.rederived?.dropped).toEqual([`${CHROME}:mcp:chrome-devtools-47bc17d2`])

      // What changed reaches the Migrated screen's items.
      const items = (await service.workbench.overview()).harnesses.flatMap(group => group.items)
      expect(items.find(item => item.id === ARXIV)?.rederived?.dropped).toEqual([`${ARXIV}:mcp:arxiv-86f4883c`])
      await service.dispose()

      // Written back: the next start has nothing more to drop and keeps the note.
      const again = harness()
      await again.start()
      const kept = again.list().find(record => record.id === ARXIV)
      expect(kept?.outcomes?.map(outcome => outcome.componentId).sort()).toEqual([`${ARXIV}:mcp:arxiv`, `${ARXIV}:skill:arxiv-mcp-server`])
      expect(kept?.rederived).toEqual(arxivRecord?.rederived)
      await again.dispose()
    })
  }
})

/**
 * anthropics/skills' document-skills as an earlier Harness Forge copied it: the whole marketplace root, with the entry
 * written over it as plugin.json. Claude Code loads only the skills the entry lists ("only those subdirectories load,
 * and the plugin's default skills/ directory isn't scanned"); loaded again, the record keeps only those.
 */
describe('a copy of a marketplace-root entry, loaded again', () => {
  /** Where the record's folder is: in Harness Forge's own store of remote plugins, or a plugin folder the person added. */
  const STORE_COPY = ['data', 'remote', 'plugins', 'a1', 'document-skills']
  const LOCAL_FOLDER = ['projects', 'document-skills']

  for (const [where, location, kept] of [
    ['in the store of remote plugins', STORE_COPY, ['pdf']],
    // Claude Code reads a plugin.json beside a strict: false entry as the plugin's own, so nothing is dropped there.
    ['outside it', LOCAL_FOLDER, ['art', 'pdf']],
  ] as const) it(`${where}: ${kept.length === 1 ? 'reads the entry it was installed from and drops the skills it does not list' : 'reads the folder as it is'}`, async () => {
    const root = join(home, ...location)
    const skill = (name: string): string => `---\nname: ${name}\ndescription: ${name}\n---\n\n${name}.\n`
    write(join(root, '.claude-plugin', 'marketplace.json'), {
      name: 'anthropic-agent-skills',
      owner: { name: 'Anthropic' },
      plugins: [
        { name: 'document-skills', source: './', strict: false, skills: ['./skills/pdf'] },
        { name: 'example-skills', source: './', strict: false, skills: ['./skills/art'] },
      ],
    })
    write(join(root, '.claude-plugin', 'plugin.json'), { name: 'document-skills', skills: ['./skills/pdf'] })
    write(join(root, 'skills', 'pdf', 'SKILL.md'), skill('pdf'))
    write(join(root, 'skills', 'art', 'SKILL.md'), skill('art'))
    const id = 'claude-code:document-skills'
    const outcome = (componentId: string): Record<string, unknown> => ({ componentId, status: 'mounted', level: 'L1a', evidence: 'source' })
    write(join(home, 'state.json'), {
      schemaVersion: 2,
      plugins: [{
        id, source: 'claude-code', name: 'document-skills', root, installedAt: '2026-11-29T00:00:00.000Z',
        fingerprint: { root, manifestPath: join(root, '.claude-plugin', 'plugin.json'), manifestDigest: 'old', contentDigest: 'old', digest: 'old' },
        components: [{ kind: 'skill', name: 'pdf', path: 'skills/pdf/SKILL.md' }, { kind: 'skill', name: 'art', path: 'skills/art/SKILL.md' }],
        outcomes: [outcome(`${id}:skill:pdf`), outcome(`${id}:skill:art`)],
      }],
    })
    const service = harness()
    await service.start()
    const record = service.list().find(item => item.id === id)
    expect(record?.components.map(component => component.name).sort()).toEqual(kept)
    expect(record?.rederived?.dropped).toEqual(kept.length === 1 ? [`${id}:skill:art`] : undefined)
    await service.dispose()
  })
})
