import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { scanPlugin } from '../src/manifest.js'
import { layoutContracts } from '../src/dialects/layout-contract.js'
import { scanOpenCodeProject } from '../src/dialects/opencode/scan.js'
import type { ForeignPlugin, McpComponent, SourceId } from '../src/types.js'

const temporary: string[] = []

afterEach(() => {
  for (const root of temporary.splice(0)) rmSync(root, { recursive: true, force: true })
})

const SKILL = (name: string): string => `---\nname: ${name}\ndescription: ${name}\n---\n\n${name}\n`
const MARKDOWN = (name: string): string => `---\ndescription: ${name}\n---\n\n${name}\n`
const HOOKS = (event: string): string => JSON.stringify({ hooks: { [event]: [{ hooks: [{ type: 'command', command: 'true' }] }] } })
const PORTABLE_SCHEMA = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json'

/** A plugin folder from a map of relative path to content (objects are written as JSON). */
function plugin(files: Record<string, unknown>): string {
  const root = mkdtempSync(join(tmpdir(), 'harness-forge-layout-'))
  temporary.push(root)
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), typeof content === 'string' ? content : JSON.stringify(content), 'utf8')
  }
  return root
}

function names(scanned: ForeignPlugin, kind: string): string[] {
  return scanned.components.filter(component => component.kind === kind).map(component => component.name).sort()
}

function servers(scanned: ForeignPlugin): McpComponent[] {
  return scanned.components.filter((component): component is McpComponent => component.kind === 'mcp')
}

const CLAUDE_DOC = 'https://code.claude.com/docs/en/plugins/manifest-reference'
const CODEX_DOC = 'https://developers.openai.com/plugins/build/plugins'
const CODEX_LOADER = 'https://github.com/openai/codex/blob/main/codex-rs/core-plugins/src/loader.rs'
const PORTABLE_DOC = 'https://agent-plugins.org/client-implementers/loading-and-discovery'

interface Row {
  readonly rule: string
  readonly doc: string
  readonly source: SourceId
  readonly files: Record<string, unknown>
  readonly kind: string
  readonly expected: string[]
  /** A warning code the scan must report (or, with `!`, must not). */
  readonly warning?: string
}

/** One row per documented rule: the files a plugin ships, and the parts its harness reads from them. */
const ROWS: Row[] = [
  // Claude Code — "How each key combines with its default location".
  { rule: 'claude: skills adds to skills/', doc: CLAUDE_DOC, source: 'claude-code', kind: 'skill', expected: ['default', 'extra'],
    files: { '.claude-plugin/plugin.json': { name: 'p', skills: './more' }, 'skills/default/SKILL.md': SKILL('default'), 'more/extra/SKILL.md': SKILL('extra') } },
  { rule: 'claude: commands replaces commands/', doc: CLAUDE_DOC, source: 'claude-code', kind: 'command', expected: ['custom'], warning: 'default-ignored',
    files: { '.claude-plugin/plugin.json': { name: 'p', commands: './custom-commands' }, 'commands/old.md': MARKDOWN('old'), 'custom-commands/custom.md': MARKDOWN('custom') } },
  { rule: 'claude: a commands path inside commands/ keeps quiet', doc: CLAUDE_DOC, source: 'claude-code', kind: 'command', expected: ['deploy'], warning: '!default-ignored',
    files: { '.claude-plugin/plugin.json': { name: 'p', commands: ['./commands/deploy.md'] }, 'commands/deploy.md': MARKDOWN('deploy'), 'commands/other.md': MARKDOWN('other') } },
  { rule: 'claude: a commands map replaces commands/', doc: CLAUDE_DOC, source: 'claude-code', kind: 'command', expected: ['about'], warning: 'default-ignored',
    files: { '.claude-plugin/plugin.json': { name: 'p', commands: { about: { content: 'About.' } } }, 'commands/old.md': MARKDOWN('old') } },
  { rule: 'claude: agents replaces agents/', doc: CLAUDE_DOC, source: 'claude-code', kind: 'agent', expected: ['reviewer'], warning: 'default-ignored',
    files: { '.claude-plugin/plugin.json': { name: 'p', agents: ['./custom/reviewer.md'] }, 'agents/old.md': MARKDOWN('old'), 'custom/reviewer.md': MARKDOWN('reviewer') } },
  { rule: 'claude: outputStyles replaces output-styles/', doc: CLAUDE_DOC, source: 'claude-code', kind: 'ui', expected: ['output-style-terse'], warning: 'default-ignored',
    files: { '.claude-plugin/plugin.json': { name: 'p', outputStyles: './styles/' }, 'output-styles/old.md': 'old', 'styles/terse.md': 'terse' } },
  { rule: 'claude: workflows replaces workflows/', doc: CLAUDE_DOC, source: 'claude-code', kind: 'ui', expected: ['workflow-audit'],
    files: { '.claude-plugin/plugin.json': { name: 'p', workflows: ['./flows/audit.js'] }, 'workflows/old.js': '', 'flows/audit.js': '' } },
  { rule: 'claude: experimental.themes replaces themes/', doc: CLAUDE_DOC, source: 'claude-code', kind: 'ui', expected: ['theme-dracula'],
    files: { '.claude-plugin/plugin.json': { name: 'p', experimental: { themes: './my-themes/' } }, 'themes/old.json': {}, 'my-themes/dracula.json': {} } },
  { rule: 'claude: experimental.monitors replaces monitors/monitors.json', doc: CLAUDE_DOC, source: 'claude-code', kind: 'ui', expected: ['monitor-watch'],
    files: { '.claude-plugin/plugin.json': { name: 'p', experimental: { monitors: './config/watch.json' } }, 'monitors/monitors.json': [], 'config/watch.json': [] } },
  { rule: 'claude: hooks merges with hooks/hooks.json', doc: CLAUDE_DOC, source: 'claude-code', kind: 'hooks', expected: ['extra', 'hooks', 'inline'],
    files: { '.claude-plugin/plugin.json': { name: 'p', hooks: ['./config/extra.json', { Stop: [{ hooks: [{ type: 'command', command: 'true' }] }] }] }, 'hooks/hooks.json': HOOKS('SessionStart'), 'config/extra.json': HOOKS('PreToolUse') } },
  { rule: 'claude: lspServers merges with .lsp.json', doc: CLAUDE_DOC, source: 'claude-code', kind: 'other', expected: ['lsp-server-go', 'lsp-server-ts'],
    files: { '.claude-plugin/plugin.json': { name: 'p', lspServers: { go: { command: 'gopls' } } }, '.lsp.json': { go: { command: 'old' }, ts: { command: 'tsls' } } } },
  { rule: 'claude: never reads a dot-less mcp.json', doc: CLAUDE_DOC, source: 'claude-code', kind: 'mcp', expected: [],
    files: { '.claude-plugin/plugin.json': { name: 'p' }, 'mcp.json': { mcpServers: { portable: { command: 'x' } } } } },
  { rule: 'claude: no .codex-plugin keys, no gemini-extension.json', doc: CLAUDE_DOC, source: 'claude-code', kind: 'mcp', expected: ['own'],
    files: { '.claude-plugin/plugin.json': { name: 'p' }, '.mcp.json': { mcpServers: { own: { command: 'x' } } }, '.codex-plugin/plugin.json': { name: 'p', mcpServers: { codex: { command: 'y' } } }, 'gemini-extension.json': { name: 'p', mcpServers: { gemini: { command: 'z' } } } } },
  // Codex — https://developers.openai.com/plugins/build/plugins and its loader.
  { rule: 'codex: mcpServers path replaces .mcp.json', doc: CODEX_LOADER, source: 'codex', kind: 'mcp', expected: ['declared'], warning: 'default-ignored',
    files: { '.codex-plugin/plugin.json': { name: 'p', mcpServers: './.codex-mcp.json' }, '.mcp.json': { mcpServers: { claude: { command: 'x' } } }, '.codex-mcp.json': { mcpServers: { declared: { command: 'y' } } } } },
  { rule: 'codex: mcpServers object replaces .mcp.json', doc: CODEX_LOADER, source: 'codex', kind: 'mcp', expected: ['inline'],
    files: { '.codex-plugin/plugin.json': { name: 'p', mcpServers: { inline: { command: 'y' } } }, '.mcp.json': { mcpServers: { claude: { command: 'x' } } } } },
  { rule: 'codex: .mcp.json by default', doc: CODEX_LOADER, source: 'codex', kind: 'mcp', expected: ['claude'],
    files: { '.codex-plugin/plugin.json': { name: 'p' }, '.mcp.json': { mcpServers: { claude: { command: 'x' } } }, 'mcp.json': { mcpServers: { portable: { command: 'z' } } } } },
  { rule: 'codex: hooks replaces hooks/hooks.json', doc: CODEX_DOC, source: 'codex', kind: 'hooks', expected: ['session'], warning: 'default-ignored',
    files: { '.codex-plugin/plugin.json': { name: 'p', hooks: './hooks/session.json' }, 'hooks/hooks.json': HOOKS('Stop'), 'hooks/session.json': HOOKS('SessionStart') } },
  { rule: 'codex: skills replaces skills/', doc: CODEX_LOADER, source: 'codex', kind: 'skill', expected: ['picked'],
    files: { '.codex-plugin/plugin.json': { name: 'p', skills: './picked-skills/' }, 'skills/default/SKILL.md': SKILL('default'), 'picked-skills/picked/SKILL.md': SKILL('picked') } },
  { rule: 'codex: no agents in a Codex plugin', doc: CODEX_DOC, source: 'codex', kind: 'agent', expected: [],
    files: { '.codex-plugin/plugin.json': { name: 'p' }, 'agents/reviewer.md': MARKDOWN('reviewer') } },
  { rule: 'codex portable: only mcp.json, hooks from extensions.com.openai', doc: `${CODEX_DOC}#add-openai-specific-metadata`, source: 'codex', kind: 'mcp', expected: ['portable'],
    files: { 'plugin.json': { $schema: PORTABLE_SCHEMA, name: 'p', extensions: { 'com.openai': { hooks: './hooks/session.json' } } }, 'mcp.json': { mcpServers: { portable: { type: 'stdio', command: 'z' } } }, '.mcp.json': { mcpServers: { claude: { command: 'x' } } } } },
  { rule: 'codex portable: extensions.com.openai replaces the .codex-plugin overlay', doc: `${CODEX_DOC}#add-openai-specific-metadata`, source: 'codex', kind: 'hooks', expected: ['session'],
    files: { 'plugin.json': { $schema: PORTABLE_SCHEMA, name: 'p', extensions: { 'com.openai': { hooks: './hooks/session.json' } } }, '.codex-plugin/plugin.json': { name: 'p', hooks: './hooks/overlay.json' }, 'hooks/session.json': HOOKS('SessionStart'), 'hooks/overlay.json': HOOKS('Stop') } },
  // Agent Plugins — fixed locations only.
  { rule: 'agent-plugins: skills/ and mcp.json only', doc: PORTABLE_DOC, source: 'agent-plugins', kind: 'mcp', expected: ['portable'],
    files: { 'plugin.json': { $schema: PORTABLE_SCHEMA, name: 'p' }, 'mcp.json': { mcpServers: { portable: { type: 'stdio', command: 'z' } } }, '.mcp.json': { mcpServers: { claude: { command: 'x' } } } } },
  { rule: 'agent-plugins: no hooks or commands', doc: PORTABLE_DOC, source: 'agent-plugins', kind: 'hooks', expected: [],
    files: { 'plugin.json': { $schema: PORTABLE_SCHEMA, name: 'p' }, 'hooks/hooks.json': HOOKS('Stop'), 'commands/x.md': MARKDOWN('x') } },
]

describe('layout contracts', () => {
  it.each(ROWS)('$rule', row => {
    const scanned = scanPlugin(plugin(row.files), { source: row.source }).plugin
    expect(names(scanned, row.kind), row.doc).toEqual(row.expected)
    if (row.warning?.startsWith('!') === true) expect(scanned.warnings.map(warning => warning.code)).not.toContain(row.warning.slice(1))
    else if (row.warning !== undefined) expect(scanned.warnings.map(warning => warning.code)).toContain(row.warning)
  })

  it('words a replaced default folder as Claude Code does', () => {
    const scanned = scanPlugin(plugin({ '.claude-plugin/plugin.json': { name: 'p', commands: './custom/' }, 'commands/old.md': MARKDOWN('old'), 'custom/new.md': MARKDOWN('new') }), { source: 'claude-code' }).plugin
    expect(scanned.warnings).toContainEqual(expect.objectContaining({ code: 'default-ignored', message: 'Default commands/ folder is ignored because the manifest sets "commands"' }))
  })

  it('gives every rule a doc, and says why where the harness does not document it', () => {
    for (const contract of layoutContracts()) {
      expect(contract.doc, contract.id).toMatch(/^https:\/\//u)
      for (const [part, rule] of Object.entries(contract.parts)) {
        expect(rule.doc, `${contract.id} ${part}`).toMatch(/^https:\/\//u)
        if (rule.combine === 'fixed') expect(rule.keys, `${contract.id} ${part}`).toEqual([])
        if (rule.undocumented !== undefined) expect(rule.undocumented.length, `${contract.id} ${part}`).toBeGreaterThan(20)
      }
    }
  })

  it('opencode: reads MCP servers under mcp only (https://opencode.ai/docs/mcp-servers/)', () => {
    const documented = scanOpenCodeProject(plugin({ 'opencode.json': { mcp: { docs: { type: 'local', command: ['docs'] } } } })).plugin
    const undocumented = scanOpenCodeProject(plugin({ 'opencode.json': { mcpServers: { docs: { command: 'docs' } } } })).plugin
    expect(names(documented, 'mcp')).toEqual(['docs'])
    expect(names(undocumented, 'mcp')).toEqual([])
  })

  it('merges .mcp.json with an inline manifest map, the later declaration winning', () => {
    const scanned = scanPlugin(plugin({
      '.claude-plugin/plugin.json': { name: 'p', mcpServers: { db: { command: 'node', args: ['new.js'] } } },
      '.mcp.json': { mcpServers: { db: { command: 'node', args: ['old.js'] }, cache: { command: 'redis' } } },
    }), { source: 'claude-code' }).plugin
    const db = servers(scanned).find(server => server.declaredName === 'db')
    expect(servers(scanned).map(server => server.id)).toEqual(['claude-code:p:mcp:db', 'claude-code:p:mcp:cache'])
    expect(db).toMatchObject({ args: ['new.js'], path: '.claude-plugin/plugin.json', declaredIn: '.claude-plugin/plugin.json#mcpServers' })
    expect(scanned.warnings).toContainEqual(expect.objectContaining({ code: 'mcp-replaced', severity: 'info' }))
  })

  it('reads an mcpServers array in order, a later file replacing an earlier inline map', () => {
    const scanned = scanPlugin(plugin({
      '.claude-plugin/plugin.json': { name: 'p', mcpServers: [{ db: { command: 'first' } }, './mcp/servers.json'] },
      'mcp/servers.json': { mcpServers: { db: { command: 'second' } } },
    }), { source: 'claude-code' }).plugin
    expect(servers(scanned).map(server => [server.name, server.command, server.path])).toEqual([['db', 'second', 'mcp/servers.json']])
  })
})

/** The files of github.com/blazickjp/arxiv-mcp-server that say where its server is. */
const ARXIV = {
  '.claude-plugin/plugin.json': { $schema: 'https://www.schemastore.org/claude-code-plugin-manifest.json', name: 'arxiv-mcp-server', version: '0.4.4' },
  '.codex-plugin/plugin.json': { name: 'arxiv-mcp-server', mcpServers: './.codex-mcp.json', skills: './skills/' },
  '.codex-mcp.json': { mcpServers: { arxiv: { command: 'uvx', args: ['arxiv-mcp-server'] } } },
  '.mcp.json': { mcpServers: { arxiv: { type: 'stdio', command: 'uvx', args: ['arxiv-mcp-server'] } } },
  'mcp.json': { mcpServers: { arxiv: { command: 'uvx', args: ['arxiv-mcp-server'] } } },
  'skills/arxiv-mcp-server/SKILL.md': SKILL('arxiv-mcp-server'),
}

/** The manifests of github.com/ChromeDevTools/chrome-devtools-mcp: one per harness, each with its own copy of the server. */
const CHROME_DEVTOOLS = {
  '.claude-plugin/plugin.json': { name: 'chrome-devtools-mcp', mcpServers: { 'chrome-devtools': { command: 'npx', args: ['--prefix', '${CLAUDE_PLUGIN_DATA}', 'chrome-devtools-mcp@1.14.0'] } } },
  '.codex-plugin/plugin.json': { name: 'chrome-devtools-mcp', skills: './skills/', mcpServers: { 'chrome-devtools': { command: 'npx', args: ['chrome-devtools-mcp@1.14.0'] } } },
  '.cursor-plugin/plugin.json': { name: 'devtools-for-agents', mcpServers: { 'chrome-devtools': { command: 'npx', args: ['chrome-devtools-mcp@1.14.0'] } } },
  '.github/plugin/plugin.json': { name: 'chrome-devtools-mcp', mcpServers: { 'chrome-devtools': { command: 'npx', args: ['chrome-devtools-mcp@1.14.0'] } } },
  '.kimi-code-plugin/plugin.json': { name: 'chrome-devtools', mcpServers: { 'chrome-devtools': { command: 'npx', args: ['chrome-devtools-mcp@1.14.0'] } } },
  'gemini-extension.json': { name: 'chrome-devtools-mcp', mcpServers: { 'chrome-devtools': { command: 'npx', args: ['chrome-devtools-mcp@1.14.0'] } } },
  'plugin.json': { $schema: PORTABLE_SCHEMA, name: 'chrome-devtools-mcp' },
  'mcp.json': { $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json', mcpServers: { 'chrome-devtools': { type: 'stdio', command: 'npx', args: ['--prefix', '${PLUGIN_DATA}', 'chrome-devtools-mcp@1.14.0'] } } },
  'skills/chrome-devtools/SKILL.md': SKILL('chrome-devtools'),
}

describe('real plugin shapes', () => {
  it('reads arxiv-mcp-server as Claude Code: one arxiv server, from .mcp.json', () => {
    const scanned = scanPlugin(plugin(ARXIV), { source: 'claude-code' }).plugin
    expect(servers(scanned).map(server => [server.id, server.path])).toEqual([['claude-code:arxiv-mcp-server:mcp:arxiv', '.mcp.json']])
    expect(scanned.warnings).toContainEqual({ code: 'other-harness-manifests', message: 'also has manifests for Codex; using the Claude Code one', severity: 'info' })
  })

  it('reads arxiv-mcp-server as Codex: the server its manifest names', () => {
    const scanned = scanPlugin(plugin(ARXIV), { source: 'codex' }).plugin
    expect(servers(scanned).map(server => [server.id, server.path])).toEqual([['codex:arxiv-mcp-server:mcp:arxiv', '.codex-mcp.json']])
  })

  it('reads chrome-devtools-mcp as Claude Code: the inline server, and notes the other harnesses', () => {
    const scanned = scanPlugin(plugin(CHROME_DEVTOOLS), { source: 'claude-code' }).plugin
    expect(servers(scanned)).toEqual([expect.objectContaining({
      id: 'claude-code:chrome-devtools-mcp:mcp:chrome-devtools',
      args: ['--prefix', '${CLAUDE_PLUGIN_DATA}', 'chrome-devtools-mcp@1.14.0'],
      declaredIn: '.claude-plugin/plugin.json#mcpServers',
    })])
    expect(scanned.warnings.find(warning => warning.code === 'other-harness-manifests')?.message)
      .toBe('also has manifests for Codex, Cursor, GitHub Copilot, Kimi Code, Gemini CLI, Agent Plugins; using the Claude Code one')
  })

  it('reads a plugin with six harness manifests through each dialect once', () => {
    const root = plugin(CHROME_DEVTOOLS)
    const read = (source: SourceId): string[][] => servers(scanPlugin(root, { source }).plugin).map(server => [server.name, server.path ?? '', (server.args ?? []).join(' ')])
    expect(read('claude-code')).toEqual([['chrome-devtools', '.claude-plugin/plugin.json', '--prefix ${CLAUDE_PLUGIN_DATA} chrome-devtools-mcp@1.14.0']])
    // Codex reads the portable root manifest first, and its components stay in their fixed places.
    expect(read('codex')).toEqual([['chrome-devtools', 'mcp.json', '--prefix ${PLUGIN_DATA} chrome-devtools-mcp@1.14.0']])
    expect(read('agent-plugins')).toEqual([['chrome-devtools', 'mcp.json', '--prefix ${PLUGIN_DATA} chrome-devtools-mcp@1.14.0']])
  })
})
