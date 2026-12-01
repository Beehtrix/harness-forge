# Security

中文：请不要在公开 issue 里报告漏洞，通过下面的 GitHub 私密报告提交（中文英文都可以）。

## Reporting a vulnerability

Please don't open a public issue for a vulnerability. Report it privately through GitHub: on the repository's **Security** tab, press **Report a vulnerability**, or go straight to <https://github.com/kirkchinese/harness-forge/security/advisories/new>.

Include what you can:

- what an attacker can do, and what they need first (a plugin the user installs, a marketplace, a project folder they open);
- steps or a minimal plugin that reproduces it;
- the Harness Forge and DSH versions, and your OS.

You can expect a first response within a few days. The report stays private until a fix is released.

## In scope

Harness Forge's own code, in particular:

- **fetching** plugins and marketplaces from the internet (sources, commits, redirects, archive contents);
- **copying** plugin files into place (paths, links, files outside the plugin);
- **running plugin parts**: hooks, MCP servers, code plugins, `!` commands in skills and commands;
- **permission rules** imported from other harnesses and how they apply in DSH;
- **secrets**: sensitive `userConfig` values, OAuth tokens, environment variables passed to plugin parts.

For example: a plugin that gets code to run before the user confirms the install, that writes outside its own folder, or that reads a secret Forge should have kept from it.

## Out of scope

- **Third-party plugins themselves.** Migrated hooks, MCP servers and plugin code run with the user's permissions, as they do in their original harness. A plugin that does something harmful once the user has migrated it is a problem in that plugin; report it to its author. Tell us if Forge hid or misdescribed what the plugin would run.
- **DSH itself.** Report vulnerabilities in DeepSeek Harness upstream: <https://github.com/deepseek-ai/deepseek-harness>.
- Claude Code, Codex, OpenCode and other harnesses: report to their vendors.

## Supported versions

Only the latest minor release gets security fixes. Update to the latest release on npm (`@kirkchinese/harness-forge`) before reporting, if you can.
