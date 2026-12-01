import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { detectSource, discoverPlugins, scanRoot } from '../src/index.js'

const temporary: string[] = []
afterEach(() => {
  for (const root of temporary.splice(0)) rmSync(root, { recursive: true, force: true })
})

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'harness-forge-single-skill-'))
  temporary.push(root)
  return root
}

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

/** The shape of a repository that is one skill (github.com/op7418/Humanizer-zh): SKILL.md at the root, no skills/ folder. */
function singleSkillRepo(root: string, frontmatter = 'name: tone-editor\ndescription: Edits prose so it reads naturally.\n'): string {
  const repo = join(root, 'Tone-Editor-repo')
  write(join(repo, 'SKILL.md'), `---\n${frontmatter}---\n\n# Tone editor\n\nEdit the text the person gives you.\n`)
  write(join(repo, 'README.md'), '# Tone editor\n')
  write(join(repo, 'tests', 'check.py'), 'print("ok")\n')
  return repo
}

const EMPTY_SHA256 = createHash('sha256').update('').digest('hex')

describe('a folder that is itself one skill', () => {
  it('is read as an Agent Skills plugin with that one skill, named by its frontmatter', () => {
    const repo = singleSkillRepo(tempRoot())
    expect(detectSource(repo)).toBe('agent-skills')
    const plugin = scanRoot(repo)
    expect(plugin).toMatchObject({ source: 'agent-skills', name: 'tone-editor' })
    expect(plugin.components.map(component => [component.kind, component.name, component.path])).toEqual([['skill', 'tone-editor', 'SKILL.md']])
    expect(plugin.fingerprint?.contentDigest).not.toBe(EMPTY_SHA256)
  })

  it('is named after its folder when the frontmatter has no name', () => {
    const repo = singleSkillRepo(tempRoot(), 'description: Edits prose.\n')
    const plugin = scanRoot(repo, 'agent-skills')
    expect(plugin.name).toBe('tone-editor-repo')
    expect(plugin.components.map(component => component.kind)).toEqual(['skill'])
  })

  it('is found when the folder is listed as a skills folder', () => {
    const root = tempRoot()
    const repo = singleSkillRepo(root)
    expect(discoverPlugins([repo], { home: root }).plugins.map(found => [found.name, found.source, found.components.skill])).toEqual([['tone-editor', 'agent-skills', 1]])
  })

  it('is the skill when a skills/ folder sits inside it: that folder is the skill\'s own files, as the spec allows', () => {
    const repo = singleSkillRepo(tempRoot())
    write(join(repo, 'skills', 'helper', 'SKILL.md'), '---\nname: helper\ndescription: Helps.\n---\n\nHelp.\n')
    expect(detectSource(repo)).toBe('agent-skills')
    const plugin = scanRoot(repo)
    expect(plugin.components.map(component => component.name)).toEqual(['tone-editor'])
    expect(plugin.warnings.find(warning => warning.code === 'nested-skills-ignored')).toMatchObject({ severity: 'info', message: expect.stringContaining('skills/helper') })
  })

  it('leaves a Claude Code plugin manifest in charge', () => {
    const repo = singleSkillRepo(tempRoot())
    write(join(repo, '.claude-plugin', 'plugin.json'), '{"name":"tone"}')
    expect(detectSource(repo)).toBe('claude-code')
  })
})

describe('a folder with no plugin parts', () => {
  it('has no content digest and is not discovered, with a reason', () => {
    const root = tempRoot()
    const empty = join(root, 'empty-plugin')
    write(join(empty, '.claude-plugin', 'plugin.json'), '{"name":"empty-plugin"}')
    write(join(empty, 'README.md'), '# Nothing here\n')
    const plugin = scanRoot(empty)
    expect(plugin.components).toEqual([])
    expect(plugin.fingerprint?.contentDigest).toBe('')
    const found = discoverPlugins([empty], { home: root })
    expect(found.plugins).toEqual([])
    expect(found.warnings.map(warning => warning.message)).toEqual([`No plugin parts found at ${empty}. Expected a plugin manifest, a skills folder or a SKILL.md.`])
  })
})
