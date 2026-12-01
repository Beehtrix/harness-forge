# Tested plugins

English · [中文](tested-plugins.zh.md)

These plugins were installed and checked live in DSH. A plugin is listed as **works** only when every part of it is marked works, none is partial, failed, needs an adapter or not possible, and each of its MCP servers started and listed its tools.

## How they were checked

- **Date:** 2026-12-01
- **Harness Forge:** a release build packed from `main` at `d8ba0711` (0.6.0 candidate), core and plugin installed from their tarballs; security-guidance checked again with a build that includes `772e1b2e`, and the others confirmed unchanged
- **DSH:** 0.2.2-rc.3, Web profile, Node.js 22.23.2, Linux
- **Where:** a fresh, isolated DSH (its own `DSH_HOME` and `HOME`), with nothing from Claude Code or Codex on the computer
- **How:** each plugin was installed through **Get plugins**, as a person would: open the marketplace (or paste the repository), pick the entry, confirm and install. Then, from the Harness Forge page: the state of every part on **Migrated**, the **Gaps** list, and the tool count of each MCP server (Diagnostics' tool count with the server's part on, minus with it off). Two new sessions were opened to see the SessionStart hooks fire. No model was used, so skills, commands and agents were checked as loaded and offered, and hooks on other events as registered.

## Results

| Plugin | Version · commit | Parts | MCP tools | Hooks | Result |
| --- | --- | --- | --- | --- | --- |
| [superpowers](https://github.com/obra/superpowers) (official marketplace entry) | 7.0.2 · `22f0b463e7a5` | 15 skills, 1 hooks | — | SessionStart: fired in both sessions, its startup prompt injected | **works** |
| [arxiv-mcp-server](https://github.com/blazickjp/arxiv-mcp-server) | 0.8.2 · `aeb82ecf0e3d` | 1 skill, 1 MCP server | 19 | — | **works** |
| [chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp) | 1.14.0 · `b4a7e6b4986e` | 8 skills, 1 MCP server | 33 | — | **works** ¹ |
| [drawio-mcp](https://github.com/jgraph/drawio-mcp) | 1.3.1 · `b7941af5541b` | 1 skill, 1 MCP server | 4 | — | **works** |
| [zotero](https://github.com/openai/plugins/tree/main/plugins/zotero) (Codex, `openai/plugins`) | 0.1.2 · `981b02c0c440` | 1 skill | — | — | **works** |

[Claude Code official plugins](https://github.com/anthropics/claude-plugins-official), all at `d9e78ca5fbf5`:

| Plugin | Version | Parts | Hooks | Result |
| --- | --- | --- | --- | --- |
| code-review | 1.0.1 | 1 command | — | **works** |
| commit-commands | 1.0.1 | 3 commands | — | **works** |
| feature-dev | 1.0.1 | 1 command, 3 agents | — | **works** |
| frontend-design | 1.1.1 | 1 skill | — | **works** |
| hookify | 0.1.1 | 1 skill, 4 commands, 1 agent, 1 hooks | PreToolUse, PostToolUse, Stop, UserPromptSubmit registered | **works** |
| pr-review-toolkit | 1.0.1 | 1 command, 6 agents | — | **works** |
| explanatory-output-style | 1.0.1 | 1 hooks | SessionStart: fired in both sessions, its instructions injected | **works** |
| security-guidance | 2.0.21 | 1 hooks | SessionStart: fired in both sessions; UserPromptSubmit, PostToolUse, Stop registered | **works** ² |

¹ Three of its skills name tools this version of the server doesn't list (`list_extensions`, `performance_analyze_insight`, and the DevTools comment tools of `inspect-in-devtools`). Harness Forge shows this as a note; it doesn't change the state.

² Its first SessionStart, on a computer where it hasn't set up yet, installs the Claude Agent SDK and took 113 seconds here; the new session opened only after it finished. The next session started in under a second (the hook took 0.9 s). Its other hooks were registered but not run in this check. With the 0.6.0 candidate before `772e1b2e`, this hook failed with "stdout holds several JSON values": the plugin prints an extra `{"async": true}` line unless the host gives hooks `PLUGIN_ROOT`, which that build had stopped doing. `772e1b2e` exports `PLUGIN_ROOT` and `PLUGIN_DATA` to Claude Code plugins' hooks again.

## Report a plugin

If a plugin doesn't work for you, or works and isn't listed, [open a plugin report](https://github.com/kirkchinese/harness-forge/issues/new?template=plugin-compat.yml). The form asks where the plugin comes from, which harness it was written for and what Harness Forge showed. The versions and the text under **More › Diagnostics** help most.

Logos and names on the README belong to their owners. Showing them only means the plugin was tested to work with Harness Forge, not that its owner endorses Harness Forge. Where each logo comes from: [logo sources](../assets/logos/SOURCES.md).
