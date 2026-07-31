# Harness Operations

## PiAgentUI 规则

检测到 `.pi/settings.json` 或现有 `.pi/AGENTS.md` 时：

- Harness 文件只存放在 `.pi/data/harness/`：`agents.md`、`feature_list.json`、`progress.md`、`session-handoff.md`、`verify.mjs`。
- 不得创建、编辑、追加或删除 `.pi/AGENTS.md`；它属于用户的项目助手配置。
- 不得创建仓库根 `AGENTS.md` 作为 PiAgentUI 替代品。
- `harness-creator` 只在插件启用时通过 `before_agent_start` 加载 `.pi/data/harness/agents.md`。该文件是 Harness 数据，不是 `.pi/AGENTS.md`。
- 写入前检查已有 Harness 文件；除非用户明确允许覆盖，否则不要使用 `--force`。
- 项目已有部分 Harness 数据时，先报告计划变更。
- 搭建目标项目时，不修改全局设置、插件 manifest 或 PiAgentUI 安装文件。

非 PiAgentUI 项目继续使用标准 `AGENTS.md` 和仓库根 Harness 产物布局。

## 创建

```bash
node skills/harness-creator/scripts/create-harness.mjs --target /path/to/project
```

可选参数：

- `--instruction-file PATH`：覆盖自动检测的指令文件。
- `--package-manager npm|pnpm|yarn|bun`：修正包管理器检测。
- `--commands "cmd one,cmd two"`：设置验证命令。
- `--force`：仅在用户明确允许覆盖后使用。

创建后说明新增文件、待用户替换的占位功能和验证命令。

## 审计

```bash
node skills/harness-creator/scripts/validate-harness.mjs --target /path/to/project
```

报告五个子系统的得分、最低项和最优先的 2 至 3 个改进。最低分只是候选瓶颈，必须结合失败、日志或实际任务结果再判断因果。

## 报告

```bash
node skills/harness-creator/scripts/render-assessment-html.mjs --target /path/to/project
node skills/harness-creator/scripts/run-benchmark.mjs --target /path/to/project --html /path/to/report.html
```

这是结构基准。基准会先在临时目录搭建并验证 Harness 以自检脚本，再评估目标和 eval 覆盖；真实效果仍需代表性任务的前后对比。

## 交付检查

PiAgentUI 的最小可用 Harness 应包含：

- `.pi/data/harness/agents.md`
- `.pi/data/harness/feature_list.json`
- `.pi/data/harness/progress.md`
- `.pi/data/harness/verify.mjs`
- 多会话任务可选 `.pi/data/harness/session-handoff.md`
- 已记录的验证证据或明确下一步

无法写文件时，提供准确内容和命令。
