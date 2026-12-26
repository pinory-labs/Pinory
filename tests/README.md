# 测试目录

从项目根目录执行 `pnpm test`。`run.mjs` 收集 Core 源码旁及本目录下的 `.test.ts`、`.test.mjs`，使用临时用户数据、运行环境和缓存目录，结束后清理。

- `apps`、`browser`、`extensions`、`secrets`：按模块组织的测试。
- `fixtures`：共用的模拟服务、测试 UI 和业务夹具；专属夹具可放在所属测试模块内。
- `verification`：需要构建产物、浏览器、服务或指定平台的独立验证，按脚本要求手动执行。
- `benchmarks`：独立性能测量，不纳入日常测试。

完整检查入口：`node tests/verification/verify-project.mjs`，依次执行类型检查、前后端构建与自动测试，结果默认写入 `userdata/runtime-home/Temp` 下的临时目录并在进程结束时删除；传入输出目录参数才会保留。其他验证默认使用夹具或临时数据；名称带 `live` 的脚本涉及现有服务或会话，运行前查看参数和作用范围。

本目录用于源码验证。发行包的安装与更新见[使用手册](../docs/public/releasing.zh-CN.md)。

改动 App 沙箱、资源加载或文件保存时，发版前运行浏览器回归。先在 `docs/public/examples/wasi-worker-app` 执行 `npm ci`，再从根目录执行 `node --experimental-strip-types tests/verification/verify-app-capabilities.mjs --wasi-worker --host-unrestricted`。它使用实际 App 宿主组件和 API，验证包内资源、WASI 多次调用、版本冲突、取消另存、另存后重绑、关闭回收与重开。在配好容器的机器去掉 `--host-unrestricted` 再测隔离项目；NAS 和 iOS Web App 需用同一样例按其手册实测。

聊天流式回归使用本地模拟模型，不消耗额度。`node tests/verification/verify-chat-streaming.mjs` 覆盖普通生成和断线恢复；加 `--responses` 验证长会话里的密集思考、正文和刷新恢复，加 `--switch-session` 验证生成中切走再返回，加 `--switch-project` 验证两个项目的助手并行运行与切回后恢复进度，加 `--idle-history` 验证跨页合并、连续上翻、在顶部重试和空闲重连时的阅读位置。

加 `--large-history` 会在成品服务上创建约 90 MiB 的临时会话，验证按页读取、分支、外部追加和删除索引，同时记录首次和后续读取的耗时。

`node tests/benchmarks/benchmark-workspace-startup.mjs` 使用生产前端和隔离的 Core 数据，比较空项目和 300 个会话的冷打开、热刷新。输出记录身份检查、启动接口、主题文件开始请求和实际发出请求的时间、主题布局落位、工作区可见时间，以及缓存命中的传输量。`PINORY_STARTUP_LATENCY` 可设置模拟请求延迟（毫秒），`PINORY_STARTUP_SESSIONS` 可调整会话数。建议对照前后多次采样，不将单次本机时序用作性能门槛。

成品App的反复重载与资源采样可独立执行：

    node tests/verification/verify-production-apps.mjs --runtime-root <独立成品目录> --reloads 32 --resource-report <输出JSON>

该脚本使用临时账号、项目和业务文件，不操作现有部署。资源选项只给验证子进程启用回环Inspector，记录Core实际内存、CPU、活动资源及系统进程树的RSS/句柄；不强制GC，退出后检查已观察到的App子进程。不传资源选项时不启用Inspector。多轮重载不等于长时间空闲、断网或真实发行验收。

真实空闲回收需另行等待生产默认周期，不改计时器：

    node tests/verification/verify-production-apps.mjs --runtime-root <独立成品目录> --idle-wait-ms 360000 --resource-report <输出JSON>

`--idle-wait-ms` 允许0至900000毫秒，非零时必须提供资源报告；每30秒采样，要求App新增子进程退出且Core仍存活。失败时只打开诊断视图读取已有运行状态，不为取证发起MCP业务。Linux还向同一临时宿主连续发送两次停止信号，要求不强杀、退出码0且已观察子进程全部消失。Windows停止机制不同，单独记录真实信号/退出结果，不冒充Linux优雅停止证明。清理先等待子进程实际退出，再删除本次临时数据；失败保留并输出绝对路径。

需要把临时数据放到其它盘时，显式设置 `PINORY_RUNTIME_HOME`；临时目录位于其 `Temp` 下。`PINORY_VERIFY_TEMP` 不是本工具支持的配置。
