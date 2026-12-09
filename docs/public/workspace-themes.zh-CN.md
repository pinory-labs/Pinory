# 工作区主题

[English](workspace-themes.md) · **简体中文**

工作区主题是一个可独立安装的 ZIP 包。符合本页规范的包可以直接安装，不需要修改 Pinory、登记主题名称或编写扩展。主题可以决定工作区有哪些页面、项目和会话放在哪、入口显示成列表还是卡片，以及点击后留在原页还是进入详情。Pinory 提供当前账号有权使用的数据和控件，并负责执行业务操作。切换主题不会更改项目文件、会话、应用数据或后台任务。

「pinory默认」在宽屏沿用三栏结构，在窄屏使用独立手机布局。它和「元栖桌面」都是内置主题，无需安装，都提供「浅丁香」「深暮紫」「雾蓝晨光」「莓夜微光」四套配色。元栖桌面另外提供四张壁纸，也可以关闭壁纸。在「设置 → 主题」可调整桌面图标大小与排列间距。

元栖桌面在宽屏底部的「应用」列出当前项目的所有可用应用。鼠标移到应用上，或用键盘将焦点移到应用上，即可看到右上角的图钉；触屏上可直接点击图钉。桌面只显示已固定的应用，点击即可打开，也可以拖到桌面的空白处，摆放时会避开其他图标和桌面控件。用键盘操作时，聚焦图标后按 Alt + 方向键开始移动，再用方向键调整，按 Enter 保存或 Esc 取消。首次摆放从上往下排，超出画布时可横向滚动。同一项目与默认主题共用一份常用应用名单，摆放位置由元栖桌面单独保存。

配色、壁纸和排版选择立即生效。Pinory 按账号、浏览器和主题保存这些外观选择，换回该主题时会恢复之前的设置。「重置此主题自定义」只重置当前主题的外观选择。图标位置等由主题声明的数据保存在当前项目，同一项目使用同一个主题时共用一份。主题不能直接访问 `.pi/data` 或自行存取文件；导出主题包不会包含这些设置。

点击左侧 Agent 或 Bot 可查看职责、选择历史会话或创建新会话。会话行可直接固定、改名和删除。桌面右上角的最近会话按当前 Agent 或 Bot 显示，点击即可续聊。

打开会话会自动展开右侧辅助栏。拖动辅助栏内侧边缘可以调节宽度，也可以聚焦边缘后用左右方向键调节。点「弹出为窗口」可将会话移到独立窗口，若辅助栏是为会话临时打开的，会自动收起。浮动窗口支持移动、缩放和重叠，也可从标题栏或拖到右侧边缘重新移入辅助栏。底部任务栏可恢复或最小化窗口，也可以手动打开辅助栏。

这些停靠规则由主题包声明，在浏览器中执行。浏览器移动同一份会话视图，后端的会话和消息不因停靠而改变。

元栖桌面的手机底栏有「会话列表」和「设置」，可以横向滑动并直接打开常用应用。要查看或固定其他应用，打开「会话列表」，在侧栏的「常用应用」里点「全部」。打开 App 后，用「当前对话」切到当前会话，用「关闭」离开 App。

## 请 AI 制作

把本页、[JSON Schema](schemas/workspace-theme-v3.schema.json) 和一个示例交给 AI。想直接复用系统组件，从[清爽工作台](examples/workspace-themes/workbench.zip)开始；想自行排布并设计交互，参考[原野卡片](examples/workspace-themes/cards.zip)。[河畔桌面](examples/workspace-themes/desktop.zip)展示如何混用两种方式。也可直接阅读[工作台清单](examples/workspace-themes/workbench.json)、[卡片主题清单](examples/workspace-themes/cards.json)和[桌面清单](examples/workspace-themes/desktop.json)。

> 按 Pinory 工作区主题 v3 规范做一个 ZIP。宽屏首页上面放应用横列，下面把项目菜单和最近会话卡片并排。选项目后保留首页和菜单，选会话后打开独立对话页。再设计一页，把 App 放左边、对话放右边。没有窄屏方案就使用系统默认。壁纸可省略。给主题取一个新 `id`，ZIP 根目录放 `theme.json`，只打包它引用的资源。交付可直接安装的 ZIP。

如果拿到 Pinory 源码并已安装依赖，可以在源码根目录运行 `node scripts/validate-workspace-theme.mjs "./my-theme.zip"`。它使用和安装相同的包校验，只读 ZIP，不改变正在使用的主题。普通用户直接在设置里安装即可；如果包无效，安装提示会指出清单字段或资源，发给 AI 修正即可。

## v3 主题包规范

ZIP 根目录直接放 `theme.json`，用它声明宽屏、窄屏、布局和用到的文件。壁纸和预览图放在 `assets/`，界面样式放在 `styles/`，都使用相对于 ZIP 根目录的路径。这些资源都可省略。

```text
river-desktop.zip
├── theme.json
├── styles/
│   └── river.css
└── assets/
    ├── river-wide.png
    └── river-phone.png
```

`theme.json` 为 UTF-8，限 48 KiB。`format` 固定为 `pinory-workspace-theme`，`schemaVersion` 固定为 `3`，用于标明 Pinory 要按哪套规则读包；它与商城里的发行版本（例如 `1.2.0`）独立。`id` 是以小写字母开头、最长 48 字符且只用小写字母、数字和连字符的标识；`name` 可填纯文本（最长 48 字符）或下面的译文引用。给同一个主题发布新版时保留 `id`。清单未定义的字段会被拒绝。

`wide`（宽屏）和 `narrow`（窄屏，视口宽度 ≤ 980 CSS 像素）至少提供一份。只提供 `wide`，手机就沿用系统默认手机布局和配色，不加载主题壁纸、快捷入口或颜色；只提供 `narrow`，宽屏仍用系统默认三栏和配色。屏幕尺寸变化时自动选择，无需重新安装或启用。

| 字段 | 取值和效果 |
| --- | --- |
| `wide.layout`、`narrow.layout` | 声明屏幕版本时必填。`{}` 使用标准分栏，`directory` 可以重排目录分区，`grid` 可以自定网格页面，`windows` 可以在宽屏使用浮动窗口。`grid` 和 `windows` 不同时使用。 |
| `wide.density` | `standard` 或 `compact`，控制宽屏会话列表密度，默认为 `standard`。 |
| `wide.regions` | 可选。`top`、`bottom` 分别放在宽屏顶部和底部，每处按顺序放 1 到 8 个业务块或容器。 |
| `narrow.regions` | 可选。用相同规则独立设计手机和平板窄屏。省略时用标准窄屏导航。 |
| `wide.ui`、`narrow.ui` | 主题自组装界面。每份含 `looks`（命名样式）和 `panels`（界面树）。宽屏用于助手栏、会话目录和任务栏等，窄屏可设计桌面版完全不同的底栏。 |
| `wide.layoutOptions`、`narrow.layoutOptions` | 可选。对当前屏幕声明可在设置中选择的排版选项，例如图标大小、列表间距、卡片列数。 |
| `previews` | 可选。`wide`、`narrow` 分别对应已声明布局的实际界面截图或裁切图，用于主题卡片。每张为包内静态 PNG，限 384 KiB，边长不超过 1280 像素。没有预览也可以安装。 |
| `wide.wallpaper`、`narrow.wallpaper` | 可选。为宽屏和窄屏分别指定同包的静态 PNG，比如 `assets/river-phone.png`。可共用同一张图；不填的一侧使用布局默认背景。壁纸铺满宿主工作区，不改变 App 内部页面。 |
| `wide.stylesheet`、`narrow.stylesheet` | 可选。分别引用包内样式，例如 `styles/river.css`。样式文件只影响当前使用的屏幕版本，也可由两侧共用。 |
| `palettes` | 可选，声明 1–12 套配色，首项为默认。每项填写唯一 `id`、`name`、`mode`（`light` 或 `dark`），可用 `colors` 提供共用颜色，以 `wide` / `narrow` 覆盖当前屏幕。支持 `canvas`、`surface`、`text`、`accent`，以及边框、悬停和侧栏等语义颜色（完整字段见 [主题 Schema](schemas/workspace-theme-v3.schema.json)）。颜色值为六位十六进制颜色，省略的颜色沿用该 `mode` 的默认值。 |
| `customization` | 可选。`backgroundColor: true` 允许用户设置工作区背景色；`wallpapers` 列出 0–12 个包内静态 PNG 选项，每项填写唯一 `id`、`name` 和 `asset`。声明 `wallpapers` 后也允许关闭壁纸。自定义选项只作用于主题提供的屏幕版本。 |
| `localization` | 可选。使用静态词表为同一个主题提供多语言。只允许在规范声明的文本位置引用译文。 |

主题名称、配色和排版选项名称、页面和区块标题，以及视图中的文字、控件标签、分页文字和键盘操作说明，可以写成 `{"$text":"title"}`：

```json
{
  "name": {"$text": "title"},
  "localization": {
    "defaultLanguage": "zh-CN",
    "catalogs": {
      "zh-CN": {"title": "清爽工作台"},
      "en": {"title": "Quiet Workbench"}
    }
  }
}
```

固定名称也可以直接写字符串。词表最多 16 种语言，每个最多 160 条纯文本，每条最多 100 字符；使用规范的语言标签和 1–48 字符的键，键以小写字母开头，可用数字、连字符和点。其他语言可以缺少部分键，但每个键必须在默认词表中定义。切换「界面语言」时，逐条选择对应语言、上级语言、最后回退到默认词表；主题 ID、数据字段、匹配条件、业务操作及资源路径始终保持原值。译文作为纯文本显示，不执行脚本，也不请求网络或使用模型。可安装示例见[清爽工作台](examples/workspace-themes/workbench.zip)。

`layoutOptions` 每端可声明 1–6 组。每组有 `id`、`name` 和 2–6 个 `choices`，首项为默认。每个选项有 `id`、`name`，可用 `looks` 修改本端已有样式的尺寸、间距、列数、对齐等排版属性。例如用 `{"id":"large","name":"大","looks":{"shortcut-icon":{"iconSize":44}}}` 放大指定图标。多个选项组修改同一属性时，后声明的组优先。设置只保存选项 ID，不能借此增加数据集、业务动作、任意 CSS 或脚本。

每块通过 `block` 指定内容：

| 块 | 用途 |
| --- | --- |
| `project`、`chat`、`settings`、`changes` | 打开工作目录、当前对话、设置或文件改动面板。 |
| `projects`、`agents`、`sessions`、`apps` | 列出当前账号的项目、Agent 与 Bot、当前 Agent 或 Bot 的会话、应用。应用默认列出已固定的项，可用 `source: "available"` 列出当前项目的应用。 |
| `activity` | 打开当前项目的活动菜单。 |
| `link` | 跳转到同一屏幕版本的自定义页面，填写 `label` 和 `page`。 |
| `back` | 在网格页面或栏位内放返回按钮，有上一页时显示。 |

列表块需要 `display`：`menu`（点开菜单）、`inline`（横向按钮）、`list`（竖排列表）、`cards`（自动换行的卡片）、`rail`（可横向滚动的卡片）。可设置 `title`，以及 `limit`（1–12，默认 6）。卡片支持按方向键移动焦点，并保留 Tab/Enter 操作。`onSelect.menu` 决定菜单点击后 `keep`（保留）或 `close`（默认收起）。在 `grid` 布局中，可用 `onSelect.stay: true` 选中后留在原页，或用 `onSelect.page` 指定承接该业务视图的页面，两者只能选其一。未指定时由宿主在当前页展示可用视图，或带到第一个放有该视图的页面。

`container` 可用 `row` 横排或 `column` 竖排，把 1 到 3 个快捷块放在 `children` 中。容器最多嵌套两层，适合把同类入口聚在一起。比如手机底部要并排放一组竖排的快捷入口和一个活动菜单，可写成：

```json
{
  "bottom": [
    { "container": "column", "children": [{ "block": "project" }, { "block": "changes" }] },
    { "block": "activity" }
  ]
}
```

### 自定义页面与栏位

使用 `layout.grid.initial` 指定首页，`layout.grid.pages` 定义 1–12 个页面。每页提供 `id`、`name`、`columns`、`rows` 和 `cells`，可用 `gap` 设置 0–32 像素的格子间距、`inset` 设置 0–48 像素的页面边距。行、列各可有 1–8 条轨道，轨道写 `"auto"`、`{"weight": 2}`（按 1–12 的权重分配剩余空间），或 `{"pixels": 260}`（32–560 像素的宽度或高度上限）。

每页最多 16 个格子，`column` / `row` 从 1 起算；`columns` / `rows` 可以跨列或跨行，默认为 1。格子不得重叠或超出范围。格子可以放 `content`（快捷块及容器，可加 `title`），也可以放一个 `surface`（下面的宿主视图）。同一个宿主视图在一页只放一次，可以出现在多个页面的不同位置：

| `surface` | 宿主视图 |
| --- | --- |
| `directory` | 完整的工作目录，支持项目、Agent/Bot、会话和应用管理。可用 `sections` 改变内部顺序，并在任意两节之间插入 `{"content": [...]}`。原生分区 `toolbar`、`projects`、`sessions`、`apps`、`settings` 各放一次，写为 `{"section": "apps"}`。 |
| `conversation` | 当前 Agent 或 Bot 的对话与输入。 |
| `applications` | 当前打开的 App 和应用标签。 |
| `inspector` | 文件改动与扩展面板。 |
| `settings` | 设置。 |

每个屏幕版本声明网格时，五种宿主视图在该版本至少出现一次。页面入口由主题自己摆放：可以使用 `link`、能打开对应视图的快捷块，或列表的 `onSelect.page`。后者必须指向包含对应视图的页面。主题也可以在格子或导航区放 `back` 返回上一页；界面换页不会关闭 App 或丢掉草稿。单独为手机设计页面时，可使用一列并让应用或会话占整页。完整示例见[卡片主题清单](examples/workspace-themes/cards.json)。

### 目录、窗口和交互

使用标准分栏时，`layout.directory` 用同样的 `{"section": "…"}` 和 `{"content": [...]}` 组合目录。它可以重排目录内部入口并插入其他数据块。如果要改变页面内视图的位置，使用 `layout.grid`。

宽屏 `layout.windows: true` 把对话、设置和 App 放到浮动窗口中。用 `ui.panels.window` 排布标题、窗口按钮和 App 菜单；省略则用完整的系统标题栏。再用 `layout.chrome` 选择画布上的部件：

| `view` | 选项 |
| --- | --- |
| `status` | 通过 `ui.panels.status` 显示项目概况。 |
| `shortcuts` | `items` 提供 `project`、`chat`、`settings`、`pinned-apps` 中的快捷方式，实际排版由 `ui.panels.shortcuts` 决定。设置 `avoid` 可让自由摆放覆盖桌面，并按控件的实际范围避开所选区域：`agents`（助手栏）、`tasks`（任务栏）和 `canvas`（桌面控件）。 |
| `agents` | `edge` 选 `start` 或 `end`，决定 Agent/Bot 栏位置；`panel` 选 `start`、`end` 或 `inline`，决定二级会话目录位置。 |
| `tasks` | `display` 选 `floating` 或 `bar`；`items` 按展示顺序选 `applications`、`conversation`、`settings`、`windows`、`inspector`、`approvals`。须有应用、设置和已打开窗口的入口；没有 `agents` 时须有 `conversation`。 |
| `dock` | `edge` 选 `start` 或 `end`，`target: "conversation"` 将对话移入停靠区。`resizable: true` 提供拖动和键盘调宽度。任务栏须有 `inspector`，也须提供拖放以外的窗口停靠按钮。 |

浮动窗口主题也可以用 `layout.canvas` 摆放业务块。写法和网格页面相同：提供 `columns`、`rows`、`cells`，可加 `gap`、`inset`。画布不需要页面 `id` 或 `name`，每格放 `content`，可加 `title`；对话、设置和 App 由窗口管理，不再在画布格子中声明 `surface`。例如把项目列表放在顶行右格：

```json
{
  "columns": [{ "weight": 1 }, { "pixels": 260 }],
  "rows": [{ "pixels": 160 }, { "weight": 1 }],
  "inset": 24,
  "cells": [
    { "column": 2, "row": 1, "title": "项目速览", "content": [{ "block": "projects", "display": "list" }] }
  ]
}
```

`layout.interactions` 按顺序匹配规则，每个事件执行第一条条件成立的规则；`when` 写为 `{"fact": "front", "is": true}`，省略代表无条件。有关联入口的事件应在最后提供一条无条件规则，`session.opened` 可省略。

| `event` | 条件字段 | `then` 中可用的动作 |
| --- | --- | --- |
| `agent.select` | `expanded`（是否已经展开所点条目） | `directory.show`、`directory.hide`、`conversation.open` |
| `session.opened` | 无 | `directory.hide` 收起目录。若声明了 `dock`，也可用 `view.dock` 在打开或新建会话时展开辅助栏并显示对话。 |
| `task.activate` | `front`（是否是当前置前视图） | `view.focus` 或 `view.minimize`；未置前时必须能打开或恢复。 |
| `window.drop` | 无 | `view.dock`；拖放和按钮共用。 |
| `dock.release` | `manually-opened`（辅助栏是否曾由用户打开） | `view.undock`，可加 `dock.keep` 或 `dock.hide`。 |

例如，`{"event":"task.activate","when":{"fact":"front","is":true},"then":["view.minimize"]}` 加一条 `view.focus` 的无条件规则，可让当前窗口最小化。只写 `view.focus` 规则，则每次都聚焦。完整结构见[河畔桌面清单](examples/workspace-themes/desktop.json)。

### 组装按钮、列表与菜单

`ui.panels` 中每个面板填写 `label`、`children`，可引用 `ui.looks` 中的 `look`。声明了浮动窗口部件就要提供对应面板；包校验还会检查必要入口是否可达。

| 面板 | 可绑定的数据及动作 |
| --- | --- |
| `rail` | `entries`：Agent 和 Bot 的名称、职责、类型、当前或展开状态；对记录执行 `open`。`project-management` 插槽可摆放项目切换与管理入口。 |
| `project` | `entries`：切换项目和管理助手两个入口，`type` 分别为 `project`、`manage`。 |
| `directory` | 当前助手信息和 `sessions`。可用 `open` 打开历史、`new-session` 新建、`pin` 固定或取消、`load-more` 加载更多、`retry` 重试或 `dismiss` 收起。`rename` 和 `delete` 打开当前行的编辑状态。用 `editing` 切换行视图，并用 `session-editor` 插槽放置宿主的输入或删除确认。 |
| `auxiliary` | 辅助栏标题与 `tabs` 数据。标签的 `type` 为 `chat`、`review` 或 `extension`，使用 `open` 切换。`dismiss` 隐藏辅助栏，`undock` 弹出已停靠的会话。 |
| `recent` | 会话块声明 `{"block":"sessions","display":"custom"}` 后使用此面板。`sessions` 提供标题、时间、当前状态和图标，使用 `open` 打开。画布或网格的内容格可用 `frame: "none"` 让面板自行绘制外框。 |
| `tasks` | `windows` 提供窗口、设置、对话、辅助栏和待审批入口，按 `kind` 区分；`applications` 提供应用。`open` 分别执行该条记录的打开、最小化、恢复或面板操作。 |
| `shortcuts`、`status` | `shortcuts` 提供可打开的快捷方式；`status` 的当前记录含项目名。 |
| `bottom` | `navigation` 提供 `directory`、`settings`、`close`、`chat`；`shortcuts` 和 `applications` 分别提供常用和所有应用。`visibility: "standalone"`（默认）用于已安装 Web App，`"always"` 还在窄屏浏览器显示。不能与同一版本的网格、窗口或 `regions.bottom` 重复使用。 |
| `settings` | 可选。`settings` 数据源提供设置分类，`type` 可取 `account`、`agent`、`permissions`、`projectStorage`、`extensions`、`models`、`applications`、`appearance`。用 `name` 显示名称，按需显示 `active`、`dirty` 或待审批的 `pending` 和 `count`。对每一项提供 `open`，可用标签、菜单或分组列表，不要按当前分类数量截断。设置正文、保存和未保存确认由 Pinory 处理。未声明该面板时会显示系统设置导航。 |

`box` 组合子组件；`text`、`icon` 和按钮的 `label` 可使用固定文字或 `{"field":"name"}`。`button` 绑定一个系统动作，`state` 可以用 `active`、`expanded` 或 `both`。`list` 通过 `source` 选择数据集，按 `children` 渲染每条记录；可指定 `filter`、`limit` 和空列表时的 `empty`。`when` 按当前记录决定组件是否显示，例如 `{"field":"type","is":"settings"}`。`menu` 包含 `trigger`（触发按钮内部）、`children`（展开后内容），可指定 `contentLook`、`placement` 和 `align`。菜单内放 `search` 可按记录名称筛选。`slot` 只能在所属面板挂载一次。

### 复用完整组件或自行排版

以下面板都是可选的。省略面板可复用完整的系统版本；也可在主题组装的页面中混用完整工具栏和更小的组件。插槽可加 `look` 设置外层尺寸与对齐。必需组件应始终可达，不重复挂载，也不放进折叠菜单。可自组装的按钮从当前界面提供的记录调用动作；`commands` 的记录用 `type` 区分，按钮通过 `action: "open"` 调用该项，并可直接使用记录的 `icon`、`label` 和 `name`。

| 面板 | 可组合组件和操作 |
| --- | --- |
| `chat` | `chat-history` 和 `chat-composer` 分别是消息区和编辑区，均必需。可放完整的 `chat-toolbar`，或用 `chat-transfer`（导入／导出）、`chat-statistics`（统计）和 `commands` 中的 `directory`、`inspector`、`branches`、`system` 组成自己的工具栏。使用完整工具栏、分支或提示词时须保留 `chat-details`，它显示展开的内容。 |
| `bot-chat` | 保留 `chat-history` 和 `chat-composer`。可以使用完整的 `chat-toolbar`，也可用当前记录的 `name`、`description`、`type`（`internal`／`external`）、`label`（自用／外部 Bot）和 `icon` 自绘标题。自绘时用 `commands` 提供 `directory`、`back`、`settings` 和 `recommend`；宿主只提供当前允许的操作，例如外部 Bot 没有推荐入口。Bot 的邀请、用量提示和设置内部由系统维护。 |
| `composer` | 排布 `composer-input`（编辑器及已选附件）、`composer-submit`（语音及发送、停止）、`composer-tools`（附件等工具），三项均必需。Agent 和 Bot 复用同一排版，各自提供可用工具。主题不能读取草稿或执行发送。 |
| `window` | `window-title` 是完整标题和拖动把手。也可用 `{"node":"handle","gesture":"move","children":[{"node":"text","value":{"field":"name"}}]}` 自绘，当前记录提供标题 `name`、副标题 `description`、`type`（`agent`／`app`／`settings`）、前台状态 `active` 和未保存状态 `dirty`；把手须常驻，子项仅展示。`window-app-controls`、`window-menu` 由当前窗口提供，有则显示。复用 `window-controls`，或用 `commands` 中的 `close`、`minimize`、`maximize` 分开排布；`maximize` 会根据状态切到还原。声明停靠区时还须提供 `dock`。 |
| `sidebar` | `sidebar-toolbar`、`sidebar-projects`、`sidebar-settings` 及 `sidebar-lists` 可按需组合。也可用 `sidebar-sessions` 和 `sidebar-apps` 分开排布两个列表；两种列表写法不要混用。`commands` 支持 `new-session`、`refresh`、`close`（抽屉打开时）。同一分栏版本选 `sidebar` 或 `layout.directory` 之一。 |
| `inspector` | `inspector-content` 是文件审阅或扩展内容。复用 `inspector-tabs`，或通过 `tabs`（`chat`、`review`、`extension`）和 `commands` 中的 `close` 自行编排。「审核」标签始终可选，审核面板默认关闭；选中标签或点击当前改动提示才会打开，关闭后隐藏面板。在同一项目切换会话时保持打开状态，切换项目或登录账号后重置。预览和已打开的审核标签可能带有单独的 `close` 动作；在该标签的列表项中放置 `button` 节点并设 `action: "close"` 即可显示关闭按钮，没有该动作的记录不显示关闭按钮。 |
| `app-navigation` | 分栏或网格中的已打开 App 导航。`windows` 提供 App 名称、图标、`active` 和 `dirty`；行内可执行 `open`、`close`。`commands` 提供 `directory` 和 `inspector`，`app-menu` 是系统提供的 App 菜单。 |

安全审批和凭据界面由 Pinory 独立显示，主题树无法接触。消息渲染、编辑器、设置表单和 App 内部继续由对应组件维护。同一会话停靠或弹出仍是同一个会话视图。

可直接参考[河畔桌面](examples/workspace-themes/desktop.json)用完整窗口按钮组搭配自定义编辑区，或[原野卡片](examples/workspace-themes/cards.json)将 Agent 和 Bot 的会话工具放在消息下方，并自行排布 App 导航和审阅面板。

应用记录的 `icon` 字段使用应用原图标和配色。桌面应用菜单和快捷方式可读取 `pinned`、`pinLabel`，并通过 `pin` 操作固定或取消固定当前应用；宿主保存项目已有的常用应用设置，主题决定按钮放在哪以及怎么呈现。把按钮放在 `box` 内并设置 `reveal: "hover"`，用鼠标时只在移入该组或键盘聚焦时显示，触屏上保持可见。

### 保存主题自己的设置

需要记住项目的界面状态时，在对应屏幕版本的 `ui.state` 声明数据键，例如 `["show-tip", "icon-positions"]`。`state-button` 的 `change` 可为一个键写入字符串、数字、布尔值或 `null`；省略 `value` 会删除该键。组件可用 `whenState: {"key":"show-tip","is":true}` 判断值，也可用 `{"key":"show-tip","exists":false}` 判断该键尚未保存。别用这些条件遮住必需的系统入口。

### 编写主题交互规则

在屏幕版本的 `ui.programs` 声明命名规则，每条有 `args` 和 `body`。规则在浏览器执行，输出 JSON 值。例如用 `{"args":["previous"],"body":["not",["var","previous"]]}` 切换布尔值。把 `state-button.change` 写成 `{"key":"show-tip","program":"toggle-tip"}` 时，宿主只把该键的前值交给规则（缺省为 `null`），并使用结果更新该键。规则输出 `null` 表示保存空值；删除仍使用不提供 `value` 或 `program` 的按钮。

普通 JSON 标量就是字面量，数组表达式形如 `["运算名", 参数…]`。可以在一个主题中用 `call` 复用自己的规则。命名规则最多 32 条、每条最多 8 个参数；集合最多 1024 项。调用不能递归，运算量和结果体积均有限制。

| 运算 | 参数与结果 |
| --- | --- |
| `var`、`get` | 局部名称；或从有限列表/记录按下标或自有键取值，缺失时返回 `null`。 |
| `let`、`call` | 名称、值、使用该名称的表达式；或规则名称及实参。 |
| `if`、`and`、`or`、`not` | 条件选择和布尔运算。`if`、`and`、`or` 仅计算需要的分支。 |
| `eq`、`lt`、`lte` | 比较标量是否严格相等，或比较两个数的大小。 |
| `add`、`sub`、`mul`、`div`、`mod`、`min`、`max`、`floor`、`ceil`、`round` | 有限数值运算。`number` 判断值是不是有限数，`record` 判断值是不是记录。 |
| `list`、`object`、`length`、`range` | 构造列表、空记录、读取列表长度，以及生成从 0 或指定起点开始的有限整数列表。 |
| `map`、`some`、`find` | 列表、绑定每项的名称、表达式。`find` 没找到时返回 `null`。 |
| `reduce` | 列表、初始值、累积值名称、当前项名称、计算新累积值的表达式。 |
| `append`、`set` | 给列表追加值，或按整数下标/文本键更新列表/记录。返回新值。 |

要让重复视图的位置由主题决定，可在有 `label` 的 `list` 加 `scene`，声明 `arrange`、`width`、`height`、`gap`。这个容器不决定网格、初始布局或碰撞。它测量可见区域，把规则算出的位置渲染出来。`look` 中的 `width`、`rowHeight`、`gap` 可覆盖尺寸，供主题自定义选项使用。

| 绑定 | 输入与输出 |
| --- | --- |
| `arrange` | 输入：[视口尺寸、项尺寸与间距、当前主题选定的可见区域、各项的布局键、已保存的值（或空）]。输出：`[[画布宽, 画布高], [[x, y], …]]`，按数据项顺序提供位置。 |
| 可选 `edit.move` | 输入：[候选位置、起始位置、画布尺寸、项尺寸与间距、可见区域、其他项位置]。输出：`[x, y]` 或 `null`（保留原位）。`edit.step` 是键盘步长，`edit.instructions` 是移动说明。 |
| 可选 `edit.commit` | 输入：[`edit.data` 键的前值、当前项的布局键、最终位置]；输出为该键的新值。`edit.data` 必须声明在 `ui.state`。放手或键盘确认后才保存，预览只在本地显示。 |

尺寸、位置使用 CSS 像素，尺寸是 `[宽, 高]`，指标是 `[项宽, 项高, 间距]`，区域是 `[x, y, 宽, 高]`。布局键只用于识别主题内的视图项。画布不能和分页、菜单混用，不能接管搜索等输入或宿主视图。规则不接触聊天输入、输入法、全局按键、宿主 DOM、网络或文件。河畔示例用包内规则让项自由落位；元栖桌面则自行计算横竖格线，并拒绝在占用区域落位。

数据保存在项目的 `.pi/data/theme.<主题ID>/state.json`，每个项目按主题 ID 保存一份，最多 64 KiB。主题只能通过宿主使用声明过的键，没有文件路径、账号标识、网络写入或执行脚本的权限。切换主题、确认覆盖安装、进入安全模式和切回默认主题都保留项目布局。不同商城商品或本地与商城的同 ID 主题不能覆盖彼此，也不能接管对方已写入的项目布局。宿主上没有其他安装在使用这份布局时，移除主题会清理当前账号有权访问的项目中的对应数据。浏览器的主题选择和用于启动恢复的外观设置仍在主题设置中管理。

例如让会话列表入口显示图标和文字：

```json
{
  "node": "list",
  "source": "navigation",
  "filter": { "field": "type", "is": "directory" },
  "children": [{
    "node": "button", "action": "open", "label": "打开会话列表", "state": "expanded",
    "children": [{ "node": "icon", "value": "menu" }, { "node": "text", "value": "会话" }]
  }]
}
```

`looks` 可设横排、竖排或网格、对齐、间距、尺寸、描边、填色、悬停与选中效果。要在卡片角落放一个独立操作，可以给 `box` 设置 `flow: "stack"`，让子元素共用一个格子。例如把打开按钮与图钉按钮作为兄弟节点，图钉样式用 `alignSelf: "start"`、`justifySelf: "end"` 放在右上角。有可用高度约束的图标列表可用 `flow: "column-grid"`、`rowHeight`、`columns` 和 `overflow: "x"` 先纵向填充，再向右续列；`columns` 指可见列数，超出的列可滚动。`iconSize` 可设独立的图标大小，`textHalo` 可为壁纸上的文字加阴影。颜色可使用配色字段名（例如 `surface`、`accentSoft`）或六位、八位十六进制色值。每份屏幕布局最多 96 个命名样式。列表可用 `overflow: "y"` 配合最大高度独立滚动。`limit` 最多 48；带 `paging` 时表示每页条数，否则表示总显示上限。`paging` 填 `previous`、`next` 按钮文案，可用 `look`、`buttonLook` 指定样式。省略 `limit` 时使用数据集提供的记录。完整字段和取值见 [主题 Schema](schemas/workspace-theme-v3.schema.json)。

### 包内样式与资源

样式文件可参考[河畔桌面样式](examples/workspace-themes/river.css)。使用 CSS 的声明写法，但只能指定 Pinory 提供的部件和属性：

| 部件 | 可写属性 | 生效范围 |
| --- | --- | --- |
| `desktop` | `background-color` | 窗口式桌面背景 |
| `window` | `background-color`、`border-color`、`border-radius` | 浮动窗口外框 |
| `titlebar` | `color`、`background-color`、`border-color` | 浮动窗口标题栏 |
| `navigation` | `color`、`background-color`、`border-color` | 当前屏幕版本通过 `regions` 声明的顶部或底部快捷栏 |
| `page` | `background-color` | 自定义页面的画布。 |
| `cell`、`card`、`list` | `color`、`background-color`、`border-color`、`border-radius` | 内容格、卡片按钮与竖排列表按钮。参考[卡片主题样式](examples/workspace-themes/field.css)。 |
| `directory`、`conversation`、`inspector` | `color`、`background-color`、`border-color` | 自定义页面中工作目录、对话和审阅面板。 |

颜色使用六位十六进制，圆角使用 `0px` 到 `32px` 的整数值。`desktop` 的背景色在未设置壁纸时使用；`window` 的背景色适用于窗口框架，不改变 App 的页面内容。样式文件使用 UTF-8，每份最多 4 KiB。Pinory 只读取上述值，不加载任意选择器、脚本、外链、SVG 或字体。

只放清单实际引用的文件。资源路径限 120 字符，文件和目录名用小写字母、数字、连字符、下划线；名称的各段以字母或数字开头和结尾。`assets/` 下允许子目录；`styles/` 里的 `.css` 文件不放子目录。禁止绝对路径、`..`、链接、加密条目和重名文件。壁纸使用静态 PNG，每张限 4 MiB、边长不超过 4096 像素、总像素不超过 8,388,608。包内资源合计限 8 MiB；整个 ZIP 限 8 MiB 加 128 KiB、最多 32 个条目（包括存在的目录条目）。壁纸动画、嵌入色彩配置和压缩文字块会被拒绝。

主题不能提供自己的 HTML、脚本、任意 CSS 或操作权限。目录、对话和 App 使用当前账号的数据；主题不能填入账号、项目、会话或 App 实例 ID，也不能自动发送消息、执行命令或完成审批。App 内页面、登录、权限确认和安全恢复由 Pinory 或 App 自己处理。这些能力范围内的新主题直接交付 ZIP 即可。

## 安装、切换和恢复

在「设置 → 主题」选择「安装主题包」，将 ZIP 加入当前账号的主题库。点主题卡片上的「使用」立即应用到当前浏览器。进入「主题自定义」可调整该主题提供的配色、壁纸和排版。用「下载主题包」可将原主题交给 AI 继续制作。导入同 ID 的本地新版时需要确认覆盖。内置主题的 ID 保留，第三方包须使用自己的 ID。账号主题库最多保留 64 个主题，资源总量限 64 MiB；仍在任一浏览器使用的主题不能移除。损坏或不兼容的包会显示为「无法使用的主题包」，可移除后重新安装。

「设置 → 主题」可隐藏主题提供的快捷栏。要固定会话，在会话列表中用该会话旁的图钉，固定后会置于列表上方。这些偏好按账号和项目保存在当前浏览器，不会写入主题包。

主题打不开时，Pinory 会自动恢复系统默认主题。如果界面白屏且没有自动恢复，在地址栏直接打开同一 Pinory 的 `/safe-mode`。恢复的范围见[启动和运行时](startup-runtime.zh-CN.md#工作区安全模式)。

在桌面主题中，窗口最大化会铺满桌面。支持浏览器全屏的 App 还会在窗口标题栏提供「浏览器全屏」，点击后只显示该 App，可用「退出全屏」或 Esc 返回。

## 发布和更新

打开「扩展商城 → 我的发布」，选择目标商城，在「已安装的扩展」里选标为「工作区主题库」的主题，填写发行版本并提交审核。Pinory 将主题清单、它引用的资源和发行清单一起提交；作者无需手写发行清单。其他账号点「安装到主题库」，再到「设置 → 主题」选择使用。更新已安装的同一商城商品时，点「替换为此版本」并确认。项目布局会保留，已选中该主题的浏览器重新加载主题时使用新版。旧格式的主题包需要按 v3 规范重新制作。

支持[跟随宿主主题](apps.zh-CN.md#可选宿主主题)的 App 会收到当前配色对应的明暗属性和语义颜色；App 自己负责页面内部布局。
