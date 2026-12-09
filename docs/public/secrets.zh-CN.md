# SecretRef 与 Secret Broker

[English](secrets.md) · **简体中文**

Pinory 用 `SecretRef` 表示执行动作时临时取得的秘密。Skill、Workflow、插件配置、trace、run、聊天和日志只保存引用，不保存 Provider 解析出的值。

唯一引用结构：

```json
{
  "source": "provider",
  "provider": "local",
  "id": "local://vault/2d845311-046f-49b1-82ec-c8ddae7f95f3"
}
```

`source` 只能是 `provider`。`provider` 和 `id` 必须非空；引用只允许这三个属性，额外属性会被拒绝。核心按完整对象精确比较，不做关键词猜测，也不把普通字符串自动当成秘密。字段选择必须放在引用外部，见下文。

## Provider Registry

Secret Provider 是通用扩展能力，由随 Pinory 发布的系统层 App 或插件声明；它不是某个凭据插件专用的 Core 分支：

```json
{
  "secretProvider": {
    "provider": "local",
    "entry": "./provider.ts",
    "factory": "createLocalSecretProvider"
  }
}
```

Registry 只加载当前项目已启用的系统层 Provider。系统包属于 Pinory 安装信任边界，Provider handler 在服务进程内按需加载；全局或项目目录安装的 App/插件代码不会被 Core 当作 Provider 导入，严格隔离也不会改变这条信任边界。同一 provider 没有可用实现、存在多个实现、入口越过扩展包目录、管理方法无效或 Provider 返回空值时均 fail-closed。不在应用启动时解锁保险库或扫描凭据。

Provider factory 接收当前项目、插件 ID、有效非秘密配置、宿主分配的 `data` 分层目录及默认写入 `dataDir`。数据层由清单和安装层决定，项目目录限制或隔离不移除合法的自有数据层；缓存复用前重新检查启用状态与声明。管理接口是可选能力；秘密值不得通过管理接口返回。

需要交互解锁的 Provider 实现通用契约：

```ts
type UnlockTarget = { scope?: string; secretRef?: SecretRef };
unlockStatus(target: UnlockTarget): Promise<{ requiresUnlock: boolean; scope?: string; label?: string }>;
unlock(target: UnlockTarget, password: string): Promise<void>;
```

`scope` 是 Provider 自己定义的存储标识（小写字母开头，可含数字和连字符，最多 64 字符），不是权限授权范围。查询工具可指定所需存储；Broker 根据 `secretRef` 查询状态，由 Provider 决定需要解锁哪一层。Core 不判断保险库路径、层级或密码算法，不识别具体插件 ID。`unlock` 校验失败应抛错；成功后宿主复查锁定状态。主密码只交给 Provider，不回传给工具调用者。

Provider 自身的原生工具可以调用 `getPinoryHostApi(id, cwd).secrets.unlock({ provider, scope, signal, timeoutMs })` 等待用户解锁，再继续查询。宿主核对调用扩展拥有该 Provider。`timeoutMs` 省略为 30 秒，正整数指定毫秒数，`null` 表示等到解锁或取消；必须 `await`，等待期间不返回临时失败让 Agent 提前继续。取消工具调用、停止会话、停用提供方或卸载请求扩展会结束等待。无交互锁的 Provider 不需要这些方法。可选 `approvalStatus(secretRef)` 仅用于提供审批状态；实现 `unlockStatus` 时，审批与解锁统一使用该方法。

Factory 还接收 `onInvalidate()`：Provider 在锁定、改变密钥、替换或删除凭据等使既有交付失效的操作成功后调用它。宿主撤销该 Provider 的单次确认、解锁等待和 lease，保留已保存的具体凭据绑定。管理方法名和数据变化的含义由 Provider 定义，Core 不通过方法名猜测它们；停用或重载 Provider 时 Registry 同样发送失效通知。

## 扩展的秘密访问

本地凭据属于当前 Agent 执行上下文提供的通用能力。App 或插件不需要在 manifest 中声明“自己能使用凭据”，也不需要声明自己能调用哪个插件。宿主启动带项目上下文的 stdio runtime 时，会自动注入短期 Secret Broker 身份；扩展只需按 SecretRef 约定发起请求，实际读取仍由统一的 `secret.use` 权限、保险库状态和调用链决定。

`secrets.permissions` 如果存在，只表示扩展主动选择的额外收窄策略，不是能力授予，也不是使用凭据的前置条件。例如，扩展可以把自己限制为某个 Provider 和动作：

```json
{
  "secrets": {
    "permissions": [
      {
        "secretRefProvider": "*",
        "actions": ["browser_type"]
      }
    ]
  }
}
```

`secretRefProvider` 只表示自愿收窄来源范围；`"*"` 表示当前已注册的 Provider。没有这段声明时，runtime 默认使用 Provider 和 action 通配范围，但扩展仍不能列出凭据或绕过 Broker 读取秘密。当前 Workflow 传入的 SecretRef 决定本次解析和消费的引用；凭据授权在统一账本中精确绑定来源链、凭据引用、字段、操作、可选网站及授权范围。

用户配置只保存完整 SecretRef：

```json
{
  "credentials": {
    "password": {
      "source": "provider",
      "provider": "local",
      "id": "local://vault/2d845311-046f-49b1-82ec-c8ddae7f95f3"
    }
  }
}
```

如果扩展选择声明 `secretRef` 或 `secretRefConfig`，Pinory 只把它作为 runtime 的收窄策略重新校验；字段缺失、路径非法或值不是有效 SecretRef 时，该项策略被忽略，不会阻止扩展获得默认 Broker 身份。HTTP/SSE MCP 运行在宿主外部，不会继承本机环境变量；未来若要支持它，应定义统一的认证 transport，而不是恢复 manifest 强制声明。普通 Agent 工具仍通过宿主自己的执行链路访问凭据。

## Broker 流程

本地凭据是通用的秘密存储，可用于 API、命令行、数据库、浏览器等扩展已声明的操作，不限于网站登录。需要操作审批时只有一个授权弹窗：保险库锁定时在弹窗内输入主密码，点击“解锁并允许”；已解锁时直接允许。主密码只通过已认证管理通道临时提交，不写入配置、聊天或模型上下文；输错密码会保留待确认请求，允许在同一弹窗重试。

凭据使用转换为 `secret.use` 请求，与其他能力共用项目 Capability Broker。确认展示具体凭据引用、允许字段、用途和可选网站，可选择本次、任务或项目范围。App / 插件默认记住当前项目内的具体绑定；相同来源链、账号、字段、用途及网站可复用，更换其中一项会重新确认。权限页的“密码与密钥”开关允许申请或明确禁止凭据，不会直接批准整个 Provider；高级模式也不能代替账号授权。App 与插件即使 ID 相同也不能互借权限。授权和秘密值分开保存。

同一运行实例、项目、任务、账号、用途和网站的用户名与秘密字段已同时请求时，宿主合并为一张确认卡，显示实际字段。批准只覆盖用户看到并提交的字段；确认期间后来到达的其他字段不会自动加入。拒绝会取消该绑定下所选字段的请求，不触及其他账号或网站。单次批准不允许另一个相同字段请求重放。

审批模式见 [权限系统](security.zh-CN.md)：日常或高级模式均需要匹配的具体凭据授权；内部不等待确认策略在缺少授权时立即拒绝。它们都不会绕过 runtime 身份、声明的收窄范围或保险库锁定。已有授权时，锁定 Provider 显示“解锁并继续”，不显示授权范围，也不写权限记录。需要授权时显示“使用凭据”，可同时输入主密码并允许。两者复用通用交互组件，保险库解锁始终由 Provider 处理。

有明确目标网站的本地保险库凭据，在支持的宿主上可在审批时勾选「允许此 Agent 今后自动使用这条凭据」。定时任务可以沿用工作流中保存的凭据引用。只有同一 Agent、扩展、凭据字段、操作和网站匹配时，才使用宿主单独加密保存的获准字段。整个保险库可保持锁定；按名称查找保险库中的凭据仍需解锁。可以在「设置 → 权限」撤销此授权。保险库内容变更后，旧的自动使用记录失效；如需继续自动化，撤销旧授权后重新发起操作并批准。

在来源 Agent 的对话里使用 `prepare_credential_action` 可登记固定的公网 HTTPS 查询。填写操作名称、查询地址、保险库里 API Token 的引用，以及可选的单个结果字段和值清单。确认后，用 `run_credential_action` 加操作名称执行查询。Pinory 只返回查询状态或已批准的结果值，不会提供令牌或响应原文。已批准的查询可以由勾选了[本地凭据保险库](bots.zh-CN.md#使用本地凭据保险库)的 Bot 使用。

勾选保险库的 Bot 也可以通过 `workflow_replay` 执行符合条件的浏览器 Skill 工作流。Pinory 核对来源 Agent、工作流内容指纹、网站、凭据引用和字段，沿用原有的长期自动授权。操作使用独立的临时浏览器，只返回执行状态；Bot 无法继续操作登录后的浏览器。普通临时批准、未批准的字段或已修改的工作流不会继承。

Windows 默认使用运行 Pinory 的 Windows 账号保护宿主的自动使用密钥。Linux 部署可通过 `PINORY_SECRET_AUTOMATION_KEY_FILE` 指定由服务身份独占访问的 32 字节密钥文件；应由部署的密钥管理提供，路径不得位于项目、容器共享目录或可供扩展读取的位置。没有配置时仍可进行普通凭据审批。

宿主在 `agent_start` 创建秘密交付的任务标识，在 `agent_end`、取消或 session 关闭时关闭。标识通过 MCP 请求 `_meta.pinorySecretTaskId` 传入，不属于模型工具参数。浏览器工作流首次需要秘密时创建子任务，完成、失败、取消或暂停交接后关闭。任务最长四小时；关闭任务会取消其待确认请求和 lease，项目权限开关与项目级具体凭据绑定仍保留。没有任务标识时仅提供单次或项目范围。

浏览器输入绑定实际目标页面或当前 iframe 的 HTTP(S) `origin`（协议、主机和端口）；输入前及逐字符输入时复查，网站改变后停止当前输入。相同绑定可复用，换网站需重新确认。非浏览器动作不要求网站。锁定、改密、删除、替换或重置凭据会撤销对应 Provider 的 lease 与单次确认、阻止进行中的秘密交付，不删除已保存的具体绑定。解锁与权限授权是不同职责。

```text
MCP worker 发起 request（runtime token + 一次性 nonce）
-> Pinory 校验 project ID / plugin ID / runtime ID / SecretRef / action
-> 统一权限内核判断来源链、具体凭据绑定和范围
-> 需要审批时由 Web 用户确认或拒绝；只有匹配的具体授权才通过
-> Provider 锁定时等待用户解锁，无论当前是否需要审批
-> worker 使用原 nonce 单次 consume
-> Provider 临时解析值
-> 值通过短期 lease 返回本次 worker 输入动作并加入当前 runtime 脱敏集合
-> worker 在动作 finally 中 release；忘记释放时 lease 最迟 60 秒自动过期
-> 待确认记录和值离开内存，不写入会话或配置
```

worker 私有接口只接受 TCP 连接的真实 remote address 为 `127.0.0.1` 或 `::1` 的请求，不信任 `X-Forwarded-For`。runtime token 只存在于内存和对应 worker 环境；worker 停止、崩溃、空闲关闭或插件更新时立即撤销。nonce 只能使用一次，确认请求默认 30 秒过期，consume 只能成功一次。`request.timeoutMs` 可指定正整数毫秒数或 `null`（等待到响应或取消）；它同时约束这次请求的审批和解锁，消费者轮询期限应与之保持一致。人工响应期限独立于执行预算；等待期间宿主管理的执行计时暂停，响应后恢复，不让 Agent 提前继续。取消、拒绝和到期则结束本次调用，其他会话不受影响。

worker 使用宿主注入的 `PINORY_SECRET_BROKER_URL`、`PINORY_SECRET_BROKER_RUNTIME_ID`、`PINORY_SECRET_BROKER_TOKEN`、`PINORY_SECRET_BROKER_PROJECT_ID` 和 `PINORY_SECRET_BROKER_PLUGIN_ID`。私有端点为 `/api/_secret-broker/request`、`/consume`、`/release`、`/task/start` 和 `/task/end`。`task/start` 接收 `{ runtimeId, parentTaskId? }` 并返回 `{ task: { id } }`；`task/end` 接收 `{ runtimeId, taskId }`，同时撤销子任务、待确认请求和 lease。`request` 可携带 `taskId` 和 `origin`；有任务标识的 `browser_type` 必须携带规范化的 HTTP(S) origin。`consume` 返回 `{ value, leaseId, expiresAt }`，调用方必须在动作完成或失败后的 `finally` 中用 `leaseId` 调用 `release`。未批准或正在等待解锁返回 409，可有限轮询；解锁后继续消费原请求和 nonce。拒绝、过期、任务结束或已经消费返回 404/410，立即停止等待。当前模式或授权明确拒绝时返回 403；Provider 无法查询状态或解析时返回 503，不能把解析失败当作秘密交付成功。

Web 确认使用 `POST /api/secrets/pending/:id/confirm`。`kind:"use"` 请求为 `{ projectId, password?, scope?: "once" | "task" | "project", fields?: ("username" | "secret")[] }`，默认 `once`，省略 `fields` 只批准当前请求字段。前端提交详情实际展示的 `approvalFields`；`deny` 同样接受这些字段。`kind:"unlock"` 只提交 `{ projectId, password }`，只解锁 Provider，不新增授权。范围无效、选择任务但没有任务上下文、字段格式无效、主密码缺失或错误返回 400，并保留未处理请求供重试。字段对应请求已变化时返回 409，须刷新确认。具体授权写入同一项目 ledger；相同字段的并发请求不能共享单次确认。取消或解锁等待超时后停止当前操作，不自动重新弹同一个请求；请求取消期间即使密码校验完成，也不能继续已结束的调用。

Web 确认接口沿用 Pinory 认证。前端按当前项目低频查询待处理的使用授权和解锁请求，不依赖插件列表判定。详情提供解锁状态、凭据引用和待授权字段，不返回账号值、主密码或秘密值。请求消失、项目切换或退出登录时关闭弹窗，网络失败不会将请求标记为已处理。在 Provider 设置面板解锁也会让等待操作继续。查询不会创建 Agent session、调用模型、写聊天历史或进入 Token 上下文。

批准秘密字段表示将明文交给当前扩展执行；扩展若同时能联网，仍可能主动外发。Broker 通过身份、具体绑定、短期 lease 和脱敏减少误用，无法撤回扩展已经读到的值。宿主认证文件和控制库不会进入普通隔离任务视图；本机完整访问的任意原生进程仍遵循 OS 用户权限，见 [权限边界](security.zh-CN.md)。

## 本地凭据插件

内置目录：

```text
resources/extensions/pi-secrets-local
```

插件不依赖外部账号、CLI、数据库或在线服务，默认不启用。启用后在插件设置页内管理保险库，不增加顶层设置入口。

插件设置面板通过已认证、`no-store` 的 `POST /api/secrets/provider/manage` 调用当前项目已启用的系统 Provider。请求支持状态、创建、解锁、锁定、改密、列表、新增、替换、删除、重置和 Docker Secret 检查。该接口不走通用插件配置或 `/api/plugin-api`，响应不会包含保险库主密码或凭据秘密值。

添加凭据流程：

```text
插件设置 -> 本地凭据保险库 -> 创建或解锁
-> 输入名称、可选用户名和秘密值
-> 添加
-> 复制生成的 SecretRef
-> 对需要绑定固定凭据的插件，放入其 SecretRef 配置字段
-> 对浏览器自动化等按动作选择凭据的插件，在 Workflow 登录动作中传入该 SecretRef
```

凭据列表只显示名称、可选用户名、时间和 SecretRef。秘密值不能显示、复制、导出或通过管理 API 读取；修改时只能用新值替换。

设置面板可选择“项目凭据”或“全局凭据”，分别管理和解锁，不把两个保险库混写。新增、改密和重置未指定层时使用项目默认层；项目库尚未创建时不会自动修改全局库。替换与删除保留条目的来源层。

Agent 可以直接按名称获取凭据：`local_credentials_get({ label, scope? })` 使用完整名称（例如 `微店登录`），按项目、全局顺序返回一个 `SecretRef`。需要查询的库锁定时，工具发起通用解锁交互，等待主密码后重新查询；项目已命中时不解锁无关的全局库。同一层名称重复返回 `AMBIGUOUS`，层不可用返回明确状态；不会返回用户名、秘密或令牌。需要模糊发现时使用 `local_credentials_find({ query, scope? })`，省略 `scope` 时先查项目、再查全局，同名项目项优先；指定层时只查该层。已有可见匹配时返回结果及未查的锁定层，没有匹配才请求解锁继续查。两种工具都只返回名称、SecretRef 和来源层，不能让 Agent 用 shell 或文件工具解密保险库。拿到 SecretRef 后，敏感浏览器输入仍通过 Secret Broker、统一权限和一次性 lease 读取实际字段。

按 SecretRef 解析时同样先查项目、再查全局；项目未初始化、没有该引用或不可读时可继续匹配全局引用。某层锁定或损坏不会阻断另一层已解锁的匹配。项目目录限制与隔离不取消 Provider 合法声明的全局数据层，项目未命中时仍可查全局。自有数据文件可访问不等于保险库已解锁，也不授予消费者 `secret.use`；凭据声明、解锁和统一秘密使用授权继续生效。写入使用指定层或默认层，不因锁定或故障跨层回退。

## 本地加密文件

保险库文件：

```text
<project>/.pi/data/plugin.pi-secrets-local/secrets.vault
userdata/.pi/data/plugin.pi-secrets-local/secrets.vault
```

Docker 或自定义 `PINORY_HOME` 时，`userdata` 替换为对应数据目录。保险库使用：

```text
scrypt（N=32768, r=8, p=1）派生 256 位密钥
AES-256-GCM 加密
随机 salt 和随机 96 位 IV
固定版本 AAD
```

主密码和派生密钥不写盘。派生密钥只在 Pinory 主进程内存中保留；锁定或替换密钥时覆盖 Buffer。服务重启后保险库恢复为锁定状态，可在凭据设置中解锁，也可在查询或消费凭据时通过通用弹窗解锁并继续。各层分别使用自己的主密码，解锁项目库不顺带解锁全局库。遗失主密码无法恢复保险库内容。

写入时先生成同目录加密临时文件，再通过 backup/rename 事务替换。进程在旧文件已移走但新文件未激活时退出，下一次访问会恢复 backup。临时文件和 backup 同样只包含密文。

## 凭据字段选择

本地保险库中的一条登录凭据可以同时保存可选 `username` 和必填 `secret`。SecretRef 本身保持稳定，消费动作通过独立且受限的 `field` 选择本次只解析一个字段：

```json
{
  "secretRef": {
    "source": "provider",
    "provider": "local",
    "id": "local://vault/2d845311-046f-49b1-82ec-c8ddae7f95f3"
  },
  "field": "username"
}
```

`field` 只允许 `username` 或 `secret`；省略时等价于 `secret`。它必须与 `secretRef` 平级；放进引用内部或使用 `phone`/`password` 字段名会被拒绝，不能静默忽略后读取默认密码。确认只批准实际展示并提交的字段；合并确认可同时批准 `username` 和 `secret`，后来新增的字段需要另行确认。任务或项目授权仍按具体凭据、字段、用途及可选网站复用，不批准整个凭据类别。Broker 把每个请求的规范化字段绑定到该次消费和 Provider 解析，不允许替换消费字段。Provider 每次只返回所选字符串，不返回完整凭据对象或名称、时间等元数据。

浏览器 Workflow 可让用户名和密码参数引用同一 SecretRef，但两个参数都必须声明 `sensitive: true`，对应的 `type` 步骤也必须声明 `sensitive: true`。用户名虽然不等同于密码，但来自保险库的手机号、邮箱或账号仍不得进入聊天、MCP 参数历史、trace、run、日志或错误。示例：

```json
{
  "parameters": {
    "username": {
      "secretRef": {
        "source": "provider",
        "provider": "local",
        "id": "local://vault/2d845311-046f-49b1-82ec-c8ddae7f95f3"
      },
      "field": "username"
    },
    "password": {
      "secretRef": {
        "source": "provider",
        "provider": "local",
        "id": "local://vault/2d845311-046f-49b1-82ec-c8ddae7f95f3"
      },
      "field": "secret"
    }
  }
}
```

直接调用 `browser_type` 时同样可在 `secretRef` 旁传 `field`。未知字段、缺失的 `username` 和 Docker Secret 的 `username` 请求都 fail-closed。Docker Secret 只表示单个秘密文件，因此只支持 `secret`。

## Linux 与 Docker Secrets

Docker 不需要创建本地保险库，也不需要给容器安装额外 CLI。把秘密作为只读 Docker Secret 挂载：

```yaml
secrets:
  browser_password:
    file: ./secrets/browser_password

services:
  pinory:
    secrets:
      - browser_password
```

默认目录为 `/run/secrets`，可以通过 `PINORY_DOCKER_SECRETS_DIR` 指定其他只读目录。引用格式：

```json
{
  "source": "provider",
  "provider": "local",
  "id": "local://docker/browser_password"
}
```

Docker Secret 名称只接受字母、数字、点、下划线和连字符。Provider 校验规范化路径、realpath、目录边界、普通文件类型和 128 KiB 大小上限，拒绝路径穿越、目录、越界符号链接、空文件和超大文件。读取结果只去掉一个结尾换行。

Docker Secret 引用同样经过 Broker 身份、可选声明的收窄范围与统一操作授权检查；消费者不必在 manifest 列出引用，挂载文件不会直接传给普通 MCP worker。

## 临时本地凭据

在扩展设置的本地凭据插件中开启“允许临时凭据”（`temporaryCredentialsEnabled`，默认关闭）。它是该插件的附加能力，不需要创建或解锁持久保险库。Core 只提供通用 [输入与等待](extension-contract.zh-CN.md#等待用户与私密输入)，不判断本地凭据的格式或保存方式。

Agent 调用：

```json
{
  "tool": "local_credentials_temporary",
  "arguments": { "label": "本次登录", "mode": "account-password", "timeoutMs": null }
}
```

`mode` 默认为 `account-password`（账号和密码），也可为 `password`（单密码）。`timeoutMs` 省略为 30 秒，可指定毫秒数或 `null`。用户在本地弹窗填写，输入值不进入聊天或模型；工具保持等待，成功后仅返回 `local://temporary/<id>` 的 SecretRef、名称、字段列表和到期时间。后续动作仍按标准 SecretRef、Broker 和使用权限消费，临时凭据不绕过操作审批。

每个字段只能成功解析一次：账号使用 `field:"username"`，密码使用 `field:"secret"`，字段选择放在 SecretRef 外部。消费后清除对应 Buffer，最后一个字段消费后删除整条记录；未消费字段最多在内存保留 5 分钟。操作失败需要重试时重新请求输入，不恢复已经消费的字段。原会话运行实例关闭、停用或重载插件、重启进程会清除临时凭据；它不落盘、不加入持久库，也不能由其他项目消费。JavaScript 字符串不能保证立即从物理内存擦除，扩展不得额外保存或记录输入值。

## 安全边界

- 本地保险库解决静态文件明文和消息流泄漏，不替代操作系统账号与磁盘权限。
- 同一操作系统用户下可调试 Pinory 主进程的程序仍可能读取进程内存。
- 模型供应商已经收到的请求、第三方 MCP server 绕过 Broker 写出的日志，以及绕过 SecretRef 契约的插件私有持久化不属于平台能够反向清除的范围。
- `pi-secrets-local` 是受信任系统插件；第三方插件不能注册同名 Provider，也不能通过 Provider 管理接口访问停用项目。
