# 参与开发

[English](CONTRIBUTING.md) · 中文

谢谢你关注 Harness Forge。报告问题、写文档、补测试、改代码都欢迎，不需要先读懂整个代码库。

## 可以从哪里入手

按需要写的代码从少到多：

1. **报告在 DSH 里不能用的插件。** 不用写代码。提一个 [插件报告](https://github.com/kirkchinese/harness-forge/issues/new?template=plugin-compat.yml)，写明插件来源、它在 **发现与迁移** 或 **已迁移** 里显示什么，以及 **更多 › 诊断** 里的文字。
2. **把插件或仓库加进语料。** 加到 [`scripts/corpus-check/sources.json`](scripts/corpus-check/sources.json) 的 `repos` 里。之后语料检查每周用 Forge 的真实代码读它一次。见 [真实插件语料检查](docs/contributing/development.zh.md#真实插件语料检查)。
3. **文档和翻译。** 每份面向用户的文档都有英文和中文版（`*.zh.md`）。改不清楚或不对的地方，两种语言保持一致。
4. **修复语料检查发现的问题。** 每个发现都可以用 `node scripts/corpus-check.mjs --entry <名字>` 单独复现。[不变量表](docs/contributing/development.zh.md#真实插件语料检查) 说明每项检查抓什么。修复时附上测试。
5. **为缺口写适配器。** 适配器是一个独立的 DSH 插件 `dsh-adapter-<插件>-<部分>`，在 DSH 里重建它没有对应物的部分，不改 Forge 的代码。见 [移植](docs/user/porting.zh.md)。
6. **跟上 DSH 的新版本。** DSH 改了格式或接口，Forge 就要跟着改。[Issue #2](https://github.com/kirkchinese/harness-forge/issues/2) 提的正是这件事，[PR #3](https://github.com/kirkchinese/harness-forge/pull/3) 为 DSH 0.2.x 做到了。
7. **添加一种工具方言。** Cursor、GitHub Copilot、Gemini CLI 和 Kimi Code 的清单已经出现在真实插件里；[ChromeDevTools/chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp) 全都带了。见 [添加一种方言](docs/contributing/development.zh.md#添加一种方言) 和 [`layout-contract.ts`](packages/core/src/dialects/layout-contract.ts)。

不确定放在哪里？开个 issue 问一下。

## 第一个改动

需要 Node.js 22.19+ 或 24+、pnpm 11 和 Git。其余见 [开发](docs/contributing/development.zh.md#环境)。

```sh
git clone https://github.com/kirkchinese/harness-forge.git
cd harness-forge
pnpm install
pnpm build && pnpm typecheck && pnpm test
```

这些检查让你可以放心改：

- `pnpm test` 跑单元测试。测试一旦启动 `npx`、`uvx` 等包启动器，启动器绊线就让它失败，所以测试从不运行第三方代码。
- `pnpm e2e` 在沙箱里跑真实的 DSH，用脚本化模型和仓库内的测试夹具。需要 `PATH` 上有 `dsh`。
- `pnpm check:pack` 检查 npm 包实际会发布什么。
- `node scripts/corpus-check.mjs` 读取默认市场里的每个插件并检查不变量。
- CI 在 Ubuntu、macOS 和 Windows 上构建、类型检查、跑测试，并在两个 DSH 版本上跑端到端测试。

一个 PR 需要：

- **一个没有这次改动就会失败的测试**，每个行为改动都要有。
- **每条工具规则都有出处。** 关于某个工具如何布置或运行插件的规则，在 [布局契约](packages/core/src/dialects/layout-contract.ts) 或环境变量表（[`plugin-environment.ts`](packages/plugin/src/shared/plugin-environment.ts)）里引用它的文档 URL。
- **测试里不运行第三方插件代码。** 用小的测试夹具或桩程序。
- 面向用户的文字 **两种语言都有**：文档，以及 `en`/`zh` 语言文件。
- 在 PR 描述里 **提议 CHANGELOG 条目**。`CHANGELOG.md` 由维护者编辑。

改动保持聚焦。代码怎么组织见 [约定](docs/contributing/development.zh.md#约定)。

欢迎借助 AI 完成的贡献。提交的人对每一行代码和它的测试负责。

## 评审怎么进行

维护者 [kirkchinese](https://github.com/kirkchinese) 争取在 2 天内回复每个 issue 和 PR。完整评审需要更久时，也会先告诉你已经看到，以及大概什么时候有下文。

如果某个改动不适合这个项目，会说明原因；有合适的去处时也会指出来，比如做成适配器或单独的插件。

涉及获取、复制、hook、权限规则、环境变量或密钥的改动会多一轮评审，那里的问题也会多一些。

## 安全

不要在公开 issue 里报告漏洞。见 [SECURITY.md](SECURITY.md)。

## 更多

- [开发](docs/contributing/development.zh.md)：环境、测试、语料检查、添加方言或行、发布。
- [架构](docs/architecture/overview.zh.md)：包、行和 DSH 接口面。
- [兼容性](docs/user/compatibility.zh.md)：能带过来什么，带不过来什么。
- [移植](docs/user/porting.zh.md)：适配器和 **用 AI 补上**。
