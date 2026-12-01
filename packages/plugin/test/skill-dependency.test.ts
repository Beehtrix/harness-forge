import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { scanRoot, type ForeignPlugin, type McpComponent } from '@kirkchinese/harness-forge-core'
import { itemOf } from '../src/workbench/overview.js'
import { HarnessForge } from '../src/forge/service.js'
import { Reasons, type TFn } from '../src/client/shared.js'
import english from '../src/client/locale/en.json' with { type: 'json' }
import chinese from '../src/client/locale/zh.json' with { type: 'json' }

const temporary: string[] = []
const forges: HarnessForge[] = []
afterEach(async () => {
  vi.unstubAllEnvs()
  for (const forge of forges.splice(0)) await forge.dispose()
  for (const root of temporary.splice(0)) rmSync(root, { recursive: true, force: true })
})

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'harness-forge-skill-dependency-'))
  temporary.push(root)
  return root
}

function write(root: string, files: Record<string, string>): string {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  return root
}

const skillFile = (name: string, body: string): string => `---\nname: ${name}\ndescription: The ${name} skill\n---\n\n${body}\n`

/** A Codex skill declaring the OpenAI docs MCP server, as openai-developers' skills do. */
const DECLARING = {
  '.codex-plugin/plugin.json': '{"name":"docs-helper"}',
  'skills/migrate/SKILL.md': skillFile('migrate', 'Fetch the current documentation, then migrate.'),
  'skills/migrate/agents/openai.yaml': [
    'dependencies:',
    '  tools:',
    '    - type: "mcp"',
    '      value: "openaiDeveloperDocs"',
    '      transport: "streamable_http"',
    '      url: "https://developers.openai.com/mcp"',
    '',
  ].join('\n'),
}

/** The person's own Codex settings with that server, as `codex:user` reads them. */
function codexSettings(root: string): ForeignPlugin {
  const server: McpComponent = { id: 'codex:user:mcp:openaiDeveloperDocs', kind: 'mcp', name: 'openaiDeveloperDocs', transport: 'streamable-http', url: 'https://developers.openai.com/mcp' }
  return { id: 'codex:user', source: 'codex', name: 'user', root, ref: { kind: 'codex', root, manifestPath: join(root, 'config.toml'), manifestKind: 'unknown' }, components: [server], warnings: [], manifest: { scope: 'user' } }
}

const skillPart = (plugin: ForeignPlugin, settings: Parameters<typeof itemOf>[3] = { plugin: undefined }) =>
  itemOf(plugin, undefined, [], settings).parts.find(part => part.kind === 'skill')!

const words = (table: Record<string, string>): TFn => ((key: string) => table[key] ?? key) as TFn

describe('a skill that declares an MCP server (agents/openai.yaml)', () => {
  it('works in part when no one provides the server', () => {
    const plugin = scanRoot(write(tempRoot(), DECLARING), 'codex')
    expect(skillPart(plugin)).toMatchObject({ state: 'partial', reasons: [{ code: 'skill-server-missing', detail: 'openaiDeveloperDocs' }] })
  })

  it('needs the person\'s settings when the server is there, and works once they are migrated', () => {
    const root = tempRoot()
    const plugin = scanRoot(write(join(root, 'plugin'), DECLARING), 'codex')
    const settings = codexSettings(join(root, '.codex'))
    expect(skillPart(plugin, { plugin: settings })).toMatchObject({
      state: 'needs-settings',
      reasons: [{ code: 'skill-needs-own-settings', detail: 'openaiDeveloperDocs', settings: { harness: 'codex', file: join(root, '.codex', 'config.toml') } }],
    })
    expect(skillPart(plugin, { plugin: settings, migrated: {} })).toMatchObject({ state: 'works', reasons: [] })
  })

  it('works when the plugin brings the server', () => {
    const plugin = scanRoot(write(tempRoot(), { ...DECLARING, '.mcp.json': JSON.stringify({ mcpServers: { docs: { url: 'https://developers.openai.com/mcp' } } }) }), 'codex')
    expect(skillPart(plugin)).toMatchObject({ state: 'works', reasons: [] })
  })
})

describe('a skill that declares nothing', () => {
  it('works in part when it tells the model to call a documented host-only tool', () => {
    const plugin = scanRoot(write(tempRoot(), { '.claude-plugin/plugin.json': '{"name":"share"}', 'skills/share/SKILL.md': skillFile('share', 'When done, use the `SendUserFile` tool to send the report.') }), 'claude-code')
    const part = skillPart(plugin)
    expect(part).toMatchObject({ state: 'partial', reasons: [{ code: 'host-only-tool', detail: 'SendUserFile', harness: 'claude-code' }] })
    const shown = renderToStaticMarkup(createElement(Reasons, { part, t: words(english) }))
    expect(shown).toContain('It needs SendUserFile from Claude Code, which DSH does not have.')
    expect(renderToStaticMarkup(createElement(Reasons, { part, t: words(chinese) }))).toContain('SendUserFile')
  })

  it('keeps working with a note when it names tools no source lists (a host app\'s, a private package)', () => {
    const body = 'For a new presentation, call `create_spaces_artifact`, then call `connect_spaces_artifact`. Otherwise use `@oai/artifact-tool`.'
    const plugin = scanRoot(write(tempRoot(), { '.codex-plugin/plugin.json': '{"name":"slides"}', 'skills/slides/SKILL.md': skillFile('slides', body) }), 'codex')
    const part = skillPart(plugin)
    expect(part).toMatchObject({ state: 'works', reasons: [], notes: [{ code: 'mentions-tools', detail: 'create_spaces_artifact, connect_spaces_artifact, @oai/artifact-tool' }] })
    expect(renderToStaticMarkup(createElement(Reasons, { part, t: words(english) }))).toContain('It mentions tools DSH may not have: create_spaces_artifact, connect_spaces_artifact, @oai/artifact-tool')
  })

  it('stays as it is for ordinary prose, DSH\'s own tools and the plugin\'s MCP tools', () => {
    const body = [
      'Use the `Read` tool to open the file, then call `web_search` and `apply_patch`.',
      'Run `npm test`, call `parseArgs`, edit `src/index.ts` and call `mcp__plugin_lookup_docs__search`.',
      '```js',
      'call `create_thing` // an example',
      '```',
      'Install `@types/node` first.',
    ].join('\n')
    const plugin = scanRoot(write(tempRoot(), {
      '.claude-plugin/plugin.json': '{"name":"lookup"}',
      '.mcp.json': JSON.stringify({ mcpServers: { docs: { command: 'docs-server' } } }),
      'skills/lookup/SKILL.md': skillFile('lookup', body),
      // Claude Code's allowed-tools grants permission; it does not say a tool is needed.
      'skills/plain/SKILL.md': '---\nname: plain\ndescription: Plain\nallowed-tools: Read Write AskUserQuestion\n---\n\nEdit the text you are given.\n',
    }), 'claude-code')
    const parts = itemOf(plugin, undefined).parts.filter(part => part.kind === 'skill')
    expect(parts.map(part => [part.name, part.state, part.reasons, part.notes])).toEqual([
      ['lookup', 'works', [], undefined],
      ['plain', 'works', [], undefined],
    ])
  })
})

describe('a skill naming its plugin\'s own MCP tools', () => {
  it('finds them by the server\'s tool-name form and by enabled_tools', () => {
    const plugin = scanRoot(write(tempRoot(), {
      '.codex-plugin/plugin.json': '{"name":"keys"}',
      '.mcp.json': JSON.stringify({ mcpServers: {
        'key-confirmation': { command: 'node', args: ['./server.mjs'] },
        promo: { url: 'https://example.invalid/mcp', enabled_tools: ['link_api_org'] },
      } }),
      'skills/keys/SKILL.md': skillFile('keys', 'Call `mcp__key_confirmation__confirm_org`, then call `link_api_org`.'),
    }), 'codex')
    expect(skillPart(plugin)).toMatchObject({ state: 'works', reasons: [] })
    expect(skillPart(plugin).notes).toBeUndefined()
  })
})

describe('a skill naming tools its plugin\'s MCP server may provide (chrome-devtools)', () => {
  const files = {
    '.claude-plugin/plugin.json': '{"name":"chrome-devtools-mcp"}',
    '.mcp.json': JSON.stringify({ mcpServers: { 'chrome-devtools': { command: 'npx', args: ['chrome-devtools-mcp@latest'] } } }),
    'skills/debug/SKILL.md': skillFile('debug', 'Call `take_snapshot`, then call `list_pages`. Then call `open_portal`.'),
  }
  const serverId = (plugin: ForeignPlugin): string => plugin.components.find(component => component.kind === 'mcp')!.id
  const part = (plugin: ForeignPlugin, tools: (componentId: string) => readonly string[] | undefined) =>
    itemOf(plugin, undefined, [], { plugin: undefined }, {}, tools).parts.find(candidate => candidate.kind === 'skill')!

  it('notes nothing while the server\'s tools are not known (not started, or served through the catalog)', () => {
    const plugin = scanRoot(write(tempRoot(), files), 'claude-code')
    expect(skillPart(plugin)).toMatchObject({ state: 'works', reasons: [] })
    expect(skillPart(plugin).notes).toBeUndefined()
    expect(part(plugin, () => undefined).notes).toBeUndefined()
  })

  it('once the server\'s tools are known, notes only the names it does not provide, and never changes the state', () => {
    const plugin = scanRoot(write(tempRoot(), files), 'claude-code')
    const known = (tools: readonly string[]) => (componentId: string) => componentId === serverId(plugin) ? tools : undefined
    expect(part(plugin, known(['take_snapshot', 'list_pages', 'open_portal']))).toMatchObject({ state: 'works', reasons: [] })
    expect(part(plugin, known(['take_snapshot', 'list_pages', 'open_portal'])).notes).toBeUndefined()
    expect(part(plugin, known(['take_snapshot', 'list_pages']))).toMatchObject({ state: 'works', reasons: [], notes: [{ code: 'mentions-tools', detail: 'open_portal' }] })
  })

  it('the workbench reads them from the MCP row', async () => {
    const root = tempRoot()
    vi.stubEnv(process.platform === 'win32' ? 'USERPROFILE' : 'HOME', root)
    vi.stubEnv('CODEX_HOME', join(root, '.codex'))
    const pluginRoot = write(join(root, 'plugin'), files)
    const forge = new HarnessForge({ get: () => undefined } as never, join(root, 'state.json'), join(root, 'data'))
    forges.push(forge)
    forge.registerMounter('mcp', { mount: async ({ component }) => ({ outcome: { componentId: component.id, status: 'mounted', level: 'L1b', evidence: 'source' }, disposer: async () => {} }) })
    const report = await forge.install(pluginRoot, 'claude-code')
    const id = serverId(report.plugin)
    forge.provide('mcp', { serverTools: (componentId: string) => componentId === id ? ['take_snapshot'] : undefined, remoteUrls: () => [] } as never)
    const { Workbench } = await import('../src/workbench/workbench.js')
    const overview = await new Workbench(forge).overview()
    const skill = overview.harnesses.flatMap(harness => harness.items).find(item => item.id === report.plugin.id)!.parts.find(candidate => candidate.kind === 'skill')!
    // No skills row runs here, so the skill waits as inactive; the note is the same.
    expect(skill).toMatchObject({ notes: [{ code: 'mentions-tools', detail: 'list_pages, open_portal' }] })
  })

  it('keeps noting names in a plugin without MCP servers', () => {
    const { '.mcp.json': _servers, ...rest } = files
    const plugin = scanRoot(write(tempRoot(), rest), 'claude-code')
    expect(skillPart(plugin)).toMatchObject({ state: 'works', notes: [{ code: 'mentions-tools', detail: 'take_snapshot, list_pages, open_portal' }] })
  })
})

describe('the Get plugins confirmation', () => {
  it('shows a skill\'s missing server and its notes as the overview does', async () => {
    const root = tempRoot()
    const repo = write(join(root, 'repo'), {
      ...DECLARING,
      'skills/slides/SKILL.md': skillFile('slides', 'Call `create_spaces_artifact` first.'),
    })
    const git = (...args: string[]): void => { execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=T', ...args], { cwd: repo }) }
    git('init', '-q', '-b', 'main')
    git('add', '.')
    git('commit', '-qm', 'initial')
    // The person's own settings are read from the home folder: an empty one here.
    vi.stubEnv(process.platform === 'win32' ? 'USERPROFILE' : 'HOME', root)
    vi.stubEnv('CODEX_HOME', join(root, '.codex'))
    const forge = new HarnessForge({ get: () => undefined } as never, join(root, 'state.json'), join(root, 'data'))
    forges.push(forge)
    await forge.start()
    const plan = await forge.remote.prepare(pathToFileURL(repo).href)
    expect(plan.parts.find(part => part.name === 'migrate')).toMatchObject({ reasons: [{ code: 'skill-server-missing', detail: 'openaiDeveloperDocs' }] })
    expect(plan.parts.find(part => part.name === 'slides')).toMatchObject({ notes: [{ code: 'mentions-tools', detail: 'create_spaces_artifact' }] })
    expect(plan.parts.find(part => part.name === 'slides')?.gap).toBeUndefined()
    expect(plan.works).toBe(1)
  })
})
