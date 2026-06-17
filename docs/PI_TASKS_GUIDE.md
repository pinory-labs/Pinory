# Pi Tasks 使用指南

本文档说明 `pi-tasks` 插件的任务模型、启停位置、执行条件、高级条件和 heartbeat/dream 的特殊规则。

## 1. 插件定位

`pi-tasks` 是 PiAgent 的计划任务扩展，用来统一管理：

- 定时 heartbeat 心跳任务
- 定时 dream 做梦/维护任务
- 用户自定义计划任务

插件位置：

```text
~/.pi/agent/extensions/pi-tasks
```

PiAgentUI 内置插件位置：

```text
F:\PiAgentUI\resources\extensions\pi-tasks
```

PiAgentUI 启动时会按资源层配置把它挂到当前运行环境；各项目是否执行任务仍由自己的 `plugins.pi-tasks.enabled` 控制。

---

## 2. 每个任务的启停条件设置在哪里？

每个任务的启停条件就是任务自己的 `enabled` 字段。

### 2.1 插件总开关

位置：项目 `.pi/settings.json` 或全局 `~/.pi/agent/settings.json`。

```json
{
  "plugins": {
    "pi-tasks": {
      "enabled": true
    }
  }
}
```

如果插件总开关是：

```json
"enabled": false
```

则自动调度器不会运行，定时任务不会自动触发。

### 2.2 heartbeat / dream 的启停位置

`heartbeat` 和 `dream` 是特殊内置 tasks，它们的启停写在当前项目配置：

```text
当前项目/.pi/settings.json
```

例如：

```json
{
  "plugins": {
    "pi-tasks": {
      "heartbeat": {
        "enabled": true
      },
      "dream": {
        "enabled": true
      }
    }
  }
}
```

当前项目实际文件：

```text
F:\PiAgentUI\userdata\<project-dir>\.pi\settings.json
```

也可以用命令修改：

```text
/task-pause heartbeat
/task-resume heartbeat
/task-pause dream
/task-resume dream
```

这些命令会写回当前项目 `.pi/settings.json`。

注意：**prompt（提示词内容）不再写在 settings.json 里**，它存在当前项目自己的 `.pi/data/pi-tasks/prompts-override.json`。settings.json 只存配置开关——详见第 3 节。

### 2.3 自定义任务的启停位置

自定义任务的 `enabled` 存在当前项目自己的数据目录，路径是：

```text
当前项目/.pi/data/pi-tasks/custom-tasks.json
```

你当前项目的精确路径是：

```text
F:\PiAgentUI\userdata\<project-dir>\.pi\data\pi-tasks\custom-tasks.json
```

同目录下还有：

```text
state.json    # 每个任务 lastRunAt / nextRunAt / lastStatus 等状态
runs.jsonl    # 每次 triggered / skipped 的运行流水
```

全局只保留项目登记表：

```text
F:\PiAgentUI\userdata\.pi\agent\data\pi-tasks\projects.json
```

`projects.json` 用来记录哪些项目启动过 `pi-tasks`。PiAgentUI 只需要启动一次，`pi-tasks` 会读取这个注册表，为已登记且仍启用的项目启动后台 scheduler。

注意：scheduler 只是负责判断“哪个项目的哪个任务到期”。真正执行任务时，不会把其他项目的任务投递到当前聊天会话，而是为目标项目启动独立的 headless `pi -p` 子进程，子进程 cwd 就是目标项目目录，并加载目标项目自己的 `.pi/settings.json`、extensions、skills、prompt。

不要手工改这些文件，推荐用命令：

```text
/task-pause <task-id>
/task-resume <task-id>
```

---

## 3. heartbeat / dream 的特殊规则

`heartbeat` 和 `dream` 是特殊内置 tasks。

它们仍然由 `pi-tasks` 调度，和普通自定义任务共用运行记录、状态、失败计数和手动触发机制，但职责不同：

- `heartbeat`：项目巡检和提醒。只检查计划任务状态、连续失败、反复跳过、梦境结果等需要用户注意的后台事项。没有需要处理的事情时应静默。
- `dream`：长期记忆治理。只做记忆整理和记忆挖掘，不负责普通聊天总结，也不负责计划任务调度。
- 自定义任务：用户自己定义的后台任务，才是真正“按时执行某件事”的入口。

允许：

- 启动 / 停止
- 修改 prompt
- 修改 intervalMs / firstDelayMs
- 修改 maxFailures / conditions
- 修改 dream 特有配置：`govern`、`discover`
- 手动运行

禁止：

- 删除
- 改名
- 改 id
- 改 title
- 改 kind
- 改 builtIn
- 改成普通任务
- 改成一次性 onceAt 任务

示例：

```text
/task-update dream {"intervalMs":86400000,"firstDelayMs":86400000}
/task-update heartbeat {"conditions":{"onlyWhenIdle":true}}
/task-update dream {"govern":true,"discover":false}
```

### 3.1 prompt 存储位置

`heartbeat` 和 `dream` 的 prompt **不存 settings.json**，而是存在当前项目自己的数据目录：

```text
当前项目/.pi/data/pi-tasks/prompts-override.json
```

当前项目实际路径：

```text
F:\PiAgentUI\userdata\<project-dir>\.pi\data\pi-tasks\prompts-override.json
```

格式：

```json
{
  "dream": "你是 Pi 长期记忆治理器...",
  "heartbeat": "你是 Pi 项目心跳巡检器..."
}
```

读取优先级（高→低）：

1. `prompts-override.json` 中对应 id 的 prompt
2. 插件内置默认值 `DEFAULT_DREAM_PROMPT` / `DEFAULT_HEARTBEAT_PROMPT`

`pi_tasks action=update` 工具只把 prompt 写入项目本地数据目录，不写进 `settings.json`。

PiAgentUI 界面默认不把 dream prompt 当普通配置展示。梦境提示词影响长期记忆写入、合并和删除，只有点“高级编辑”才展开；“恢复默认”会删除项目覆盖项，重新使用内置默认提示词。

### 3.2 dream 特有配置：govern / discover

dream 任务有两个额外布尔配置：

| 字段 | 默认值 | 说明 |
|---|---|---|
| `govern` | `true` | 开启记忆治理模式：检测重复、合并、归档 |
| `discover` | `false` | 开启新记忆发现模式：从最近会话扫描新记忆点 |

只写 settings.json，不写 prompts-override.json。

示例：

```text
/task-update dream {"govern":true,"discover":false}
```

### 3.3 运行结果反馈

后台任务不能靠“聊天里有没有出现一条消息”判断是否执行。

每次运行都会写入：

```text
当前项目/.pi/data/pi-tasks/runs.jsonl
当前项目/.pi/data/pi-tasks/state.json
```

`runs.jsonl` 是追加式运行记录，保存任务 id、触发方式、投递方式、状态、耗时、退出码和输出摘要。

`state.json` 保存任务当前状态，例如上次运行时间、下次运行时间、最近状态、最近错误、失败次数。

PiAgentUI 不单独做“总览/混合运行记录”页。运行记录跟着具体计划显示：心跳详情看心跳记录，梦境详情看梦境记录，自定义任务下面看自己的最近记录；只有需要用户处理的结果才应该额外提醒。

---

## 4. 基础执行条件

自动执行一个任务需要同时满足：

1. 项目已经登记到 `projects.json`，或当前正在启动该项目
2. 该项目仍存在 `.pi/settings.json`
3. 该项目插件总开关 `plugins.pi-tasks.enabled = true`
4. 任务自身 `enabled = true`
5. 当前时间达到任务的 `nextRunAt`
6. 任务高级条件 `conditions` 没有阻止执行
7. 当前交互会话空闲，没有正在流式回答或排队消息
8. 当前没有其他后台 pi task 子进程正在运行
9. 本轮触发数没有超过 `maxDuePerTick`

安全原则：跨项目任务不能投递到当前聊天会话；必须用目标项目自己的 headless Pi 子进程执行。

### 4.1 tickIntervalMs

```json
"tickIntervalMs": 60000
```

含义：调度器每 60 秒检查一次有没有任务到期。

### 4.2 maxDuePerTick

```json
"maxDuePerTick": 1
```

含义：每一轮 tick 最多真正触发 1 个任务。

注意：条件不满足导致的 skipped 不计入真正触发数量。

### 4.3 intervalMs

周期任务的执行周期：

```json
"intervalMs": 900000
```

表示每 15 分钟执行一次。

### 4.4 firstDelayMs

首次延迟：

```json
"firstDelayMs": 900000
```

表示 Pi 启动/重载后，第一次延迟 15 分钟再执行。

如果设置：

```json
"firstDelayMs": 0
```

则下一轮 tick 就会认为任务到期。

### 4.5 onceAt

自定义任务可以是一次性任务：

```json
{
  "id": "one-shot",
  "prompt": "提醒老板检查结果",
  "onceAt": "2026-06-11T10:00:00.000Z"
}
```

`heartbeat` / `dream` 不能使用 `onceAt`。

---

## 5. 高级执行条件 conditions

`conditions` 是每个任务的高级执行条件。

支持字段：

```json
{
  "onlyWhenIdle": true,
  "daysOfWeek": [1, 2, 3, 4, 5],
  "timeWindows": [
    { "start": "09:00", "end": "23:00" }
  ],
  "requireFiles": ["README.md"],
  "skipIfFilesExist": [".maintenance.lock"],
  "requireEnv": ["MY_REQUIRED_ENV"],
  "skipIfEnv": ["PI_TASKS_PAUSE"],
  "retryAfterMs": 300000
}
```

### 5.1 onlyWhenIdle

```json
"onlyWhenIdle": true
```

只在 agent 空闲时执行。agent 忙时跳过，并在 `retryAfterMs` 后重试。

### 5.2 daysOfWeek

```json
"daysOfWeek": [1, 2, 3, 4, 5]
```

只在指定星期执行。

取值规则是 JavaScript 标准：

```text
0 = 周日
1 = 周一
2 = 周二
3 = 周三
4 = 周四
5 = 周五
6 = 周六
```

### 5.3 timeWindows

```json
"timeWindows": [
  { "start": "09:00", "end": "18:00" }
]
```

只在指定时间窗口执行。

支持跨午夜：

```json
"timeWindows": [
  { "start": "22:00", "end": "02:00" }
]
```

### 5.4 requireFiles

```json
"requireFiles": ["README.md", "package.json"]
```

只有这些文件存在时才执行。相对路径按当前项目 cwd 解析。

### 5.5 skipIfFilesExist

```json
"skipIfFilesExist": [".maintenance.lock"]
```

如果这些文件存在，就跳过任务。

### 5.6 requireEnv

```json
"requireEnv": ["DEPLOY_READY"]
```

只有指定环境变量存在时才执行。

注意：不要把 token、cookie、密码、私钥、API key 等敏感值写进任务 prompt 或文档，只判断变量名是否存在即可。

### 5.7 skipIfEnv

```json
"skipIfEnv": ["PI_TASKS_PAUSE"]
```

如果指定环境变量存在，就跳过任务。

### 5.8 retryAfterMs

```json
"retryAfterMs": 300000
```

高级条件不满足时，多久后重新检查这个任务。默认 5 分钟。

---

## 6. 条件不满足时会发生什么？

如果任务到期，但 `conditions` 不满足：

- 不会触发 agent 执行 prompt
- 会记录一条 skipped 运行记录
- `lastStatus` 会变成 `skipped`
- `lastError` 会记录跳过原因
- `nextRunAt` 会设置为当前时间 + `retryAfterMs`

也就是说，它不是失败，而是“条件暂时不满足”。

---

## 7. 关于 maxFailures 和 heartbeat 监控

老板提到“失败保护应该可以用心跳机制来解决”，这个方向是对的。

当前设计里：

```json
"maxFailures": 3
```

更适合作为 heartbeat 的监控/提醒阈值，而不是普通任务的硬熔断开关。

也就是说：

- 普通任务不应该因为一个计数就永久静默。
- heartbeat 应该定期检查任务状态。
- heartbeat 应该报告反复 skipped/error 的任务。
- 真正要停任务，应由用户确认后 `/task-pause <id>`。

当前插件已经不再用 `maxFailures` 阻断 `isDue()` 自动调度。它保留为状态监控阈值字段，供 heartbeat 报告和后续增强使用。

注意：当前版本还没有完整的“任务完成回执”机制，所以还不能精确自动判定 agent 最终执行成功/失败。后续可增加：

```text
/task-complete <runId> success|error
```

或自动由 agent 回写运行结果。

---

## 8. 多项目后台执行模型

当前默认就是多项目执行模型，但不是把其他项目任务塞进当前聊天会话。

关键原则：**任务必须在所属项目自己的 Pi runtime 环境里执行**。

原因：不同项目可能有不同的：

- extensions
- skills
- prompt / system prompt
- tools
- cwd
- plugin 配置
- 记忆范围

因此 `pi-tasks` 的做法是：

1. PiAgentUI 启动后，当前项目会登记到 `projects.json`。
2. 调度器读取 `projects.json`，为所有已登记且仍启用 `pi-tasks` 的项目启动后台 scheduler。
3. scheduler 只判断任务是否到期，不直接在当前聊天里执行任务。
4. 任务到期后，为目标项目启动独立 headless Pi CLI 子进程：

```text
node <pi-coding-agent>/dist/cli.js --print --mode text --session-id pi-tasks-<project>-<task> "<task prompt>"
```

5. 子进程的 cwd 是目标项目目录，所以会加载目标项目自己的 `.pi/settings.json`、extensions、skills、prompt、AGENTS.md 等。
6. 子进程设置 `PI_TASKS_WORKER=1`，防止子进程再启动 scheduler 造成递归。
7. 子进程执行完成后退出，结果写入该项目自己的 `.pi/data/pi-tasks/runs.jsonl` / `.pi/data/pi-tasks/state.json`。

### 不影响当前聊天的保护

- 自动任务不会调用 `pi.sendMessage(... triggerTurn: true ...)` 注入当前聊天。
- 如果当前会话正在流式回答或有排队消息，后台任务会 postpone，不抢当前交互。
- 同一时间最多跑一个后台 pi task 子进程，避免资源抢占。
- 超时后只 kill 子进程，不会关闭 Pi-Web 父进程。
- 手动 `/dream-now`、`/task-run` 仍是显式当前会话触发，和自动后台任务不同。

## 9. 常用命令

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

LLM 工具：

```text
pi_tasks
```

---

## 10. 示例

### 10.1 每小时执行，但只在工作日白天执行

```text
/task-add {"id":"workday-check","title":"工作日检查","prompt":"检查当前项目状态并简短报告。","intervalMs":3600000,"firstDelayMs":600000,"conditions":{"daysOfWeek":[1,2,3,4,5],"timeWindows":[{"start":"09:00","end":"18:00"}],"retryAfterMs":600000}}
```

### 10.2 只在 agent 空闲时执行

```text
/task-add {"id":"idle-review","title":"空闲复盘","prompt":"在空闲时复盘当前项目状态。","intervalMs":1800000,"conditions":{"onlyWhenIdle":true,"retryAfterMs":300000}}
```

### 10.3 文件存在才执行

```text
/task-add {"id":"package-check","title":"包配置检查","prompt":"检查 package.json 里的脚本和依赖。","intervalMs":3600000,"conditions":{"requireFiles":["package.json"]}}
```

### 10.4 有锁文件时跳过

```text
/task-add {"id":"safe-maintenance","title":"安全维护","prompt":"做一次轻量维护检查。","intervalMs":3600000,"conditions":{"skipIfFilesExist":[".maintenance.lock"]}}
```

### 10.5 暂停/恢复 heartbeat

```text
/task-pause heartbeat
/task-resume heartbeat
```

### 10.6 给 dream 加时间窗口

```text
/task-update dream {"conditions":{"timeWindows":[{"start":"01:00","end":"05:00"}],"retryAfterMs":3600000}}
```

---

## 11. 当前项目推荐配置

当前项目 `.pi/settings.json` 推荐保持（注意 **prompt 不在其中**，它在项目本地数据目录 `prompts-override.json`）：

```json
{
  "extensions": [
    "../.pi/agent/available-extensions/mempalace"
  ],
  "plugins": {
    "pi-tasks": {
      "enabled": true,
      "tickIntervalMs": 60000,
      "maxDuePerTick": 1,
      "heartbeat": {
        "enabled": true,
        "intervalMs": 900000,
        "firstDelayMs": 900000,
        "maxFailures": 3
      },
      "dream": {
        "enabled": true,
        "intervalMs": 86400000,
        "firstDelayMs": 86400000,
        "maxFailures": 3,
        "govern": true,
        "discover": false
      }
    }
  }
}
```

prompt 内容（不写进 settings.json）：

```text
F:\PiAgentUI\userdata\<project-dir>\.pi\data\pi-tasks\prompts-override.json
```

---

## 12. 重新加载

修改插件或配置后，执行：

```text
/reload
```

或重启 Pi / Pi-Web。
