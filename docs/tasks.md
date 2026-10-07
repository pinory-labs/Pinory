# 任务 App

任务和 `pi-tasks` 是同一个业务。目标是把现有插件连同 UI 迁移为独立 App，而不是在 Pinory core 中增加任务特例。

## 归属

任务 App 拥有任务模型、待办/一次性/周期任务、心跳、梦境、运行记录、任务设置、任务 API 和任务 UI。任务数据放在：

```text
<project>/.pi/data/app.pinory-tasks/...
<userdata>/.pi/data/app.pinory-tasks/...
```

Pinory core 只提供项目上下文、权限/隔离、服务监督、会话/模型门面、工具注册、事件和通知。scheduler、headless session、loop 执行、channel 投递等属于通用扩展运行时，任务 App 通过 `ExtensionContext` 组合使用。

## 迁移顺序

1. 将现有 `pi-tasks` UI、业务模型和 server API 移到 `resources/apps/pinory-tasks`。
2. 将 `projectServices`、后台执行和通知改为通用 service/session/notification 能力声明。
3. 用 App principal 和 `app.pinory-tasks` 数据根运行。
4. 删除 `AppHost`、core、server 中的任务分支和旧插件入口。
5. 保留 `turn_plan` 等短期 Agent 运行状态为 core 内部概念，不并入任务数据。

任务 App 不得要求项目为它增加专用接口；未来日历、知识库或媒体 App 必须能使用同一套合同。

## 运行控制

暂停、继续、取消、运行记录和事件流都是任务 App 的业务操作。底层服务 supervisor 只负责生命周期、资源限制、崩溃恢复和授权，不理解“心跳”“梦境”等名称。
