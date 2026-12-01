import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { codexSkillPolicy, scanRoot, skillMentions, skillServerNeeds, type SkillComponent } from '../src/index.js'

const temporary: string[] = []
afterEach(() => {
  for (const root of temporary.splice(0)) rmSync(root, { recursive: true, force: true })
})

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'harness-forge-skill-tools-'))
  temporary.push(root)
  return root
}

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

const OPENAI_YAML = [
  'interface:',
  '  display_name: "Docs"',
  'dependencies:',
  '  tools:',
  '    - type: "mcp"',
  '      value: "openaiDeveloperDocs"',
  '      description: "OpenAI Docs MCP server"',
  '      transport: "streamable_http"',
  '      url: "https://developers.openai.com/mcp"',
  '    - type: "env_var"',
  '      value: "OPENAI_API_KEY"',
  '    - type: "mcp"',
  '',
].join('\n')

describe('declared skill dependencies (agents/openai.yaml)', () => {
  it('keeps the entries with a type and a value', () => {
    const dir = tempRoot()
    write(join(dir, 'agents', 'openai.yaml'), OPENAI_YAML)
    expect(codexSkillPolicy(dir).dependencies).toEqual([
      { type: 'mcp', value: 'openaiDeveloperDocs', description: 'OpenAI Docs MCP server', transport: 'streamable_http', url: 'https://developers.openai.com/mcp' },
      { type: 'env_var', value: 'OPENAI_API_KEY' },
    ])
  })

  it('finds a declared MCP server in the plugin by its URL, under another name', () => {
    const root = tempRoot()
    write(join(root, '.codex-plugin', 'plugin.json'), '{"name":"docs"}')
    write(join(root, 'skills', 'docs', 'SKILL.md'), '---\nname: docs\ndescription: d\n---\n\nRead the docs.\n')
    write(join(root, 'skills', 'docs', 'agents', 'openai.yaml'), OPENAI_YAML)
    const plugin = scanRoot(root, 'codex')
    const skill = plugin.components.find((component): component is SkillComponent => component.kind === 'skill')!
    expect(skillServerNeeds(plugin, skill, undefined)).toEqual([{ server: 'openaiDeveloperDocs', provider: 'none' }])
    write(join(root, '.mcp.json'), JSON.stringify({ mcpServers: { 'openai-docs': { url: 'https://developers.openai.com/mcp' } } }))
    const withServer = scanRoot(root, 'codex')
    expect(skillServerNeeds(withServer, skill, undefined)).toEqual([{ server: 'openaiDeveloperDocs', provider: 'plugin' }])
  })
})

describe('tools a skill body tells the model to call', () => {
  it('finds call/invoke mentions, "the x tool", MCP tool names and scoped packages', () => {
    const body = [
      'For a new presentation, call `create_spaces_artifact`, then pass its returned `page_id` to `connect_spaces_artifact`.',
      'For an existing one, call `connect_spaces_artifact` with its Page ID.',
      'Use the `SendUserFile` tool to deliver it, and search with `mcp__docs__search`.',
      'Use `artifact_session.js` when available, or `@oai/artifact-tool` via the local implementation.',
    ].join('\n')
    expect(skillMentions(body)).toEqual({
      tools: ['create_spaces_artifact', 'connect_spaces_artifact', 'SendUserFile', 'mcp__docs__search'],
      packages: ['@oai/artifact-tool'],
    })
  })

  it('does not take ordinary prose with code for tool calls', () => {
    const body = [
      'Run `npm test` and then `git status`; call `parseArgs` to read the flags.',
      'The `load_config` function returns a map. Call `main` at the end.',
      'Edit `src/index.ts`, then call `node scripts/build.mjs`.',
      '```ts',
      'call `create_thing` here',
      'const x = mcp__fake__tool()',
      '```',
      'Install `@types/node` for the editor.',
    ].join('\n')
    expect(skillMentions(body).tools).toEqual([])
  })
})
