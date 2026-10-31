# 可独立安装的笔记 App 示例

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

普通数据读写使用 HTTP；Agent 操作可见草稿通过页面声明的 UI 工具及其处理器执行。无需为 `set_draft` 增加后台 MCP 工具。隐藏视图或切换聊天保留实例；关闭撤销工具，重新打开需要重新发现新的实例 ID。示例不持久化未保存草稿，关闭前按宿主提示处理；保存后的笔记才通过 HTTP 从文件恢复。工具列表变化时应发出 `notifications/tools/list_changed`，此示例工具列表固定。

## 构建与安装

清单明确使用 `presentation.mobile: "workspace"` 和 `presentation.layout: "safe"`，由宿主预留安全区域，页面不另留胶囊高度。若改为背景铺满的手机应用，需同时调整清单和页面布局，见[布局与手机安全区](../../app-platform.md#布局与手机安全区)。

1. 将此目录复制到 Pinory 仓库外的任意开发目录，运行 `npm install` 和 `npm run build`。包的 `package.json` 声明自己的运行依赖，UI 构建输出 `ui/client.js`；不要改为导入 Pinory 的 `resources` 或 `app/core`。
2. 将构建后的整个目录放入 `<project>/.pi/apps/pinory-notes-example` 或 `userdata/.pi/apps/pinory-notes-example`，包括运行依赖 `node_modules`。系统发行包也可将同一成品放在 `resources/apps/pinory-notes-example`；三个安装层使用同一个包，无需改代码、导入路径或重新构建。
3. 让开发源码目录不可用，再在扩展的应用分类启用安装成品、刷新工具清单。确认 Agent 可用 `notes.read`、`notes.save`，从应用栏打开并通过 HTTP 读取、保存笔记；HTTP 和 Agent 写入均通知同项目的打开视图，刷新未编辑的界面并保留草稿。后端使用宿主注入的 `packageDir` 读取包内 HTML，使用 `pinory.data.project` 保存笔记，不依赖源码目录位置。还应模拟 MCP 不可用，确认页面仍可读写。
4. 点击“请 Agent 分析”捕获当前会话和草稿，再提交完整 Agent 工作；随后切换或新建聊天，结果仍回到发起会话。界面显示异步状态，并补读回执对应的工作以接收快速完成的结果。界面草稿变化仅更新上下文，不自动调用模型。

5. 在独立测试笔记上按上面的 `app_ui` 流程执行 `read_view_context`、`set_draft`；确认 textarea 已改变、返回草稿一致、`dirty` 正确，HTTP 请求中没有 `save`、文件未变化。再次读取可见草稿确认结果。点击人工保存按钮后，HTTP 才保存文件。
6. 验证错误参数、未知工具、过期 `expectedDraft` 和正在保存时拒绝操作且保留草稿；验证初次 HTTP 读取或数据通知迟到时不覆盖 UI 工具刚应用的文本。后台 MCP 不可用时，HTTP 与这两个 UI 工具仍应可用。
7. 使用测试数据验证隐藏、关闭重开：隐藏后原实例仍可发现；处理草稿并关闭后旧实例不可调用；重开后先等待 UI 连接和工具发布，再重新 `list` 获取新实例。没有工具时检查 UI 声明、处理器和当前构建，刷新后台 MCP 清单不能修复页面工具声明缺失。

自动化检查：`npm test` 使用模拟 DOM、宿主与 HTTP 接口验证 UI 工具，既不调用真实模型也不保存真实笔记；它不代替上述实际安装后的桥接和界面验收。

也可在 Pinory 源码开发环境使用 `node scripts/package-app.mjs <source> <new-output> --with-dependencies` 生成成品，仍先运行示例自己的 `npm run build`；输出目录应在源码目录外且为空或不存在。Windows Node 位于 `runtime/node/<版本>/win32-x64/node.exe`。数据位于项目 `.pi/data/app.pinory-notes-example/note.json`；卸载默认保留数据，选择删除数据是另一项明确操作。发布包要携带运行依赖和构建资产，不能仅复制 `app.json` 与源码入口。协议、隔离、设置与完整验证步骤见 [App 开发文档](../../apps.md)。
