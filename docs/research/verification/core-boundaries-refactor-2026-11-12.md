# Core 职责边界修正验证

日期：2026-11-12。对应[修正方案](../core-boundaries-refactor-2026-11-12.md)。

## 环境与数据边界

- Windows 本机 Node 22.21.1；Ubuntu WSL 2 中的 Docker；隔离镜像 `pinory-security-runner:supervisor-v5`。
- 数据、构建及日志位于 `E:/pinory-validation/20261112/architecture-boundaries`，业务目录未参与验证。在用 Pinory 未重启，生产构建输出未覆盖。
- 编码前的已有工作已保存到 `checkpoint`；备份清单与差异分别为 `baseline-status.txt`、`baseline.patch`。
- 本轮没有 macOS、真实 Safari 或手机设备验证；手机界面使用真实浏览器的 390×844 视口与触摸能力验证。

## 七项落点与证据

| 修正 | 实际落点 | 验证覆盖 |
| --- | --- | --- |
| 生命周期 | `execution-lifecycle`、`runtime-loader`、`extension-service-supervisor` 移归 Core | 进行中的启动、停止失败传播、权限边界切换、App/模块/MCP 重载、项目服务及进程释放；HTTP 只负责装配 |
| 文件领域服务 | `extension-file-service` | 直接宿主与绑定 Worker 合同、只读共享、已撤权、挂载期间修订变化、未接受共享、错误输入；普通读写无新增 RPC |
| Core/App 依赖 | `browser-service-port` 与浏览器 `host-port`；依赖留在扩展各自包内 | 根依赖检查与扩展边界检查；通道包加载飞书 SDK/二维码，文件 App 加载 DOCX 库，解析路径均在扩展自己的 `node_modules` |
| 定向查询 | `extension-index`、Host API 按路径定位项目 | 十次稳定目标查询：manifest 读取 0 次，无关声明资源 stat 0 次；外部身份变更、禁用、覆盖和资源缺失立即生效 |
| 会话仓库 | `session-store`、`session-message-projection`、元数据取消 | 保留分页/投影；标题缓存限 256 条/8 MiB；删除过程中排队/执行中的任务不能恢复索引或回调 |
| 前端控制器 | 事件、发送、扩展设置三个控制器 | 重复连接/发送、切换后的旧结果、草稿恢复、保存中继续编辑、重放结算、释放等待者；桌面/手机真实 React App 打开与关闭 |
| 模型配置 | `model-config-storage`、`model-config-values`、`model-catalog`、`model-connection-probe` | 层级合并、只读、模型目录缓存、连接及工具探测、各协议配置回归；未增加正常会话模型请求 |

已知 ID 查询仍检查候选安装/manifest 的身份元数据，因为 manifest 的 ID 可以与文件夹名不同、可以由外部修改。这项优化减少重复解析及无关声明资源检查，不宣称所有查找都为常数时间，也没有缓存授权决定。

## 真实界面中发现并修复的问题

原消息去重用角色、时间和正文匹配，没有区分空正文工具调用的调用 ID，导致相邻调用可能错误继承同一历史身份。消息临时 ID 使用接收时钟，也可能在事件集中到达时碰撞。慢响应下出现旧位置显示新内容及最终回复重复。

修正后：工具调用/结果按调用 ID 匹配，事件临时 ID 使用会话/流/序号；重放保留相同身份。结算异步请求使用事件检查点，新发送或事件推进后旧结果不得应用。控制器销毁、流替换和游标回收也会使检查点失效。

真实界面保留 2.5 秒慢响应情形，严格检查每条回复只出现一次、显示消息 ID 不重复，并验证桌面和手机打开/复用/关闭 App、MCP 握手、未保存内容确认、其他窗口不被导航、无前台来源拒绝、后台目录查询不打开 UI。使用本地脚本化模型服务走真实 Agent 工具闭环，未消费真实模型供应商请求。

最终界面回归：25 项相关单元测试通过；1 项真实界面集成通过，包含 12 个 Agent 命令、9 次界面回执、5 次实际打开。

截图：`screenshots/agent-open-desktop.png`、`screenshots/agent-open-mobile.png`，均在本报告列出的验证目录中。

## 测试过程及最终核对

- 改动前：类型检查通过，159 项相关基线测试通过。
- 首轮完整单元：1,949 项，1,940 通过、3 失败、6 跳过。三处失败来自测试夹具仍假定写执行权限会创建项目 `.pi/settings.json`。权限实际归项目外控制面；修正夹具，没有引入生产兼容分支。相关 19 项回归通过。
- 第二轮完整单元：1,951 项，1,944 通过、1 失败、6 跳过。失败是 Windows 在进程死亡后删除临时目录时短暂 `EBUSY`；同一进程退出测试随后原样复测通过，没有放宽进程死亡断言。
- 首轮六份集成文件：17 项，14 通过、3 失败。失败分别为上述真实界面消息重复、浏览器测试清理时 Profile 锁文件 `EBUSY`、WSL Docker 检查超时。浏览器四项原样重跑全部通过（含本机与 Linux 隔离、真实渲染、崩溃保留 Profile），没有修改或重启在用 Docker 服务。界面在修正后通过慢响应回归。
- 交付版本完整单元：360 份文件，1,954 项，1,948 通过、0 失败、6 跳过。最终 TypeScript 检查、依赖检查与扩展边界检查通过。
- 将五项默认跳过的容器条件用例显式启用后补测。首次 22 项中 17 通过、5 失败（含嵌套父测试的失败计数）：两个不创建容器的夹具仍主动调用 Docker 清理，冷 WSL 查询超时；包目录断言仍假定映射到项目目录；浏览器安装限制断言仍匹配旧文案。夹具改为只清理自己实际申请过的容器，失败时仍清理文件；路径断言核对受信任的只读包挂载；安装权限检查明确错误码。未改生产权限或路径合同。受影响的两份文件共 12 项随后全部通过，另一个文件的 10 项此前已全部通过。五项原跳过用例均取得真实 Docker 通过结果。
- 17 项受影响集成场景均已在本轮取得通过记录：初轮通过 14 项，修正/复核覆盖初轮失败的三项（界面 1 项通过，浏览器文件 4 项通过）。这是分次验证结果，没有将首轮失败记录抹去或将它宣称为单次全绿运行。

全量运行默认跳过的六项中，五项受管容器的扩展/Skill 执行用例已通过后续显式启用验证；只有 Windows 不适用的 FIFO 用例本轮未运行。Docker 用例使用现有镜像、临时项目和串行文件调度，不对在用服务做安装或重启。

构建已验证服务端/工具 16 个入口、分块 Worker、宿主 React、浏览器/文件/星环弹球/任务四个 App，以及扩展独立依赖的解析和加载。服务端在内存中打包，前端输出到 E 盘临时目录。Vite 仍报告部分压缩产物超过 500 kB；这不属于本轮职责拆分的修复范围。

测试结束后检查 Windows 进程、Docker 项目容器和验证用临时目录：本轮没有遗留测试 Node/Chromium 进程、项目容器或临时业务数据。检查点、日志、截图和验证构建保留在 E 盘。

### 原始记录

以下文件均位于上述 E 盘验证目录：

| 文件 | 内容 |
| --- | --- |
| `delivery-unit-tests.log` | 最终全量单元结果 |
| `delivery-typecheck.log` | 最终类型检查（成功时为空，退出码 0） |
| `delivery-build.log` | 最终服务端/Worker/宿主/四个 App 构建及独立依赖加载 |
| `final-ui-regression.log` | 25 项控制器/消息回归与真实桌面/手机集成 |
| `integration-tests.log`、`resource-recheck.log` | 初轮 17 项集成及原样复核；含首轮失败原因 |
| `delivery-container-contracts.log`、`delivery-container-contracts-recheck.log` | 显式启用五项容器用例及修正夹具后的复核 |

完整单元通过 `tests/run.mjs` 运行所有非 `*.integration.test.*` 文件；容器补测使用 `PINORY_TEST_SUPERVISOR_IMAGE=pinory-security-runner:supervisor-v5`、`PINORY_TEST_WSL_DISTRIBUTION=Ubuntu`、`PINORY_TEST_CONCURRENCY=1`，运行 `extension-code.test.ts`、`runtime-installation.test.ts`、`extension-server-api.test.ts`。真实界面使用 `agent-app-ui.integration.test.ts`；测试服务与模型 fixture 均为临时实例。

## 结论边界

本轮验证模块职责、原行为及资源回收，不把测试时长当作性能收益。没有新增常驻扫描、周期性目录加载或模型调用；正常文件操作没有为拆分增加 RPC。真实供应商缓存命中率、千项目负载和 macOS 平台未在本轮重测，不能据此给出数字承诺。
