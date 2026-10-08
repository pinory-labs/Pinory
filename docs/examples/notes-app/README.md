# 可独立安装的笔记 App 示例

这个目录是完整源码示例，不会自动作为内置应用加载。后端只使用官方 MCP Server，界面只使用官方 MCP Apps SDK；业务文件、冲突检测和资源通知由本包实现。

1. 将此目录复制到任意开发目录，运行 `npm install` 和 `npm run build`。
2. 将构建后的整个目录放入 `<project>/.pi/apps/pinory-notes-example` 或 `userdata/.pi/apps/pinory-notes-example`，包括运行依赖 `node_modules`。
3. 在扩展的应用分类启用它、刷新工具清单，然后从应用栏打开。编辑后保存，或让 Agent 调用 `notes.read`、`notes.save`；保存通过资源通知刷新未编辑的界面。
4. 点击“请 Agent 分析”捕获当前会话和草稿，再提交完整 Agent 工作；随后切换或新建聊天，结果仍回到发起会话。界面显示异步状态，并补读回执对应的工作以接收快速完成的结果。界面草稿变化仅更新上下文，不自动调用模型。

也可使用 Pinory 的 `scripts/package-app.mjs <source> <output> --with-dependencies` 生成成品。数据位于项目 `.pi/data/app.pinory-notes-example/note.json`；卸载仅删除安装目录，数据保留。协议、隔离及设置规则见 [App 开发文档](../../apps.md)。
