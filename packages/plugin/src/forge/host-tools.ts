/**
 * Tools only a harness's own host provides, which DSH does not have, as that harness documents them. A skill that
 * tells the model to call one of these works only in part here.
 *
 * Only documented tools are listed. Claude Code's tools reference marks these as needing claude.ai, a cloud session
 * or Anthropic-hosted delivery. Codex and the ChatGPT app publish no list of their host's tools (tools such as
 * `create_spaces_artifact` appear in no OpenAI documentation), so none are listed for them: a skill naming those gets
 * a note, not a verdict.
 * @module @kirkchinese/harness-forge
 */

/** Claude Code's tools reference: https://code.claude.com/docs/en/tools-reference ("Tools available to Claude"). */
const CLAUDE_TOOLS_DOC = 'https://code.claude.com/docs/en/tools-reference'

/** A host-only tool: the harness that has it and where that harness says so. */
export interface HostOnlyTool {
  readonly harness: string
  readonly doc: string
}

/** By tool name, as the model is told to call it. */
const HOST_ONLY: Readonly<Record<string, HostOnlyTool>> = {
  // "Publishes an HTML or Markdown file to claude.ai as an artifact … requires … /login authentication".
  Artifact: { harness: 'claude-code', doc: CLAUDE_TOOLS_DOC },
  // "Lists the plugins enabled for your claude.ai account. Requires a cloud session or the desktop app".
  ListPlugins: { harness: 'claude-code', doc: CLAUDE_TOOLS_DOC },
  // "Available in the same sessions as ListPlugins".
  ListSkills: { harness: 'claude-code', doc: CLAUDE_TOOLS_DOC },
  SearchPlugins: { harness: 'claude-code', doc: CLAUDE_TOOLS_DOC },
  SearchSkills: { harness: 'claude-code', doc: CLAUDE_TOOLS_DOC },
  SuggestPluginInstall: { harness: 'claude-code', doc: CLAUDE_TOOLS_DOC },
  SuggestSkills: { harness: 'claude-code', doc: CLAUDE_TOOLS_DOC },
  // "Shows a card of proposed skills … to save to your claude.ai account. Available in some cloud sessions".
  propose_skills: { harness: 'claude-code', doc: CLAUDE_TOOLS_DOC },
  // "Creates, updates, runs, and lists cloud scheduled tasks … on claude.ai".
  RemoteTrigger: { harness: 'claude-code', doc: CLAUDE_TOOLS_DOC },
  // "Available when a Remote Control client is connected or in a cloud session … runs through Anthropic-hosted infrastructure".
  SendUserFile: { harness: 'claude-code', doc: CLAUDE_TOOLS_DOC },
  // "Push delivery runs through Anthropic-hosted infrastructure".
  PushNotification: { harness: 'claude-code', doc: CLAUDE_TOOLS_DOC },
  // "Uploads ONBOARDING.md and returns a share link … Available to claude.ai subscribers on Team and Enterprise plans".
  ShareOnboardingGuide: { harness: 'claude-code', doc: CLAUDE_TOOLS_DOC },
}

/** The documented host-only tool of this name, if it is one. */
export function hostOnlyTool(name: string): HostOnlyTool | undefined {
  return Object.hasOwn(HOST_ONLY, name) ? HOST_ONLY[name] : undefined
}

/**
 * npm scopes whose packages a harness's own runtime bundles and the public registry does not serve: a skill that
 * tells the model to use one may not find it here. `@oai`: registry.npmjs.org answers 404 for `@oai/artifact-tool`
 * and lists no package in the scope (checked 2026-11-30); Codex's bundled runtime provides it. Not documented by
 * OpenAI as host-provided, so a mention is a note, never a verdict.
 */
export const HOST_PRIVATE_NPM_SCOPES: readonly string[] = ['@oai']

/** Whether a scoped package is in one of {@link HOST_PRIVATE_NPM_SCOPES}. */
export function hostPrivatePackage(name: string): boolean {
  return HOST_PRIVATE_NPM_SCOPES.some(scope => name.startsWith(`${scope}/`))
}
