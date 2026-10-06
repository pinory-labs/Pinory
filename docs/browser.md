# 内置浏览器与任务画面

浏览器是 Pinory 的基础服务。账号、Profile、浏览器进程、Workflow、权限和右侧画面由核心管理。插件通过 `pinory.browser.call()` 使用它；卸载旧浏览器插件不会删掉账号、Cookie 或停止核心浏览器。

## 使用与配置

打开聊天右侧的 **浏览器** 页签。任务启动浏览器后，这里显示同一个浏览器实例。**接管** 暂停 Agent 的页面读取和操作，让你登录、处理验证码或检查页面；完成后点 **交还 Agent**。关闭右侧面板只释放观看连接，活动任务继续执行。

点浏览器面板的 **齿轮**，选择已有账号，再选择浏览器：

| 选项 | 怎么配置 |
| --- | --- |
| fingerprint-chromium | 保留已有账号的固定 seed；新账号填 1–4294967295。点「安装 / 更新指纹浏览器」下载并校验官方版本。Windows/Linux x64 支持；当前固定版本 150.0.7871.186。 |
| Google Chrome | 电脑已安装 Chrome 时，路径留空自动查找。便携 Chrome 或 Linux 镜像中的自定义浏览器，填写运行环境内可访问的完整可执行文件路径。Linux 自动查找也兼容系统 Chromium。 |

保存后对新启动的会话生效。已有任务应先完成；更新程序在浏览器正在使用安装目录时拒绝替换。升级校验 SHA-256，原版本暂存为 `fingerprint-chromium.previous`；确认新版正常且旧浏览器没有运行后，可以删除这个目录释放空间，账号和 Profile 位于独立的数据目录。选择浏览器不会搬迁 Profile，也不改变账号已有代理、时区、语言和 canvas 配置。更换 Chromium 版本可能影响网站登录状态，应按网站实际要求处理。

现有微店 Skill 保持 `accountId=default`、固定 Profile 和 `headed=false`。不需要修改业务工作流，不增加登录预检，也不因为面板升级重新执行订单。

## 画面与 Linux 环境

| 会话 | 面板方式 |
| --- | --- |
| Windows 或现有无头会话 | 保留 CDP 截图兼容方式，最多约每秒刷新一次；键鼠仍操作原会话。 |
| Linux 显式 `headed=true` 会话 | 按 Hermes Bot Screen 启动独立 TigerVNC/Xfce 桌面，以 noVNC 显示实时画面；不需要物理显示器。 |
| macOS | 使用可用的 Chrome/CDP 后端；fingerprint 官方构建和 Hermes Linux Xvnc 不适用。平台实测状态见实施报告。 |

新的 Pinory Dockerfile 和安全 Runner 镜像包含 Linux 桌面依赖。升级源码后需要重新构建镜像；只复制网页不会让旧镜像获得显示程序。

2026-10-06 已在 Windows 原 CDP 后端、Linux fingerprint-chromium 150.0.7871.186 和 NAS 独立测试环境验收。Linux 验收使用实际发布网页与 noVNC，验证真实画面、接管输入、超过 30 秒连接、第二窗口接管后旧窗口恢复观看，以及交还后 Workflow 继续。测试仅使用独立账号和本地网页，未重新执行真实订单。

Debian/Ubuntu 裸机安装命令：

```sh
sudo apt-get install --no-install-recommends tigervnc-standalone-server tigervnc-common xfwm4 xfce4-settings xfdesktop4 xfce4-panel dbus-x11 xauth x11-utils x11-xserver-utils x11-xkb-utils fonts-dejavu-core fonts-noto-cjk
```

这里 `xfce4-settings` 提供 `xfsettingsd` 程序。打开面板不会自动安装系统包。缺依赖时工具返回具体缺项；保持现有无头任务也能使用截图方式。已启动的无头会话不能通过打开面板改成有头会话。

严格 Runner 挂载当前项目的账号/Profile；全局 Profile 尚无受控可写挂载，显式使用全局账号会被拒绝，避免误读成项目账号。全局 Skill 以只读目录挂载，仍做 hash 校验。本机模式的全局账号路径保持。Linux 挂载的项目 `.pi/data` 必须由容器 UID 可写；镜像登记默认 UID 65532，DBus 不接受没有系统用户条目的 UID。

反向代理须允许同源 `/api/display/ws` WebSocket 升级，开发 Vite 已设置 `ws: true`。无需开放 VNC TCP 端口或搭建 websockify；RFB 只监听权限为 0600 的私有 Unix socket，通过原 Worker 的 stdin/stdout 隧道传输。严格隔离下 Worker、Chromium 和桌面必须在同一个 Runner 内；环境不可用就拒绝执行。

## 权限、接管与恢复

插件加载许可与 `browser.control` 分开。插件调用身份由宿主绑定，包含实际插件及版本指纹；Skill replay/resume 校验实际 Workflow hash。浏览器操作按项目、账号、目标 origin、操作和来源授权。旧 MCP 浏览器显式拒绝规则继续生效，旧 allow 不提升为新的浏览器许可。

自动通过的普通操作不出现审批提示。需要批准的操作在聊天输入栏上方的紧凑提示处理，详见 [security.md](security.md)。凭据仍经过 Secret Broker 的任务、origin 和 nonce 校验；浏览器权限不会代替凭据授权。

观看票据仅一次有效，30 秒过期。接管租约由服务端维护，键鼠/剪贴板在服务端再次过滤；前端禁用按钮不是权限边界。另一窗口接管后，原窗口恢复观看。断线重连沿用原 viewer；面板关闭释放租约。Agent 操作返回前再次检查租约 epoch，避免人工操作时的页面内容进入模型。

Workflow 中途接管进入 `waiting_for_user`，保留原 runId 和完成步骤。恢复原运行，不重新 prepare 或 replay。若接管发生在保存返回途中，结果标记 `operationMayHaveCompleted`，禁止 `action=retry`；核实实际页面后才可 `action=continue`。实单失败必须遵守对应 Skill 的失败门禁。

撤销被当前浏览器调用使用的授权会取消该调用并使观看连接失效。插件停用/卸载取消其未完成调用、待审批项和该插件来源的授权；账号/Profile 是核心数据，保留。已经完成的网站写入不会被撤销操作回滚。

## 给维护 AI 的入口

| 职责 | 文件 |
| --- | --- |
| 单项目 Worker 所有权、Runner、来源与授权 | `app/core/browser/service.ts` |
| 58 工具、旧限定名与静态元数据 | `app/core/browser/plan.ts`、`resources/browser/tools.json` |
| 浏览器执行、账号、Workflow、原数据路径 | `resources/browser/lib/`、`resources/browser/mcp/server.mjs` |
| 面板 API、单次 ticket、WebSocket 隧道 | `app/server/browser-api.ts`、`browser-display-bridge.ts` |
| Hermes Screen Vue 移植 | `app/ui/components/BrowserPanel.vue`、`app/ui/app/browser-display.ts` |
| Linux 桌面与 RFB 输入过滤 | `resources/browser/lib/display-runtime.mjs`、`app/core/browser/rfb-input-filter.ts`、`resources/browser-display/launcher.sh` |

旧 `resources/extensions/pi-browser-automation/lib/` 是 import 兼容入口，不能再拥有独立 MCP Worker。旧限定名 `mcp__pi_browser_automation__browser__*` 保留。数据继续位于 `<project>/.pi/data/pi-browser-automation`，参数集位于 `<project>/.pi/data/workflow-inputs`。不要重新生成基线、搬 Profile 或让两个 Worker 同时争用它。

Hermes 来源固定为提交 `79af3f6cea8067284a7ea5725078578b3f790adb`：移植 screen-pane、screen-connection、screen-state、display.py、rfb_filter、lease 和 Linux launcher/runtime 的机制。MIT 版权保存在 `resources/browser-display/LICENSE.hermes*`；noVNC 1.7.0 的 MPL 许可随依赖保留。详细来源与映射见 `reports/browser-core-service-plan-2026-10-06.md`。

服务按需启动：工具目录读取静态 schemas，不启动 Worker；noVNC 动态加载；无头业务不启动桌面；Worker 无会话/调用/显示流后 120 秒回收。图片、键鼠和显示轮询不发给模型，面板截图不持续写盘。实际验证与资源数据见 `reports/browser-core-service-implementation-2026-10-06.md`。
