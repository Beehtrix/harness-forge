# 实测可用的插件

[English](tested-plugins.md) · 中文

下面这些插件在 DSH 里实际安装并检查过。只有当插件的每个部分都标为可用，没有部分可用、出错、需要适配器或无法支持的部分，并且每个 MCP 服务都启动并列出了工具时，才算 **可用**。

## 怎么检查的

- **日期：** 2026-12-01
- **Harness Forge：** 从 `main` 的 `d8ba0711` 打包的发布构建（0.6.0 候选版），core 和插件都从打包文件安装；security-guidance 又用包含 `772e1b2e` 的构建复查了一次，其他插件确认结果不变
- **DSH：** 0.2.2-rc.3，Web 配置，Node.js 22.23.2，Linux
- **环境：** 一个全新、隔离的 DSH（独立的 `DSH_HOME` 和 `HOME`），电脑上没有任何 Claude Code 或 Codex 的内容
- **方法：** 每个插件都像普通用户一样通过 **获取插件** 安装：打开插件市场（或粘贴仓库），选中条目，确认并安装。然后在 Harness Forge 页面上查看：**已迁移** 里每个部分的状态、**缺口** 列表，以及每个 MCP 服务的工具数（诊断里的工具总数，开着该服务减去关掉它）。另外新建了两个会话，看 SessionStart hook 是否触发。整个过程没有用模型，所以技能、命令和子代理检查的是已加载、可调用，其他事件上的 hook 检查的是已注册。

## 结果

| 插件 | 版本 · 提交 | 部分 | MCP 工具 | Hook | 结果 |
| --- | --- | --- | --- | --- | --- |
| [superpowers](https://github.com/obra/superpowers)（官方市场条目） | 7.0.2 · `22f0b463e7a5` | 15 个技能、1 组 hook | — | SessionStart：两个会话里都触发，注入了启动提示 | **可用** |
| [arxiv-mcp-server](https://github.com/blazickjp/arxiv-mcp-server) | 0.8.2 · `aeb82ecf0e3d` | 1 个技能、1 个 MCP 服务 | 19 | — | **可用** |
| [chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp) | 1.14.0 · `b4a7e6b4986e` | 8 个技能、1 个 MCP 服务 | 33 | — | **可用** ¹ |
| [drawio-mcp](https://github.com/jgraph/drawio-mcp) | 1.3.1 · `b7941af5541b` | 1 个技能、1 个 MCP 服务 | 4 | — | **可用** |
| [zotero](https://github.com/openai/plugins/tree/main/plugins/zotero)（Codex，`openai/plugins`） | 0.1.2 · `981b02c0c440` | 1 个技能 | — | — | **可用** |

[Claude Code 官方插件](https://github.com/anthropics/claude-plugins-official)，都在 `d9e78ca5fbf5`：

| 插件 | 版本 | 部分 | Hook | 结果 |
| --- | --- | --- | --- | --- |
| code-review | 1.0.1 | 1 个命令 | — | **可用** |
| commit-commands | 1.0.1 | 3 个命令 | — | **可用** |
| feature-dev | 1.0.1 | 1 个命令、3 个子代理 | — | **可用** |
| frontend-design | 1.1.1 | 1 个技能 | — | **可用** |
| hookify | 0.1.1 | 1 个技能、4 个命令、1 个子代理、1 组 hook | 已注册 PreToolUse、PostToolUse、Stop、UserPromptSubmit | **可用** |
| pr-review-toolkit | 1.0.1 | 1 个命令、6 个子代理 | — | **可用** |
| explanatory-output-style | 1.0.1 | 1 组 hook | SessionStart：两个会话里都触发，注入了它的说明 | **可用** |
| security-guidance | 2.0.21 | 1 组 hook | SessionStart：两个会话里都触发；已注册 UserPromptSubmit、PostToolUse、Stop | **可用** ² |

¹ 有三个技能提到了这一版服务没有列出的工具（`list_extensions`、`performance_analyze_insight`，以及 `inspect-in-devtools` 里的 DevTools 评论工具）。Harness Forge 把这一点作为提示显示，不影响状态。

² 在还没装好它的电脑上，第一次 SessionStart 会安装 Claude Agent SDK，这里用了 113 秒，新会话要等它结束才打开。之后的会话不到一秒就开始（这个 hook 用了 0.9 秒）。它的其他 hook 已注册，这次没有运行。在 `772e1b2e` 之前的 0.6.0 候选版里，这个 hook 会出错，原因是“stdout holds several JSON values”：宿主不给 hook 提供 `PLUGIN_ROOT` 时，插件会多输出一行 `{"async": true}`，而那个构建恰好不再提供。`772e1b2e` 重新向 Claude Code 插件的 hook 导出 `PLUGIN_ROOT` 和 `PLUGIN_DATA`。

## 报告插件

如果某个插件在你那里不能用，或者能用但不在这里，请[提交插件报告](https://github.com/kirkchinese/harness-forge/issues/new?template=plugin-compat.yml)。表单会问插件从哪里来、原本面向哪个工具，以及 Harness Forge 显示了什么。版本号和 **更多 › 诊断** 里的文字最有帮助。

README 上的图标和名称归各自所有者。展示它们只表示插件经过测试、能在 Harness Forge 中使用，不代表其所有者为 Harness Forge 背书。每个图标的来源见[图标来源](../assets/logos/SOURCES.md)。
