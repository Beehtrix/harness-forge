import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { PresetDefinition } from '@deepseek-ai/dsh-agent-preset-registry'
import { expandField, partContract } from '../src/shared/plugin-environment.js'
import type { Context } from '@deepseek-ai/cordis'
import { startAgents } from '../src/agents/row.js'
import { HarnessForge } from '../src/forge/service.js'
import type { ForeignSkillProvider } from '../src/skills/provider.js'
import { startSkills } from '../src/skills/row.js'
import { Workbench } from '../src/workbench/workbench.js'

/**
 * `${user_config.KEY}` in skill and agent content (manifest-reference.md, "Reference a saved value"): "substituted in
 * MCP server config, LSP server config, exec-form hook `args`, and skill and agent content. In skill and agent
 * content, only non-sensitive values are substituted, and a sensitive value there becomes a placeholder".
 */
const SECRET = 'sk-live-7f3a9c-never-in-content'
const TONE = 'warm $ARGUMENTS'
const SENSITIVE_PLACEHOLDER = '[sensitive option api_token]'
const UNSET_PLACEHOLDER = '[option region is not set]'

const temporary: string[] = []
afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'harness-forge-user-config-content-'))
  temporary.push(root)
  return root
}

const REFERENCES = [
  'Tone: ${user_config.tone}',
  'Token: ${user_config.api_token}',
  'Region: ${user_config.region}',
  'Elsewhere: ${user_config.other}',
].join('\n')

/** A plugin with `userConfig` (one plain key, one sensitive, one never given) and a skill and an agent that use them. */
function fixturePlugin(root: string): string {
  const plugin = join(root, 'plugin')
  mkdirSync(join(plugin, '.claude-plugin'), { recursive: true })
  mkdirSync(join(plugin, 'skills', 'deploy'), { recursive: true })
  mkdirSync(join(plugin, 'agents'), { recursive: true })
  writeFileSync(join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({
    name: 'configured',
    version: '1.0.0',
    userConfig: {
      tone: { type: 'string', title: 'Tone', description: 'How replies sound' },
      api_token: { type: 'string', title: 'API token', description: 'The deployment API token', sensitive: true },
      region: { type: 'string', title: 'Region', description: 'Cluster region' },
    },
  }))
  writeFileSync(join(plugin, 'skills', 'deploy', 'SKILL.md'), `---\nname: deploy\ndescription: Deploys things\n---\n\n${REFERENCES}\n`)
  writeFileSync(join(plugin, 'agents', 'reviewer.md'), `---\nname: reviewer\ndescription: Reviews deployments\n---\n\n${REFERENCES}\n`)
  return plugin
}

const STANDARD = [
  '- id: persona',
  '  name: \'@deepseek-ai/dsh-persona\'',
  '  config:',
  '    prefix: You are a coding agent.',
].join('\n')

/** The skills and agents rows on a minimal host: its skill registry gives the provider, its agent preset registry keeps the definitions. */
interface Service {
  readonly forge: HarnessForge
  readonly workbench: Workbench
  readonly definitions: Map<string, PresetDefinition>
  skillProvider: ForeignSkillProvider | undefined
  dispose(): Promise<void>
}

function serviceIn(root: string): Service {
  const definitions = new Map<string, PresetDefinition>()
  const service: Service = {
    definitions,
    skillProvider: undefined,
    dispose: async () => {
      await forge.dispose()
      for (const stop of stops) await stop()
    },
  } as Service
  const ctx = {
    get: (name: string) => name === 'agentPresets'
      ? {
          defaultId: 'standard',
          async readDocument() { return { content: STANDARD } },
          async register(definition: PresetDefinition) {
            definitions.set(definition.id, definition)
            return async () => { definitions.delete(definition.id) }
          },
        }
      : undefined,
    on: () => () => {},
    effect: <T>(run: () => T): T => run(),
    inject: () => ({ dispose() {} }),
    plugin: () => ({ dispose: async () => {} }),
    skills: { registerProvider: (create: (control: { signal: AbortSignal; invalidate(): void }) => unknown) => { service.skillProvider = create({ signal: new AbortController().signal, invalidate() {} }) as ForeignSkillProvider; return () => {} } },
  } as unknown as Context
  const forge = new HarnessForge(ctx, join(root, 'state.json'), join(root, 'data'))
  const stops = [startSkills(ctx, forge, {}), startAgents(ctx, forge)]
  Object.assign(service, { forge, workbench: new Workbench(forge) })
  return service
}

async function renderedSkill(service: Service, cwd: string): Promise<string> {
  const candidates = await service.skillProvider!.list({ cwd } as never)
  const candidate = candidates.find(item => item.name === 'deploy')!
  return (await service.skillProvider!.get(candidate, { cwd } as never))!.content
}

function agentPrompt(definitions: Map<string, PresetDefinition>): string {
  const definition = [...definitions.values()].find(item => item.name === 'configured:reviewer')!
  const persona = definition.plugins.find(row => row.id === 'persona')!
  return String((persona.config as { prefix: string }).prefix)
}

describe('${user_config.KEY} in content', () => {
  it('is the plain value, a placeholder for a sensitive key, and a placeholder for an unset one', () => {
    const contract = partContract('claude-code', 'content')
    const places = { options: { tone: TONE }, sensitiveOptions: ['api_token'] }
    expect(expandField(REFERENCES, contract, places)).toBe([
      `Tone: ${TONE}`,
      `Token: ${SENSITIVE_PLACEHOLDER}`,
      `Region: ${UNSET_PLACEHOLDER}`,
      'Elsewhere: [option other is not set]',
    ].join('\n'))
  })

  it('never substitutes a sensitive value, even one that reached the options', () => {
    const contract = partContract('claude-code', 'content')
    const text = expandField('${user_config.api_token}', contract, { options: { api_token: SECRET }, sensitiveOptions: ['api_token'] })
    expect(text).toBe(SENSITIVE_PLACEHOLDER)
    expect(text).not.toContain(SECRET)
  })

  it('leaves a reference as written where the plugin declares no options', () => {
    expect(expandField('${user_config.tone}', partContract('claude-code', 'content'), {})).toBe('${user_config.tone}')
  })

  it('fills a skill and an agent prompt, follows a change of value, and keeps the secret out of everything shown', async () => {
    const root = tempRoot()
    const service = serviceIn(root)
    const { definitions } = service
    await service.forge.install(fixturePlugin(root), 'claude-code')
    const id = service.forge.list()[0]!.id
    expect(service.forge.list()[0]!.outcomes!.filter(outcome => outcome.status === 'failed')).toEqual([])

    // Nothing given yet: placeholders, never the raw reference; the parts are mounted, not waiting.
    const unset = await renderedSkill(service, root)
    expect(unset).toContain('Tone: [option tone is not set]')
    expect(unset).not.toContain('${user_config')
    expect(agentPrompt(definitions)).toContain('Tone: [option tone is not set]')

    await service.forge.configure(id, { tone: TONE, api_token: SECRET })

    const skill = await renderedSkill(service, root)
    const prompt = agentPrompt(definitions)
    for (const content of [skill, prompt]) {
      expect(content).toContain(`Tone: ${TONE}`)
      expect(content).toContain(`Token: ${SENSITIVE_PLACEHOLDER}`)
      expect(content).toContain(`Region: ${UNSET_PLACEHOLDER}`)
      expect(content).not.toContain(SECRET)
      expect(content).not.toContain('${user_config')
    }

    // The secret is in none of what Harness Forge shows or keeps.
    for (const shown of [JSON.stringify(await service.workbench.overview()), JSON.stringify(service.workbench.diagnostics()), JSON.stringify(service.forge.faults()), readFileSync(join(root, 'state.json'), 'utf8')]) {
      expect(shown).not.toContain(SECRET)
    }
    await service.dispose()
  })
})
