# 可独立安装的笔记 App 示例

这个目录是完整源码示例，不会自动作为内置应用加载。后端只使用官方 MCP Server，界面只使用官方 MCP Apps SDK；业务文件、冲突检测和资源通知由本包实现。

清单明确使用 `presentation.mobile: "workspace"` 和 `presentation.layout: "safe"`，由宿主预留安全区域，页面不另留胶囊高度。若改为背景铺满的手机应用，需同时调整清单和页面布局，见[布局与手机安全区](../../app-platform.md#布局与手机安全区)。

1. 将此目录复制到 Pinory 仓库外的任意开发目录，运行 `npm install` 和 `npm run build`。包的 `package.json` 声明自己的运行依赖，UI 构建输出 `ui/client.js`；不要改为导入 Pinory 的 `resources` 或 `app/core`。
2. 将构建后的整个目录放入 `<project>/.pi/apps/pinory-notes-example` 或 `userdata/.pi/apps/pinory-notes-example`，包括运行依赖 `node_modules`。系统发行包也可将同一成品放在 `resources/apps/pinory-notes-example`；三个安装层使用同一个包，无需改代码、导入路径或重新构建。
3. 让开发源码目录不可用，再在扩展的应用分类启用安装成品、刷新工具清单。确认 `notes.read`、`notes.save` 已发现，从应用栏打开并读取笔记，然后用示例数据保存；保存通过资源通知刷新未编辑的界面。后端使用宿主注入的 `packageDir` 读取包内 HTML，使用 `pinory.data.project` 保存笔记，不依赖源码目录位置。
4. 点击“请 Agent 分析”捕获当前会话和草稿，再提交完整 Agent 工作；随后切换或新建聊天，结果仍回到发起会话。界面显示异步状态，并补读回执对应的工作以接收快速完成的结果。界面草稿变化仅更新上下文，不自动调用模型。

也可在 Pinory 源码开发环境使用 `node scripts/package-app.mjs <source> <new-output> --with-dependencies` 生成成品，仍先运行示例自己的 `npm run build`；输出目录应在源码目录外且为空或不存在。Windows 自带 Node 位于 `runtime/node/node.exe`。数据位于项目 `.pi/data/app.pinory-notes-example/note.json`；卸载默认保留数据，选择删除数据是另一项明确操作。发布包要携带运行依赖和构建资产，不能仅复制 `app.json` 与源码入口。协议、隔离、设置与完整验证步骤见 [App 开发文档](../../apps.md)。
