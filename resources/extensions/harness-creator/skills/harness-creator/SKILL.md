---
name: harness-creator
description: >-
  为 AI 编码代理创建、审计和改进可靠性 Harness，涵盖指令、状态、验证、范围和会话交接。
  编码代理跨会话忘记上下文、偏离范围、测试前声称完成，或用户需要 AGENTS.md、CLAUDE.md、
  feature_list.json、progress.md、session-handoff、上下文预算、工具安全或多代理协作时使用。
license: MIT
---

# Harness Creator

让编码代理能够稳定启动、保持范围、验证结果并跨会话恢复。保持 Harness 足够短，避免代理忽略关键规则。

不用于模型选择、孤立的提示词调优、聊天界面设计或一般应用架构。

## 核心结构

| 子系统 | 最小产物 | 目的 |
|---|---|---|
| 指令 | `AGENTS.md` 或 `CLAUDE.md` | 启动路径、工作规则、完成定义 |
| 状态 | `feature_list.json`、`progress.md` | 当前功能、证据和下一步 |
| 验证 | `init.sh` 或明确命令 | 完成前必须运行的检查 |
| 范围 | 依赖和完成条件 | 防止越界与半成品 |
| 生命周期 | `session-handoff.md` | 让下一会话可恢复 |

## 工作流

1. 检查现有指令、状态、验证命令、文档和包清单。
2. 只询问无法安全推断的信息，例如目标 Agent、覆盖许可和结构约束。
3. 先实现最小 Harness；只有实际问题需要时才增加记忆、权限、多代理或基准内容。
4. 执行验证并记录证据，不能仅凭文件存在就声称完成。

PiAgentUI 项目由 `.pi/settings.json` 或现有 `.pi/AGENTS.md` 识别。此时 Harness 数据只写入 `.pi/data/harness/`，不得创建或修改 `.pi/AGENTS.md`，也不得用仓库根 `AGENTS.md` 替代它。详细命令、落盘规则和交付清单见 [operations.md](references/operations.md)。

## 按需读取

- 创建、审计、生成报告或操作 PiAgentUI Harness：[Operations](references/operations.md)
- 跨会话记忆：[Memory Persistence](references/memory-persistence-pattern.md)
- 可复用工作流与 Skill：[Skill Runtime](references/skill-runtime-pattern.md)
- 权限、工具与并发：[Tool Registry & Safety](references/tool-registry-pattern.md)
- 上下文预算与渐进披露：[Context Engineering](references/context-engineering-pattern.md)
- 委派与多代理：[Multi-Agent Coordination](references/multi-agent-pattern.md)
- Hook、启动和长任务：[Lifecycle & Bootstrap](references/lifecycle-bootstrap-pattern.md)
- 隐蔽故障模式：[Gotchas](references/gotchas.md)

## 设计边界

- 根指令文件只放路由和不变量，不放完整手册。
- 项目事实写入项目文档，不写入通用 Skill。
- 验证命令必须明确且可执行，并以证据作为完成条件。
- 默认只保留一个活跃功能；多代理必须有明确所有权边界。
- 更新持久状态，不依赖聊天历史保存项目进度。
- 脚本不得隐藏破坏性行为；覆盖必须获得用户明确许可。
