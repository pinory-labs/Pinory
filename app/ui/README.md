# Web UI 维护约定

`app/ui` 管理宿主页面、界面状态和交互。应用包自己的 UI 仍由应用提供；宿主的布局组件不承接应用业务。

## 共用视觉规则

- `styles.css` 开头的 `--ui-*` 变量定义文字、背景、边框、强调色、危险色、控件高度和圆角。明暗主题只调整变量值，共用控件应引用变量，避免再为每个页面叠加深色覆盖。
- 设置与会话操作弹窗使用 `components/DialogFrame.vue`，由组件统一标题、关闭按钮、滚动内容、固定操作栏和键盘焦点。设置页传入 `settings`，需要目录与详情布局时再传入 `wide`。
- 权限、模型、扩展共享设置容器和表单规则。模型与扩展在宽屏展示目录和详情，窄屏上下排列，各自滚动；保存、关闭位于内容区之外。权限没有目录，因此使用单列详情。
- 控件和长标题应允许收缩、换行或省略；完整配置值可在内容区查看。不要通过隐藏溢出来掩盖被撑宽的表单。

## 应用栏与消息输入

- `components/AppsLauncher.vue` 管理应用栏的列表、图标、固定和排序交互。「常用应用」展开按钮覆盖标题栏内右侧操作以外的全部区域；应用主按钮覆盖整个条目。固定、排序、视图切换按钮是独立操作，装饰元素不拦截点击。
- `app/app-workspace.ts` 管理应用目录、连接及偏好。常用固定、排序和列表/图标样式由宿主保存在项目 `.pi/app-launcher.json`，不使用浏览器存储。同一项目跨浏览器共用；应用目录请求一并读取设置，修改自动保存，失败提示并有界重试，切换项目不改写来源项目。列表、图标及常用视图共享顺序，暂时停用的应用保留其位置。
- 输入框右侧只放当前主操作：空闲时发送，生成时停止。停止不放入滚动工具栏；引导、跟进等选项由 `HorizontalToolStrip.vue` 统一横向滚动。

## 验证

- 类型检查：`node node_modules/vue-tsc/bin/vue-tsc.js --noEmit`。
- 应用状态回归：`node --test app/ui/app/app-workspace.test.ts`。
- 页面交互与布局：服务运行后执行 `node tests/verification/verify-workspace-layout.mjs`。可用 `PINORY_VERIFY_ORIGIN` 指定地址；默认验证桌面、390px、320px 和明暗主题，报告在忽略提交的 `reports/workspace-layout/`。
- 权限交互：`node tests/verification/verify-security-settings.mjs`；模型设置：构建后执行 `node tests/verification/verify-model-settings.mjs`。这些脚本使用拦截请求或独立数据目录，避免改动使用者的会话和配置。
