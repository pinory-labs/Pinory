# 浏览器平台与浏览器插件

Pinory 的浏览器由两层组成：Core 提供通用的 Browser Platform，`pinory-browser` 提供浏览器自动化能力。浏览器不是一个特殊的 Core MCP 工具集合，也不是一个独立的 Browser App。

## 职责边界

| 层 | 负责 | 不负责 |
| --- | --- | --- |
| Core Browser Platform | Chrome 与 Fingerprint Chromium Provider；浏览器运行时、可执行文件、完整性校验、启动/连接/停止、会话所有权、CDP 连接、显示租约和右侧浏览器面板 | 账号业务、指纹策略、站点 Workflow、浏览器操作工具、录制与回放规则 |
| `pinory-browser` 插件 | 通过普通插件 MCP 暴露浏览器工具和同名 `pinory-browser` Skill；选择 Provider；保存账号、Profile、seed、代理、时区、伪装开关和站点范围；实现页面操作、下载上传、Workflow、录制与回放 | 自己安装或维护 Core 的浏览器运行时；绕过 Core 的会话和显示边界 |
| App | 在插件能力之上提供 UI 和交互 | 不能把浏览器业务规则重新写进 Core |

Core 的 Provider 是运行时能力，不等于插件的配置模型。Core 可以知道一个 Provider 是否支持 Chromium、是否支持附加 CDP，以及如何启动它；Core 不应该知道 `fingerprintSeed`、Canvas 策略或某个账号的站点规则。插件把这些配置保存在自己的数据作用域中，并以不透明的 Profile 引用请求一个浏览器会话。

## Provider 与身份配置

Core 固定提供两个 Provider：

- `chrome`：所有平台均优先使用明确指定的浏览器路径，其次使用 runtime 中已有的 Chromium，最后使用系统 Chrome/Chromium；均不存在时自动下载到 runtime。明确指定 CDP URL 时通过 `browser_connect` 直接连接。
- `fingerprint`：使用 Pinory 管理的 Fingerprint Chromium 运行时。运行时下载、版本固定、SHA-256 校验和进程生命周期由 Core 负责。

插件决定业务上使用哪个 Provider，并管理自己的身份配置：

- 账号 ID 与账号作用域（项目或全局）。
- Profile 名称和持久化目录引用。
- Fingerprint seed、时区、语言、GPU/Canvas 等策略。
- 代理、允许的站点和交互模式。

这些字段不能被 Core 的通用平台合同扩展成一套账号设置。Core 接收的 Profile 只有插件拥有的 `id` 和 `scope`，因此卸载插件不会损坏 Core；卸载插件也不会自动删除它的数据。

## 交互模式与窗口模式

`browser_launch` 的 `interactionMode` 可以省略。优先级为本次显式参数 → 账号保存的交互模式 → 默认 `humanized`（模拟人工）。显式指定 `humanized` 或 `direct` 只覆盖本次浏览器会话，不修改账号设置；例如账号保存了 `direct`，本次传 `humanized` 仍会使用模拟人工。`browser_disposable_launch` 无持久账号，省略时默认模拟人工。

`headed` 与交互模式相互独立，无头浏览器也支持模拟人工。`headed=false` 使用无头模式；省略时 Windows 默认有头，其它平台按显示环境选择。Linux/Docker 显式传 `headed=true` 时，显示服务为会话启动独立的虚拟桌面，用户可在右侧浏览器面板查看和接管，无需已有物理屏幕或 `DISPLAY`。

## 调用流程

1. Pinory 按普通插件规则发现 `resources/extensions/pinory-browser`、全局 `.pi/extensions` 或项目 `.pi/extensions` 中的插件。
2. 插件的 MCP server 通过 `tools/list` 发布浏览器工具，工具限定名为 `mcp__plugin__pinory_browser__browser__*`。
3. Agent 调用插件工具，例如 `browser_launch`。插件读取自己的账号/Profile 配置，选择 `chrome` 或 `fingerprint`，然后请求一个 Core 浏览器会话。
4. Core 校验 Provider、会话 ID、Profile 作用域、URL、viewport 和安全边界，启动或连接浏览器并返回 CDP/显示连接信息。
5. 后续页面操作、下载上传和 Workflow 仍由插件执行。Core 只维护会话、连接、显示租约和资源生命周期。

Host SDK 提供 `pinory.browser.call(name, args, options)`，HTTP Host API 提供同名 `browser.call`，按绑定的项目和来源身份转发到浏览器执行层。这是宿主调用门面；浏览器工具 schema、超时、Skill 与 Workflow 实现仍由插件提供，不把整组页面工具注册到 Core MCP plan。

Agent 必须使用本轮工具列表中的完整名称；启用工具搜索时，可以用 `pinory_search_tools` 发现后再调用。历史记录中的工具名不代表当前仍已注册，`Tool … not found` 也不能单独证明 MCP 连接中断。宿主提供当前名称的发现提示，不注册旧名称别名。

执行 Workflow 前，先通过 `browser_environment` 确认实时会话；不存在的会话需要先启动，不能把历史会话名当成仍在运行的浏览器。账号通过 `account_list` 发现，不假定存在名为 `default` 的账号。启动时省略账号作用域，按项目到全局查找，Profile 保留命中账号的作用域；显式指定作用域则只查询该层。找不到账号时应明确报错，不能悄悄换成其他身份。

Workflow 在会话检查阶段失败也会记录为失败并释放本次凭证任务范围，不会一直显示执行中；尚未开始步骤的参数集保留供重新执行。需要登录凭证时，通过凭证插件的发现工具获取名称和引用，再由受控凭证链路使用，不直接读取保险库文件。查询完整性及隔离规则见 [凭证](secrets.md)。

## 数据与作用域

插件数据遵循通用扩展规则：

- 项目账号/Profile：`<project>/.pi/data/plugin.pinory-browser`。
- 全局账号/Profile：`userdata/.pi/data/plugin.pinory-browser`。
- 浏览器程序与运行时缓存：`runtime/browsers` 或 Core 指定的运行时目录，不属于项目账号数据。

Core 根据插件清单和安装层分配数据目录，原生入口使用 `pinory.data`，受管 MCP 入口使用注入的 `PINORY_*_DATA_DIR`，共享 SDK 的 `getExtensionDataDirectories` 读取同一上下文。`PINORY_PROJECT_DIR`、`PINORY_AGENT_DIR` 和 `PINORY_RUNTIME_DIR` 分别描述项目、全局配置和 Core 运行时位置，不能拿它们绕过已分配的数据边界。账号、Profile、工作流、运行记录、截图和控制状态保存在对应的插件数据目录下，不读取旧的 `.pi/data/pinory-browser`。明确选择全局账号时，全局层不可用就报错，不回退项目层。完整默认与分层规则见 [扩展数据作用域](plugin-data-scopes.md)。

其他 Skill 向浏览器工作流传递参数时，将参数集写入 `<project>/.pi/data/plugin.pinory-browser/workflow-inputs/<parameterSetId>.json`，再把 `parameterSetId` 传给工作流工具。这是浏览器插件拥有并负责消费、清理的输入目录，不跟随调用方的全局配置目录。

严格隔离 Runner 显式挂载插件合法声明的自有数据，不挂载整个全局配置根；项目目录限制不移除自有全局层。项目插件不能声明全局数据；全局插件可以同时使用全局和项目数据。Provider 运行时路径由 Core 映射，插件不能通过 `browserPath` 或任意路径绕过这个边界。

## 右侧浏览器面板

右侧面板是 Core 提供的显示能力，不是浏览器业务插件的替代品。它可以显示当前会话、接受受控的人工接管输入、展示连接状态；浏览器插件卸载后，面板仍可以显示平台状态和已有会话的清理结果，但不会凭空提供页面操作工具。面板关闭只释放显示租约，不停止仍被 Agent 使用的会话。

停止受管浏览器时，CDP 断开不代表进程及 Profile 句柄已经释放。停止流程等待实际进程退出；Windows 同时检查 Chromium 的锁文件是否可写，确认后再释放宿主的 Profile 所有权。一次性会话还需完成临时 Profile 删除，失败时保留真实清理状态并报告原因，不能声称停止成功后立即复用仍被占用的目录。附加到用户自行启动的浏览器不执行这类进程和 Profile 删除。

关闭单个页面通过独立的浏览器管理连接执行，页面销毁不应使关闭指令丢失回执；确认目标已消失后再切回指定页面。管理连接仍遵守手动接管检查，调用结束即关闭。CDP 的并发建连共用一次握手，握手失败和页面初始化失败均释放连接；重连后旧连接的消息和关闭事件不能干扰新的请求。断开时立即结束所属请求和事件等待，不自动重发结果不明的操作。

若进程退出或 Profile 解锁尚未完成，停止请求会报告仍在清理，随后自动重试清理检查。后台清理检查不会重新连接该会话；确认清理结束后才解除会话和 Profile 的占用。启动失败后的残留资源也采用相同规则。

## 开发约定

- 新的浏览器能力先判断它是 Provider/会话/显示基础设施，还是页面业务工具。前者进入 Core Platform，后者进入 `pinory-browser` 插件。
- 插件不得直接启动 Core 管理的浏览器进程，也不得复制一份 CDP、Profile 锁或显示服务。
- Core 不读取和解释插件的 Workflow schema、站点规则或指纹策略。
- 插件可以卸载、禁用或替换，Core 仍能启动、管理和清理浏览器 Provider。
- 浏览器 App 若将来需要 UI，应作为 `pinory-browser` 的 App 超集接入，不另建一套浏览器运行时。

相关实现：

| 内容 | 位置 |
| --- | --- |
| 浏览器会话与运行时合同 | app/core/browser/ 中实际使用的类型和实现；不另维护未接入的 Provider 接口 |
| Core 显示与连接平台 | `app/core/browser/`、`app/server/browser-display-bridge.ts` |
| 浏览器插件 manifest 与 MCP server | `resources/extensions/pinory-browser/plugin.json`、`resources/extensions/pinory-browser/mcp/server.mjs` |
| 插件浏览器工具、账号和 Workflow | `resources/extensions/pinory-browser/lib/` |
| 浏览器 Skill | `resources/extensions/pinory-browser/skills/pinory-browser/` |
| Core 右侧面板 | `app/ui/components/BrowserPanel.vue`、`app/ui/app/browser-display.ts` |
