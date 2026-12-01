/**
 * Codex skill metadata (`agents/openai.yaml` beside `SKILL.md`): the
 * interface's short description, and `policy.allow_implicit_invocation`,
 * which keeps Codex from choosing the skill on its own when false.
 * @module @kirkchinese/harness-forge-core
 */
import { join } from 'node:path'
import { parse } from 'yaml'
import { isPlainObject, readText } from '../../paths.js'

/**
 * One tool a skill declares it depends on (`dependencies.tools[]`, https://developers.openai.com/codex/skills,
 * "Optional metadata"). Codex keeps an entry that has a `type` and a `value` and drops the rest
 * (`resolve_dependency_tool` in https://github.com/openai/codex/blob/main/codex-rs/skills/src/metadata.rs).
 */
export interface CodexToolDependency {
  /** Codex acts on `mcp` only (`collect_missing_mcp_dependencies` in codex-rs/core/src/mcp_skill_dependencies.rs). */
  readonly type: string
  /** For `mcp`, the server's name. */
  readonly value: string
  readonly description?: string
  /** `streamable_http` (the default) or `stdio`. */
  readonly transport?: string
  readonly url?: string
  readonly command?: string
}

/** What `agents/openai.yaml` says about how a skill is offered. */
export interface CodexSkillPolicy {
  /** Whether the model may invoke the skill by itself; undefined when the file does not say. */
  readonly implicit?: boolean
  readonly description?: string
  readonly displayName?: string
  /** The tools it declares it depends on; absent when it declares none. */
  readonly dependencies?: readonly CodexToolDependency[]
}

/** Read a skill directory's `agents/openai.yaml`; empty when absent or unreadable. */
export function codexSkillPolicy(skillDir: string): CodexSkillPolicy {
  const text = readText(join(skillDir, 'agents', 'openai.yaml'))
  if (text === undefined) return {}
  let data: unknown
  try {
    data = parse(text)
  } catch {
    return {}
  }
  if (!isPlainObject(data)) return {}
  const ui = isPlainObject(data['interface']) ? data['interface'] : {}
  const policy = isPlainObject(data['policy']) ? data['policy'] : {}
  const dependencies = toolDependencies(data['dependencies'])
  return {
    ...(typeof policy['allow_implicit_invocation'] === 'boolean' ? { implicit: policy['allow_implicit_invocation'] } : {}),
    ...(typeof ui['short_description'] === 'string' ? { description: ui['short_description'] } : {}),
    ...(typeof ui['display_name'] === 'string' ? { displayName: ui['display_name'] } : {}),
    ...(dependencies.length > 0 ? { dependencies } : {}),
  }
}

/** `dependencies.tools`, keeping the entries Codex keeps: those with a non-empty `type` and `value`. */
function toolDependencies(value: unknown): CodexToolDependency[] {
  const tools = isPlainObject(value) && Array.isArray(value['tools']) ? value['tools'] : []
  const text = (entry: Record<string, unknown>, key: string): string | undefined => {
    const field = entry[key]
    return typeof field === 'string' && field.trim().length > 0 ? field.trim() : undefined
  }
  return tools.flatMap((entry): CodexToolDependency[] => {
    if (!isPlainObject(entry)) return []
    const type = text(entry, 'type')
    const name = text(entry, 'value')
    if (type === undefined || name === undefined) return []
    const description = text(entry, 'description')
    const transport = text(entry, 'transport')
    const url = text(entry, 'url')
    const command = text(entry, 'command')
    return [{
      type,
      value: name,
      ...(description !== undefined ? { description } : {}),
      ...(transport !== undefined ? { transport } : {}),
      ...(url !== undefined ? { url } : {}),
      ...(command !== undefined ? { command } : {}),
    }]
  })
}
