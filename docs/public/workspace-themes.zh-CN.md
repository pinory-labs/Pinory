# 制作和安装工作区主题

[English](workspace-themes.md) · **简体中文**

**主题就是工作台的前端。** 页面长什么样、有没有窗口、怎么切换应用、拖到屏幕边缘时发生什么，都是主题的 HTML、CSS 和 JavaScript 决定的。Pinory 只提供一套 `window.pinory` SDK。可以直接写原生网页，也可以用自己喜欢的框架构建，不用引入宿主 React 或指定的窗口组件。

主题可以把真实的对话、应用等内容放进自己画的窗口。它得到的是一块显示区域，不是聊天记录、输入框或应用内部的 DOM。切换主题不需要关闭再打开 App。

**一套数据与操作 SDK，一个可选组件包。** 组件合适时用 `@pinory/theme-ui` 提高搭建速度；需要完全自定义时直接调用 `window.pinory`。这是同一套主题接口的两种做法，不是两套 SDK。

SDK 只开放清单允许的数据与操作。`@pinory/theme-ui` 提供可选的 React 组合组件，例如应用图标、设置导航、应用栏、抽屉和手机布局；主题仍决定如何组合以及如何设计样式。`data-pinory-view` 和 `p.views.mount()` 用来放置聊天、设置表单等由宿主负责的真实内容，只能显示，不能读取其 DOM。登录、权限、确认弹窗和故障恢复仍由宿主负责。

## 制作路线

1. **选起点。** 可以从下文的最小主题开始，也可以解压下表任一安装样例修改。只想试用，在 **设置 → 主题** 导入样例，再选用。
2. **确定边界。** 在 `theme.json` 里取新 ID 和名字，声明需要的 `frontend.navigation`。先选下文的真实内容区，再设计外面的导航、窗口和交互。不要改宿主、内置主题或 SDK。`schemaVersion: 4` 是包格式，`frontend.sdk: 1` 是运行接口，两者都不是商品版本。
3. **接入 SDK。** 对照[清单格式](schemas/workspace-theme-v4.schema.json)和下文的 SDK 说明。源码仓库的 `sdk/theme/theme-sdk-v1.d.ts` 定义了 `ThemeSnapshot`（可读数据）、`ThemeSDK`（操作）和 `ThemeEvent`（反馈）。类型声明不用在运行时导入。
4. **先在本项目试用。** 按[打包和恢复](#打包和恢复)校验安装包，从**设置 → 主题**导入当前项目，选择并保存。直接打开 HTML 不会注入 `window.pinory`。打开 App、切回对话、进入设置并返回，确认切换不丢草稿。分别测试电脑和手机，包括键盘或触摸操作，再重载检查布局保存。

| 可安装样例（含源码） | 解压后看 `theme.json` 和 `main.js` |
| --- | --- |
| [清爽工作台 ZIP](examples/workspace-themes/workbench.zip) | 自己做导航，复用项目目录和对话 |
| [河畔桌面 ZIP](examples/workspace-themes/desktop.zip) | 拖动分栏、保存宽度、切换壁纸 |
| [原野卡片 ZIP](examples/workspace-themes/cards.zip) | 不用桌面或窗口，自己做应用和会话入口 |

## 使用内置主题

内置主题也用这套 SDK。默认主题在中间工作区用标签切换设置、应用和预览，切换时保留草稿。两个主题在手机上都可以左右滑动底栏，查看常用和已打开的应用。安装到主屏幕的 Web App 从左侧拉出目录。使用应用时，点底栏的对话按钮打开右侧抽屉；有预览、审核或扩展面板时，可以在同一个抽屉里切换。沉浸式应用会隐藏底栏，返回工作区后恢复。

在元栖桌面，有权限时点左上角的项目名切换或管理项目。点助手这一行回到最近一次对话；点行尾的历史图标展开会话列表，可以浏览、搜索和翻页，不会切换助手。

点项目名旁的「管理助手」可以新建、改名或删除助手，也可以管理 Bot。新建助手要填写名称和职责，项目中至少保留一个助手。点「会话」旁的 `…` 显示固定、改名和删除操作。删除由 Pinory 在主题外确认。待审批时，Dock 显示数量，点击进入宿主审批面板。

窗口挡住助手时，点 Dock 的「显示桌面」暂时收起浮窗，再点「恢复窗口」回到原来的排列。应用菜单支持按名称、包名或 ID 搜索，按向下键进入结果，方向键选应用，回车打开，`Esc` 退出。应用出错时点菜单里的提示查看详情。

选中会话后，对话停在右边。聊天、预览和扩展面板各有自己的标签。拖动分隔线调宽，点「弹出为窗口」让聊天独立显示，拖到屏幕右边缘可以重新停放。双击浮窗标题栏最大化或还原。点底部 Dock 中的前台应用可最小化，再点恢复。聊天最小化后保留助手按钮，关闭聊天窗口后按钮消失。

在「应用」里固定应用后，可以把图标拖到桌面空位。用键盘时，选中图标后按 `Alt` 加方向键开始移动，继续按方向键调整，`Enter` 保存，`Esc` 取消。手机上点底栏「会话列表」打开左侧抽屉，那里也能查看全部应用、固定常用应用。

有多个交互组件、状态相互关联的复杂主题，推荐用 React。简单主题用原生 HTML、CSS 和 JavaScript 就够了。两种做法使用同一套 SDK，主题不共享宿主的 React 实例。

两个内置主题的 React 源码分别在 `resources/themes/standard/src/main.jsx`、`resources/themes/desktop/src/main.jsx`。默认主题自己绘制公共标签栏两侧的导航。桌面的 `src/windows.jsx` 负责窗口移动、八方向缩放、停靠和层级。样式在各自的 `src/theme.css`。开发服务和生产构建会为每个主题生成独立的 `main.js` 和 `main.css`，也可以在源码仓库根目录运行 `node scripts/build-themes.mjs`。不要直接编辑生成文件。

## 最小可用主题

在有写权限的 `<项目>/.pi/themes/my-desk/` 下创建以下三个 UTF-8 文件。没有目录写权限时，在自己的工作目录制作并打包，再从设置导入。不要修改安装目录中的宿主源码。

`theme.json` 只声明入口和选项，完整字段见 [v4 JSON Schema](schemas/workspace-theme-v4.schema.json)。ID 以小写字母开头，只用小写字母、数字、短横线，最长 48 个字符。`standard` 和 `desktop` 留给内置主题。

```json
{
  "format": "pinory-workspace-theme",
  "schemaVersion": 4,
  "id": "my-desk",
  "name": "My Desk",
  "frontend": { "sdk": 1, "html": "index.html", "script": "main.js" }
}
```

`index.html` 是页面正文，不写脚本标签或外链。SDK 默认把根元素限制在屏幕安全区内，铺满时用 `height: 100%`，不要用 `100dvh` 或再次预留安全区。自绘移动端底栏时，按自己的布局使用 `--pinory-safe-bottom`。用 JavaScript 计算窗口位置时，读取 `document.documentElement.offsetWidth` 和 `offsetHeight`。这里直接显示对话，把其余空间交给自己的导航。

```html
<style>
  body { margin: 0; height: 100%; display: grid; grid-template-rows: auto 1fr; }
  nav { display: flex; gap: 8px; padding: 8px; }
</style>
<nav><button id="chat">对话</button><button id="settings">主题设置</button></nav>
<main data-pinory-view="conversation"></main>
```

`main.js` 是一个自包含的浏览器模块。先画第一屏，再报告就绪。设置关闭后，订阅会收到新的快照。

```js
const p = window.pinory;
const main = document.querySelector("main");
function render(s) {
  main.dataset.pinoryView = s.settings ? "settings" : "conversation";
}
document.querySelector("#chat").onclick = () => p.views.show("conversation");
document.querySelector("#settings").onclick = () => p.settings.open("appearance");
p.subscribe(render);
render(p.snapshot());
p.ready();
```

需要独立 CSS 就声明 `frontend.style`。React、Vue 或其他工具生成的代码必须和依赖一起构建为一个可离线运行的 JS 模块，关闭分包，不引用外部模块、CDN 或宿主依赖。保留所需的第三方许可说明，例如构建后的注释。不要带 `node_modules`。`wide`、`narrow` 是可选的外观配置，两种屏幕运行同一份页面，自己做响应式排版。

## React 示例工程

`author-kit.zip` 是可直接构建的 React 工程，用来演示同一套 SDK 和可选的 `@pinory/theme-ui` 组件包，不是另一种接口。包内带有组件源码，使主题可以在本地构建，不依赖 Pinory 运行时的 React。解压[React 示例工程](examples/workspace-themes/author-kit.zip)，改 `theme/theme.json` 的 `id` 和 `theme/locales/` 的 `name`，在 `src/main.jsx`、`src/style.css` 做页面。使用 Node.js 22.18 或更高版本，在解压目录运行：

```sh
npm install
npm run build
```

成功后在 **设置 → 主题** 导入 `dist/theme.zip`。构建会把依赖编入可离线运行的 `theme/main.js`、`theme/main.css`，按清单收集资源并通过安装校验后才写 ZIP。每次构建复用输出路径，失败时不要拿旧包交付。不需要下载 Pinory 源码。如果已经安装 Pinory 的开发依赖，可直接在仓库根目录运行 `node sdk/theme/starter/build.mjs`，结果在 `sdk/theme/starter/dist/theme.zip`。

所有组件从同一个入口 `@pinory/theme-ui` 导入，样式文件也属于同一个包。React 代码会构建进主题，不与宿主共用 React，也不会增加 SDK 权限：

| 组件 | 用途 |
| --- | --- |
| `ThemePage`、`WorkspacePages` | React 生命周期和页面选择。`ThemePage.start(View)` 挂载到 `#root`、订阅状态并在首次绘制后报告就绪；替换页面时调用 `page.dispose()`。`WorkspacePages` 还管理对话、应用和设置的页面选择。 |
| `AppIcon`、`SettingsPane` | 宿主提供的应用图标，以及包住真实 `settings-content` 的设置导航。 |
| `AppRail`、`ShortcutButton`、`Navigation` | 可选的常用/运行应用栏和工作台导航控件。 |
| `Drawer`、`PhoneLayout` | 可选的抽屉和手机布局。`PhoneLayout` 可传入自定义 `navigation`，也可传 `null` 隐藏底栏；`chatDrawer` 可在普通手机浏览器中让聊天覆盖在应用上。 |
| `WorkspaceSidebar`、`ConversationList`、`AppsLauncher`、`AgentNavigation` | 可选的工作区控件。它们接收显示数据和回调；只传页面实际需要的字段。 |
| `SidebarDivider` | 可选的侧栏上下分隔线。传入本地化的 `label`、25 到 75 的 `share` 和 `onResize(share)`。支持拖动和键盘调整；由主题应用返回的比例，并自行决定是否保存。 |
| `DirectoryBrand`、`directoryControls(snapshot)`、`useDirectoryMenus(menu)` | 可选的侧栏组合辅助。`DirectoryBrand` 显示 SDK 提供的品牌图；`directoryControls` 把侧栏快照转为控件属性，尚无数据时返回 `undefined`；`useDirectoryMenus` 为配套控件处理菜单收起，并返回设置菜单 `<details>` 的引用。 |
| `WorkspaceTabs`、`PanelTabs`、`ChatToolbar`、`ChatStatistics` | 可选的应用标签、辅助栏标签和聊天工具栏。会话导入导出等界面可作为 React 子节点传入。 |
| `ProjectProcessManagerControl` | 可选的现成任务按钮和面板。默认 `presentation="host"`，面板能可靠地盖过宿主绘制的聊天和 App 表面，并采用当前主题调色板。设置 `presentation="theme"` 后，共享面板显示在主题画面里并使用主题 CSS，但仍可能被宿主表面盖住。 |
| `ProjectProcessManager` | 可选的受控面板。主题可复用 SDK 布局，同时自行提供文字、操作和状态接线。 |

包内样式也提供上述工作区控件的基础排版。主题可以覆盖或替换这些样式；导入样式文件不代表必须使用任何组件。

例如使用现有 SDK 数据和操作组合应用标签：

```jsx
import { WorkspaceTabs, sdk } from "@pinory/theme-ui";

function AppTabs() {
  const tabs = sdk.apps.tabs().map(tab => ({
    id: tab.id,
    name: tab.name,
    active: tab.active,
    dirty: tab.dirty,
    kind: "app",
    closeLabel: `${sdk.t("close")} ${tab.name}`,
    select: () => sdk.apps.select(tab.id),
    close: () => sdk.apps.close(tab.id),
  }));
  return <WorkspaceTabs tabs={tabs} label="打开的应用" dirtyLabel="有未保存的更改"/>;
}
```

例如只使用手机布局组件：

```jsx
import { PhoneLayout, WorkspacePages } from "@pinory/theme-ui";
import "@pinory/theme-ui/style.css";

new WorkspacePages().start(({ page }) => <PhoneLayout page={page}/>);
```

沿用示例工程的 `index.html`、`frontend.navigation: ["apps"]`、词表及 `src/style.css`。包内样式提供可选控件的基础排版，主题可以覆盖或完全替换。`ThemePage` 不把 `image` 和 `operation` 传给 `sync`；需要时单独用 `sdk.subscribe`，并在使用它的组件卸载时取消订阅。

`PhoneLayout` 默认使用 `Navigation`。传 `navigation={MyToolbar}` 可替换为自己的组件，组件收到 `page`、`current` 和可选的 `launcher`。元栖桌面的 `src/phone.jsx` 就使用自己的底栏。传 `navigation={null}` 不显示底栏。也可以只在自绘页面放置 `<Navigation page={page} current={page.page}/>`，或通过 `launcher` 加入自己的启动按钮。组件不会自动注入其他主题，也不会获得额外权限。

## SDK 1

- `window.pinory.version` 为 `1`。原生主题先订阅并用初始快照画出有尺寸的内容区，再调用一次 `ready()`。不要等图标、会话或布局加载完才报告就绪。用 `ThemePage.start` 时由组件自动调用。
- `snapshot()` 读取当前状态；`subscribe((snapshot, event) => …)` 返回取消订阅函数。`focus`、`show`、`dismiss` 的 `event.id` 是获得焦点、请求显示或收起的区域。`snapshot` 事件用 `event.changes` 标明变化的顶层字段，回调的第一个参数始终是合并后的快照。`watch(["apps","tabs"], callback)` 只订阅指定字段的变化，也返回取消订阅函数。初始值自行读取。
- `snapshot()` 包含 `narrow`、`language`、`mode`、`colors`、`preferences`、`tabs`、`settings`、`sidebar`、`inspector` 等。`inspector` 表示右侧辅助栏是否打开，`inspectorAvailable` 表示其中是否有内容，收起时也会提供。`hasPreviews` 表示工作区还有预览页，`preview` 表示当前选中了预览页。`tabs` 的 `id` 是当前窗口区域名，`app` 才是应用 ID。保存窗口位置用应用 ID，不用临时的窗口 ID。状态由宿主更新，不要直接修改。用户提供的名称用 `textContent` 显示。
- 只在 `frontend.navigation` 声明实际需要的数据，例如 `["agents","sessions"]`。声明不等于授权，未声明的目录为空或不提供。每次操作时，宿主都会重新检查项目、归属、可见记录和权限。
- 一次真实交互只发一条命令，在 `click`、非重复 `keydown`、`pointerup` 或 `change` 回调中直接调用；`input` 和 `pointerover` 只允许调用只读的 `sessions.browse`。不要用定时器、模拟点击或启动时自动操作。表单不要提交或跳转，显式处理按钮和回车。
- 命令返回 `false` 时没有发出，不会收到回执；`true` 仅表示已发送。`subscribe` 收到的 `operation` 包含 `command`、`id`、`ok`、`cancelled`。例如 `apps.open` 对应 `app`、`sessions.open` 对应 `sessions.open`。同一操作完成前避免重复提交；被拒绝时保留输入，用户取消时不报错。是否真的关闭、切换以新快照为准。
- `image("assets/logo.png")` 返回 `frontend.images` 中声明的图片地址。`image("icon:" + app.id)` 按需请求图标，未到达时使用占位图，收到 `image` 事件后重绘。不要把临时地址写入数据。

### 用数据和操作自绘

以下接口都在 `window.pinory` 上。可以不用 React，也不必采用官方组件。ID 从当前快照获取，不要根据名称、路径或其他 ID 拼接。

| 声明 | 数据和操作 |
| --- | --- |
| `apps` | `apps.list()`、`open(id)`、`pin(id)`、`reorder(id,target)` 使用应用 ID。`launcher()` 返回列表样式、展开状态、筛选、忙碌和错误类别。`view("list" \| "icons")`、`expand(bool)`、`showAll(bool)`、`errors()` 控制共享列表。用 `tabs()` 返回的窗口 ID 调用 `select(id)`、`close(id)`、`action(id,action)`，只显示 `tab.actions` 允许的操作。 |
| `projects` | `projects.list()`、`select(id)`，先看 `selectable`。加上 `management` 可用 `create(name)`、`fromFolder()`、`rename(id,name)`、`remove(id)`。路径输入和删除时是否保留数据由宿主处理。 |
| `agents` | `agents.list()`、`select(id)` 包含助手和 Bot。加上 `management` 可用 `create(name,description)`、`rename(id,name)`、`remove(id)`、`createBot(id,budget?)`、`restore(id)`。根据 `removal` 区分删除、归档、移除快捷方式。 |
| `sessions` | `sessions.list()` 返回当前助手最多 100 条会话摘要，`select(id)` 打开、`create()` 新建。同时声明 `agents` 后，可用 `browse(owner,query?)` 浏览另一位助手的 `directory()`，不切换助手。`previous()`、`more()` 每页最多 50 条，`open(owner,id)` 打开、`create(owner)` 新建、`collapse(owner,id)` 折叠或展开，关闭目录时调用 `release()`。 |
| `directory` | `directory.state()` 读取当前侧栏数据。声明 `sessions` 后可读取会话列表，用 `directory.append()` 加载可用的下一页、用 `directory.collapseSession(id)` 折叠或展开分支。加上 `management` 可用 `directory.pinSession(id,pinned)`。声明 `agents` 可用 `directory.selectAgent(id)`，声明 `projects` 可读取当前项目名称，声明 `apps` 可读取应用列表。 |
| `management` | 和对应的数据声明一起用。`snapshot.management` 提供创建权限、已归档 Bot 和预算范围。逐项检查可用操作。浏览目录中的 `sessions.pin(owner,id,bool)`、`rename(owner,id,name)`、`remove(owner,id)` 也需要此声明。不能任意写入。 |
| `models` | `models.list()`、`select(id)`，用 `tools()` 获取工具模型状态，`manage(kind?)` 打开宿主设置。不提供密钥。 |
| `capabilities` | `capabilities.browse()` 按需读取当前助手可选的技能和能力。`directory()` 提供 `loading`、`failed`、`items`。`toggle(id)` 只改变选择，不发送消息。`release()` 释放订阅，不取消已选项。不提供工具定义和实现路径。 |
| `chat` | `chat.status()` 提供生成和上传状态、计划进度、用量、思考等级、分支结构和变更计数。可调用 `thinking(id)`、`branch(id,summarize?)`、`action(name)`。操作名：`branches`、`system`、`transfer`、`fork`、`compact`、`cancelBranch`、`stop`、`pruning`、`review`、`earlier`、`latest`、`file`、`image`。文件选择和确认弹窗由宿主负责。Bot 对话保留自己的控件。 |
| `panels` | `panels.list()`、`select(id)`，对可关闭项调用 `close(id)`。要显示预览项还要声明 `previews`。 |
| `previews` | `previews.list()`、`select(id)`、`close(id)`、`retry(id)`、`move(id,"workspace" \| "auxiliary")`。提供名称和加载状态，不提供文件内容和路径。 |
| `system` | `system.status()`、`image("brand")`、`system.refresh()`、`system.homeScreen()`、`system.approvals()`。最后一项只能打开宿主审批面板，不能同意授权。 |
| `processes` | 声明此范围后可读取 `snapshot.processes`，并调用 `processes.state()`、`open(presentation?)`、`close()`、`toggle(id)`、`stop(id)`、`next()` 和 `first()`。`open()` 为主题自绘界面启动采样；`open("host")` 请求宿主在其他工作区表面之上显示通用任务管理器。关闭或浏览器页面隐藏后停止采样。宿主会将每次请求限定在当前项目，并重新验证停止句柄。 |
| 无需声明 | `settings.pages()`、`settings.status()`、`settings.open(id)`、`settings.close()`、`views.show(id)`、`views.close(id)`。 |

`snapshot.processes` 提供管理器状态、进程行、资源采样和展开的分组 ID，不提供主机路径或原始进程句柄。主题可以调用 `open()` 后用数据自绘，也可以选用 `ProjectProcessManagerControl`。默认 `presentation="host"` 能让面板盖过宿主表面，并采用当前主题调色板。`presentation="theme"` 会在主题画面里显示共享面板，使用主题 CSS，但仍可能被宿主表面盖住。要完全自定义面板，可直接使用任务数据和操作。宿主不会把主题 iframe 中任意 CSS 加载到宿主页面。

```jsx
import { ProjectProcessManagerControl, sdk } from "@pinory/theme-ui";

function ProcessManagerButton({ page }) {
  return <ProjectProcessManagerControl sdk={sdk} state={page.snapshot.processes}
    sessionId={page.snapshot.sessions.find(item => item.active)?.id}
    className="process-manager-trigger" presentation="host" />;
}
```

自绘侧栏时声明 `directory` 和所需的数据权限，订阅 `snapshot.directoryControls`，也可用 `directory.state()` 读取。数据不包含项目路径、编辑草稿或原始报错。复用 React 控件时，把快照交给 `directoryControls`，从返回值中取需要的 `sidebar`、`agents`、`conversations` 或 `apps` 属性。布局和交互由主题决定。也可以使用 `directory` 挂载区直接显示完整的宿主侧栏。

内置主题的行内表单使用 `directory.menu(section)`、`directory.dismiss()` 和 `directory.editSession(id,action)`。仅在相应的 `canOpenAgentMenu`、`canOpenProjectMenu`、`canRename` 或 `canDelete` 为真时显示入口。行内表单目前仅供内置主题使用，其他主题可调用上表的 `projects`、`agents`、`sessions` 管理操作。

`sessions.directory()` 与当前侧栏不同，它返回一次浏览请求的结果，不切换助手也能查看其他助手的会话。声明 `agents` 和 `sessions` 后，只渲染正在浏览的助手和当前搜索词的结果。`renderList`、`showRetry` 和几个控件由主题提供；改为浏览另一位助手时先释放之前的目录。完整导航见[卡片示例](examples/workspace-themes/cards.zip)。

```js
const p = window.pinory;
const owner = assistant.id;
function render({ directory: d }) {
  if (d?.owner !== owner || d.query !== search.value.trim()) return;
  if (d.failed) showRetry();
  else renderList(d.items, d.loading);
}
function browse() {
  if (!p.sessions.browse(owner, search.value)) showRetry();
}
const stop = p.watch(["directory"], render);
const feedback = p.subscribe((_, e) => {
  if (e.type === "operation" && e.command === "sessions.browse" && e.id === owner && !e.ok) showRetry();
});
render(p.snapshot());
assistantButton.onclick = search.oninput = retryButton.onclick = browse;
closeButton.onclick = () => { stop(); feedback(); p.sessions.release(); };
```

### 放置宿主组件

给有实际宽高的空元素设置 `data-pinory-view`，或调用 `p.views.mount(id, element, layer)`，返回值用于解除挂载。SDK 跟踪位置、大小和滚动，动画中如有需要可调用 `p.views.layout()`。同一时刻每个区域只能显示一次。

| 区域 | 内容 |
| --- | --- |
| `directory`、`conversation`、`inspector` | 项目和会话目录、对话、辅助面板 |
| `directory-backdrop`、`inspector-backdrop` | 侧栏弹出时可选的遮罩，点击会关闭对应侧栏。遮罩放在主内容之上，侧栏放在遮罩之上，工具栏不被遮罩覆盖。 |
| `conversation-content` | 完整对话，不显示工作台的侧栏开关。目录和辅助面板的入口由主题自己画。 |
| `conversation-body` | 不显示助手顶栏。主题通过 `chat` 自绘顶栏，保留宿主输入区和工具栏。 |
| `conversation-tools`、`conversation-history`、`conversation-composer` | 分别摆放会话操作、可滚动消息、输入和发送区。选择这组就不要同时挂载整块对话。给输入区预留能容纳附件和发送状态的高度，窄屏也一样。 |
| `conversation-details`、`conversation-editor` | 分别替代 `conversation-tools` 和 `conversation-composer`。保留详情面板和真实编辑器，顶栏及输入工具栏都由主题绘制。语音、发送和排队发送仍在编辑器内。 |
| `applications-content`、`inspector-content` | 不带宿主标签栏的应用区、辅助区。用 `apps`、`panels` 和 `previews` 自己画导航。 |
| `applications` | 整个应用区，包括标签页和预览 |
| `tabs` | 可选的应用、预览和设置标签栏，不包含开关侧栏的按钮，由主题自己提供导航。此时 `applications` 只显示内容。通过 `show` 事件切换到对应区域；`snapshot.companion` 表示是否展开右侧会话。`views.close("conversation")` 只收起会话栏，不会结束会话。 |
| `tab.id`、`"controls:" + tab.id` | 单个 App 和它的宿主操作按钮。使用独立窗口时不再显示整组应用区 |
| `settings`、`settings-content` | 二选一：完整设置页，或不带分类导航的表单、校验和保存操作。当前分类由导航的选中项标明，表单内不重复显示分类标题。 |

自绘设置导航时，用 `p.settings.pages()` 取得分类，用户点击时调用 `p.settings.open(id)`。使用返回的 ID，例如模型是 `modelManager`，扩展是 `skillManager`。每一项还包含标题 `label`、选中状态 `active`、未保存标记 `dirty`、待审批数量 `pending`。`snapshot.settingsNavigation.busy` 为真时禁用切换。主题可用自己的词表替换标题。切换仍走 Pinory 的未保存确认。

安装的主题可在主题、打开方式、项目存储页使用 `settings-content`；区域至少为 200 × 160 CSS 像素，须完全位于页面内且未被遮挡，否则 Pinory 显示完整的设置页。账户、模型、扩展、权限等页面始终由宿主接管。登录和授权确认不交给主题。

移动或隐藏对话区域不会重建消息列表，也不会丢掉草稿。SDK 不提供消息正文、输入内容、附件或设置表单数据。沉浸式及受限应用仍由宿主控制呈现。

`hasPreviews` 为真时使用 `applications` 或自绘标签的 `applications-content`，不要同时放单个应用窗口。`views.close("applications")` 只关闭当前预览或活动应用，未保存时仍需确认。手机全屏应用由宿主接管整页。主题同时放置 `inspector-backdrop` 和用户打开的对话或辅助面板，即可请求右侧抽屉。宿主只采用面板宽度，保留下方的应用，负责遮罩和关闭操作。没有合适的抽屉时面板铺满整页，返回应用时继续使用原来的实例。

浮窗外框加 `data-pinory-cover`，用 `data-pinory-layer` 指定层级。例如窗口外框为 10，内容为 11，弹出菜单为 20。高层遮挡区会裁去下方的真实内容。同步设置自己的 CSS 层级。包括遮挡区在内最多同时显示 96 个区域。隐藏窗口不等于关闭应用。

### 外观、语言和布局

`palettes` 的第一项为默认配色，`customization` 可开放底色和壁纸，`wide`、`narrow` 可分别设 `wallpaper`、`layoutOptions`。脚本读取 `preferences.layout?.wide` 或 `preferences.layout?.narrow` 自己应用排版；CSS 变量名是配色键前加 `--`，如 `var(--accent)`。壁纸由宿主显示，想露出壁纸就让相应区域透明。

多语言主题声明 `"localization":{"defaultLanguage":"en"}`，在 `locales/en.json` 放完整键值表，`locales/zh-CN.json`、`locales/de.json` 等只补译文。清单用 `{"$text":"name"}`，脚本用 `p.t("name")`。默认跟随 Pinory，也可在主题设置中独立选择。逐键查找所选语言、上级语言、英语、主题默认语言。主题词表不替换[宿主或应用的词库](interface-language.zh-CN.md)。

把要保存的布局键列在 `frontend.state`，如 `["divider"]`。用 `p.state.get("divider")` 读取，等 `snapshot.writable` 为真后，在拖动结束时调用 `p.state.set("divider", 42)`；传 `undefined` 删除。不要每帧保存。`snapshot.error` 表示读写失败。最多声明 32 个键，布局为不超过 64 KiB、深度不超过 8 的 JSON。不要存放凭据或业务数据。

连续调整时，Pinory 按键合并保存。同一个键用新值整体替换旧值，不会逐个合并对象里的字段。需要分别调整的控件建议使用不同的键。读写失败时 Pinory 会短暂显示提示。

## 三层目录和选择范围

| 层 | 主题目录 | 主题数据目录 |
| --- | --- | --- |
| 系统 | `resources/themes/<id>/` | `resources/.pi/data/theme.<id>/` |
| 全局 | `<PINORY_HOME>/.pi/themes/<id>/` | `<PINORY_HOME>/.pi/data/theme.<id>/` |
| 项目 | `<项目>/.pi/themes/<id>/` | `<项目>/.pi/data/theme.<id>/` |

一个目录就是一个主题。安装位置和使用范围是两件事。安装不会把程序存进账号数据库，也不会让所有项目自动换主题。

默认主题记住手动调整的分栏宽度。元栖桌面记住右侧停放宽度、图标排列和最近 64 个手动移动或缩放过的窗口位置、大小。重新打开应用时按当前屏幕调整，不会因为保存了布局就自动启动应用。

- 个人部署默认跟随全局。本机所有者在隔离项目中也可以把主题和偏好保存到全局。接入账号系统后，隔离项目只保存到当前项目，不显示范围选择；有本机完整访问权限的项目仍可跟随并保存全局设置。仅登录在线服务不算接入账号系统。
- 只有系统内置和全局安装的主题能共用。仅安装在项目里的主题必须选择「本项目独立」，不会因为选用而被放进全局目录。切回跟随全局仅清除当前项目的独立选择及对应偏好，不遍历其他项目，不删除布局。安装或卸载全局主题包需要当前工作区有本机完整访问权限，无需账号系统管理员身份。
- 配色、壁纸和语言按所选范围写入 `preferences.json`。布局只写入当前项目的 `state.json`；项目没有布局时，依次读取同来源的全局和系统数据。
- 先切换到其他主题再卸载。损坏的目录可能包含未完成的作品，请先检查原件。更新同一个商城商品时保持主题 ID 不变。

## 打包和恢复

开发源码包已自动打包和校验。原生主题或自备构建工具的工程，在已安装开发依赖的 Pinory 源码目录运行：

```sh
node scripts/package-theme.mjs ./my-desk ./my-desk.zip
node scripts/validate-workspace-theme.mjs ./my-desk.zip
```

输出路径必须是新文件。打包器只收集清单、语言文件和声明的资源，随后按安装规则复验。`theme.json` 在 ZIP 根目录，最多 48 KiB。网页和图片每个最多 4 MiB，合计最多 8 MiB。`assets/` 下使用静态 PNG，最长边 4096 像素，总像素不超过 8,388,608；`previews.wide`、`previews.narrow` 各不超过 384 KiB、最长边 1280。最多 16 份词表，每份 32 KiB、160 个键。上架时从扩展商城的“我的发布”选择已安装的主题，填写独立的发行版本。

主题脚本在隔离页面里执行，不能直接访问宿主 DOM、后台接口、站外资源或用户文件。登录、授权确认和恢复由宿主处理。沙箱不是对作者意图的担保；只安装可信来源，不在主题自绘的表单里输入密码。脚本异常、启动超时或布局无效时，宿主会尝试回退。如果内置主题也无法加载，备用工作台仍能打开会话和设置。临时加载失败后，连接恢复时会重试主题，无需刷新网页。若仍进不了工作台，打开当前 Pinory 地址下的 `/safe-mode`，恢复默认主题。
