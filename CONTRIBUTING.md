# Contributing

English · [中文](CONTRIBUTING.zh.md)

Thank you for looking at Harness Forge. Reports, docs, tests and code are all welcome, and you don't need to know the whole codebase to help.

## Ways to help

From least to most code:

1. **Report a plugin that doesn't work in DSH.** No code needed. Open a [plugin report](https://github.com/kirkchinese/harness-forge/issues/new?template=plugin-compat.yml) with the plugin's source, what **Discover & migrate** or **Migrated** shows for it, and the text under **More › Diagnostics**.
2. **Add a plugin or repository to the corpus.** Add it to `repos` in [`scripts/corpus-check/sources.json`](scripts/corpus-check/sources.json). The corpus check then reads it every week with Forge's real code. See [Real plugin corpus check](docs/contributing/development.md#real-plugin-corpus-check).
3. **Docs and translations.** Every user-facing page has an English and a Chinese version (`*.zh.md`). Fix what is unclear or wrong, and keep both versions in step.
4. **Fix a corpus finding.** Each finding can be reproduced on its own with `node scripts/corpus-check.mjs --entry <name>`. The [invariants table](docs/contributing/development.md#real-plugin-corpus-check) says what each check catches. Send the fix with a test.
5. **Write an adapter for a gap.** An adapter is an independent DSH plugin, `dsh-adapter-<plugin>-<part>`, that rebuilds a part DSH has no equivalent for. It doesn't touch Forge's code. See [porting](docs/user/porting.md).
6. **Keep up with new DSH releases.** When DSH changes a format or an API, Forge has to follow. [Issue #2](https://github.com/kirkchinese/harness-forge/issues/2) asked for exactly that, and [PR #3](https://github.com/kirkchinese/harness-forge/pull/3) did it for DSH 0.2.x.
7. **Add a harness dialect.** Cursor, GitHub Copilot, Gemini CLI and Kimi Code manifests already appear in real plugins; [ChromeDevTools/chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp) ships all of them. See [Adding a dialect](docs/contributing/development.md#adding-a-dialect) and [`layout-contract.ts`](packages/core/src/dialects/layout-contract.ts).

Not sure where something fits? Open an issue and ask.

## Your first change

You need Node.js 22.19+ or 24+, pnpm 11 and Git. [Development](docs/contributing/development.md#setup) lists the rest.

```sh
git clone https://github.com/kirkchinese/harness-forge.git
cd harness-forge
pnpm install
pnpm build && pnpm typecheck && pnpm test
```

These checks are there so you can change things with confidence:

- `pnpm test` runs the unit tests. A launcher tripwire makes a test fail if it starts `npx`, `uvx` or another package launcher, so tests never run third-party code.
- `pnpm e2e` runs a real DSH in a sandbox, with a scripted model and in-repo fixtures. It needs `dsh` on `PATH`.
- `pnpm check:pack` checks what the npm packages would ship.
- `node scripts/corpus-check.mjs` reads every plugin of the default marketplaces and checks invariants.
- CI runs build, typecheck and tests on Ubuntu, macOS and Windows, and the e2e test on two DSH versions.

A pull request needs:

- **A test that fails without the change**, for every behaviour change.
- **A source for every harness rule.** A rule about how a harness lays out or runs plugins cites that harness's documentation URL, in the [layout contract](packages/core/src/dialects/layout-contract.ts) or the environment table ([`plugin-environment.ts`](packages/plugin/src/shared/plugin-environment.ts)).
- **No third-party plugin code in tests.** Use a small fixture or a stub program.
- **Both languages** for user-facing text: docs, and the `en`/`zh` locale files.
- **Proposed CHANGELOG lines** in the PR description. The maintainer edits `CHANGELOG.md`.

Keep a change focused. The [conventions](docs/contributing/development.md#conventions) explain how the code is laid out.

AI-assisted contributions are welcome. You are responsible for every line you submit and for its tests.

## How review works

The maintainer, [kirkchinese](https://github.com/kirkchinese), aims to answer every issue and pull request within 2 days. When a full review takes longer, you'll still hear that it was seen and when to expect more.

If a change doesn't fit the project, you'll get the reason and, where there is one, a place it could go instead, such as an adapter or a separate plugin.

Changes to fetching, copying, hooks, permission rules, the environment or secrets get extra review. Expect more questions there.

## Security

Don't report a vulnerability in a public issue. See [SECURITY.md](SECURITY.md).

## More

- [Development](docs/contributing/development.md): setup, tests, the corpus check, adding a dialect or a row, releasing.
- [Architecture](docs/architecture/overview.md): packages, rows and the DSH surface.
- [Compatibility](docs/user/compatibility.md): what carries over and what doesn't.
- [Porting](docs/user/porting.md): adapters and **Fill with AI**.
