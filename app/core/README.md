# PiAgentUI Core

`app\core` 是 PiAgentUI 后台运行核心。这里不放 HTTP 路由、DOM、Web UI 状态，也不直接绑定未来的 TUI、飞书、微信等入口。

## 职责

```text
paths.ts             程序、resources、userdata、runtime 路径
project-store.ts     项目、会话列表、消息分页、文件树
rpc-manager.ts       会话运行、流式事件、分叉、总结、停止
resource-policy.ts   内置、全局、项目资源合成
plugin-*.ts          插件发现、manifest、启用和配置
mcp-*.ts             MCP 声明、工具缓存、运行计划
channel\             channel 共享运行能力：数据目录、会话空间、去重、运行记录、后台回复
pi-extensions\       core 注入 PiAgent 会话的内部扩展
model-config.ts      模型供应商配置读写、拉取、测试
task-*.ts            任务配置、事项、AI 草稿
session-reader.ts    会话文件定位和上下文读取
types.ts             core 和适配层共享的数据结构
```

## 边界

- `app\core` 提供可复用能力。
- `app\server` 把 HTTP 请求映射到 core。
- 未来 `app\tui` 也应调用 core。
- channel 的公共运行能力放在 `app\core\channel`；微信、飞书等平台 API 仍放在系统插件里。
- `resources` 是 core 的内置资源库，随程序发布，但不存用户数据。
- `pi-extensions` 是 core 和 PiAgent 会话之间的内部桥接，不是用户插件目录。

新增功能时，先判断它是运行能力还是接口适配：

```text
运行能力 -> app\core
HTTP 路由和请求响应 -> app\server
Web 页面和交互状态 -> app\ui
```
