# AI 系统基础：本轮实施与验证

日期：2026-11-11。执行范围为[下一步开发方案](../next-development-plan.md)。这是当前工作区的实施记录，不代表阶段一完整发行，也不改写旧验收结果。运行验证使用临时项目与数据；SMB增量期间有一次遗漏临时数据环境的测试误写控制库元数据，见下文异常记录。共享主体验证未重启在用 Pinory；后续用户报告容器启动故障后，本机后端已重启以载入修正，见追加记录。未修改真实账号或业务文件。

## 本轮增量的环境与容量边界

用户确认项目总容量交给底层项目数据存储限额，Core 本轮保留可信策略与原生配额适配接口，本地默认不限且不增加配置界面。容器可写层限额不覆盖挂入的项目数据；具体云端/企业存储适配随部署实施，不将额外配额工程作为当前共享收尾的前置。正式口径见[部署存储容量](../../file-sources.md#部署存储容量)。

2026-11-11 约14:29（北京时间），一条直接 Node 测试命令遗漏临时 PINORY_HOME/PINORY_RUNTIME_HOME，默认打开了在用控制库。只读核查确认四个测试项目均已删除，留下19条审计记录（序号356–374）；未改业务文件。已向用户说明，未回滚在用数据库或删除审计历史，避免覆盖并发真实工作。后续测试全部通过仓库隔离运行器或显式临时环境执行。证据：[只读核查](assets/next-development-2026-11-11/smb-test-environment-audit.json)。

当前追加的服务器地址、连接元数据/凭据、镜像参数与上传额度定向回归18项通过、0失败、0跳过：[本轮日志](assets/next-development-2026-11-11/smb-current-unit.log)。这不是SMB网络恢复、浏览器或完整回归的验收结果。

### 本次恢复执行的状态

- 正式文档只保留当前操作、接口合同、能力和限制；已去除正式架构/接口/文件来源/部署/发行页中的内部阶段、商业路线及本机实验过程。原 docs/verification 的265份文件逐份核对内容后归入 docs/research/verification，旧目录已删除；README导航结构不变，仅修复移动后的链接。
- 上次完整回归的普通组为1763通过、0失败、6跳过；集成组为37通过、3失败、22跳过。失败是 Agent 菜单等待超时、项目管理测试服务启动失败、凭据权限测试服务启动超时。恢复后后两项串行复验通过；Agent测试先在删除项目响应处再次超时，加入失败诊断并用URL.pathname匹配请求路径后独立复验1/1通过。保留原始失败，不将这些补验写成整套回归通过，也不推断三个超时具有同一根因。
- rclone v1.76.0 的 SMB 三处 defer 提前捕获 err，导致故障连接错误地归还连接池；已加入固定版本、严格源码匹配的构建期修正。未修改共享协议，不自动重放业务写入。
- 修正镜像首次编译时 D 盘空间耗尽，WSL ext4 进入 emergency_ro，构建失败。恢复时 D 盘约4 GiB可用；用户明确允许重启 Ubuntu，重启后确认 ext4 可读写、Docker 与 1Panel 均 active。Windows Pinory 未重启。修正后的rclone已成功构建为v1.76.0-pinory.1并装入专用测试镜像；这不是完整生产Runner镜像最终发行验收。
- 自动审批此前拒绝删除的旧 D 盘测试目录未重试删除；未以其他工具绕过。证据目录整体移动返回 Windows EPERM后，改为逐文件复制、内容核对、修复链接再删除原件，265份文件已完成迁移，没有留下两套证据。
- SMB浏览器首次读写成功，但切换浏览上下文后出现真实EIO。临时诊断确认3秒I/O超时与后端默认1分钟连接池闲置期不匹配；现采用后端自带2秒空闲回收，不逐文件ECHO、不自动重放读写、不重复解锁凭据。诊断只进入临时编译产物，重新编译后撤掉诊断参数。最新浏览器与4秒闲置后的原生读取均通过，见下表。

### SMB最终增量验收

以下测试使用修正后的固定rclone镜像和重新编译的独立发行；浏览器使用Windows宿主、真实Docker隔离文件App与临时Samba原件。Linux专项在WSL原生临时目录执行。没有替换在用Runner镜像，也没有重启Windows Pinory。

| 检查 | 当前结果 |
| --- | --- |
| 外部WebDAV与SMB | 2通过、0失败、0跳过；真实普通扩展Worker验证原生读写、受管列表/读取/提交/改名/建删目录、凭据复用、锁库撤销、改只读、自身断开交接及默认20秒空闲回收。SMB另等待4秒再读取，凭据解析仍只有1次 |
| 真实远端停顿与恢复 | WebDAV失败返回3683ms、Core心跳273次；SMB失败返回7034ms、Core心跳506次；恢复后重新访问原件通过。是端到端测量，不把3秒单次传输超时当作整个操作的时间保证 |
| 同实例授权来源 | 1通过、0失败、0跳过；原件读写、独立只读、未授权不可见、单文件范围、打开句柄所有者撤权、无关执行存活均通过；服务停顿3025ms返回失败、Core心跳277次；默认闲置后管理进程、发布者及所有者均为0 |
| 真实SMB浏览器 | 6组功能检查、页面错误0；连接只提交一次，浏览和编辑Samba原件、日夜模式切换、自身断开、邀请接受、目录游标均通过；宿主导航和iframe保持稳定。桌面1280×900与手机宽度390px均截图，是Chromium响应式验证 |
| 静态与定向 | 14项服务器地址/连接/协议/镜像回归通过，TypeScript退出0，扩展边界与依赖检查退出0；最终文档检查57份Markdown、43JSON示例、44Host方法通过，本地链接数见最终检查日志 |
| 实际清理 | 专项和浏览器临时服务、项目容器及卷由各自夹具回收；最终Docker仅余3个既有userdata容器，均未删除。无容器引用后，本轮两张临时测试镜像也已删除；专项临时home在成功后删除，未调短空闲周期或强制GC |

证据：[真实协议与自然回收](assets/next-development-2026-11-11/smb-native-final.log)、[浏览器6组结果](assets/next-development-2026-11-11/smb-browser-result.json)、[浏览器退出与清理](assets/next-development-2026-11-11/smb-browser-current-host-driver.log)、[实际原件](assets/next-development-2026-11-11/smb-original-after.txt)、[14项定向](assets/next-development-2026-11-11/smb-targeted-final.log)、[构建成功](assets/next-development-2026-11-11/smb-image-fixed.log)。

失败与复验分别保留：[原整套失败](assets/next-development-2026-11-11/smb-full-current.log)、[集成重跑](assets/next-development-2026-11-11/smb-integration-retry.log)、[Agent独立通过](assets/next-development-2026-11-11/smb-agent-diagnosis.log)、[闲置连接失败诊断](assets/next-development-2026-11-11/smb-browser-idle-failure.log)。精选文件逐份核对SHA-256，见[证据索引](assets/next-development-2026-11-11/smb-evidence-index.json)。

本次SMB截图：[连接表单](assets/next-development-2026-11-11/smb-connect-desktop-day.png)、[桌面日间](assets/next-development-2026-11-11/smb-tree-desktop-day.png)、[桌面夜间](assets/next-development-2026-11-11/smb-tree-desktop-night.png)、[手机日间](assets/next-development-2026-11-11/smb-tree-mobile-day.png)、[手机夜间](assets/next-development-2026-11-11/smb-tree-mobile-night.png)。

### 最终回归与本轮结论

随后重新运行了测试运行器的完整普通组和串行集成组，命令整体退出码为0：

| 测试组 | 通过 | 失败 | 跳过 |
| --- | ---: | ---: | ---: |
| 333个普通测试文件 | 1763 | 0 | 6 |
| 36个集成测试文件 | 40 | 0 | 22 |
| 合计 | 1803 | 0 | 28 |

28项跳过不是通过项。完整套件没有配置测试专用 Supervisor 镜像的集成场景会按条件跳过；其他跳过包括 Linux 专用/可选运行环境用例。机器上的 Docker 实际已用于前述真实 SMB/WebDAV、原生共享 Worker 和 App 浏览器专项，不能把跳过解释为机器没有 Docker；这些专项也不替代所有跳过的集成用例。日志：[完整回归](assets/next-development-2026-11-11/full-smb-closeout.log)。

随后显式设置 PINORY_TEST_SUPERVISOR_IMAGE 与 PINORY_CONTAINER_IMAGE 为 pinory-security-runner:supervisor-v5，重新执行7个容器相关集成文件：10通过、0失败、1跳过，整体退出0。唯一跳过是未指定的外部安装App，不操作真实业务App。已通过内置Files/Tasks两种执行模式打开与重开、准备依赖复用和源码更新、第三方Pi工具、项目内多Agent共用容器、六个生产文件工具及本机/Docker/本机切换、宿主文件与网络拒绝，以及SDK/Files/Tasks/Browser的真实MCP协商。此组包含关联的本机对照场景，不与1803相加作为独立覆盖数；不是SMB镜像复建或所有跳过项的替代。日志见[显式Docker补验](assets/next-development-2026-11-11/smb-docker-enabled-final.log)。

完整回归启动后又修正了 App 顶栏日间/夜间图标，使其复用统一太阳/月亮组件。该末项改动单独通过 TypeScript 检查及真实文件 App/宿主浏览器验收；收尾时再次对当前工作区运行 TypeScript，退出0。因此不把完整回归说成冻结同一提交快照。证据：[收尾类型检查](assets/next-development-2026-11-11/smb-types-closeout.log)、[当前宿主浏览器退出记录](assets/next-development-2026-11-11/smb-browser-current-host-driver.log)、[重新构建日志](assets/next-development-2026-11-11/smb-host-ui-final.log)。宿主构建通过，保留已有单个大于500 KiB的代码分块提示；它不是构建失败。

最终文档检查为57份Markdown、43个JSON示例及44个Host API方法，本地链接数以最终日志为准；改动范围的 diff 检查通过，仅有既有 LF/CRLF 提示。证据：[最终文档检查](assets/next-development-2026-11-11/smb-docs-closeout.log)、[diff 检查](assets/next-development-2026-11-11/smb-diff-check.log)。因此，本轮真实 SMB/WebDAV 与原生共享执行链已经落地并验证；阶段一仍受完整安装/发行、实际 NAS 切换、macOS/Safari/手机真机和长期资源曲线等未验证发行门槛约束，报告不宣称阶段一整体完工。

最后一致性核对还修正了沙箱、App、插件、运行环境与扩展合同中残留的旧表述：共享可以在绑定执行中取得原生路径，外部 SMB 已接入；Pi 代理支持异步命令及限定事件，不再写成仅支持工具；通道按固定 Agent/会话选择模型，不跟随 Web 当前选择。删除项目的文档明确保留 Docker 安装级网络，避免与当前实现相矛盾。这些是文档收口，不另改已测试的生产授权或执行代码。

清理仅针对已确认无容器引用的本轮镜像和明确测试产物。具体结果与仍需手动处理的绝对路径见[最终清理清单](assets/next-development-2026-11-11/smb-cleanup-final.json)，镜像操作见[镜像清理记录](assets/next-development-2026-11-11/smb-image-cleanup.json)。之前被自动审批拒绝的路径没有重试，三个既有 userdata 项目容器及来源不明卷保留。

需要手动清理的路径如下，均已只读确认仍存在。前六项此前被自动审批拦截；后六项在本轮清理时同样被拦截，命令未执行。审批只返回 blocked by policy，没有提供更具体原因；没有重试或改用其他工具删除。

~~~text
D:\Pinory-capabilities-tests
D:\Pinory-core-review-2ix6pk
D:\Pinory-core-review-5NXM2L
D:\Pinory-core-review-checks-s2n8ky
D:\Pinory-core-review-EX10VF
E:\pinory-next-validation\20261111\runtime\Temp\pinory-test-data-c6lqkw
E:\pinory-next-validation\20261111\smb\unpacked
E:\pinory-next-validation\20261111\smb\current
E:\pinory-next-validation\20261111\smb\rclone
E:\pinory-next-validation\20261111\smb\rclone.zip
E:\pinory-next-validation\20261111\production-store
E:\pinory-next-validation\20261111\corepack-cache
~~~

空测试卷 pinory-extension-data-daa0613f-e401a1b782200f021a23 的删除此前也被拦截，未重试。pinory-extension-data-daa0613f-63ce3b5e70a87a1add73 归属未能确认，保留而不列为可删除垃圾。独立验证成品 E:/pinory-next-validation/20261111/release-independent 保留供检查；不删除在用安装或 userdata。

### 在用隔离镜像配置修正

用户随后打开文件App报“隔离镜像缺少Pinory Supervisor v5合同”。核查确认在用安装级配置userdata/.pi/pinory/security-runner.json仍指定supervisor-v4，而当前内核要求v5。本轮此前隔离测试显式使用测试镜像，没有覆盖该在用配置，不能据那些测试声称当前安装已经切换成功。

先备份配置，再用RunnerConfigStore仅将image改为pinory-security-runner:supervisor-v5，其他设置完全保留。还发现本机此前准备的v5镜像仍带Debian旧rclone v1.60.1，因此复用已通过SMB专项的固定源码编译缓存，恢复v1.76.0-pinory.1组件，并在已有v5系统/依赖层上增量更新本机镜像；没有重新运行完整生产Dockerfile构建，不把它写成最终发行验收。镜像内二进制SHA-256与缓存导出一致，SMB后端及FUSE工具检查通过。这次没有重跑完整SMB网络故障专项。

随后将修正后的在用配置复制到E盘临时home，不设置PINORY_CONTAINER_IMAGE覆盖，启动真实源码宿主和当前已构建前端。Chromium中实际打开隔离文件App、显示测试文件、通过生产生命周期重载，再次显示同一文件均通过；页面错误0，项目删除API确认容器和私有卷回收，最终脚本退出0。Windows在用Pinory仍为原PID 17112，未重启；未改真实业务文件。此次有意更新了安装级镜像配置与本机镜像，不能再笼统声称完全未改在用安装。

保留两项夹具失败：最初直接调用重载API缺少完整宿主生命周期协调器，虽然已读取文件但脚本退出1；首次完整宿主浏览器检查均通过，测试结束时错误地只看exitCode而忽略signalCode，将已退出的Windows子进程判为未退出。修正退出判定后重新执行完整浏览器场景，最终无失败，不改写首轮结果。

证据：[最终宿主结果](assets/next-development-2026-11-11/runner-image-fix/real-host-result.json)、[实际镜像与组件](assets/next-development-2026-11-11/runner-image-fix/runtime-image-verification.json)、[重载后截图](assets/next-development-2026-11-11/runner-image-fix/files-reloaded.png)、[逐文件证据索引](assets/next-development-2026-11-11/runner-image-fix/evidence-index.json)。新增临时文件清理命令被自动审批以blocked by policy拒绝，整个命令未执行，未改工具或路径重试。准确的8个受阻路径见[本次清理清单](assets/next-development-2026-11-11/runner-image-fix/cleanup-blocked.json)，均在E:/pinory-next-validation/20261111/live-runner-fix内；证据已归档后可由用户手动清理该临时目录。

### 项目数据卷导致容器立即退出的修正

用户报告的容器58ed2fd787a5在2026-11-11 12:25 UTC启动后约0.31秒即以1退出，没有外部stop/kill事件。随后失败清理删除了容器，因此原来的报错只留下“初始化数据目录时容器未运行”。只读检查发现真实项目私有卷的根目录为65532:65532、0755。

使用E盘临时项目、同一Supervisor v5镜像和生产启动参数，准备相同属主/权限的卷后，已稳定复现：启动脚本的chmod被Linux拒绝，stderr为`chmod: changing permissions of '/pinory/extension-data': Operation not permitted`。外层root只授予CHOWN等既定能力，没有FOWNER；尚未拥有该目录时不能直接chmod。此前的全新空卷验证没有覆盖这一状态。

修正把卷根目录的初始化统一放入可信init：先chown当前卷的根目录为0:0，再设置1777；不递归修改或枚举扩展目录。删除池在启动后再次chown的重复步骤。init完成卷目录与挂载传播准备后写入tmpfs就绪标记；池只在实际启动时执行一次有10秒上限的就绪确认，热租约不追加检查。创建、保存容器重启、外部停止后恢复共用此合同。失败时先读取有界Docker退出状态/尾部日志，再回收失败容器，保留项目数据卷；不会用重试或延长保温掩盖启动失败。

本次验证：55项定向单测通过；真实Docker集成4项通过、1项原生Linux root夹具因Windows环境跳过；TypeScript检查退出0。新增真实卷测试验证65532属主的既存子目录、文件内容均保持，启动及停止后原位恢复成功。独立真实宿主和Chromium还验证了相同属主卷下的文件App打开、生产重载和文件持续可见，页面错误0；临时项目、容器和卷通过生产删除API清理。本轮没有重跑完整历史测试集，也不将其记作本次结果。初次手工复现夹具漏传种子容器的`--user 0:0`导致准备失败，修正夹具后才取得上述前后对照结果。

已于12:38 UTC重启本机后端并确认30143认证入口、30142前端正常。原日志文件停止后仍被锁定，首次重启辅助程序在打开日志处失败；随后用独立日志恢复后端，当前日志为`userdata/logs/server-repair-20261111.out.log`及同名err.log。没有重启Docker或前端，也没有修改真实项目文件/账号。真实用户项目的已登录浏览器没有在本轮自动操作，端到端验证使用临时宿主和复制的实际Runner配置。

后端构建也已退出0，供后续正常发行入口使用，不作为安装验收。本次临时项目、容器、卷已由验证脚本回收。最后尝试清理空runtime目录与两份一次性重启辅助脚本时，整个命令被自动审批以`blocked by policy`拒绝，未执行任何删除或归档；随后只执行复制证据的独立命令，未换工具或改父路径重试清理。受阻路径见[清单](assets/next-development-2026-11-11/container-start-fix/cleanup-blocked.json)。`E:/pinory-next-validation/20261111/container-start-fix`只包含本轮临时输出和修改前源码备份，证据归档后可由用户手动删除。

证据：[故障Docker事件摘录](assets/next-development-2026-11-11/container-start-fix/live-failure-events.json)、[修正前复现](assets/next-development-2026-11-11/container-start-fix/before.json)、[修正后对照](assets/next-development-2026-11-11/container-start-fix/after.json)、[真实宿主结果](assets/next-development-2026-11-11/container-start-fix/real-host-result.json)、[Docker回归](assets/next-development-2026-11-11/container-start-fix/integration.log)、[定向单测](assets/next-development-2026-11-11/container-start-fix/unit.log)、[后端载入](assets/next-development-2026-11-11/container-start-fix/live-restart.json)。

### SDK临时项目清理补验

最终清点发现SDK协商测试调用closeProject后删除临时目录，留下私有扩展数据卷。已将夹具改为removeProject；生产关闭项目保留数据卷的语义不变。只有项目资源删除成功才删除挂载源目录，失败继续汇总并打印保留位置。

修正后使用E盘隔离环境和现有Supervisor v5镜像复跑SDK集成：1通过、0失败、0跳过，整体退出0，四个测试扩展均完成真实MCP协商。此前遗留卷经安装/项目标签、包名称和无容器引用核实后精确删除；修正后的夹具未留下项目容器、数据卷或临时项目目录。最终只有3个原有userdata容器及6个原有保留卷，Ubuntu根文件系统仍为rw，Docker及1Panel两项服务均active。不将这项复验与1803项全量结果相加。

SDK夹具修正后的当前工作区TypeScript检查也退出0。证据：[SDK复验](assets/next-development-2026-11-11/smb-sdk-cleanup-final.log)、[类型检查](assets/next-development-2026-11-11/smb-types-sdk-closeout.log)、[单卷归属与删除](assets/next-development-2026-11-11/smb-sdk-orphan-cleanup.json)、[最终服务与资源清点](assets/next-development-2026-11-11/smb-inventory-closeout.json)。先前被审批拒绝的卷与未知归属卷仍保留，未重试删除。

## 最新增量：外部 WebDAV 与账号协调边界

2026-11-11 用户确认：跨 Pinory 由未来独立用户系统服务器联系双方，可以归入下一阶段。具体账号绑定、定向邀请、接受与授权地址交换已纳入[商业平台 P2-A](../commercial-platform-development-roadmap.md#p2-a附项跨-pinory-共享协调)。Core 不另建对等发现，也不向使用者枚举其它实例的项目。账号服务器可达并不代表文件网络已互通；实际文件数据走标准协议，受控中转后续单独设计。

本轮已在公共 files.sources 接口及文件 App 接入外部 WebDAV 连接：按项目保存连接名、HTTP(S) 地址、访问方式与保险库引用；保存和列出只查本地元数据，首次文件访问才授权、解析凭据和连接。连接可修改、断开，沿用原生所有者撤销与默认闲置回收。保险库失效会终止实际持有者，新执行重新解析凭据，不复用旧凭据代次的连接。界面是来源标题下列出文件夹，服务器设置与共享管理均留在 App 内。

该增量未把远端文件假装成本地完整文件系统：受管文本/二进制预览与现有文件编辑限 512 KiB；支持分页、元数据、建目录、改名/移动、删文件或空目录；未实现受管新建文件、远端上传、递归搜索和递归删除。列表返回可选操作能力，文件 App 禁用相应操作。普通程序通过已授权原生目录处理更大文件。保存有内容版本复核，但不声称分布式 CAS。外部连接目前要求绑定了原生视图的隔离 Worker，未向普通 HTTP 网关冒充该能力。本机模式使用操作系统已连接的目录。

Windows 绑定目录的真实编辑测试发现发布服务尝试重设临时文件修改时间，底层拒绝并导致 close 返回 EIO。生产发布参数已使用 rclone 的 local-no-set-modtime，停止重放修改时间；没有为扩展增加 Linux capabilities。

浏览器复验还找出了断开后的真实竞态：旧模块为等当前响应而延迟退出，却继续接收新的目录请求，可能向即将关闭的管道发送请求并报 EPIPE。现于退役开始立即关闭旧模块入口，等待当前响应和旧执行、宿主资源完成清理后才派发新调用，不重放已提交操作。真实 Worker 验证刻意保留断开响应 200ms，确认新请求等待并进入新实例；浏览器也验证断开后目录恢复，且无 EPIPE、RPC 关闭或运行时被替换的错误。

完整回归随后暴露另一条无必要的旧兼容链：首次准备当前 Docker 网络会枚举所有旧项目网络，删除项目时也会探测废弃网络，导致真实引擎超时。已删除自动迁移/清理，不扫描旧网络；当前网络仍验证安装身份与容器间隔离，并发准备合并。Docker 项目删除不触及安装级网络，Podman 仅回收它当前实际创建的项目网络。对应 40 项回归通过。会真正启动 Docker 的 Pi 扩展隔离场景移入串行集成组，断言完整保留，不通过跳过测试掩盖失败。

以下同实例生产通路与历史测试数字属于该增量之前的快照，不作为新外部连接代码的验收结果。最新增量验证单独登记。

### 最新增量实测

真实测试使用独立 E 盘发行包、WSL Linux 原生临时目录及准备好的 Supervisor v5 镜像；没有修改在用 Pinory、真实账号或业务文件。耗时采用单调时钟，避免系统校时影响。

| 检查 | 本轮实际结果 |
| --- | --- |
| 外部 WebDAV / 普通隔离 Worker | 1 个完整场景通过：登记幂等且不解析凭据、原生修改原件、受管分页/读取/版本保存、建目录/改名/删除空目录、凭据失效终止实际 Worker 后重新解析、改只读、自行断开期间新请求等待并进入新实例、默认闲置回收 |
| 外部服务真实停顿 | 最终代码复验暂停实际 WebDAV 进程；失败返回 3793ms，Core 继续 276 次心跳；其他请求可用，恢复后同一来源重新读取原件 |
| 同实例生产原生视图 | 1 个完整场景通过：真实原件读写、root/非root、独立只读、未授权不可见、单文件范围、打开句柄所有者撤销、权限切换、grant 撤销与到期；未调短默认 20 秒空闲，实际管理进程、发布者和所有者均回到 0 |
| 同实例真实传输停顿 | 最终代码复验失败返回 3006ms，Core 继续 277 次心跳，无关执行保持可用；恢复后同一挂载继续读取 |
| 文件 App / 真正编译的宿主 | 6 组功能检查通过，页面错误 0：共享表单、目录分页、邀请接受后改原件、断开与旧引用失效、外部 WebDAV 连接和真实编辑、自行断开后的目录恢复；iframe 不重载、无重复保存。桌面及 390px 手机宽度、日夜模式均截图；是 Chromium 响应式验证 |
| 运行时探测及安装权限修正 | 31 通过、0 失败、2 个环境跳过。已登记运行时探测失败明确返回真实原因，不再误申请安装；宿主安装标记通过能力转换后仍有效，但不能绕过显式调用目录、只读或来源权限。完整回归结果单独登记，不将定向结果相加 |
| 最后超时诊断补验 | 运行时专项 27 通过、0 失败、0 跳过，包含真实子进程超时后仍保留 timedOut 标志；Linux Node22 独立成品同样实测通过。此小修正发生在整套回归运行期间，单独登记；已同步独立发行辅助文件并核对 SHA-256，不将此前构建结果冒充包含该修正的重新构建 |
| 当前静态及合同检查 | 最终 TypeScript、依赖约束、扩展运行时依赖边界和独立 E 盘发行包构建均退出 0；57 份正式 Markdown、本地链接、43 个 JSON 示例、44 个 Host 方法检查通过 |
| 当前网络与 Pi 核心回归 | 40 通过、0 失败、0 跳过；覆盖并发准备、网络身份、管理员网络、项目删除及生命周期。旧网络只用于验证不会扫描或迁移，不保留兼容实现 |
| 最后完整工作区回归 | 退出码 0；普通组 1759 通过、0 失败、6 跳过；串行集成组 40 通过、0 失败、21 跳过。真实 Pi 扩展隔离场景在集成组通过。环境/显式启用条件不满足的用例不算通过；本机 Docker 已用于上列生产协议专项，不能把整轮中的跳过表述为机器没有 Docker |
| 显式启用 Docker 的补验 | 使用 Supervisor v5 镜像运行 8 个集成文件，首次 12 通过、1 失败、2 跳过；失败是测试侧用错误身份删除依赖准备回执。修正夹具后该文件 2 通过、0 失败、0 跳过。分别保留日志，不相加或把初轮失败改写为成功 |
| 最后夹具修正与类型检查 | 在真正普通扩展 Worker 内验证 App/插件均不能改写准备目录，再由宿主测试侧指定准备所有者注入回执缺失；自动修复及本机/隔离/本机依赖复用均通过。最终 TypeScript 退出 0，未放宽任何生产权限 |

完整回归日志见[本轮最后整套运行](assets/next-development-2026-11-11/full-connections-final-current.log)。整轮普通组读取测试后，另补充了超时标志的小修正和真实子进程用例；因此上述 1759 项不冒充含该新增用例的一次冻结源码回归，最后 Windows 27 项及 Linux 独立成品补验分开登记，不相加。整轮运行及临时项目根已正常退出和自动清理，未重启在用服务。

Docker 补验同时显式设置 PINORY_TEST_SUPERVISOR_IMAGE 与 PINORY_CONTAINER_IMAGE，验证 Files/Tasks 打开和重开、第三方 Pi 工具、多 Agent 共用项目容器、生产文件工具和模式切换、宿主文件/网络拒绝、并发会话与取消、固定容器以及 SDK/Files/Tasks/Browser 的真实 MCP 协商。两项跳过分别是未选定的外部安装 App 与只适用于原生 Linux root 的场景；后者的相关生产协议 root/非 root 边界另有专项实测，不能冒充同一个用例通过。[首次补验日志](assets/next-development-2026-11-11/connection-docker-enabled-closeout.log)。

依赖回执测试的两次失败均保留：第一次使用 Docker 默认执行身份，无法在准备目录注入故障；随后错误地假定原始 docker exec 指定 UID 65532 也应被拒绝，实际成功。原始 docker exec 属于宿主测试管理操作，不经过普通扩展的私有执行视图，不能作为扩展越权证据。最终改为在实际 App 和插件 Worker 内调用 unlink，确认返回 EACCES/EROFS/EPERM，而不是文件不存在；释放 Worker 后，测试侧才用准备所有者注入故障，继续验证生产自动修复。没有通过放宽生产权限使测试通过。[第二次失败](assets/next-development-2026-11-11/connection-docker-receipt-final.log)、[最终 2/2 通过](assets/next-development-2026-11-11/connection-docker-receipt-owner-final.log)、[最终类型检查](assets/next-development-2026-11-11/connection-types-owner-final.log)。这是整套回归之后的夹具修正和独立补验，没有重新宣称另一轮完整回归。

实际测试家目录在两条场景均通过且回收后删除。早前一次 Docker 引擎命令超时为失败证据保留，未算通过；该失败夹具随后按具体项目哈希核实无容器引用后清理。

本次另清理 4 个已核对无容器引用的测试卷，以及对应失败测试目录；真实 userdata 的三个项目卷和在用服务保留。清单见[清理记录](assets/next-development-2026-11-11/connection-cleanup.json)。验证脚本在清理失败时保留具体路径；启动时移除旧结果标记，失败运行不能留下之前的成功结果。

独立临时成品还清理了 244 个无入口引用的 connection 构建分块，共 6,141,161 字节；从 577 个非 connection 入口遍历相对依赖，保留仍可达的分块，核对全部入口哈希未变，没有清理生产代码或业务数据。见[构建清理清单](assets/next-development-2026-11-11/connection-build-cleanup.json)。最后运行时辅助文件的同步哈希见[成品同步记录](assets/next-development-2026-11-11/connection-runtime-sync.json)，真实子进程超时补验见[Windows 专项日志](assets/next-development-2026-11-11/connection-probe-timeout-final.log)和[Linux 成品补验](assets/next-development-2026-11-11/connection-timeout-linux.log)。

收尾另发现一个空且无容器引用的测试卷，以及之前中断回归的临时目录。自动审批以 blocked by policy 拦截清理命令，删除没有执行，不标为已清理。保留目录为 E:/pinory-next-validation/20261111/runtime/Temp/pinory-test-data-c6lqkw；卷为 pinory-extension-data-daa0613f-e401a1b782200f021a23。准确路径和检查记录见[待手动清理清单](assets/next-development-2026-11-11/connection-cleanup-closeout.json)。当时保留的整轮回归根 pinory-test-data-co8Pae 已在测试完成后由运行器自动清理；最后补验也已退出，最终目录和容器清点单独留证，不把在用容器状态变化归因于测试。[最终只读清点](assets/next-development-2026-11-11/connection-final-inventory.json)。

证据：[最终真实 Docker、断开交接及自然回收](assets/next-development-2026-11-11/connection-native-delivery.log)、[最终浏览器退出码及清理](assets/next-development-2026-11-11/connection-browser-driver-final.log)、[6 组浏览器结果](assets/next-development-2026-11-11/connection-browser-result.json)、[运行时与权限回归](assets/next-development-2026-11-11/connection-runtime-boundary.log)、[当前网络回归](assets/next-development-2026-11-11/connection-network-current.log)。早前[浏览器退役竞态](assets/next-development-2026-11-11/connection-browser-retirement-race.log)与[过期发行夹具失败](assets/next-development-2026-11-11/connection-browser-stale-fixture.log)保留，不冒充成功。

最新截图：[连接服务器](assets/next-development-2026-11-11/server-connect-desktop-day.png)、[外部来源日间](assets/next-development-2026-11-11/server-tree-desktop-day.png)、[外部来源夜间](assets/next-development-2026-11-11/server-tree-desktop-night.png)、[手机日间](assets/next-development-2026-11-11/server-tree-mobile-day.png)、[手机夜间](assets/next-development-2026-11-11/server-tree-mobile-night.png)、[按来源分组的手机侧栏](assets/next-development-2026-11-11/sources-sidebar-mobile-day.png)。

最后文档与扩展边界检查均退出 0，见[收尾检查原始日志](assets/next-development-2026-11-11/connection-docs-delivery-final.log)。

静态证据：[最终类型与依赖](assets/next-development-2026-11-11/connection-static-final.log)、[最终文档与扩展边界](assets/next-development-2026-11-11/connection-contract-final.log)、[最终独立成品构建](assets/next-development-2026-11-11/connection-build-final.log)。此前[完整回归第一轮](assets/next-development-2026-11-11/full-connections-final.log)有 Windows 子进程目录清理与容器镜像环境问题；[随后中断的一轮](assets/next-development-2026-11-11/full-connections-corrected.log)在 Python 准备时报目录范围拒绝，不能视作完整结果。单独完整模块复测 34 项通过；最终代码仍以新一轮完整回归日志为准。

## 前次交付：真实协议、原生视图与文件侧栏

此前“生产协议共享、原生挂载及真实远端故障隔离仍未完成”的三项现在已经落到生产代码，并通过真实Docker扩展Worker验证；正式合同见[文件来源](../../file-sources.md)。随后SMB也已按文首结果实测；网盘、跨实例账号协调和阶段一完整发行仍不能写成已完成。

| 层 | 当前实现 |
| --- | --- |
| Core | 邀请、接受、可信账号目录、授权、修订与执行所有者；公共files.sources/files.path，不按文件App名称放行 |
| 系统适配 | LinuxFileProtocols复用rclone WebDAV/FUSE；DockerNativeSources惰性发布精确原件，按执行所有者隔离原生视图；Supervisor v5管理层准备挂载，普通任务仍capabilities=0、生产seccomp且看不到FUSE/管理根 |
| 文件App | 来源标题11px、可折叠；31px文件夹行、缩进、选中高亮、只读图标、长名称省略；桌面/手机及日夜主题使用同一结构。共享管理留在iframe内，保存/接受/断开不切换页面 |

只读先在不可见准备区设定，再发布给任务；发布服务也只读。共享修订会停止真正持有打开句柄的执行所有者，其他任务继续工作。管理调用者自身的停止安排在响应结束后、最长2秒，避免断开请求杀掉自己的回复。权限页策略切换、依赖grant撤销与到期同样回收原生所有者；正常空闲后实际服务退出，不只是清空JS登记。

受管files.request已能理解稳定引用，文件App不会为了这些操作预先准备一次原生挂载；真正需要语言标准文件接口的Worker才调用files.path取得当前执行路径。普通原生文件读写不逐项RPC到Core。隔离HTTP未绑定原生视图时明确失败，不能假称所有传输均有原生能力。

### 本次实际验证

| 验证 | 本轮结果与边界 |
| --- | --- |
| 生产Docker/真实Worker | 1项完整场景通过：root及非root任务原件读写、独立只读、未授权不可见、单文件不泄露同目录文件、稳定引用往返、接受前拒绝、断开后拒绝、权限切换、grant撤销及到期 |
| 真实传输停顿 | 最终复验暂停实际WebDAV发布容器；FUSE读取3009ms失败，Core事件循环继续277次心跳，其他本地任务可用；恢复发布后同一个挂载继续读取原件。不是模拟超时返回 |
| 默认空闲回收 | 未调短20秒周期、未强制关闭服务；管理进程、发布服务、来源所有者记录最终均为0 |
| 成熟协议适配器 | Linux真实rclone/WebDAV/FUSE两项通过：错误凭据、只读挂载/发布、符号链接拒绝、并发合并、容量限制、空闲、撤销、真实静默TCP故障及准备期间取消 |
| 文件App浏览器 | 最终Windows宿主＋WSL Docker＋独立无源码发行包，5组检查通过且脚本退出码0，项目删除及临时目录清理通过；真实原件修改、分页不重叠/重放、断开、390px宽度及iframe不重载，页面错误0。Chromium响应式，不冒充Safari/手机真机 |
| 回归 | 最终全量：普通1754通过、0失败、6跳过；集成39通过、0失败、20跳过，退出码0。之后清理修正53项定向通过，不与全量相加。首轮普通1745通过、9失败的日志保留：旧镜像/路径夹具、App多余原生转换、空闲测试未同步模拟Date |
| 静态检查 | TypeScript通过；正式文档57份、480本地链接、43JSON示例、44Host方法检查通过；后续文档编辑继续复查 |

证据：[最终生产Docker及自然回收](assets/next-development-2026-11-11/native-docker-cleanup.log)、[协议适配器](assets/next-development-2026-11-11/protocol-adapter-linux4.log)、[最终全量](assets/next-development-2026-11-11/full-native-final.log)、[首轮全量](assets/next-development-2026-11-11/full-native-delivery.log)、[53项清理回归](assets/next-development-2026-11-11/cleanup-targeted-final.log)、[最终浏览器及清理](assets/next-development-2026-11-11/sidebar-final-verified.log)。

后续清理复验暴露了两项问题并已修正：未使用原生来源的Worker也额外启动一次Docker/Node清理，现合并到原有任务清理，只有真正使用来源视图才走受信任卸载；浏览器脚本使用单一“加载中”文本遇到树和目录同时加载会歧义，现等待所有相关区域完成。先前sidebar-delivery只有功能5组通过，项目删除清理失败，不能将该次脚本称作整体成功；其日志保留。项目资源不能确认释放时，验证脚本保留临时目录并打印完整路径，避免先删文件再留下悬空容器。

已按具体installation/project标签及workspace挂载核实，删除28个旧测试容器及其28个匹配数据卷。三个真实/归属未确认的userdata容器及数据卷保留。自动审批拒绝递归删除目录命令，返回blocked by policy；未绕过。随后只读核对这28个容器涉及的7个Windows测试根目录均已不存在，不再把它们列为待手工删除。独立发行包、测试日志和审阅截图继续保留为交付证据。

截图：[桌面日间](assets/next-development-2026-11-11/sources-tree-desktop.png)、[桌面夜间](assets/next-development-2026-11-11/sources-tree-desktop-night.png)、[手机日间侧栏](assets/next-development-2026-11-11/sources-sidebar-mobile-day.png)、[手机夜间侧栏](assets/next-development-2026-11-11/sources-sidebar-mobile-night.png)。

### 保留的范围与发行门槛

外部SMB已接入并按文首最新结果验收；SFTP/网盘驱动未接入；跨Pinory账号协调及两个完整实例的账号邀请端到端归入下一阶段P2-A，不再列为本轮标准协议通路的前置任务。实际网络服务停顿已测，但未承诺任何任意内核/磁盘故障均可取消。总容量策略接口仍需可信、不可被原生程序绕过的系统配额适配器，不能将之前被绕过的XFS实验接成生产实现。独立macOS、Safari/手机真机、真实本机/NAS切换及长期资源曲线仍按发行门槛登记；没有修改在用服务，也未做真实模型付费请求。

### 历史实施快照

下文保留早前选型和失败证据。“原生协议未产品接入”等描述仅指当时快照；当前生产边界以本节和正式文件来源合同为准，不把历史通过数或实验冒充本次验收。

## 历史职责边界与代码落点

| 层 | 本轮职责与实现 | 不放入该层的内容 |
| --- | --- | --- |
| Core | file-source-management、workspace-access、control-plane/shares：来源身份、可信接收者、邀请、访问授权、共享原件及变更通知；project-file-upload/storage-policy：通用流创建和可信容量策略 | 文件来源树、连接表单、浏览偏好、App 业务依赖 |
| 系统适配 | Runner、Supervisor、Docker 与平台进程层执行隔离、停止和 CPU/内存预算；rclone/FUSE、所有者来源视图及实际租约回收已接入并按文首结果验证 | 普通扩展的 SYS_ADMIN、Docker socket、整盘或 host-roots 挂载 |
| 文件 App | FileSourcesPanel 和 file-api 提供接收/拒绝/断开、新建共享、来源分组、目录浏览、上传命名及错误提示 | 自己授予文件权、自己注册可信账号目录、自己实现协议栈或配额 |
| 其他扩展与 Agent | 同一 files.sources/files.request/files.upload 合同；Agent 工具同样遵守邀请和原件范围 | 文件 App ID 特权、通过 Agent 代改受限授权、跨项目 Agent 调度 |

已删除宿主私有来源管理页、manageSharedFiles 前端桥和 /api/file-sources 路由。真实普通 App 身份的测试验证了 file-sharing 与普通文件读取权分别生效，不依赖内置文件 App 身份。扩展经 Agent 查询来源也经过同一个 manageAuthorizedFileSources 函数，不因间接调用绕过来源或文件读取权限；修改授权仍禁止借 Agent 代办。

## 本轮实际变化

- 公共 Host API 与能力类型移入 resources/extension-runtime，Core 与 SDK 同向依赖；Node/Worker/HTTP 的普通 JSON 操作共用 extension-host-dispatch。同步对象、回调与前端最小集合仍按真实传输能力区分。
- 共享按单项 SQLite 事务修改；接收者先处于 pending，接受才得到目录及文件访问；升级读写权限需要重新接受。拒绝、断开、重邀和撤销不删除原件。企业/云端由可信目录解析账号，不暴露全部项目。
- 来源登记变化只通知相关项目，接收者看不到其他接收者名单；来源列表仅查登记。进一步移除了列表路径展示及本地写入通知里的真实路径探测，避免顺手触及其他离线来源。实际文件操作仍重新校验原件、权限和版本。
- 二进制上传贯通 Node/Worker/HTTP、聊天附件和文件 App：背压、取消、实际字节限额、原子创建及不覆盖已有文件。JSON 通道和预览的原有限制不因此取消。文件 App 保留自己的上传名称与进度交互。
- 容量策略本地默认不限，不加 UI。可信 Provider 支持单次上传和总目录限额；原生 quota adapter 负责实际整目录执行，撤限使用 ensure(projectDir, undefined)，同项目变更串行且失败可重试。没有原生适配器时，有限总容量明确失败；本轮未实现生产原生 quota adapter。
- 现有空闲模块按插入顺序维护有界索引，不再在每次淘汰时排序全 slot；后台登记失败使用有界退避。正常启动移除旧控制面数据导入器，不增加旧布局或旧扩展运行兼容。
- 两处全量回归失败来自旧夹具：打包 App 仍上传 Base64 JSON，Agent 共享仍直接授权。现已改为二进制上传与接收邀请流程，两个完整测试文件复测 16/16 通过；没有恢复旧生产合同。
- 追加通用原生系统读取适配器 native-filesystem/native-filesystem-worker：Core 保留路径与权限决策，Worker 仅使用系统目录和元数据接口，文件 App 消费结果并显示分页错误。续读保留真实目录句柄，不全量 readdir 或重扫前缀；不透明游标绑定调用者、路径和过滤选项，不充当授权。线程按需创建、有界、超时与空闲回收；超时线程实际退出前不返还名额，项目内读取保留名额。目录读取是只读执行，不对扩展增加任何挂载或系统管理能力。
- 文件 App 的原生项目目录也改为 App 内增量句柄分页，最多保留8个句柄、20秒闲置回收；不让普通本地文件枚举绕行 Core。单项结果改用 lstat，受管来源用通用 stat，避免在大目录创建/移动成功后因目标不在第一页而误报失败。新建空文件走原子创建，重名不截断原件。
- 重复的系统枚举和lstat实现已合并到runtime/native-directory：不包含Core授权、线程池或App浏览状态。Core Worker与文件App分别持有各自生命周期，公共合同不增加强制SDK依赖；正式职责表见[架构](../../architecture.md)。
- 受管搜索改为一个有界原生读取作用域延续多个目录句柄操作，Core继续选择和授权子目录；原生执行等待与CPU处理预算分开，仍限制墙钟时间、条目数及结果数。线程、权限与文件App浏览状态各自归属原层，没有为文件App增加Core私有入口。
- 宿主停止先拒绝新业务/升级连接，重复信号共用同一清理；等待已启动的后台准备后逐项清理，一项失败仍处理其余所有者。MCP最后租约在请求准备或响应中释放时，模块保留剩余截止时间；完成旧工作不能再增加五分钟，新所有者/新请求仍正常保活。
- 完整集成回归暴露手机导航在滑动后有pointerdown/up却没有兼容click。现由导航自己的指针手势同时识别点按和滑动，点按选择、滑动只预览；鼠标和键盘保留原生按钮操作。真实浏览器新增“主动屏蔽兼容click后点按仍选中”的断言，不用固定延时掩盖。
- Pi第三方桥接增加原生限定事件与命令的JSON子集，回调代码仍在授权Worker。Pi保留事件顺序、结果聚合和工具循环；历史载荷发送前使用既有agent-use授权，未订阅事件不传输，不传逐Token投影。同步会话树／投影、Provider及TUI等仍不支持。测试夹具曾误用agent-cooperation类别和直接dispose，分别导致等待审批和目录占用；修正夹具后真实Pi回合、本机与Docker Worker验证通过，没有放宽生产权限或改变停机合同。

## 本轮运行验证

追加的Pi生命周期审查确认：只给原生emit设置超时不等于取消其内部回调；排在后面的包可能迟迟收不到清理事件。现由会话持有PiRuntimeOwner，全部包共享四秒协作期限，退出先取消普通请求，关闭回调用独立信号；到期及创建失败均逐项回收资源。真实原生Pi测试覆盖正常退出、包关闭回调挂起、前置原生回调挂起，均检查项目子进程实际消失，仍只发生两次预期模型请求。声明共用纯合同校验，未增加App特例或第二个事件runner。

本次开发中曾引入Node strip-only不支持的TypeScript参数属性，源码测试和同时进行的一轮回归确实失败；已改为显式字段初始化，修正后的29项会话/原生Pi定向回归和11项合同/Worker/资源所有者单测通过。中间失败日志保留，后续全量验证需单独记录，不能把该轮改写为通过。

证据原始目录：E:/pinory-next-validation/20261111/。精选证据归入本页同名 assets 子目录；结果有重叠，不相加充当独立覆盖量。

| 检查 | 本轮结果 | 实际范围和限制 |
| --- | --- | --- |
| 全量普通测试 | 初轮1715通过、2失败、5跳过；修复后1718通过、5跳过、0失败 | 共1723项、324个文件；后续授权收口另以62项定向回归验证，不将两轮相加 |
| 后续完整回归 | 普通1728通过、5跳过；集成34通过、17跳过；0失败 | 普通1733项、326个文件；全套完成后原生组件合并另以51项定向复跑，不把重复运行相加 |
| 全量集成测试 | 34通过、17跳过、0失败 | 跳过项包括未配置镜像/安装包的场景；不等于 Docker 全部已覆盖 |
| 搜索追加后的完整回归 | 普通1735通过、0失败、5跳过；集成33通过、1失败、17跳过 | 集成失败是滑动后点按未选中；后续有真实事件取证与产品修正，不能把当时这轮写成全通过 |
| 生命周期修正后普通组 | 1737通过、1失败、5跳过 | 失败在Codemode清理临时项目时的容器引擎检查超时。该场景实际使用Docker，已归入串行集成组；随后完整断言单独1/1通过，不抹去本轮失败 |
| Docker 专项 | 6通过、1跳过、0失败 | 真实依赖、模式切换、文件工具、并发/取消、固定容器、根 Supervisor；CPU/内存设定与撤销不换容器 ID |
| Linux 项目所有者 | WSL Linux root 补测1/1通过 | UID/GID1000 写入绑定原件；任务无 Linux capabilities，仍隐藏 .pi；不是独立 Linux 发行版或 macOS 验收 |
| 上传与额度 | 4/4通过 | 32 MiB 流、实际字节限额、取消清理、并发改限/撤限/重试；非真实总容量原生适配器 |
| 来源与文件回归 | 35/35；后续来源与文件组21/21 | 权限、来源事件、原件、版本与拒绝；离线目录为受控本地模拟，不是真实网络卡死恢复 |
| 普通扩展来源授权 | 3/3，后续组含新增元数据回归 | 非文件 App 的普通扩展同样使用 file-sharing 与 files-read |
| 最后授权与传输回归 | 62/62通过 | Agent 经扩展来源查询不能绕过授权；同项目合作、HTTP共用分发与句柄归属 |
| 追加目录与当前消费者回归 | 前轮48/48、共用组件后51/51、搜索作用域后55/55通过 | 含隐藏项筛选分离、符号链接拒绝、句柄关闭、App原生分页、单项元数据、大目录/重名创建和作用域释放；卡死预算为受控模拟，不是真实断网验收 |
| MCP/模块生命周期定向回归 | 50/50通过 | 先证明最后租约在旧请求中释放会丢失期限，再验证修正；后加的新请求/新所有者保护也已进入当前普通组通过项 |
| Linux真实空闲和停止 | 独立发行Files/Tasks业务通过；六分钟后App新增进程0，Core仍存活；停止退出码0 | 真实Linux Node22、WSL原生ext4；连续两次停止信号，未强杀、已观察子进程残留0，不修改生产空闲周期或强制GC |
| Windows真实空闲复测 | 修正采样工具后通过；六分钟后App新增进程0，Core仍存活 | 真实Node22，采样错误0，停止后已观察子进程残留0；Windows使用受管终止，不冒充Linux信号下的正常退出。前轮采样超时失败保留 |
| 导航回归 | 修正后定向1/1通过，当前完整集成中的该场景也已通过 | 滑动不选中，点按直接选择，兼容click被屏蔽时仍生效；单独截图补跑曾在进入浏览器前遇模式切换500，该次不算通过 |
| 测试资源回收 | Codemode真实夹具1/1通过 | 修正临时项目删目录前未删除自身容器和私有卷；不改生产空闲周期 |
| Pi回调、命令与资源所有权 | 8项Worker单测、2项资源所有者单测、1项合同校验通过；独立Node22的6项本机／Docker／原生Pi集成通过 | 正常退出、包回调挂起、前置原生回调挂起和真实资源加载后的创建失败均确认实际进程消失（ESRCH）；校验事件顺序、context聚合、稳定段落和两次模型请求；不是完整Pi API验收 |
| 公开 SDK | 前后端消费者类型检查，真实 HTTP 网关提交2 MiB流通过 | 临时 SDK 不含 app/；宿主 registry 注入，并非独立生产第三方依赖树 |
| 真实文件 App | 先前4组、目录追加后5组通过，无页面错误 | 最新重新编译宿主与目录Worker，真实App原件写入、游标续读不重叠/不重放、断开后游标拒绝、焦点、手机宽度及iframe不重载 |
| Windows独立生产依赖 | 真实Node22.21.1及24.22.1均通过 | 独立pnpm冻结生产安装、25171个依赖文件，无仓库junction、无app/tests源码；Files/Tasks真实MCP、业务和整模块重载后持久化，各5组来源浏览器验证 |
| Linux独立生产依赖 | WSL原生ext4、真实Linux Node22.21.1通过 | 重新冻结安装Linux生产依赖，无源码、无指向仓库的依赖链接；Files/Tasks真实MCP、业务、重载和持久化；不是Linux安装器或macOS验收 |
| 独立成品重复重载 | Windows与Linux各2款App×32次完整模块重载通过 | 实测Core及其子进程RSS/句柄/CPU；业务只创建一次，每次确认持久化；宿主退出后已观察子进程均为0。没有强制GC，没有修改生产保温周期 |
| 来源规模与目录回收 | 300来源项目、2400共享登记；32轮各1024条目 | 来源实际目录未创建，登记分页p50 6.42ms/p95 26.93ms；线程/挂起读取/游标/退役线程最终均为0；不代表真实远端或长期无泄漏 |
| 文档 | 56份Markdown、428个链接、43个JSON示例及44项公开方法检查通过 | 不是运行测试；后续合同编辑后需重查 |

当前实现的 TypeScript 检查通过。先前临时发行使用仓库 node_modules junction，不能证明独立依赖完整；后续已另建独立冻结生产依赖树，并以真实Windows Node22/24分别运行成品与5组浏览器验证。验证脚本记录实际进程版本，不再将Node24登记为Node22。独立依赖树验证仍不等于完整安装/升级/跨平台发行验收。没有进行真实模型付费请求，因此不提供本轮供应商缓存命中率或额外 Token 数字。

共用原生组件后的类型检查和51项定向回归均通过，Windows/Linux真实Node22成品分别完成64次模块重载。Files阶段进程树RSS：Windows约318–327MiB、Linux约339–362MiB；Tasks阶段Windows约383–403MiB、Linux约428–443MiB。Files/Tasks阶段的系统句柄分别为Windows约775–778/824–826、Linux76/91。这些多轮重载数据本身不证明自然空闲回收。随后另以Windows/Linux各六分钟自然等待补验：App新增进程均退出、Core仍存活，未修改默认周期或强制GC。二者都不证明远端故障隔离或长期无泄漏。Linux的Core堆在重载后段仍增长，未据此认定泄漏或宣称长期稳定，需保留后续长测。

## 追加：受管读取与当前回归

Pi资源所有权修正后的完整工作区回归已退出0：普通1746通过、5跳过；集成39通过、17跳过。它是新增受管文件读取之前的完整快照，不能将后续定向结果相加冒充一次完整运行。[完整日志](assets/next-development-2026-11-11/full-owner-final.log)。

受管read/readBinary现已接入与目录操作相同的系统池，最多8个物理线程、保留2个项目内名额。普通文件在Worker内读取及计算版本，使用O_NOFOLLOW和O_NONBLOCK，拒绝目录/FIFO/设备，按实际字节最多读取限制加一字节判限；结果以可转移缓冲返回。Core在返回内容前重新检查共享授权和执行模式，不缓存允许结果。短期同调用者/来源复用线程，20秒闲置回收；内容、表单、文件树和界面状态均不进该池。没有增加文件App特例或强制App原生读写转发。

本轮Windows Node24与真实Node22定向均37通过、1跳过；FIFO场景在Windows跳过。Linux Node22用原生临时目录38通过、0跳过，包含FIFO、符号链接和设备拒绝。第一次Linux夹具位于Windows映射盘，36通过、2失败：映射盘不支持mkfifo，共享搜索达到既有处理预算而缺少目标；原生目录复测通过不代表映射盘搜索问题已解决。首次新增测试的类型检查曾因两个mock参数缺少类型失败，已显式补充NativeFileInput，当前类型检查通过。

独立冻结生产依赖树、没有app源码的Windows Node22成品中，系统池与通用文件测试31/31通过；真实文件App的5组浏览器检查通过，包含共享接收、原件写入、目录续读、断开及iframe/宿主导航稳定。路径解析、授权预检与写入/变更仍有同步调用；不能把内容读取的隔离表述为所有远端I/O已经隔离。

新增读取后的普通组整轮1752通过、6跳过、0失败。最后移除一次多余的完整内容复制后，再跑Windows Node22定向37通过/1跳过、Linux Node22原生目录38通过/0跳过、独立Windows Node22成品31/31通过。整轮普通组、前一快照集成组和这些追加定向测试分别登记，不相加、不冒充同一源码快照的全量结果。

最后版本的独立成品系统读取测量：每次1MiB，首次119.96ms；同一所有者/来源连续64次p50 4.00ms、p95 7.44ms。默认20秒闲置后实际Worker数归零，未调短周期或强制GC；进程RSS从63,160,320B升至90,329,088B，闲置后64,405,504B。这仅测系统读取池，未包含Core路径/授权预检、界面或远程协议，不据此声明App冷启动加速比例或长期无泄漏。

证据：[当前普通组](assets/next-development-2026-11-11/full-native-read-units.log)、[最终Windows](assets/next-development-2026-11-11/native-read-final-node22.log)、[最终Linux](assets/next-development-2026-11-11/native-read-final-linux22.log)、[最终独立成品](assets/next-development-2026-11-11/native-read-final-independent22.log)、[短时测量](assets/next-development-2026-11-11/native-read-final-performance.json)、[浏览器](assets/next-development-2026-11-11/native-reads-browser.log)、[首次Linux失败](assets/next-development-2026-11-11/native-reads-linux22.log)、[最终类型检查](assets/next-development-2026-11-11/typecheck-native-final.log)。

## 原生协议实验与明确未完成项

以下是选型过程的实验快照。总容量 XFS 适配仍未交付；来源视图、原生租约、只读、撤权与真实 WebDAV 停顿后的恢复随后已接入生产并在本页“最新增量实测”验收。这里的实验剩余项不作为第二套当前待办；跨 Pinory 账号协调按用户确认进入下一阶段。

XFS项目配额追加实验：临时400MiB loop文件系统启用prjquota，确认Accounting／Enforcement为ON、project41001硬限额8192KiB。UID1000且清空capabilities的所有者仍能用FS属性接口将目录、子目录和文件的project ID改为0。故未连接生产XFS适配器；总容量策略仍须有可兑现且不能由普通原生写入者绕过的可信系统适配。实验容器已按--rm退出，未操作业务卷；确认没有依赖容器后，专用镜像已精确删除，[清理记录](assets/next-development-2026-11-11/cleanup-quota-image.log)。

临时专用镜像安装 rclone/fuse3，真实发布 WebDAV、挂载读取/写入来源原件并验证独立只读挂载。每个连接进程约45–47 MiB RSS，不能按数千登记来源逐个常驻。仅两个临时协议容器，不是两个完整 Pinory 实例或真实跨服务器验收。

晚挂载补测使用只读系统根、独立用户/进程/网络命名空间、正常 dev/proc 视图和丢弃能力：

| 视图 | 晚到来源可见 | 向来源写入 |
| --- | --- | --- |
| 可写父目录 | 是 | 成功 |
| 只读父目录 | 是 | 仍成功，未满足只读目标 |
| 来源根被遮蔽 | 否 | 没有入口 |

这证明只读父目录不能代替晚挂载本身的只读设置。实验未覆盖生产 seccomp、完整隐藏根、凭据及所有权限组合，不是生产安全验收。没有为了让原型通过而修改 Supervisor 共享禁令或给普通扩展管理能力。

当时实验留下的项目包括：可信系统适配层中的每执行所有者来源视图、原生路径租约与闲置回收、具体来源只读、撤权与活动句柄、断线重连和卡死 I/O 隔离、两个完整实例端到端共享。后续生产进展以本页开头为准。目录 list/browse/stat/search 的枚举与元数据已移出主线程，文件 App 本地目录取消全量排序并在 App 内分页；一般路径解析和权限预检仍有同步调用，不能由 WebDAV 故障实测推论所有远程文件系统都不会阻塞。这一实验快照之后SMB已接入并实测，网盘尚未交付；两个完整实例的账号协调归下一阶段。

追加的所有者视图实验使用现有生产cBPF、只读系统根、bwrap消费式bind-fd和无能力任务，分别验证只读、可写及未授权视图；来源在任务已运行后才发布。只读属性在隐藏的准备挂载中先设好，再把该只读挂载发布到对应视图，避免可写挂入后再改只读的窗口。三者均未看到其他所有者的来源或管理根，fd4在任务中已关闭。

刻意保留打开的文件句柄后，普通umount返回EBUSY；lazy卸载后新路径查找消失，旧句柄仍能读到original。随后停止该所有者，确认实际shell进程消失，另一个可写所有者继续存活。该结果支持撤权时回收受影响所有者，不能宣传卸载即可撤销旧句柄。测试没有使用真实协议、凭据或故障远端；没有修改生产Supervisor共享禁令。初次夹具的用户/目标目录设置失败记录保留，不列为产品验证通过项。

相关证据：[所有者视图结果](assets/next-development-2026-11-11/owner-views-protected.log)、[可重复实验脚本](assets/next-development-2026-11-11/owner-views.mjs)、[Pi合同与所有者单测](assets/next-development-2026-11-11/pi-contract-owner-unit.log)、[真实资源创建失败回收](assets/next-development-2026-11-11/pi-startup-owner-corrected.log)、[独立成品Node22与Docker](assets/next-development-2026-11-11/pi-owner-release-complete.log)。

### 所有者视图实验复现

从仓库根运行下列命令；需要本轮已有的Ubuntu/WSL Docker引擎、supervisor-v4测试镜像及Node22运行时。脚本与cBPF一同保存；可先从当前源码重新生成过滤器。特权只授予这个临时实验容器，任务内部仍加载生产过滤器并丢弃能力，不是给App新增权限。

~~~powershell
& './runtime/node/22.21.1/win32-x64/node.exe' --experimental-strip-types --input-type=module -e 'import {writeFileSync} from "node:fs"; import {createSupervisorSeccompProgram} from "./app/core/security/sandbox/supervisor-seccomp.ts"; writeFileSync("docs/research/verification/assets/next-development-2026-11-11/owner-views.bpf",createSupervisorSeccompProgram("x64"));'
& 'C:/Program Files/WSL/wsl.exe' --distribution Ubuntu --user root --exec /usr/bin/docker --host unix:///var/run/docker.sock run --rm --user 0 --network none --read-only --cap-add SYS_ADMIN --cap-add NET_ADMIN --cap-add SETPCAP --security-opt seccomp=unconfined --tmpfs /run --tmpfs /tmp --mount type=bind,source=/mnt/f/Pinory/docs/research/verification/assets/next-development-2026-11-11,target=/probe,readonly --mount type=bind,source=/mnt/f/Pinory/runtime/node/22.21.1/linux-x64,target=/node,readonly pinory-security-runner:supervisor-v4 /node/bin/node /probe/owner-views.mjs
~~~

Docker命令本轮已按上述挂载和参数重跑，退出0：[复现结果](assets/next-development-2026-11-11/owner-views-reproduced.log)。安装位置变化需同步调整两处明确的只读源路径，不应改成挂整盘。实验只验证所有者视图和撤权时的实际进程回收，没有启动协议服务器或连接真实NAS。

## 发行与清理边界

真实本机/NAS切换、完整安装发行、macOS与Safari/手机真机、长期资源曲线不在本轮已通过项中。独立Windows生产依赖树已补验，其他平台逐项记录。用户报告真机暂未见问题与工程验收分别记录。共享原生目录、SMB/WebDAV故障恢复已按本轮专项实测；上述发行/平台/长期测量仍不能由这些结果替代。

Linux独立生产依赖树随后也已补验；它不替代Linux发行安装、NAS迁移或真实跨服务器场景。本轮生产原生协议和安全视图已经接入并通过已列明的协议专项；不将有限协议覆盖外推为任意远端系统调用保证，也不放宽普通扩展的挂载边界。

23份过期 research 文档此前已删除，当前保留5份主文档，本轮不再创建研究日记。自身协议容器和网络由脚本退出清理；按工作目录和卷标签核对后删除本轮遗留的2个 Codemode 容器及2个私有卷，专用协议镜像也已删除。已确认空目录用非递归方式删除。保留必要日志、截图与可运行临时发行；F:/Pinory/userdata 和在用容器不清理。

历史F:/Pinory/docs/research/assets清理曾被自动审批拒绝；本次只读复查该目录已经不存在，无法据此判断由谁清理，不再列为待用户删除。基线patch保留，untracked-baseline.txt仅是文件名清单，不能冒充未跟踪文件内容备份。

删除E:/pinory-next-validation/20261111/下docker-test-home、test-home、temp及runtime/Temp/pinory-test-data-Mn5izj曾在执行前被自动审批拒绝。本次未重试或绕过；03:00UTC只读复查四处均已不存在，不再提供失效路径让用户删除。其消失不记为本轮自动清理成果。

追加核对后已删除F:/Pinory/--help/中的两份旧react-controls预览误输出及空目录；它们是基线中已有的明确测试截图/报告，不是业务数据。未清理来源不明的根.pi，未重试上述已拒绝目录。Linux独立安装使用新建/tmp专属目录，验证完成已按校验后的专属前缀清理。

## 精选证据

- [全量初轮](assets/next-development-2026-11-11/full-current.log)、[普通组最终复跑](assets/next-development-2026-11-11/unit-final.log)、[后续授权/传输回归](assets/next-development-2026-11-11/source-guard-final.log)。
- [Docker专项](assets/next-development-2026-11-11/docker-current.log)、[Linux项目所有者](assets/next-development-2026-11-11/linux-owner-corrected.log)、[上传/额度](assets/next-development-2026-11-11/storage-policy-latest.log)。
- [浏览器结果](assets/next-development-2026-11-11/browser-result.json)、[SDK结果](assets/next-development-2026-11-11/sdk-result.json)、[来源元数据回归](assets/next-development-2026-11-11/metadata-current.log)。
- [追加目录回归](assets/next-development-2026-11-11/directory-final.log)、[追加目录浏览器结果](assets/next-development-2026-11-11/directory-browser-result.json)。
- [当前48项回归](assets/next-development-2026-11-11/directory-app-stat-current.log)、[当前类型检查](assets/next-development-2026-11-11/typecheck-current-final.log)、[规模与回收](assets/next-development-2026-11-11/source-resources.json)。
- [独立依赖布局](assets/next-development-2026-11-11/independent-layout.json)、[真实Node22成品](assets/next-development-2026-11-11/independent-production-node22.log)、[真实Node22浏览器](assets/next-development-2026-11-11/browser-independent-node22.log)。
- [追加完整回归](assets/next-development-2026-11-11/full-followup-current.log)、[共用原生组件回归](assets/next-development-2026-11-11/native-directory-shared-current.log)、[当前类型检查](assets/next-development-2026-11-11/typecheck-shared-native-current.log)。
- [Linux独立布局](assets/next-development-2026-11-11/linux-independent-layout.json)、[Linux成品](assets/next-development-2026-11-11/linux-independent-production-shared-native.log)、[Windows重载资源](assets/next-development-2026-11-11/production-reload-resources-node22.json)、[Linux重载资源](assets/next-development-2026-11-11/linux-production-reload-resources.json)。
- [文档检查](assets/next-development-2026-11-11/docs-shared-native-current.log)、[追加精确清理](assets/next-development-2026-11-11/cleanup-followup.json)。
- [动态挂载只读风险](assets/next-development-2026-11-11/protocol-boundaries-corrected.log)、[精确清理记录](assets/next-development-2026-11-11/cleanup-current.json)。
- [桌面来源树](assets/next-development-2026-11-11/sources-tree-desktop.png)、[手机日间](assets/next-development-2026-11-11/sources-mobile-day.png)、[手机夜间](assets/next-development-2026-11-11/sources-mobile-night.png)。

## 操作审批与扩展隐私复核

[2026-11-11 审查报告](permission-approval-audit-2026-11-11.md)保留审批控制数据、后台请求可信来源、嵌套授权、敏感文件视图及凭据授权范围的五类历史复现。随后用户批准实施，具体改动、真实 Docker、性能与模型缓存结果见[审批整改验证](permission-approval-hardening-2026-11-11.md)；不以审查阶段的历史测试代替本轮验证。
