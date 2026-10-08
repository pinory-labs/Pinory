# App 开发与接入

App 是插件能力的超集，增加主工作区 UI、Bridge 和 UI 交互。两者共用配置、权限、Skill 和后台运行契约，总流程见 [扩展架构](extension-contract.md)。它们仍是不同身份：App 用 `app.json` 和 `apps.entries`，插件用 `plugin.json` 和 `plugins.entries`。宿主负责发现、连接、持久状态和服务生命周期；业务 UI、业务 API 和业务数据放在扩展包内。

## 安装与发现

| 层级 | App 目录 | 配置文件 |
| --- | --- | --- |
| 系统 | `resources/apps/<package-id>/` | 清单的配置默认值 |
| 全局 | `userdata/.pi/apps/<package-id>/` | `userdata/.pi/settings.json` |
| 项目 | `<project>/.pi/apps/<package-id>/` | `<project>/.pi/settings.json` |

`resources/apps` 属于 Pinory 安装目录。项目应用只放在项目 `.pi/apps` 内。相同包 ID 按项目、全局、系统顺序选择；高层包即使清单无效，也会遮蔽低层同 ID 包并报告错误，不会静默加载其他版本。

在“扩展”的“应用”分类启用和配置 App，从左栏常用应用或全部应用打开。一个包可声明多个视图，视图身份为 `<package-id>:<view-id>`。重复打开切到已有标签；标签隐藏时保留界面与草稿。关闭最后一个 App 会恢复会话。聊天与 App 共用当前项目，但 App 连接不依赖当前会话。

## 最小包

```text
<project>/.pi/apps/my-notes/
  app.json
  ui/
    index.html
    main.js
```

```json
{
  "id": "my-notes",
  "name": "笔记",
  "version": "1.0.0",
  "directoryAccess": "data",
  "dataScopes": ["project"],
  "apps": [{
    "id": "notes",
    "label": "笔记",
    "icon": "document",
    "entry": "./ui/index.html",
    "adapterVersion": 1,
    "instanceScope": "project",
    "storageVersion": 1,
    "initialState": {"text": ""},
    "stateSchema": {
      "type": "object",
      "properties": {"text": {"type": "string"}},
      "required": ["text"],
      "additionalProperties": false
    },
    "actions": []
  }]
}
```

包 ID 和视图 ID 使用字母、数字、点、下划线或连字符，首字符为字母或数字，最长 96 字符，不能使用 Windows 保留设备名。入口必须是包内 HTML，相对资源不能越出包目录。清单至少声明一个视图。

`adapterVersion` 当前为 `1`；`storageVersion` 为正整数。图标可选 `app`、`folder`、`document`、`code`、`image`、`chart`。`capabilities` 目前只能省略或为空数组。不支持 `renderer`，所有 App 都使用包内 HTML 入口。

`instanceScope: "project"` 将状态保存在当前项目。全局实例需要全局或系统安装，并在包及视图 `dataScopes` 中声明 `global`。视图可收窄包的目录和数据范围，不能扩大。

## 主界面的 Bridge

主工作区 App 在无同源权限的 iframe 内运行，不能读取宿主 DOM、登录凭据或浏览器存储。业务 HTTP 请求使用 Bridge 生成的连接 URL。脚本和样式应随包发布。表单用 JavaScript 处理提交，不进行页面跳转；外部请求交给声明的后端 API。可信 Node 后端可以直接使用普通网络能力；选择使用宿主托管能力时，由对应入口检查授权。连接认证不等于每次网络操作审批。

浏览器 SDK 为 `resources/app-runtime/bridge.ts`。开发时将 SDK 随 UI 一起打包；普通 JavaScript App 可编译该文件后引用。下面示例中的 `./bridge.js` 是随包发布的编译结果：

```html
<!doctype html>
<html><head><meta charset="utf-8"><title>笔记</title></head>
<body>
  <textarea aria-label="笔记"></textarea>
  <button type="button">保存</button>
  <script type="module" src="./main.js"></script>
</body></html>
```

```js
import { createAppBridge, AppBridgeError } from "./bridge.js";

const input = document.querySelector("textarea");
const save = document.querySelector("button");
let snapshot;
save.disabled = true;
const bridge = createAppBridge({
  init(value) {
    snapshot = value.snapshot;
    input.value = snapshot.state.text;
    document.documentElement.dataset.theme = value.theme;
    save.disabled = false;
  },
  event(value) {
    if (value.type === "theme") document.documentElement.dataset.theme = value.theme;
    if (value.type === "invalidated") save.disabled = true;
  }
});
input.addEventListener("input", () => { void bridge.dirty(true); });
save.addEventListener("click", async () => {
  const text = input.value;
  save.disabled = true;
  try {
    snapshot = await bridge.request("save", {
      state: {text}, expectedRevision: snapshot.revision, requestId: crypto.randomUUID()
    });
    if (input.value !== text) await bridge.dirty(true);
  } catch (error) {
    if (error instanceof AppBridgeError && error.status === 409) {
      snapshot = error.snapshot;
      // 保留本地草稿，显示冲突并由用户决定合并或重新保存。
    }
    console.error(error);
  } finally {
    save.disabled = false;
  }
});
window.addEventListener("pagehide", () => bridge.dispose());
```

初始化包含视图元数据、合并后的 `app.config`、`snapshot`、主题和可见状态。事件包括 `theme`、`visibility`、`refresh`、`state` 和 `invalidated`。隐藏视图应停止轮询；关闭时调用 `dispose()` 释放监听器和等待中的请求。

| Bridge 方法 | 用途 |
| --- | --- |
| `request("read")` | 读取最新状态快照 |
| `request("save", {state, expectedRevision, requestId})` | 替换状态 |
| `request("action", {actionId, ...})` | 执行清单声明的 `read`、`replace` 或 `patch` 状态操作 |
| `rpc(apiId, body)` | 调用本包声明的 Server API |
| `dirty(boolean)` | 报告未保存内容，启用关闭保护 |
| `dispose()` | 释放 Bridge |

写入必须携带旧快照的 `expectedRevision` 和唯一 `requestId`。修订冲突返回 `AppBridgeError`，`status` 为 `409`，`snapshot` 是最新数据；App 保留本地草稿并明确处理冲突。`state` 事件也不能直接覆盖未保存的编辑。重试同一次提交使用相同请求 ID。

状态为 JSON，最大 2 MiB，可由 `stateSchema` 校验。默认路径为 `.pi/data/app.<package-id>/<view-id>/<instance-id>/state.json`。业务文件通过后端放在包私有数据目录；不要把大文件塞进状态。宿主不自动迁移旧 `storageVersion`，版本不匹配会保留数据并拒绝打开。

## 配置接入

App 与插件共同使用 `configSchema`、`uiHints`、可选 `configPanel`，并使用同一个配置表单实现。字段值只保存到 `apps.entries.<package-id>.config`，启用开关为同级 `enabled`。

```json
{
  "apps": {
    "entries": {
      "my-notes": {"enabled": true, "config": {"autoSave": false}}
    }
  }
}
```

配置按清单默认值、全局配置、项目配置合并。项目安装 App 只读取和保存项目配置。`uiHints` 可声明标签、帮助文本、密码字段、多行文本、枚举显示名、模型类型和高级字段，完整字段见 `app/shared/extension-config.ts`。

后端应读取共享 SDK 的有效配置，不要自行合并两个 settings 文件。启用状态来自资源发现结果，与 `config` 分开：

```ts
const api = getPinoryHostApi("my-notes", projectDir, "app");
const resource = api.extensions.discoverResources({
  cwd: projectDir, agentDir: api.paths.agentDir, includeDisabled: true
}).find(item => item.kind === "app" && item.manifest.id === "my-notes");
if (!resource || resource.error) throw new Error("App unavailable");
const enabled = resource.enabled;
const config = api.extensions.readConfigState(
  projectDir, "my-notes", resource.manifest, "app"
).effective;
```

复杂设置可声明 `configPanel: {entry, rpcEntry?, height?, timeoutMs?}`。配置面板是设置页里的独立界面，和主工作区 Bridge 使用不同合同：宿主注入 `window.__PINORY_CONFIG_CONTEXT__`，包含 `kind`、`projectId`、`packageId`、`scope`、`settingsUrl` 和 `rpcUrl`。App 使用 `/api/apps/settings` 和 `/api/apps/config-panel/rpc`；插件使用自己的路由。`rpcEntry` 作为受控 Node 进程执行，从 stdin 接收 JSON，stdout 返回 JSON；不要在 stdout 输出日志。参考 `app/server/app-api.ts` 与内置插件的配置面板，不能将主工作区请求协议直接用于配置面板。

## 后端 API 与项目服务

业务后端通过清单声明，宿主按扩展身份加载，没有任务等业务专用路由：

```json
{
  "runtimeEntries": ["./runtime/index.ts"],
  "serverApis": {"notes": {"entry": "./runtime/api.ts", "handler": "handleNotes"}},
  "projectServices": {"sync": {"entry": "./runtime/service.ts", "start": "startSync", "stop": "stopSync"}}
}
```

Server API 的示例：

```ts
import type { ExtensionServerApiRequest } from "<sdk>/pinory-host.ts";

export async function handleNotes({body, context}: ExtensionServerApiRequest) {
  if (body.action !== "version") throw new Error("Unknown action");
  return {version: 1};
}
```

UI 调用 `bridge.rpc("notes", {action: "version"})`。`context` 包含 `projectDir`、`agentDir`、`extensionId`、`apiId`、`extensionKind` 和 `pinory`。App 的 `extensionKind` 始终是 `"app"`。身份和项目由宿主连接绑定，后端不能信任请求正文自报的 ID 或 cwd。参数由处理器验证，返回值必须可 JSON 序列化。

项目服务的 `start` 接收 `{cwd, projectDir, extensionId, extensionKind, serviceId, pinory}`，`stop` 接收同样字段和 `reason: "reload" | "shutdown"`。后台逻辑应按 cwd 管理实例，启动和停止可重复调用。`stop` 必须先禁止新工作、取消活动工作，再等待自己拥有的 Promise、子进程和连接结束；回调完成后不得继续执行或写入。服务跟随项目启用和配置生命周期；关闭 UI 标签不停止项目服务。

Node SDK 是 `resources/plugin-runtime/pinory-host.ts`。`<sdk>` 是开发时对该 SDK 的真实相对路径或构建别名；外部包必须在构建阶段解析它，不可直接发布示例占位路径。运行时优先使用注入的 `context.pinory` 或服务的 `pinory`，也可用 `getPinoryHostApi(packageId, cwd, "app")` 获取。

| 宿主接口 | 已开放能力 |
| --- | --- |
| `security` | 授权、受控命令执行和启动、MCP 连接 |
| `background` | 启动、查询和停止后台服务 |
| `browser` | 调用 Pinory 浏览器工具 |
| `channel` | 通知目标、通知发送、通道回复和会话控制 |
| `paths`、`path` | 宿主路径信息和路径比较 |
| `extensions` | 扩展发现、清单、配置和资源替换 |

完整签名见 `app/core/extension-host-api.ts`。通道回复接口不是任意 Web 会话控制接口；目前没有通用模型供应商 API、事件总线或自动数据迁移服务。注册 Agent 工具和命令使用 [Pi 运行时合同](pi-runtime.md)，不要直接 import Pinory server 或 UI 内部模块。

本地 Server API 是已启用扩展提供的受信任 Node 代码，JSON/HTTP 请求不再次申请扩展加载权限。业务可直接使用 Node 的 `fs`、网络和子进程能力；需要 Pinory 管理授权、执行环境或进程生命周期时，使用对应 SDK 能力。SDK 入口检查实际操作，不能拦截扩展的任意直接系统调用。直接创建的连接、计时器和子进程由扩展负责清理。

严格隔离或继承的容器、系统沙箱执行约束下，当前 JSON/HTTP 宿主入口在导入模块前拒绝执行，不能降级到宿主。目录清单和上下文约束可限制受控调用，但不能代替操作系统隔离。

## 辅助面板与通道

App 也可使用插件的顶层 `uiPanels`，例如：

```json
{"uiPanels": [{"id": "summary", "placement": "right", "label": "摘要", "entry": "./ui/summary.html", "order": 10}]}
```

宿主按包收集辅助面板，同一 App 的多个主视图不会产生重复标签。面板身份包含资源类型、包 ID 和面板 ID，同名插件与 App 互不覆盖。辅助面板绑定当前项目和持久会话，使用同源面板上下文 `window.__PINORY_PANEL_CONTEXT__`，其中有 `projectId`、`sessionId`、`extensionId`、`extensionKind`、`panelId` 和 `mediaUrl`；它不是主视图的 Bridge。辅助面板随启用状态加载，项目没有持久会话时不加载。

辅助面板媒体目录为 `<project>/.pi/data/<kind>.<id>/ui-panels/<panel-id>/<session-id>/`，用 `mediaUrl` 追加 `path` 取得包内生成的媒体。入口、静态资源与媒体都不能越出各自目录；不支持动态注册第二套 UI 运行时。

通道也由插件或 App 声明并实现。`pinory.channel.dataDir` 绑定当前扩展，用于自身通道状态。跨扩展读取已发布的通知目标时，从 `pinory.extensions.discoverResources` 获取启用资源和 `resource.manifest.channels`，用 SDK `channel-data.ts` 的 `channelDataPath(projectDir, resource.manifest.id, channelId, resource.kind)` 定位，再调用 `readNotificationTarget`；不能冒充其他扩展身份。通知目标的 `extensionKind` 与包 ID 一起确定提供者，受同一项目及隔离边界约束。

资源安装可用 `pinory.extensions.replaceResource`，`kind` 接受 `app/plugin/skill`。宿主在临时目录完成校验后，才停止旧资源、替换代码和刷新注册；刷新失败会回滚。App 与插件共用这条事务流程，隔离 Worker 仅能申请项目范围的资源安装，审批能力为 `extension.install`。

## HTTP、下载与预览

两种扩展都可声明 `serverApis` 的 `transport: "http"`。App 用 `bridge.httpUrl(apiId, query)` 取得当前连接的 HTTP URL，例如：

```ts
const url = bridge.httpUrl("media", { operation: "preview", path: "image.png" });
const response = await fetch(url);
// 也可把 URL 用于 img、audio、video 或下载链接。
```

HTTP handler 的 `context` 额外有 Node `request`、`response`、`url`。宿主绑定项目、扩展身份和调用约束，处理器自行验证业务参数、执行业务、生成响应并释放流。上传、下载和预览不要求额外向宿主申请加载或文件操作权限；如调用受控宿主能力，其入口会检查相应权限。不得根据正文或 query 中的 projectId/cwd 改写项目。关闭连接会取消关联响应。通用 `onResourcesChanged` 回调用于通知宿主重新加载修改后的扩展资源。

Bridge 还提供 `compose(text)` 将文字插入聊天草稿、`close()` 请求关闭当前标签；不自动发送消息。初始化带当前 `project` 和可选 `navigation`，导航变化通过事件通知。文件引用就是 App 生成文字后调用 compose，Core 不处理文件 App 专属事件。

## 数据、Skill 和构建

App 私有数据在 `.pi/data/app.<id>/`，全局数据在 `userdata/.pi/data/app.<id>/`，系统数据在 `resources/.pi/data/app.<id>/` 且只读。项目安装包只能声明项目数据，全局包可声明项目和全局数据，系统包还可声明系统数据。默认 `dataScopes` 为 `["project"]`；默认 `directoryAccess` 为 `"unrestricted"`，仍受项目权限和隔离边界限制。完整规则及路径 helper 见 [数据作用域](plugin-data-scopes.md) 和 [目录权限](directory-access.md)。

`skills` 声明包内相对 Skill 目录。启用 App 后随包进入资源清单，工具和 Skill 遵循 [能力加载](capability-loading.md) 的自动规则。App 不需要独立工具预设。

使用 Vite 时设置 `base: "./"`，入口指向构建后的 HTML。Pinory 的 `scripts/build-apps.mjs` 只构建系统 App 中 `ui/vite.config.ts` 声明的 UI；全局和项目 App 必须自己构建并随包发布全部本地资源。

### 制作可安装包

源码目录与安装成品分开。包内 `package.json` 声明 `type: "module"` 及全部 Node 运行依赖；UI 构建依赖由开发环境提供。建议把 HTML 及其资源放在独立目录，例如 `ui/dist/`，便于只发布运行文件；HTML 也可放在包根目录，此时脚本复制包内资源，排除依赖目录和版本控制目录。SDK helper 可以在源码中相对引用，发布前必须打包进去。直接移动内置源码目录不是安装流程。

仓库提供通用打包脚本，不依赖 App ID：

```powershell
# 从仓库根目录执行；输出必须是新目录或空目录。
node scripts/package-app.mjs resources/apps/pinory-files F:/app-packages/pinory-files
node scripts/package-app.mjs resources/apps/pinory-tasks F:/app-packages/pinory-tasks
```

脚本构建 `ui/vite.config.ts`，打包清单中的 Pi 入口、Server API、项目服务和配置面板 RPC，重写清单路径，并复制声明的 HTML 资源目录及 Skill。Node 入口使用共享 ESM chunks，使同一包的各入口共用业务模块和状态。裸包依赖保持外部依赖，按输出的 `package.json` 在成品目录执行 `npm install --omit=dev`，随包发布生成的 lockfile。也可加 `--with-dependencies` 复制开发环境中已安装的运行依赖闭包，生成无需联网安装的成品；目标 Node、操作系统和架构须与这些依赖匹配。`--skip-ui-build` 仅用于 UI 已构建的场景。

把整个成品放到 `userdata/.pi/apps/<id>/` 或 `<project>/.pi/apps/<id>/`。安装验证必须脱离原源码路径：发现清单、导入所有 Node 入口、调用 RPC/HTTP、启动再停止项目服务、注册 Pi 工具；仅验证 UI 编译不能证明后端可安装。声明的资源目录应只包含准备发布的文件。

内置完整示例是 `resources/apps/pinory-tasks/`：`ui/` 管理界面，`runtime/lib/server-api.ts` 提供 RPC，`runtime/index.ts` 管理调度和 Agent 工具。安装后验证发现、设置保存、RPC 参数错误、项目隔离、切换主题、隐藏/恢复、未保存关闭、冲突、停用和手机布局。开发验证记录放在 `reports/`，正式使用及接入合同放在 `docs/`。
