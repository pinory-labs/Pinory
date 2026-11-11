# 扩展后台工作

后台 Agent 回执固定 `agentId`；首次提交可指定本项目成员，省略则按项目默认项解析。已有业务键及通道绑定不跟随默认项或页面切换。扩展来源、权限上限和安装身份在等待、恢复与回复中保留。旧回执没有可信归属时保留 ID 和结果，未完成项明确中断，不猜处理者或自动重放。见 [多 Agent](agents.md)。

App 和插件共用本合同。前端页面、定时工作、持续消息连接分别持有资源，MCP 连接不承担调度或页面保活。游戏、动画、前台音视频由 App 的页面生命周期处理。

可直接安装的示例：[普通定时工作](examples/scheduled-plugin/README.md)、[等待 Agent 并接续结果](examples/scheduled-agent-plugin/README.md)。后者经过真实 Host API、Worker 自然退出和新 Worker 接续测试；默认不配置 prompt 时不调用模型。

## 启用和后台运行

`apps.entries.<id>` / `plugins.entries.<id>` 使用两个独立字段：

```json
{"enabled":true,"backgroundEnabled":true}
```

扩展管理页只编辑当前项目的有效值，保存项目覆盖，不另设全局编辑页。项目明确设置优先于全局默认，`false` 不会被当成缺省。两层都没有设置 `backgroundEnabled` 时默认关闭，新安装的扩展不会自动开始后台业务。只有声明 `projectServices` 的包显示后台开关；顺序为后台运行、启用。

未明确开启后台时不运行后台，不自动改写项目设置。普通首屏不等待后台准备。

`background.schedule()` 返回 `{scheduled:true}` 表示计划已持久登记；后台关闭时返回 `{scheduled:false,reasonCode:"BACKGROUND_DISABLED"}`。Node、Worker 和 HTTP Host API 使用同一回执。应用应按回执显示状态，不能将 Promise 正常返回当成一定会执行；登记成功也不代表业务已经完成。缺少预授权等执行错误仍由后台状态报告。

关闭后台运行仍可打开 App、使用工具和手动执行；停止该项目的自动调度与持续监听。取消后台工作不改变其它项目的设置，也不卸载仍由打开页面持有的前台运行环境。仅修改后台开关不刷新聊天工具、重建会话或断开前台页面。

## 定时与一次性工作

清单使用 `lifecycle: "project"`，声明短暂的登记入口和执行入口：

```json
{
  "lifecycle":"project",
  "projectServices": {
    "reminders": {
      "mode":"scheduled",
      "entry":"./background.ts",
      "start":"registerReminders",
      "run":"runReminders"
    }
  }
}
```

两个导出均接收 `ExtensionServerApiRequest`。登记入口只在启动、项目登记、启用、配置或包修订变化后运行一次；不要在里面创建私有轮询计时器。

```ts
export async function registerReminders({ context }) {
  const next = await readNextBusinessDeadline(context.pinory.data.default);
  if (next === undefined) return;
  await context.pinory.background.schedule({
    serviceId: "reminders", planId: "next", dueAt: next,
    payload: { queue: "reminders" }
  });
}

export async function runReminders({ body, context, signal }) {
  // body: planId, executionId, scheduledAt, attempt, payload
  signal?.throwIfAborted();
  await processDueItems(context.pinory, body.executionId, signal);
  return { nextRunAt: await readNextBusinessDeadline(context.pinory.data.default) ?? null };
}
```

`schedule` 中同一项目、扩展、`serviceId`、`planId` 表示同一计划；再次登记替换尚未执行的计划。`dueAt` 是 Unix 毫秒时间戳，未填写时为五秒以后的一次唤醒，并非每五秒轮询。没有后续工作时返回 `null` 或不返回下一次时间，宿主结束该计划。业务状态更新时重新登记；取消使用 `background.cancel({serviceId,planId})`。

下一次间隔、时区、循环任务规则由扩展计算。宿主不解释业务队列，不扫描所有项目目录来寻找工作。等待期只保留 SQLite 登记和内存中的到期索引，不保留每个项目的插件 Worker。没有计划时停止调度时钟；未来有计划但尚未到期时，秒钟检查只读内存索引。

登记 payload 只保存小型业务引用，不保存凭据、完整文件或会话内容；上限 20 KiB。登记上限 10,000，待执行和运行记录合计上限 1,000。业务保存与登记属于两个存储，不能把登记失败当成可以重放业务写入的依据。

宿主先持久登记准备工作，再调用 `start`。准备失败后按一秒起步、最长五分钟的退避自动重试，重启后保留；准备使用独立的两个并发名额，每次最多三十秒，不占满普通工作的四个名额。`start` 必须可以安全重复执行，只核对原始业务数据并更新登记，不直接收费、发消息或执行订单。普通业务 `schedule` 失败时，宿主同样安排准备工作修复索引；若登记库本身不可用，修复请求写入独立的 `background-repairs/` 小文件队列。该目录只在启动读取一次，随后检查内存中的重试时间，不逐秒扫盘。

业务代码仍应显示“数据已保存，后台尚未同步”，不要重复保存。磁盘完全写满或只读时，两种存储都可能无法写入，宿主必须明确报告修复请求也未能保存，不能声称已可靠登记。直接改业务文件的程序需要明确通知或再次运行登记入口，宿主不会猜测任意私有数据库的变化。

## 并发、取消与恢复

后台缺权保存为 `needs_attention`，不弹交互审批、不保留等待审批的执行名额。在前台准备任务/项目范围权限后，仅自动接续 `retry: "safe"` 或宿主幂等注册；其他步骤需用户核对副作用后显式继续。重启不重放未知结果。后台计划必须确定参与 Agent 和用途，并预先取得来源的 Agent 合作权限；不另设 Agent 连接名单。文件范围每次取最新。详见 [共享原件与 Agent 合作](collaboration.md)。

默认最多同时执行四项工作，每个项目最多两项，同一计划一项；按项目轮流分配空位。可用 `resourceKey` 为同一实际包内不能同时执行的工作设置串行资源。执行器不阻塞调度时钟。前台和后台都可能修改同一份 JSON 或索引时，使用下面的数据锁，而不是仅依赖 Worker 内变量。

```ts
import { withExtensionLock } from "pinory-host-sdk"; // 发布时将宿主 SDK 纳入本包构建
await withExtensionLock(pinory, "index", async () => {
  await updateIndex();
}, { signal });
```

实际 SDK 源码入口为 `resources/extension-runtime/pinory-host.ts`，`pinory-host-sdk` 仅代表包构建时配置的本地模块别名，不是需要从 npm 安装的包。也可用 `pinory.locks.acquire(key,{signal,wait})` / `release(lease)` 并在 `finally` 释放。锁按项目和扩展身份隔离；`wait:false` 在忙碌时直接返回错误。取消请求不代表写入已停止，宿主只在显式释放、处理器完成或 Worker 实际退出后放行下一位。

每次执行默认最多运行 30 分钟，超时请求取消。长期等待外部事件应登记下一次唤醒或声明持续接收器，不无限占据队列空位。遵循 `signal`，把取消传给请求、模型和子进程；无法响应取消的处理器会在有限等待后丢失其 Worker，宿主负责终止受管子进程、连接与句柄。共享同一执行边界的其它调用也可能被中断；宿主不会假称能单独杀死任意 JavaScript Promise。

默认 `retry:"never"`：失败或重启时结果不明的外部写入不会自动重放。只有重复执行不会产生重复副作用的工作才可声明 `retry:"safe"`，失败后最多再试两次，退避一秒、十秒；重启恢复保留 `executionId` 与次数。模型付费、消息发送、下单等不能仅为方便而标为 safe。计划修订后，旧执行结果不能覆盖新登记时间。

每个项目的 SQLite 位于 `<project>/.pi/pinory/background.sqlite`，由轻量存储 Worker 持有；同一项目数据库只允许一个存活宿主拥有。完成历史受 14 天、2,000 条和约 8 MiB 正文预算共同约束，活跃工作不按历史策略删除。修复队列也位于同项目的 `.pi/pinory/background-repairs/`。

### 等待 Agent 而不保留扩展执行器

普通 Promise 不能任意序列化。需要释放执行名额和 Worker 的计划，先通过 `agent.start` 提交带有稳定步骤 ID 的工作，再返回 `waitFor`：

```ts
export async function run({ body, context: { pinory }, signal }) {
  signal?.throwIfAborted();
  if (body.continuation) {
    const { stepId, state, work } = body.continuation;
    // 在短事务内按业务 ID 幂等保存结果；completed / failed / cancelled 都要处理。
    await saveBusinessResult(state.businessId, work, stepId);
    return { nextRunAt: null };
  }
  const work = await pinory.agent.start({
    text: "处理本项业务", session: { mode: "app", key: body.planId },
    output: "final",
    background: { stepId: "process", state: { businessId: body.payload.id } }
  });
  return { waitFor: { requestId: work.id, timeoutMs: 30 * 60_000 } };
}
```

`background` 只能用于宿主绑定的 scheduled 执行，不能由页面、普通 HTTP 请求或扩展参数冒认执行 ID。同一执行的同一 `stepId` 返回同一已接受工作，不重复提交；修改这一步的输入会被拒绝。宿主在启动 Agent 前保存接受记录，即使在返回 `waitFor` 前崩溃也不会盲目再发一次。`state` 仅保存业务引用或阶段信息，上限 16 KiB，不放密钥和大段业务内容。同一执行一次只允许一个未完成的 Agent 步骤。

`waitFor` 持久保存 waiting 状态后，宿主释放分发名额，扩展 Worker 按空闲规则退出。Agent 完成后用原 `executionId` 再次调用 `run`，在 `body.continuation` 提供步骤、状态及结果。全局最多十六项未结束的后台 Agent 工作，每项目最多四项；收尾调用可以继续执行，避免被新任务占满名额后无法收尾。默认等待三十分钟，可设置一秒至二十四小时；超时请求取消，实际结束后交回取消结果。关闭后台或取消计划通过控制路径取消 Agent，不等待业务队列空位，也不把“已请求取消”当成已经退出。

宿主重启后，已保存的完成结果继续交付；原宿主的未完成本地 Agent 流标记为中断失败并交给后续处理，不宣称能恢复已断开的模型流，也不自动重复付费请求。需要用户核实后重试的业务应生成新的明确操作。最终回执保留最多 65,536 字符正文及是否截断；使用持久会话时可从原会话读取完整结果，临时会话不保留完整聊天原文。回执跟随有界执行历史清理，活跃回执不会被历史回收删除。

不要持有数据锁等待 Agent，也不要让扩展内部计时器等待回执。任务 App 的普通自动 Agent 任务使用上述方式；手动执行、保有 JavaScript 循环状态的任务及无法安全暂停的第三方 Promise 继续在有时限的普通执行中运行。调度元数据不加入模型提示、工具定义或缓存 key，实际 Agent 工作仍会正常产生模型用量。

## 持续消息连接和账号

确实需要 WebSocket、长轮询或本地端口监听时使用 `mode:"continuous"`，保留 `start` / `stop`。这是持续接收器的生命周期，不能用来挂一个等待下一次定时任务的空计时器。包负责协议、重连退避与凭据，宿主负责项目身份、启停和资源回收。

没有账号或没有启用的监听源时，持续服务的 `start` 可以返回 `{idle:true}`。宿主随后调用 `stop` 清理启动资源，不保留该服务 Worker，也不把它当成异常退出反复拉起；配置更改或显式重载后重新检查。返回前不要留下无人管理的订阅。

启动接收器前登记真实账号：

```ts
const binding = await pinory.background.bindAccount({
  namespace: "example-service:api.example.com",
  accountId: stableRemoteAccountId
});
```

同一扩展和服务命名空间中的同一账号只允许绑定一个项目；一个项目可绑定多个账号。安装在全局或系统层不改变绑定。A 的账号 X 与 B 的账号 Y 分别建立连接，回调、数据路径和 Agent 工作一直使用各自项目身份。不能使用“当前打开的项目”路由接收消息。

暂停、断网或重启保留绑定，避免另一项目抢用。更换归属前先停接收器，再 `unbindAccount`，然后由新项目绑定。新绑定有新 generation；接收器把原 `binding` 放在事件计划的 `account` 字段，宿主在登记及派发时拒绝失效或错误项目的回调。事件正文先保存于本项目 inbox，队列只登记引用，持久保存成功后再确认接收。Agent 处理与回复走执行队列，不放在接收循环中无上限并发运行。

宿主可复用同一实际包且安全执行边界兼容的 scheduled 模块加载；每次调用仍有独立项目、配置、数据、取消信号和 Host API。项目各自安装的不同物理包、不同版本或严格隔离边界不会被强行合并。不能在模块全局变量保存“当前项目”或账号对象。

## 页面闲置与手机退出

页面没有点击、没有发送业务请求，不表示退出。打开页面由事件 WebSocket 持有，浏览器自动回应控制帧，不需要模拟鼠标操作或定时请求业务数据。

宿主每 25 秒检查连接；失去回应后解除页面连接，再保留 90 秒重连宽限。正常连接的页面不会因 `expiresAt` 到期而回收。短暂网络切换后重连继续使用原页面；长时间被冻结或直接划掉 Web App 后，即使没有收到关闭通知也会回收。已遗弃的业务请求不能无限延长页面资源寿命。独立后台计划和持续消息监听继续按后台开关管理。

恢复时宿主保留仍存在的 iframe 和输入，重新绑定页面连接、上下文及 UI 工具；MCP 只在实际协作调用时重连。页面已被系统完全杀掉时，内存也已消失，重要草稿必须由 App 自己保存。结果不明的写入不会自动重发。

诊断中的可调用实例与正在退出的实例分开记账。验证退出时必须等待两者归零，并确认受管业务子进程结束；不能仅凭实例已从缓存删除就宣称回收完成。业务后端在创建时登记项目所有者，退出后解除相同所有者记录，避免留下没有实际工作却永远占用模块的上下文。

业务进程崩溃后，所属 Worker 在开始异步清理前就退出可调用列表。新请求等待旧执行边界清理完毕后共用新实例；已派发、结果不明的写入仍不会自动重放。

## 其它语言与第三方扩展

Host API v1 提供 `background.schedule/cancel/bindAccount/unbindAccount`、`locks.acquire/release`，与 Node API 使用同一身份和登记表；HTTP 连接不是后台保活条件。

任何语言的 HTTP 业务后端均可直接接收后台调用，无需 Node 转接模块：

```json
{
  "lifecycle": "project",
  "projectServices": {
    "reminders": {
      "api": "business", "mode": "scheduled",
      "start": "/background/register", "run": "/background/run"
    },
    "messages": {
      "api": "business", "mode": "continuous",
      "start": "/background/start", "stop": "/background/stop"
    }
  }
}
```

`api` 引用同一清单内 `transport:"http"` 的 `serverApis`；不能同时填写 `entry`。`start/run/stop` 为包内 HTTP 路径，不接受 URL、查询串或上级路径。宿主向相应路径发送 JSON POST。scheduled 的登记正文与执行正文使用上文相同字段，响应直接返回 `{nextRunAt}` 或 `{waitFor}`，不加 `result` 包装。空响应等同 `{}`，响应上限 64 KiB，非成功状态和无效 JSON 视为执行失败；不会自动重放未知结果。

continuous 的启动正文为 `{serviceId}`，停止正文为 `{serviceId,reason}`。启动应在监听就绪后返回，可返回 `{idle:true}` 表示没有监听源；停止应等待自己的连接和订阅释放后返回。持续服务持有后台执行租约，不会因为五分钟没有业务请求而被空闲回收。停用、配置重载、后台关闭和宿主退出仍由统一生命周期清理；`stop` 超时的后端会被强制回收。Node HTTP handler 与进程后端使用相同声明，Node 模块导出方式也继续使用同一调度器。

调用携带宿主签发的 `X-Pinory-Context`，后端调用 Host API 时原样传递，保留项目、执行 ID、取消状态和 Agent 接续身份；不能把该头保存到下一次工作。异步消息接收使用实例绑定的后台身份。不同有效安全边界的实例不会强行合并；相同边界的 HTTP、后台与 MCP 业务可复用进程。宿主协议见 [业务后端](extension-backends.md) 与 [OpenAPI](schemas/host-api-v1.openapi.json)。

Pi 原生扩展和普通第三方 MCP 仍遵循自身协议；宿主不会拦截任意第三方计时器并虚构其调度语义。使用统一登记、账号绑定和清理保证的扩展，需要按本合同接入。以上管理本身不调用模型，不连接 MCP，不把后台状态写入聊天提示词。

可直接复制的完整示例见 [scheduled-plugin](examples/scheduled-plugin/README.md)（Node 模块）及 [HTTP 进程 App](examples/http-process-app/README.md)（Python / Go）。

后台登记存储按需使用全宿主共用的数据库 Worker，不按项目常驻线程；最多保留 32 个 SQLite 连接，命令仅操作目标项目。整体空闲 30 秒后关闭连接并退出 Worker，下次按需恢复。连接淘汰和 Worker 空闲回收保留宿主所有权，不作为宿主重启，也不把仍在运行的 Agent／业务任务标为中断。只有真正的新宿主启动才执行中断恢复，未知写入结果不自动重放。调度时钟仍只读内存到期索引，不为检查未来计划反复打开数据库。
