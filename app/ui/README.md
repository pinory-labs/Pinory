# Web UI 维护约定

`app/ui` 管理宿主页面、界面状态和交互。应用包自己的 UI 仍由应用提供；宿主的布局组件不承接应用业务。

## 共用视觉规则

- `styles.css` 开头的 `--ui-*` 变量定义文字、背景、边框、强调色、危险色、控件高度和圆角。明暗主题只调整变量值，共用控件应引用变量，避免再为每个页面叠加深色覆盖。
- `index.html` 只保留加载 JavaScript 前的最小启动占位样式；认证界面使用 `styles.css` 的同一组主题变量，不在 HTML 中再复制一套登录表单样式。
- 设置与会话操作弹窗使用 `react/DialogFrame.tsx`，由组件统一标题、关闭按钮、滚动内容、固定操作栏和键盘焦点。设置页使用 `react/SettingsPageFrame.tsx`。
- 权限、模型、扩展共享设置容器和表单规则。模型与扩展在宽屏展示目录和详情，窄屏上下排列，各自滚动；保存、关闭位于内容区之外。权限没有目录，因此使用单列详情。
- 控件和长标题应允许收缩、换行或省略；完整配置值可在内容区查看。不要通过隐藏溢出来掩盖被撑宽的表单。
- 尺寸监听后需要修改布局或 React 状态时，使用 `app/observe-layout.ts` 合并到下一帧，并在卸载时取消。不要在 `ResizeObserver` 的通知阶段增删会改变监听目标尺寸的控件；工具栏、输入区和 App 安全区域共用这一调度方式，不使用常驻轮询。

## 应用栏与消息输入

- `react/AppsLauncher.tsx` 管理应用栏的列表、图标、固定和排序交互；由框架无关的工作区控制器提供状态和事件。「常用应用」展开按钮覆盖标题栏内右侧操作以外的全部区域；应用主按钮覆盖整个条目。固定、排序、视图切换按钮是独立操作，装饰元素不拦截点击。
- `app/app-workspace-controller.ts` 管理应用目录、连接及偏好。常用固定、排序和列表/图标样式由宿主保存在项目 `.pi/app-launcher.json`，不使用浏览器存储。同一项目跨浏览器共用；应用目录请求一并读取设置，修改自动保存，失败提示并有界重试，切换项目不改写来源项目。列表、图标及常用视图共享顺序，暂时停用的应用保留其位置。
- 输入框右侧只放当前主操作：空闲时发送，生成时停止。停止不放入滚动工具栏；消息选项由 `react/ComposerToolStrip.tsx` 横向滚动，保留溢出箭头和减少动态效果偏好。草稿、能力选择与附件条由 `react/ComposerDraftInput.tsx` 显示；业务状态与事件保留在框架无关控制器中。Agent 分工由自然语言／Skill 发起，不在顶栏或输入框增加常驻合作选择器；已有记录从左栏「工作会话」查看、手动删除或按天清理。
- 手机历史消息两侧外边距为 18px，新建与历史会话的输入框两侧外边距均为 6px；两种尺寸使用独立变量，不改变桌面原有布局。
- 总结横条保持单行，摘要超出时省略并通过 `title` 保留全文；长路径、代码块和工具结果允许自动换行，代码复制仍使用原文，不插入实际换行。
- 流式正文与完成后的正文共用首尾空白和段落空行规则，不能让尚未结束的换行暂时占出额外行。`app/conversation-scroll.ts` 在尺寸通知阶段只同步滚动位置，赶在绘制前跟随新增内容；内容按 border box 监听，包含底部状态栏留白变化。向上阅读时停止跟随，不能因新内容或回复结束抢回底部。
- 工作区配色由当前主题及其自定义选项确定。Web App 打开或切换应用、关闭／会话按钮出现或底栏宽度变化时，只滚动应用图标轨道以露出当前应用，不能移动页面、抢焦点或限制用户手动滑动。
- `react/WorkspaceTopBar.tsx` 渲染聊天顶栏和会话导入/导出；分支与提示词内容仍由工作区状态持有。顶栏和聊天菜单共用 `react/AnchoredPopover.tsx`，位置、Esc、外点关闭与焦点返回由一个实现管理。

## 验证

- 类型检查：`node node_modules/typescript/bin/tsc --noEmit`。
- 流式排版与滚动：`node tests/verification/verify-chat-streaming.mjs --layout`，用本地模型夹具验证空行、连续长回复、完成时的阅读位置和回到底部；不调用付费模型，也不修改真实会话。
- 应用状态回归：`node --test app/ui/app/app-workspace.test.ts`。
- 页面交互与布局：服务运行后执行 `node tests/verification/verify-workspace-layout.mjs`。可用 `PINORY_VERIFY_ORIGIN` 指定地址；默认验证桌面、390px、320px 和明暗主题，报告在忽略提交的 `reports/workspace-layout/`。
- 权限交互：`node tests/verification/verify-security-settings.mjs`；模型设置：构建后执行 `node tests/verification/verify-model-settings.mjs`。这些脚本使用拦截请求或独立数据目录，避免改动使用者的会话和配置。
