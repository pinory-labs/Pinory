# 可独立安装的笔记 App 示例

[English](README.md) · **简体中文**

[商城发布](../../marketplace-offline-dependencies.zh-CN.md)时，保留构建好的界面、服务端、资源和生产依赖锁，省去 `node_modules` 和能按锁下载的归档。在新项目里实际打开笔记并编辑草稿，再报告验证结果。

这个目录是完整源码示例，不会自动作为内置应用加载。界面使用官方 MCP Apps SDK 完成宿主握手，自身笔记读写使用 HTTP，Agent 工具使用官方 MCP Server；两者复用 `note-store.mjs` 的数据和冲突校验，不互相导入协议入口。业务文件、冲突检测和通知由本包实现。

清单使用 `uiSource: "entry"`，页面及首批数据无需等 MCP，宿主也不会在打开后预连接。需要 Agent 协作或显式 MCP 操作时才连接；失败不会影响笔记读写。普通打开、编辑和保存不调用模型。不要给示例加 MCP 心跳或启动探活，也不要把初始化改成先等 `tools/list` 或 MCP 读取成功。

UI 里的 `await app.connect()` 等的是浏览器页面与 Pinory 宿主完成桥接，以取得 `httpBaseUrl` 和上下文；它不等待后台 MCP。首批 HTTP 读取异步进行，输入与保存事件先完成绑定，草稿变化不会因迟到的读取结果而被覆盖。页面桥接在页面存续期间保留，不为每次 UI 工具调用重新握手；宿主另行维护事件路由，后台 MCP 空闲回收不撤销页面工具。

## Agent 操作草稿

`ui/client.mjs` 在连接前声明 `{ tools: {} }`，实现 `onlisttools` 和 `oncalltool`。宿主在 UI 初始化后检查能力，通过标准 `tools/list` 发现工具，再通过 `tools/call` 执行。`app_ui` 是 Pinory 对 Agent 暴露的入口；它代理上述标准 UI 协议，不是后台 MCP 工具。示例提供：

| UI 工具 | 参数 | 效果 |
| --- | --- | --- |
| `read_view_context` | `{}` | 读取实际可见草稿、已保存版本和 `dirty` |
| `set_draft` | `{text, expectedDraft}` | 当前文本与 `expectedDraft` 一致且没有正在保存时，修改 textarea；不保存、不发起 Agent 工作 |

字符串上限均为 100000 字符，未知字段和错误参数会被拒绝。修改后报告 `dirty`，返回实际草稿、`saved: false` 和 `contextPublished`。`saved: false` 表示本次工具未保存；草稿内容恰好等于已保存内容时 `dirty` 可以是 false。若文本已更新但上下文通知失败，仍返回已应用的结果并标明 `contextPublished: false`，避免误判操作失败后重放。

先发现实例，使用返回的真实 ID，不要硬编码：

```ts
app_ui({ action: "list" });
app_ui({ action: "call", instanceId: "<上一步返回的实例 ID>",
  tool: "read_view_context", arguments: {} });
// expectedDraft 使用上一步实际返回的 draft；冲突时重新读取，检查后再决定编辑。
app_ui({ action: "call", instanceId: "<同一实例 ID>",
  tool: "set_draft", arguments: { text: "待人工保存的草稿", expectedDraft: "<实际读取的 draft>" } });
```

普通数据读写使用 HTTP；Agent 操作可见草稿通过页面声明的 UI 工具及其处理器执行。无需为 `set_draft` 增加后台 MCP 工具。隐藏视图或切换聊天保留实例；关闭撤销工具，重新打开需要重新发现新的实例 ID。示例不持久化未保存草稿；重新打开只读取已保存笔记。工具列表变化时应发出 `notifications/tools/list_changed`，此示例工具列表固定。

请 Agent 保存并关闭笔记。Agent 用 `closeMode: "save"` 调用 `app_ui`，示例复用保存按钮的 HTTP 操作。重开后检查笔记；再用另一个视图更改已经保存的笔记，检查冲突时是否保留当前草稿。要放弃未保存修改，在 Agent 输入框单独发送 `/discard-and-close pinory-notes-example:notes`；重开应只看到上次保存的内容。接入方法见[草稿生命周期](../../app-platform.zh-CN.md#草稿生命周期)。

## 构建与安装

清单明确使用 `presentation.mobile: "workspace"` 和 `presentation.layout: "safe"`，由宿主预留安全区域，页面不另留胶囊高度。若改为背景铺满的手机应用，需同时调整清单和页面布局，见[布局与手机安全区](../../app-platform.zh-CN.md#布局与手机安全区)。

1. 安装 Pinory 仓库的开发依赖后，在此示例目录运行 `npm ci` 和 `npm run build`。在仓库外构建副本时，先把 `PINORY_SDK_ROOT` 指向 Pinory 源码根目录。构建把草稿接口打包进 `ui/client.js`；安装后不从 Pinory 源码路径加载任何文件。
2. 在已装开发依赖的 Pinory 源码根目录运行 `node scripts/package-app.mjs C:/work/notes-app C:/work/notes-package`。换成自己的路径，输出目录不要放在源码目录里面。[预览并安装](../../extension-contract.zh-CN.md#构建安装与验收)输出目录，不导入开发目录或 `node_modules`。
3. 在扩展的应用分类启用安装成品，从应用栏打开笔记。页面通过 HTTP 读取和保存笔记，Agent 可用 `notes.read`、`notes.save`。两种写入都会通知同项目的打开视图，刷新内容时保留已有草稿；页面读写无需先连上后台 MCP。后端使用宿主注入的 `packageDir` 读取包内 HTML，使用 `pinory.data.project` 保存笔记。
4. 点击“请 Agent 分析”捕获当前会话和草稿，再提交完整 Agent 工作；随后切换或新建聊天，结果仍回到发起会话。界面显示异步状态，并补读回执对应的工作以接收快速完成的结果。界面草稿变化仅更新上下文，不自动调用模型。

也可用通用 App 打包器生成成品，见 [App 开发与接入](../../apps.zh-CN.md#服务与发布)。数据位于项目 `.pi/data/app.pinory-notes-example/note.json`；卸载默认保留数据。
