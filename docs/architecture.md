# 架构

Pinory 是一套轻量的 agent 外壳。它把底层会话运行能力作为依赖接入，但对外只暴露 Pinory 自己的项目、会话、模型、插件和任务模型。

## 组成

```text
app\ui       前端界面，负责三栏布局、聊天、项目、模型、插件、App、任务设置
app\core     后台运行核心，负责项目、会话、资源、模型、插件、App、任务、MCP
app\server   HTTP API 适配层，负责路由、请求解析、响应返回、文件预览和 App 宿主协议
resources    Pinory 内置默认资源，随 core 一起提供运行默认值
userdata     用户配置、会话、项目、插件数据
runtime      绿色运行时，例如 node / git / python
```

Pinory 当前按“核心 + HTTP 接口 + Web 前端”设计：

```text
后台核心：app\core + resources，负责真实运行能力
HTTP 接口：app\server，负责把 Web 前端接到 core
Web 前端：app\ui，负责当前的浏览器界面
```

当前 Web 前端是 Pinory 已实现的用户入口，所有真实数据和会话操作都通过 `app\server` 进入同一套 core 能力。

## App、插件与 Skill

扩展身份由安装目录和清单确定，三类扩展分别发现和管理：

| 类型 | 内置 | 全局安装 | 项目安装 | 清单 |
| --- | --- | --- | --- | --- |
| App | `resources/apps` | `userdata/.pi/apps` | `<project>/.pi/apps` | `app.json` |
| 插件 | `resources/extensions` | `userdata/.pi/extensions` | `<project>/.pi/extensions` | `plugin.json` |
| Skill | `resources/skills` | `userdata/.pi/skills` | `<project>/.pi/skills` | `SKILL.md` |

`resources` 是系统随包提供的资源目录。用户设置了 `PINORY_HOME` 时，全局安装目录跟随该用户数据根目录。
同类包按项目、全局、内置的顺序覆盖；同名 App 与插件属于不同命名空间，互不覆盖。

App 与插件共用设置接入合同：`configSchema` 描述配置，`uiHints` 描述表单提示，`configPanel` 提供可选的自定义面板及 RPC。
后台的 `extension-settings.ts` 负责默认值、配置合并和差异存储，`extension-assets.ts` 负责面板文件边界，
`extension-config-panel.ts` 负责经过授权的面板进程执行。前端通过同一个 `ExtensionConfigForm.vue` 渲染两类表单。

应用注册与状态服务仍位于 `core/apps`，使用 `/api/apps`；插件发现与运行时仍使用插件接口。
应用设置写入 `settings.json` 的 `apps.entries.<packageId>`，插件设置写入 `plugins.entries.<pluginId>`。
内置和全局 App 可配置全局默认及项目覆盖，项目 App 只有项目配置。
安装范围只决定包来源及可用的数据层级，配置作用域决定本次设置保存在哪一层，目录声明和执行隔离共同决定实际访问边界。

文件 App 的清单是 `resources/apps/pinory-files/app.json`。它和其他 App 共用注册、启用、配置、连接及标签页规则，
其 Vue 渲染器负责文件浏览、编辑和预览。完整合同与接口见 [apps.md](apps.md)。

## 端口

```text
前端：http://0.0.0.0:30142
后端：http://0.0.0.0:30143
```

前端开发服务只负责页面。所有真实数据和会话操作都走后端。

本机访问 `127.0.0.1` / `localhost` 默认绕过登录。非本机访问由 `userdata\.pi\web-auth.json` 控制，`mode` 支持 `none`、`token`、`password` 三种。开发模式下 Vite 代理必须带 `X-Forwarded-For`，后端优先用这个地址判断是否本机请求。

远程登录使用 `HttpOnly`、`SameSite=Lax`、`Path=/` 的持久 Cookie，`Max-Age` 和 `Expires` 均设为 30 天；每次通过 Cookie 鉴权的 API 请求（包括认证状态查询）都会续期。已有会话 Cookie 在再次通过鉴权时自动升级为持久 Cookie。登录凭据沿用 `web-auth.json`，服务重启不改变有效登录；注销按同一 Cookie 名称和路径立即清除。认证状态请求失败表示连接未确认，前端保留已知认证状态；首次加载失败显示“重试连接”，只有服务端明确返回未登录才显示相应登录表单。

## 启动加载

后端必须先完成 HTTP 监听，再加载较重的 PiAgent 运行时模块。`@earendil-works/pi-coding-agent`、`@earendil-works/pi-ai`、会话 RPC、session reader 和资源合成属于聊天常用核心，监听后会延迟很短时间在后台预热；用户真正发起聊天或读取会话时复用同一份加载结果。

低频能力保持按需加载，例如 DOCX 预览只在打开 DOCX 文件时加载 `mammoth`。管理接口、认证状态、项目列表、普通 bootstrap 和静态页面不应该因为 PiAgent 核心导入而阻塞首屏。

目录限制是防止 agent 乱访问项目外文件的运行约束，不是用户账号权限。设置保存在当前项目：

```text
<cwd>\.pi\settings.json
pinory.directoryRestriction
```

`unrestricted` 表示不追加目录边界；`project` 表示本项目所有会话、任务和 channel 后台回复都应只操作该项目目录及其子目录。这个限制不是操作系统级沙箱，但 Pinory 会做三层约束：运行时追加目录边界提示；文件类工具 `read`、`write`、`edit`、`grep`、`find`、`ls` 在执行前拒绝项目外路径；`bash` 在工具调用和直接执行通道里拒绝明显的项目外绝对路径、主目录引用和 `..` 路径跳转。channel 回复 worker 会启动同一套 Pinory 项目会话，目录 guard 和运行提示按该项目资源策略生效。人工在界面里导入插件或 skill 属于用户主动管理操作，不受这个开关拦截。

目录限制与「AI 操作权限」是不同设置：不限制目录也会执行文件工具权限检查。审批、项目授权范围、Windows Job Object 与容器/OS 隔离的区别，以及维护 AI 应使用的代码入口见 [security.md](security.md)。开发设计保留在 `reports/`，正式行为以该专题文档为准。

## 会话运行通道

Pinory 只保留一套当前会话运行通道：

```text
POST /api/agent/new
GET  /api/agent/:id
POST /api/agent/:id
GET  /api/agent/:id/events
```

聊天、引导、停止、总结、模型切换、思考等级、从这里编辑、分叉，都必须通过当前会话运行通道完成。工具由已加载的 Skill、插件和 App 自动注册并受权限系统约束。

不要再增加隐藏的全局 client，也不要在管理接口里偷偷创建会话。

## 管理接口

管理接口只负责读取或修改配置、项目、文件、模型、任务等状态：

```text
GET    /api/bootstrap
GET    /api/projects
POST   /api/projects
GET    /api/sessions
GET    /api/sessions/:id/context
GET    /api/models-config
POST   /api/models-config/provider
POST   /api/models-config/capabilities
GET    /api/resources
PATCH  /api/extensions
POST   /api/plugin-api
```

管理接口不应该直接触发模型回复。插件专属管理能力统一走 `/api/plugin-api`，由插件在 `plugin.json.serverApis` 声明 `entry` 和 `handler`。`app\server` 只负责通用分发，不写任务、商店、记忆等插件专属路由；`app\core` 只放资源合成、生命周期、MCP、会话等通用机制，不 import 具体插件实现。

Web 前端同样遵守插件边界：除任务面板这个产品级特例外，主 UI 不能为具体插件 ID、通道名或插件业务写专属逻辑。插件配置、配置面板、Server API 和通道显示名都必须来自 manifest 和通用资源接口。

## Channel 边界

Web 前端独立于 core，通过 HTTP/API 接入 core。channel 是项目级外部消息入口能力，例如微信、飞书、HTTP webhook。具体平台连接由系统插件实现；当前内置插件是 `resources\extensions\pi-channels`。

一个项目可以同时绑定多个 channel。每个 channel 共享同一个项目运行环境，但使用独立会话空间和数据子目录，例如：

```text
<cwd>\.pi\data\pi-channels\wechat
<cwd>\.pi\data\pi-channels\feishu
```

channel 插件必须绑定明确的项目上下文。外部消息投递时必须带项目 cwd、项目会话 id 或由插件明确创建项目会话，不能依赖 Web 当前选中的项目。插件未启用时，不动态加载、不监听、不连接外部平台。

channel 后台回复按对应项目 cwd 启动同一套 Pinory 项目会话，所以提示词、插件、Skill、MCP、目录限制和 Web 项目会话一致。回复 worker 不作为 channel 常驻后台服务预热；插件停用、项目删除、保存并重载或应用退出时会停止监听并清理已有回复 worker。

`app\core\channel` 当前只保留 channel 会话运行和任务通知需要的内部共享桥。微信、飞书等平台 API 仍在 `pi-channels` 插件内，不写进 core。更细的插件生命周期和 channel 边界见 `plugin-management.md`。

## 资源合成

Pinory 在运行时把三层资源合成为一次会话使用的配置：

```text
resources                  程序内置默认
userdata\.pi         用户全局
<cwd>\.pi                  当前项目
```

最终行为以 Pinory 合成后的结果为准。

## 右侧插件面板信息流

右侧栏是通用宿主能力，固定保留“资源”和“审核”，并只从启用插件的静态 `uiPanels` 声明生成其他 Tab。前端只维护 `resources | review | plugin:<pluginId>:<panelId>` 状态，不包含具体插件 ID。runtime descriptor 不参与 Tab 发现，避免用户只是打开右栏就执行所有插件代码。

```text
读取资源/manifest -> 生成面板描述，不执行插件代码
用户选中插件 Tab -> 创建受 sandbox 限制的认证 iframe
iframe 读取 runtime metadata 或调用 action/HTTP/hosted media -> 首次按需加载该插件 UI runtime
iframe 普通媒体 -> 独立二进制 media 路由，不进入 JSON/Base64
关闭或切换 Tab -> iframe 卸载
```

“审核”是内建的文件改动视图，不是插件 iframe。它优先从当前持久会话末尾提取最近一轮成功的 `edit` / `write` 工具记录，因此非 Git 项目也能查看本轮结构化修改；`edit` 使用 PiAgent 已持久化的标准 patch，`write` 只展示本次写入内容，不伪造不存在的写入前版本。会话尾部读取有固定字节上限，摘要只返回路径和增删统计，完整 diff 在用户选择文件后按需返回。

Git 项目另外保留“工作区”视图。项目切换、会话切换、Agent 回合结束、用户手动刷新和审核操作后读取一次 Git 状态；暂存、取消暂存和放弃改动都限定在当前项目路径内，其中放弃改动必须经过用户确认。两类审核接口都不创建 Agent session、不调用模型、不写聊天历史，也不向提示词或 Token 上下文注入 diff。没有 Git 的项目无法可靠归因任意 bash 或第三方工具造成的文件变化，这类变化不会被伪装成结构化修改。

所有 UI panel API 都位于统一 `/api/*` 认证门之后，并同时校验 project、持久 session 和插件启用状态。刷新右栏不是会话运行操作：不得调用 `/api/agent/new`，不得触发模型，不得写 session JSONL，也不得改变聊天 Token 统计。移动端继续使用现有右栏抽屉，桌面端继续使用现有拖拽宽度，不复制第二套布局状态。

## 升级边界

升级程序时可以替换：

```text
app
resources
scripts
docs
package.json
pnpm-lock.yaml
.npmrc
```

不要覆盖：

```text
userdata
runtime
```
