# pi-tasks

## PiAgentUI bundled layout

In PiAgentUI this extension is bundled as a built-in program dependency:

```text
Extension source:
resources/extensions/pi-tasks

Plugin data:
<project>/.pi/data/pi-tasks

Global registry only:
userdata/.pi/agent/data/pi-tasks/projects.json
```

The extension is discoverable from `resources/extensions`, but PiAgentUI does not load it until the user enables it in `Skill/插件 -> 插件`.

PiAgent 计划任务扩展：统一管理定时 heartbeat、定时 dream，以及用户自定义任务。

## 定位

- 这是一个 PiAgent extension，不修改 PiAgent / PiWeb 本体。
- 原生 Pi 可放在 `~/.pi/agent/extensions/pi-tasks`，但 PiAgentUI 会关闭默认自动加载，由自己的插件启用清单决定是否加载。
- 各项目是否执行任务由自己的 `plugins.entries.pi-tasks.enabled` 控制。
- 项目数据放在当前项目自己的 `.pi/data/pi-tasks/`。
- 全局目录只保留项目登记表 `~/.pi/agent/data/pi-tasks/projects.json`，用于默认多项目后台调度。

## 特殊内置任务

插件内置两个特殊 tasks：

- `heartbeat`
- `dream`

职责：

- `heartbeat`：项目巡检和提醒。只检查后台任务状态、连续失败、反复跳过、梦境结果等需要用户注意的事项。没有需要处理的事情时应静默。
- `dream`：长期记忆治理。只做记忆整理和记忆挖掘，不负责普通聊天总结。

规则：

- 可以启动 / 停止。
- 可以编辑 prompt、周期、首次延迟、失败阈值等配置。
- 绝对不能删除。
- 绝对不能改名。
- 绝对不能改成普通用户任务。

配置写在：

```json
{
  "plugins": {
    "entries": {
      "pi-tasks": {
        "config": {
          "heartbeat": {},
          "dream": {}
        }
      }
    }
  }
}
```

也可以通过任务接口修改它们的可编辑配置，例如：

```text
/task-pause heartbeat
/task-resume dream
/task-update dream {"intervalMs":86400000,"maxFailures":3}
```

## 自定义任务

除 `heartbeat` / `dream` 之外的其他计划任务，可以通过对话工具或 slash command 添加、修改、删除。

常用命令：

```text
/tasks
/tasks-status
/heartbeat-now
/dream-now
/task-add {json}
/task-update <id> {json}
/task-delete <id>
/task-pause <id>
/task-resume <id>
/task-run <id>
```

LLM 可用工具：

```text
pi_tasks
```

## 执行模型

默认是多项目后台调度，但任务不会被投递到当前聊天会话里。

后台任务结果以运行记录为准：

```text
<project>/.pi/data/pi-tasks/runs.jsonl
<project>/.pi/data/pi-tasks/state.json
```

PiAgentUI 不单独做混合运行记录页。运行记录跟着具体计划显示：心跳详情看心跳记录，梦境详情看梦境记录，自定义任务下面看自己的最近记录。自动后台任务不会把 B 项目的结果塞进 A 项目的聊天；需要用户处理的事项应通过心跳或通知状态提醒。

安全原则：任务必须在所属项目自己的 Pi runtime 环境里执行。

原因是不同项目可能有不同的 extensions、skills、prompt、tools、cwd、plugin 配置和记忆范围。不能把项目 A 的任务投递到项目 B 的当前会话里执行。

当前实现：

- PiAgentUI 启动后，当前项目会写入 `~/.pi/agent/data/pi-tasks/projects.json`。
- 调度器读取 `projects.json`，为所有已登记且仍启用 `plugins.entries.pi-tasks.enabled=true` 的项目启动后台 scheduler。
- scheduler 只判断任务是否到期，不直接在当前聊天里执行任务。
- 任务到期后，为目标项目启动独立 headless Pi CLI 子进程：

```text
node <pi-coding-agent>/dist/cli.js --print --mode text --session-id pi-tasks-<project>-<task> "<task prompt>"
```

- 子进程 cwd 是目标项目目录，所以加载目标项目自己的 `.pi/settings.json`、extensions、skills、prompt、`.pi/AGENTS.md` 等。PiAgentUI 忽略项目根目录 `AGENTS.md`。
- 子进程设置 `PI_TASKS_WORKER=1`，防止子进程再启动 scheduler 造成递归。
- 子进程执行完成后退出，结果写入该项目自己的 `.pi/data/pi-tasks/runs.jsonl` / `.pi/data/pi-tasks/state.json`。

保护当前聊天：

- 自动任务不会调用 `pi.sendMessage(... triggerTurn: true ...)` 注入当前聊天。
- 如果当前会话正在流式回答或有排队消息，后台任务会 postpone。
- 同一时间最多跑一个后台 pi task 子进程，避免资源抢占。
- 超时后只 kill 子进程，不会关闭 Pi-Web 父进程。
- 手动 `/dream-now`、`/task-run` 仍是显式当前会话触发，和自动后台任务不同。

## MemPalace 松耦合

`pi-tasks` 不硬依赖 MemPalace。`dream` 任务可能在 prompt 中建议整理记忆，但如果 MemPalace 未启用、关闭或不可用，应跳过相关步骤并在报告中说明，不应直接报错中断。

## 配置示例

全局默认禁用：

```json
{
  "plugins": {
    "entries": {
      "pi-tasks": {
        "enabled": false
      }
    }
  }
}
```

项目启用任务：

```json
{
  "plugins": {
    "entries": {
      "pi-tasks": {
        "enabled": true,
        "config": {
          "tickIntervalMs": 60000,
          "maxDuePerTick": 1,
          "heartbeat": {
            "enabled": true,
            "intervalMs": 900000,
            "firstDelayMs": 900000
          },
          "dream": {
            "enabled": true,
            "intervalMs": 86400000,
            "firstDelayMs": 86400000
          }
        }
      }
    }
  }
}
```
