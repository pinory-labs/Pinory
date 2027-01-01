# 测试目录

从项目根目录执行 `pnpm test`。`run.mjs` 收集 Core 源码旁及本目录下的 `.test.ts`、`.test.mjs`，使用临时用户数据、运行环境和缓存目录，结束后清理。

- `apps`、`browser`、`extensions`、`secrets`：按模块组织的测试。
- `fixtures`：共用的模拟服务、测试 UI 和业务夹具；专属夹具可放在所属测试模块内。
- `verification`：需要构建产物、浏览器、服务或指定平台的独立验证，按脚本要求手动执行。
- `benchmarks`：独立性能测量，不纳入日常测试。

完整检查入口：`node tests/verification/verify-project.mjs`，依次执行类型检查、前后端构建与自动测试，结果默认写入 `userdata/runtime-home/Temp` 下的临时目录并在进程结束时删除；传入输出目录参数才会保留。其他验证默认使用夹具或临时数据；名称带 `live` 的脚本涉及现有服务或会话，运行前查看参数和作用范围。

本目录用于源码验证。发行包的安装与更新见[使用手册](../docs/public/releasing.zh-CN.md)。

改动 App 沙箱、资源加载或文件保存时，发版前在 Linux 的受支持本地文件系统上运行浏览器回归。先在 `docs/public/examples/wasi-worker-app` 执行 `npm ci`，再从根目录执行 `node --experimental-strip-types tests/verification/verify-app-capabilities.mjs --wasi-worker --host-unrestricted`。它使用实际 App 宿主组件和 API，验证包内资源、WASI 多次调用、版本冲突、取消另存、另存后重绑、关闭回收与重开。在配好容器的机器去掉 `--host-unrestricted` 再测隔离项目；NAS 和 iOS Web App 需用同一样例按其手册实测。

`resources/extension-runtime/app-binary-file-client.test.ts` 验证 SDK 顺序分段、累计进度、显式范围和中断偏移。`app/server/app-binary-file.integration.test.ts` 在真实 Core 上验证 24 MiB 文件、元数据读取、范围读取、空文件、失效凭证，以及上传中关闭应用会终止传输并清理暂存。先构建内置文件 App UI，可同时验证共享下载的范围、缓存复核和撤权。Linux 上构建 Security Worker 后，将 `PINORY_TEST_NATIVE_IMAGE` 和 `PINORY_CONTAINER_IMAGE` 指向包含文件协议组件的现有项目镜像，可验证 WebDAV 和 SFTP 的 HTTP 下载、取消和撤权；另用 `PINORY_TEST_SMB_IMAGE` 指定包含 `smbd`、`smbpasswd`、`bash` 和 `pinory` 用户的测试镜像，可覆盖 SMB。同样的协议夹具也用于 `app/core/system/external-file-connections.integration.test.ts` 的后端文件操作测试。WSL 的 `TMPDIR` 必须在 Linux 原生文件系统，不能放在 Windows 挂载盘。可设置 `PINORY_BINARY_TEST_BROWSER` 为 Chromium 路径，并在构建宿主 UI 和 WASI 示例后将 `PINORY_BINARY_TEST_EDITOR` 指向示例 `dist`，复验正式页面选择、另存和下载副本。macOS 的构建、APFS 与界面复验步骤见 [macOS 原件读写验收](macos-binary-files.md)。

聊天流式回归使用本地模拟模型，不消耗额度。`node tests/verification/verify-chat-streaming.mjs` 覆盖普通生成和断线恢复；加 `--responses` 验证长会话里的密集思考、正文和刷新恢复，加 `--switch-session` 验证生成中切走再返回，加 `--switch-project` 验证两个项目的助手并行运行与切回后恢复进度，加 `--idle-history` 验证跨页合并、连续上翻、在顶部重试和空闲重连时的阅读位置。

加 `--large-history` 会在成品服务上创建约 90 MiB 的临时会话，验证按页读取、分支、外部追加和删除索引，同时记录首次和后续读取的耗时。

`node tests/benchmarks/benchmark-workspace-startup.mjs` 使用生产前端和隔离的 Core 数据，比较空项目和 300 个会话的冷打开、热刷新。输出记录身份检查、启动接口、主题文件开始请求和实际发出请求的时间、主题布局落位、工作区可见时间，以及缓存命中的传输量。`PINORY_STARTUP_LATENCY` 可设置模拟请求延迟（毫秒），`PINORY_STARTUP_SESSIONS` 可调整会话数。建议对照前后多次采样，不将单次本机时序用作性能门槛。

`node tests/benchmarks/benchmark-runtime-history.mjs` 在独立进程里对照 Pi 原生读取和 Pinory 的大会话按需读取。夹具包含助手思考、工具参数、工具结果和多轮压缩摘要，记录恢复及会话状态统计的耗时、堆占用和峰值 RSS。默认生成约 250 MiB 临时会话，可用 `PINORY_BENCH_HISTORY_MIB` 调整；`PINORY_BENCH_DENSE_HISTORY=1` 保持相近的文件大小，生成约四倍条目，用来测索引恢复的分配成本。测量会主动执行 GC；生产服务不会这么做。端到端首请求计时使用本地模拟模型，不访问上游。

使用 `node --expose-gc tests/benchmarks/benchmark-runtime-history.mjs live-native` 和 `node --expose-gc tests/benchmarks/benchmark-runtime-history.mjs live-runtime` 对照同一个运行实例连续四轮总结前后的内存。每轮新增约 32 MiB 工具输出，同时检查回收不扫描或重读历史。

`node --expose-gc --test app/core/rpc-manager.test.ts` 同时检查旧运行时在新运行时仍存活时是否能被 GC 回收。不带 `--expose-gc` 的日常测试仅跳过这一项，仍会检查空闲回收、状态查询和活跃任务保护。

成品App的反复重载与资源采样可独立执行：

    node tests/verification/verify-production-apps.mjs --runtime-root <独立成品目录> --reloads 32 --resource-report <输出JSON>

该脚本使用临时账号、项目和业务文件，不操作现有部署。文件和任务 App 先验证页面的目录及任务配置请求，再调用 MCP；分别报告首次读数据、热读数据，以及保留依赖但重启后端后的首次读数据。资源选项只给验证子进程启用回环Inspector，记录Core实际内存、CPU、活动资源及系统进程树的RSS/句柄；不强制GC，退出后检查已观察到的App子进程。不传资源选项时不启用Inspector。多轮重载不等于长时间空闲、断网或真实发行验收。

加 `--startup-timing` 输出依赖准备、进程启动和初始化各阶段的耗时，检查保留依赖的重开有没有重复准备。构建后还可运行 `node tests/verification/verify-model-settings.mjs --global-key`，在浏览器中验证修改全局密钥后切到默认用途再保存，隔离项目可以沿用连接且不接收到密钥。独立成品目录通过 `PINORY_VERIFICATION_RELEASE` 指定。

容器引擎和 Runner 镜像已准备时，可加 `--isolated`。Windows 使用 WSL Docker，并把 `PINORY_RUNTIME_DIR` 中已准备的 Linux Node 复制到临时运行目录（未设置时读仓库的 `runtime/`）。每次重载都会在 MCP 启动前复测页面数据，退出前通过 Core 移除临时项目的容器环境。

真实空闲回收需另行等待生产默认周期，不改计时器：

    node tests/verification/verify-production-apps.mjs --runtime-root <独立成品目录> --idle-wait-ms 360000 --resource-report <输出JSON>

`--idle-wait-ms` 允许0至900000毫秒，非零时必须提供资源报告；每30秒采样，要求App新增子进程退出且Core仍存活。失败时只打开诊断视图读取已有运行状态，不为取证发起MCP业务。Linux还向同一临时宿主连续发送两次停止信号，要求不强杀、退出码0且已观察子进程全部消失。Windows停止机制不同，单独记录真实信号/退出结果，不冒充Linux优雅停止证明。清理先等待子进程实际退出，再删除本次临时数据；失败保留并输出绝对路径。

需要把临时数据放到其它盘时，显式设置 `PINORY_RUNTIME_HOME`；临时目录位于其 `Temp` 下。`PINORY_VERIFY_TEMP` 不是本工具支持的配置。
