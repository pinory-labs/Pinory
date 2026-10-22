# 可独立安装的笔记 App 示例

这个目录是完整源码示例，不会自动作为内置应用加载。界面使用官方 MCP Apps SDK 完成宿主握手，自身笔记读写使用 HTTP，Agent 工具使用官方 MCP Server；两者复用 `note-store.mjs` 的数据和冲突校验，不互相导入协议入口。业务文件、冲突检测和通知由本包实现。

清单使用 `uiSource: "entry"`，页面及首批数据无需等 MCP。宿主随后尝试一次后台预连接；失败不会影响笔记读写，需要 Agent 协作时再连接。普通打开、编辑和保存不调用模型。不要给示例加 MCP 心跳，也不要把初始化改成先等 `tools/list` 或 MCP 读取成功。

UI 里的 `await app.connect()` 等的是浏览器页面与 Pinory 宿主完成桥接，以取得 `httpBaseUrl` 和上下文；它不等待后台 MCP。首批 HTTP 读取异步进行，输入与保存事件先完成绑定，草稿变化不会因迟到的读取结果而被覆盖。

清单明确使用 `presentation.mobile: "workspace"` 和 `presentation.layout: "safe"`，由宿主预留安全区域，页面不另留胶囊高度。若改为背景铺满的手机应用，需同时调整清单和页面布局，见[布局与手机安全区](../../app-platform.md#布局与手机安全区)。

1. 将此目录复制到 Pinory 仓库外的任意开发目录，运行 `npm install` 和 `npm run build`。包的 `package.json` 声明自己的运行依赖，UI 构建输出 `ui/client.js`；不要改为导入 Pinory 的 `resources` 或 `app/core`。
2. 将构建后的整个目录放入 `<project>/.pi/apps/pinory-notes-example` 或 `userdata/.pi/apps/pinory-notes-example`，包括运行依赖 `node_modules`。系统发行包也可将同一成品放在 `resources/apps/pinory-notes-example`；三个安装层使用同一个包，无需改代码、导入路径或重新构建。
3. 让开发源码目录不可用，再在扩展的应用分类启用安装成品、刷新工具清单。确认 Agent 可用 `notes.read`、`notes.save`，从应用栏打开并通过 HTTP 读取、保存笔记；HTTP 和 Agent 写入均通知同项目的打开视图，刷新未编辑的界面并保留草稿。后端使用宿主注入的 `packageDir` 读取包内 HTML，使用 `pinory.data.project` 保存笔记，不依赖源码目录位置。还应模拟 MCP 不可用，确认页面仍可读写。
4. 点击“请 Agent 分析”捕获当前会话和草稿，再提交完整 Agent 工作；随后切换或新建聊天，结果仍回到发起会话。界面显示异步状态，并补读回执对应的工作以接收快速完成的结果。界面草稿变化仅更新上下文，不自动调用模型。

也可在 Pinory 源码开发环境使用 `node scripts/package-app.mjs <source> <new-output> --with-dependencies` 生成成品，仍先运行示例自己的 `npm run build`；输出目录应在源码目录外且为空或不存在。Windows 自带 Node 位于 `runtime/node/node.exe`。数据位于项目 `.pi/data/app.pinory-notes-example/note.json`；卸载默认保留数据，选择删除数据是另一项明确操作。发布包要携带运行依赖和构建资产，不能仅复制 `app.json` 与源码入口。协议、隔离、设置与完整验证步骤见 [App 开发文档](../../apps.md)。
