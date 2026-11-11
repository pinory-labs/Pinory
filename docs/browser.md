# 浏览器 App

浏览器是内置 App `pinory-browser`，同时提供界面、59 个 MCP 工具和同名 Skill。Core 不再提供固定浏览器右栏、`/api/browser` 或 `/api/display/ws`。从应用列表打开“浏览器”，即可观看任务、接管操作和管理账号。

## 代码边界

| 内容 | 位置 |
| --- | --- |
| App 清单、工具、账号、Workflow、Skill | `resources/apps/pinory-browser/` |
| App 界面与普通 HTTP / WebSocket 入口 | `resources/apps/pinory-browser/ui/`、`runtime/` |
| 项目 Worker 所有权、授权与显示票据宿主桥 | `app/builtin-apps/browser/` |
| 通用能力授权、执行适配器、App 连接与 SDK | `app/core/` |

浏览器宿主桥需要创建受管进程、使用凭证代理并验证 App 连接，因此随宿主构建，独立于 Core 的通用模块。工具 schema、站点操作、指纹策略、账号与 Workflow 都由 App 包管理。`browser.control` 是浏览器能力标识，`pinory.browser` 是 App 调用宿主桥的 SDK 接口；不保留旧插件入口。

## 会话与界面

每个项目复用一个受管 Browser Worker。MCP 使用普通 App server facade，经 `pinory.browser.call` 转发给项目 Worker；断开 MCP 或关闭 App 界面不会停止浏览器或工作流。关闭界面会释放观看连接与人工接管租约。明确停用或卸载浏览器 App、关闭项目或退出 Pinory 才回收对应 Worker。

画面流的读取连接不占项目任务名额；打开画面和每次键鼠输入都经过项目任务门禁。项目执行边界换代时，已提交的输入先完成，随后旧 Worker 和画面流一起关闭；新环境就绪后由界面重新连接，不会把旧流接到新容器。

浏览器 App 统一处理 CDP 连接故障。只读页面列表 `/json/list` 遇到短暂连接错误时最多请求三次；HTTP 错误响应和无效 JSON 直接失败。单次 HTTP 超时覆盖连接和读取完整响应。连接仍不可用时，工具与 Workflow 记录浏览器运行故障、CDP 接口和受限网络错误码；Workflow 停止，不以步骤重试或 `onError: continue` 重放点击、输入或提交。开发后端默认不监视源码自动重启，避免修改代码时连带关闭项目浏览器。

两个 Agent 或对话可以同时使用浏览器。宿主用真实对话身份区分浏览器会话，因此双方都使用 session=default 也不会冲突；工具返回的会话名仍是调用者自己使用的名字。同一项目内，同一账号 Profile 的并发启动共用一次启动和同一个浏览器进程，每个逻辑会话拥有独立标签页、弹窗、元素引用、Workflow 状态、下载事件及人工接管租约。关闭一个逻辑会话只关闭它的页面，最后一个会话退出才关闭浏览器并释放 Profile。

同一个 Profile 共享账号登录、Cookie 和站点存储；不同账号需使用不同 Profile。不同项目仍各自运行 Worker，不能让不同 Worker 同时写同一个全局 Profile。界面按逻辑会话显示所属页面；多个会话共用有头进程时采用逐页 CDP 画面和输入，避免共享桌面的当前窗口焦点影响其他会话。

Worker 是“接收并执行任务的工作单元”的统称。普通 App 模块在本机可信模式下可以是 Node 内的独立线程，在严格隔离模式下是沙箱中的受管进程。Browser Worker 则始终是项目专属 Node 进程，负责接收浏览器命令、运行 Workflow 和管理会话；它启动的 Chrome / 指纹 Chromium 是另外的真实浏览器进程。Worker 本身不代表 Docker，也不代表独立内核。

界面使用 App 的 `serverApis.browser` 和标准 App WebSocket 通道。观看者绑定宿主签发的 App 连接、项目和会话；RFB 票据为单次使用、30 秒有效。跨窗口票据和已关闭 App 的连接会被拒绝。撤权时关闭画面并取消相应执行请求。App iframe 的 opaque Origin 由通用 App 通道验证，不单独开放浏览器端口。

`browser_launch` 的交互模式按本次参数、账号设置、默认 `humanized` 的顺序选择。`headed=false` 使用无头模式；Windows 省略时默认有头，其他系统按显示环境选择。Linux / Docker 有头模式使用会话专属虚拟桌面，可通过 App 查看和接管。后台任务不需要先打开 App。

浏览器账号的 `accountScope` 表示账号/Profile 的存储层，与本机/隔离执行模式、`skillScope` 无关。启动和查询省略该参数时按项目、当前可用的全局层查找，同名账号项目优先；明确 `project` 或 `global` 时只查该层，不会自动跨层切换。保存或删除账号省略范围时只修改项目层。按业务 Skill 执行时应保留其原定参数，不因项目隔离而自行补上 `accountScope="project"`。找不到账号会返回 `BROWSER_ACCOUNT_NOT_CONFIGURED`、账号查找阶段和实际查找层，不启动浏览器，也不读取旧会话页面或自动创建账号。

`chrome` 模式依次选择明确路径、runtime 中的 Chromium、系统 Chrome / Chromium。`fingerprint` 模式使用固定版本且经过 SHA-256 校验的 Fingerprint Chromium。程序按 `runtime/browsers/<浏览器>/<版本>/<系统>-<架构>` 安装，例如 `runtime/browsers/fingerprint-chromium/150.0.7871.186/win32-x64`；普通 Chromium 使用当前 Playwright 锁定版本。安装下载缓存位于 `runtime/downloads/pinory-browser`。App 包提供代码与界面；常规发布包不携带本机已下载的大型浏览器。账号 Profile、截图、任务记录和使用锁位于 App 数据目录，不混入程序目录。

普通启动只使用已安装程序，缺少时提示安装。`browser_install` 安装普通 Chromium，`fingerprint_install` 安装或更新指纹版本，也可从 App 的设置界面操作。有权限的本机模式优先安装到共享 runtime；隔离模式及无共享安装权限的本机调用安装到浏览器 App 自己的 `data/dependencies/runtimes`，沿用相同的组件/版本/平台目录。普通 Worker 依次查找共享与本项目的私有程序，不自行下载；准备 Worker 只获得选定位置的安装权限，完成后退出。目录写入、只读上限、来源拒绝及联网限制继续生效。`confirm=true` 只表达安装意图，不代替权限检查；扩展的 npm/Python 依赖不因浏览器程序可共享而进入共享 runtime。

只有项目权限仍可使用已安装的运行组件：宿主将程序作为只读运行依赖提供，业务文件范围保持原有设置。普通 Browser Worker 不获得 runtime 写入挂载，安装进程也只能写浏览器组件及下载目录。此规则与 Node、Python、其他语言环境及搜索工具共用目录写入检查，不增加“浏览器安装”权限类别。本机可信执行不提供操作系统级文件隔离；严格只读需运行在支持文件隔离的后端中。

## 权限与兼容

浏览器操作继续请求 `browser.control`，凭证使用继续请求 `secret.use`。界面和 App MCP 的来源是 `app:pinory-browser`，调用方插件或 Skill 按实际来源记录；Workflow 先验证源文件与 hash，再加入 Skill 权限链。加载 App 不等于授权浏览器操作，旧插件的授权不会自动升级为 App 授权。

权限设置不再单列浏览器开关，浏览器与其他 App、MCP 工具统一显示为“调用应用与工具”。底层 `browser.control` 和历史授权类别保留执行检查及存量兼容；凭据仍单独授权。

MCP server 名仍为 `browser`，工具参数和超时保持兼容，包括 `browser_launch`、`workflow_replay`、`workflow_resume`。当前限定名前缀为 `mcp__app__pinory_browser__browser__`；Agent 应通过当前工具发现获取完整名称，不能使用历史插件前缀。

浏览器 App 使用自己的 App 数据身份：

- 项目数据：`<project>/.pi/data/app.pinory-browser/`。
- 全局数据：`userdata/.pi/data/app.pinory-browser/`。
- 参数集：`<project>/.pi/data/app.pinory-browser/workflow-inputs/<parameterSetId>.json`。

宿主根据浏览器 App 的安装层及 dataScopes 分配目录，并由 Runner 挂载。`weidian-price-update` 通过浏览器工具传递参数集编号，不直接拼出浏览器数据目录；其 Skill 路径必须与此 App 目录一致。项目安装的 Skill 以项目根为工作目录，用相对路径写入当前项目参数集；不需要拼接 `PINORY_PROJECT_DIR`。该路径合同的统一实施状态见[项目级 AI 系统运行与路径合同](project-paths.md)。

## 生命周期细节

浏览器主进程存活不代表页面仍可执行。所有页面和跨进程 iframe 连接启用 Inspector 崩溃通知；发生崩溃时立即终止受影响的页面请求，返回 BROWSER_PAGE_CRASHED，并清除旧元素引用，不再伪装成 Runtime.evaluate 等待超时。browser_environment 中每个会话的 pageStatus 区分 connected、crashed 和 unverified；connected 仅说明已连接页面，不能保证业务页面加载或登录完成。

页面崩溃后，其他逻辑会话继续使用各自的连接。明确调用 browser_open 导航当前页或新开标签页，可以复用原 Profile 恢复，无需重启整个浏览器。附加到已经崩溃的页面也能先识别崩溃状态，不会卡在 Runtime.enable。平台不自动刷新、重新登录或重放业务动作；失败前已执行的操作不视为已回滚。

新建标签失败时不会自动再次请求同一个地址；必须先确认失败前的业务状态，再由用户决定是否重试。新标签连接失败时保留原有页面连接，面板接管期间使用独立连接，Agent 仍受接管约束。

Workflow 遇到页面崩溃、CDP 命令超时、连接中断或结果不确定的操作时直接停止，即使步骤配置了多次尝试或出错继续，也不重放该步骤或进入后续步骤。失败报告的页面信息读取使用短期限，不能在后台继续积累长时间等待的诊断请求。

点击记录中的 `actionDispatched` 只表示浏览器已执行点击，不代表网站保存成功；业务结果以 Workflow 声明的确认条件为准。条件等待超时会保留观察次数、实际等待时长和最后匹配状态，同时最多读取三条可见页面提示，每条最多 160 字，不读取整页正文或网络响应体。声明为敏感的参数和变量会从诊断中脱敏。等待与步骤耗时使用单调时钟，取消或超时后停止轮询，不因诊断自动重放提交。

Workflow 中点击、双击或右击后紧接 `waitFor*` 步骤时，由该等待步骤负责就绪与挑战检测，点击不先执行额外的弹窗探测等待、页面稳定等待和点击后停顿，避免错过短暂的成功提示。点击前的可操作性、挑战检测和敏感操作确认仍执行；原生 JavaScript 弹窗仍可交给后续 `dialog` 步骤处理。独立点击及没有后续显式等待的点击保留原有就绪检查。

`waitForText` 在页面内匹配规范化后的可见正文，只返回匹配结果；`contains` 和 `equals` 不使用展示文本的截断上限，因此能匹配长页面末尾的提示。正则 `matches` 保留模式最多 200 字、正文最多 50,000 字的执行限制。等待默认仍要求条件持续 150 ms，可通过步骤的 `stableMs` 明确调整；这些检查不建立常驻页面观察器。

浏览器面板清除崩溃页的旧截图，显示明确的崩溃提示；用户接管后可点击“恢复页面”。崩溃状态跟随实际显示的标签页，不能将同一会话中的其他健康标签也标记为崩溃。错误处理按 CDP 页面与会话划分；若 Chromium 的同一渲染进程承载多个页面并一起崩溃，则分别报告这些页面的真实状态，不承诺原生进程级的崩溃隔离。

停止受管浏览器时，CDP 断开不代表进程及 Profile 句柄已经释放。停止流程等待实际进程退出；Windows 同时检查 Chromium 的锁文件是否可写，确认后再释放宿主的 Profile 所有权。一次性会话还需完成临时 Profile 删除，失败时保留真实清理状态并报告原因，不能声称停止成功后立即复用仍被占用的目录。附加到用户自行启动的浏览器不执行这类进程和 Profile 删除。

正常停止项目 Worker 时，宿主先请求 Worker 关闭浏览器、释放 Profile，再回收沙箱；收尾超时仍有强制终止保障。所有权记录包含进程所在主机标识，不能拿新容器中碰巧相同的 PID 判断旧浏览器是否存活。Linux 启动前只在持有 Profile 独占锁时检查 Chromium 的 Singleton 锁：本命名空间确认进程已退出，或宿主通过容器引擎确认旧容器确实不存在后，才删除三个瞬态符号链接；保留登录和 Profile 数据。Docker 不可用、权限不足、旧容器仍存在或归属不明时不解锁。

关闭单个页面通过独立的浏览器管理连接执行，页面销毁不应使关闭指令丢失回执；确认目标已消失后再切回指定页面。管理连接仍遵守手动接管检查，调用结束即关闭。CDP 的并发建连共用一次握手，握手失败和页面初始化失败均释放连接；重连后旧连接的消息和关闭事件不能干扰新的请求。断开时立即结束所属请求和事件等待，不自动重发结果不明的操作。

若进程退出或 Profile 解锁尚未完成，停止请求会报告仍在清理，随后自动重试清理检查。后台清理检查不会重新连接该会话；确认清理结束后才解除会话和 Profile 的占用。启动失败后的残留资源也采用相同规则。
