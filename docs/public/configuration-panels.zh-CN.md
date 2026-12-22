# 配置表单与自定义面板

[English](configuration-panels.md) · **简体中文**

App 与插件共用配置字段和表单规则。优先使用宿主表单；只有记忆内容、运行记录等业务界面无法用普通字段表达时，才增加自定义面板。主工作区 App 页面、配置面板和扩展辅助面板是不同入口，不能混用上下文与协议。

## 普通配置

清单中的 `configSchema` 定义结构、默认值和校验，`uiHints` 控制展示。宿主负责收集草稿、校验和页面底部的统一保存，扩展不再添加第二份同名设置或保存按钮。

```json
{
  "configSchema": {
    "type": "object",
    "properties": {
      "model": { "type": "string", "default": "" },
      "timeoutMs": { "type": "integer", "minimum": 1000, "default": 30000 }
    }
  },
  "uiHints": {
    "model": { "modelKind": "chat" },
    "timeoutMs": { "advanced": true }
  }
}
```

`uiHints` 支持 `label`、`help`、`placeholder`、`sensitive`、`advanced`、`multiline`、`enumLabels`、`itemEnumLabels` 和 `modelKind`。`modelKind` 从已配置模型中选取，支持 `chat`、`embedding`、`imageGeneration`、`videoGeneration`、`textToSpeech`、`speechToText`。

字段的多语言文字跟随[扩展语言包](interface-language.zh-CN.md)。例如在 `pinory-locales/en.json` 的 `display.settings` 中填写 `"model": { "label": "Model" }`；中文写在 `pinory-locales/zh-CN.json` 的相同位置。键须对应清单声明的字段提示（允许 `"model": {}`）。可翻译 `label`、`help`、`placeholder`、`enumLabels` 和 `itemEnumLabels`；按地区、语言、英语逐字段回退。`advanced`、`sensitive`、字段路径、选项值和校验均不允许由语言包改写。

扩展管理页编辑当前项目的有效配置，按清单默认值、全局默认值、项目覆盖读取；保存只写当前项目差异。安装在全局不等于正在编辑全局配置。目录与数据层见[扩展数据作用域](plugin-data-scopes.zh-CN.md)。

## 自定义业务面板

```json
{
  "configPanel": {
    "entry": "./settings/index.html",
    "rpcEntry": "./settings/rpc.ts",
    "height": 480,
    "timeoutMs": 120000
  }
}
```

`entry` 是包内 HTML；`rpcEntry` 可省略，声明后提供面板自己的业务读写。`height` 为展示高度，`timeoutMs` 为 RPC 执行上限。停用扩展时不加载业务面板，普通表单仍可编辑。

需要联网的面板 RPC 在 `configPanel.networkMethods` 声明方法名，例如 `["test-token", "connect"]`。宿主在创建进程前按项目与扩展身份检查网络权限；该名单不能代替用户授权。声明名单后，未列入的方法在隔离环境下以禁网约束启动。本机不隔离模式不能拦截任意程序自行发出的系统调用。权限提示中的「本次忽略」只取消当前请求；「允许」和「不允许」对该项目的同一扩展生效，之后可在扩展的权限页修改。

自定义面板若要修改宿主扩展配置，应向父页面提交配置补丁；宿主将它合入当前 App 或插件的未保存草稿，仍由页面底部统一保存。面板自己的业务数据继续写入扩展私有数据目录，并由面板自行提供保存操作。两者不能重复保存同一份设置。布局沿用宿主的字号、间距和主题，避免重复标题、大片固定留白和层层嵌套边框。

## 页面上下文和 RPC

App 与插件的面板 RPC 均以当前项目根作为默认工作目录。`reports/result.csv` 和 `./reports/result.csv` 指向同一项目文件；面板自己的配置和运行数据通过 JSON 输入的 `data` / `dataDir` 读取，不依赖进程当前目录。宿主绑定当前项目和实际扩展身份，路径转换不增加文件或项目配置权限。

| 入口 | 上下文 | 请求 |
| --- | --- | --- |
| 插件配置面板 | URL 查询参数 `projectId`、`path`、`scope`、`theme`；不注入全局上下文或相对资源基址 | `POST /api/extensions/config-panel/rpc`，JSON 为 `{ projectId, path, method, payload }` |
| App 配置面板 | `window.__PINORY_CONFIG_CONTEXT__`：`kind`、`projectId`、`packageId`、`scope`、`rpcUrl`、`settingsUrl`；宿主注入相对资源基址 | `POST /api/apps/config-panel/rpc`，JSON 为 `{ projectId, packageId, scope, method, payload }` |

管理页传入 `scope=project`。插件 HTML 应内联或打包所需静态资源，不能假定 `./style.css` 会从包目录自动提供。App 面板可通过注入的 `<base>` 加载包内相对资源。`window.__PINORY_PANEL_CONTEXT__` 属于辅助 `uiPanels`，不属于配置面板；配置面板也不使用主工作区 MCP Apps 握手。

同源的配置和辅助面板加载后，宿主会发送 `{ type: "pinory:panel-locale", locale }`；界面语言变化时会发新通知，面板不重载。面板应验证消息并更新文字，保留输入和业务状态。它不需要向宿主回发确认，也不增加任何访问权限。

将插件自己的译文打进面板 HTML。用收到的语言标签格式化数字和日期，按目标语言、上级语言、英语逐项查找文字，同时更新页面 `lang` 和无障碍标签。不要把语言判断写成只有中英文的二选一。

```js
window.addEventListener("message", event => {
  if (event.source !== window.parent || event.origin !== location.origin ||
      event.data?.type !== "pinory:panel-locale" || typeof event.data.locale !== "string") return;
  // 用自己的词表更新文字和 document.documentElement.lang。
  renderPanelLanguage(event.data.locale);
});
```

RPC 运行在受管的一次性 Node 进程中，从 stdin 读取一行 JSON，向 stdout 输出一份 JSON；日志写 stderr，不能混入响应。空输出按 `{ "status": "success" }` 处理。退出失败、非法 JSON 或超时会返回错误。

宿主给 App 和插件 RPC 统一传入 `method`、`payload`、当前 `projectDir`、`scope`、该范围**已保存的有效配置** `config`，以及 `dataDir`、`data`。插件包目录字段为 `pluginDir`；App 为 `appDir`、`extensionDir`。隔离模式中这些路径使用容器内路径，本机模式中使用宿主路径。`config` 由 Core 按清单默认值、全局默认值、项目覆盖计算；面板不可自行读取或改写全局/项目 `settings.json`，也不接收 Core 的 `agentDir`。普通配置若在表单中尚未保存，RPC 下次请求前仍看到已保存值；返回的补丁会合入当前草稿，不覆盖无关的未保存字段。

工作目录是宿主分配的可写私有数据目录，必须有可用的数据层；隔离运行时路径会映射。进程执行、挂载和数据访问遵循[统一权限](security.zh-CN.md)。独立发布包必须携带依赖，不导入宿主源码。

## 向宿主提交配置补丁

面板 RPC 可返回 `host.configPatch`，前端面板把补丁转交父页面。补丁的键从本扩展的 `config` 根开始，例如 `{ feishu: { appId: "..." } }`；不要包含 `plugins.entries` 或 `apps.entries`。父页面确认消息来自当前配置面板后，按扩展身份合入草稿。面板**不直接写** `.pi/settings.json`。

```js
// 插件配置面板：path 是宿主提供的面板 URL 参数。
parent.postMessage({ type: "pinory:config-panel-patch", kind: "plugin", path, patch }, location.origin);

// App 配置面板：packageId 来自 __PINORY_CONFIG_CONTEXT__。
parent.postMessage({ type: "pinory:config-panel-patch", kind: "app", packageId, patch }, location.origin);
```

配置补丁仍要经过宿主对 `configSchema` 的校验；用户点击扩展管理页底部的统一保存后才持久化并重载。App 与插件共用此草稿协议、配置表单和面板执行边界。设置页显示的程序目录与当前执行模式一致：隔离模式是容器内包路径，本机模式是宿主路径；该展示字段不用于访问控制或 RPC 定位。

## 保存后的通知

业务保存完成后，只有改变运行配置、确实需要重载时，才通知父页面：

```js
// 插件：path 使用面板 URL 中宿主提供的扩展路径。
parent.postMessage({ type: "pinory:extension-config-dirty", path }, location.origin);

// App：packageId 使用宿主提供的包 ID。
parent.postMessage({ type: "pinory:app-config-dirty", packageId }, location.origin);
```

这些消息只标记需要重载，不提交配置补丁、不替面板保存数据。普通业务数据变化使用 Host API 的数据变更通知更新界面，不应为了刷新列表反复重载整个扩展。后台与资源回收见[后台工作](extension-background.zh-CN.md)。
