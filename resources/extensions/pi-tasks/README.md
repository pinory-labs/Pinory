# pi-tasks

## PiAgentUI bundled layout

In PiAgentUI this extension is bundled as a built-in program dependency:

```text
Extension source:
resources/extensions/pi-tasks

Plugin data:
<project>/.pi/data/plugin.pi-tasks

Project enumeration is owned by PiAgentUI core:
userdata/projects.json
```

The extension is discoverable from `resources/extensions`, but PiAgentUI does not load it until the user enables it in `Skill/插件 -> 插件`.

PiAgent 计划任务扩展：统一管理定时 heartbeat、定时 dream，以及用户自定义任务。

## 定位

- 这是一个 PiAgent extension，不修改 PiAgent / PiWeb 本体。
- 原生 Pi 可放在 `~/.pi/agent/extensions/pi-tasks`，但 PiAgentUI 会关闭默认自动加载，由自己的插件启用清单决定是否加载。
- 各项目是否执行任务由自己的 `plugins.entries.pi-tasks.enabled` 控制。
- 项目数据放在当前项目自己的 `.pi/data/plugin.pi-tasks/`。
- 插件不维护全局数据。多项目枚举由 PiAgentUI 宿主读取 `userdata/projects.json`，它不是 `pi-tasks` 数据。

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

长任务命令示例：

```text
/task-add {"id":"ad-check","title":"检查广告异常","prompt":"检查广告表现，发现异常后持续排查原因并给出建议","schedule":{"kind":"cron","expr":"0 9 * * *","tz":"Asia/Shanghai"},"delivery":"headless","executionMode":"loop","loop":{"maxSteps":5,"maxMinutes":15}}
```

LLM 可用工具：

```text
pi_tasks
```

## 执行模型

默认是多项目后台调度，但任务不会被投递到当前聊天会话里。

后台任务结果以运行记录为准：

```text
<project>/.pi/data/plugin.pi-tasks/runs.jsonl
<project>/.pi/data/plugin.pi-tasks/state.json
<project>/.pi/data/plugin.pi-tasks/loop-events/<runId>.jsonl
<project>/.pi/data/plugin.pi-tasks/loop-control/<runId>.json
```

PiAgentUI 不单独做混合运行记录页。运行记录跟着具体计划显示：心跳详情看心跳记录，梦境详情看梦境记录，自定义任务下面看自己的最近记录。自动后台任务不会把 B 项目的结果塞进 A 项目的聊天；只提醒任务通过已启用 channel 提供者投递到任务保存时固定的指定 channel 目标，没有可投递目标时只写运行记录。

安全原则：任务必须在所属项目自己的 Pi runtime 环境里执行。

原因是不同项目可能有不同的 extensions、skills、prompt、tools、cwd、plugin 配置和记忆范围。不能把项目 A 的任务投递到项目 B 的当前会话里执行。

当前实现：

- PiAgentUI 宿主读取自己的 `userdata/projects.json`，为所有已登记且仍启用 `plugins.entries.pi-tasks.enabled=true` 的项目启动后台 scheduler。
- scheduler 只判断任务是否到期，不直接在当前聊天里执行任务。
- 任务到期后，为目标项目启动独立 headless Pi CLI 子进程：

```text
node <pi-coding-agent>/dist/cli.js --print --mode text --session-id pi-tasks-<project>-<task> "<task prompt>"
```

- 子进程 cwd 是目标项目目录，所以加载目标项目自己的 `.pi/settings.json`、extensions、skills、prompt、`.pi/AGENTS.md` 等。PiAgentUI 忽略项目根目录 `AGENTS.md`。
- 子进程设置 `PI_TASKS_WORKER=1`，防止子进程再启动 scheduler 造成递归。
- 子进程执行完成后退出，结果写入该项目自己的 `.pi/data/plugin.pi-tasks/runs.jsonl` / `.pi/data/plugin.pi-tasks/state.json`。

长任务：

- 自定义 `agent` 任务可以设置 `executionMode: "loop"`。
- 长任务不是新的调度器；仍由 scheduler 到点触发。
- 长任务每轮仍调用同一个 Pi runtime，只是由 pi-tasks 外层限制最多轮次和最长时间。
- 每轮事件写入 `loop-events/<runId>.jsonl`，最终摘要写入 `runs.jsonl`。
- 前台控制写入 `loop-control/<runId>.json`。暂停会在当前轮结束后生效，继续会解除暂停，取消会尝试停止当前子进程并在下一轮前退出。
- 前台不单独开运行区；正在运行的长任务在任务列表内置顶并高亮，控制按钮跟随该任务自己的运行记录。
- 默认预算是 5 轮 / 15 分钟。
- 当前第一版只用于后台 headless / 新会话执行；当前会话执行保持普通 follow-up 语义。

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
