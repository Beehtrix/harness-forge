/**
 * Common formats for harnesses without a dialect of their own: a folder of
 * Agent Skills (`<name>/SKILL.md`, https://agentskills.io) with an optional
 * `.mcp.json` / `mcp.json` beside them, read as one plugin; or a folder that
 * is itself one skill (`SKILL.md` at its root, as a repository of a single
 * skill is laid out). Discovery reads it only on a folder the user lists (or
 * a default below), never while walking, so a plugin's own `skills/` folder
 * is not taken for one.
 *
 * `~/.agents/skills` and a project's `.agents/skills` are not listed: DSH
 * loads them itself.
 * @module @kirkchinese/harness-forge-core
 */
import { basename, dirname, join } from 'node:path'
import { parseSkillFrontmatter, readMarkdownAsset } from '../../frontmatter.js'
import { scanPlugin } from '../../manifest.js'
import { childDirectories, isFile } from '../../paths.js'
import { SKILL_FILE, layoutContract } from '../layout-contract.js'
import type { Dialect } from '../types.js'

export const agentSkillsDialect: Dialect = {
  id: 'agent-skills',
  label: 'Agent Skills',
  // Skill folders right below, or a root SKILL.md, are as explicit as a manifest, so a `.mcp.json` beside them does not make it a bare Claude layout.
  markers: [{ tier: 'manifest', listedOnly: true, test: directory => isRootSkill(directory) || skillFolders(directory).length > 0 }],
  scan: (root, options) => scanPlugin(root, {
    source: 'agent-skills',
    name: options?.name ?? (isRootSkill(root) ? rootSkillName(root) : undefined) ?? folderName(root),
    manifest: { kind: 'agent-skills', data: { skills: isRootSkill(root) ? [SKILL_FILE] : skillFolders(root).map(child => `${child}/${SKILL_FILE}`) } },
  }).plugin,
  // Gemini CLI's user skills (https://geminicli.com/docs/cli/skills/), which DSH does not load.
  discoveryRoots: home => [join(home, '.gemini', 'skills')],
}

/** The child folders that hold a `SKILL.md`. */
export function skillFolders(directory: string): string[] {
  return childDirectories(directory).filter(child => isFile(join(directory, child, SKILL_FILE)))
}

/** Whether the folder is itself one skill: a root `SKILL.md`, which wins over skill folders inside it (see the layout contract). */
export function isRootSkill(directory: string): boolean {
  return layoutContract('agent-skills').rootSkill?.wins === 'root' && isFile(join(directory, SKILL_FILE))
}

/** A single-skill folder is named by its skill's frontmatter `name`; undefined when it has none. */
function rootSkillName(root: string): string | undefined {
  const asset = readMarkdownAsset(join(root, SKILL_FILE))
  if (asset === undefined || typeof asset.data['name'] !== 'string') return undefined
  const name = parseSkillFrontmatter(asset.data, '').frontmatter.name
  return name.length > 0 ? name : undefined
}

/** `~/.gemini/skills` is named `gemini-skills`; any other folder by its own name. */
function folderName(root: string): string {
  const own = basename(root)
  return own === 'skills' ? `${basename(dirname(root)).replace(/^\.+/u, '')}-skills` : own
}
