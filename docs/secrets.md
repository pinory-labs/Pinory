# SecretRef 与 Secret Broker

Pinory 用 `SecretRef` 表示执行动作时临时取得的秘密。Skill、Workflow、插件配置、trace、run、聊天和日志只保存引用，不保存 Provider 解析出的值。

唯一引用结构：

```json
{
  "source": "provider",
  "provider": "local",
  "id": "local://vault/2d845311-046f-49b1-82ec-c8ddae7f95f3"
}
```

`source` 只能是 `provider`。`provider` 和 `id` 必须非空；核心按完整对象精确比较，不做关键词猜测，也不把普通字符串自动当成秘密。

## Provider Registry

Secret Provider 由受信任的系统插件声明：

```json
{
  "secretProvider": {
    "provider": "local",
    "entry": "./provider.ts",
    "factory": "createLocalSecretProvider"
  }
}
```

Registry 只加载当前项目已启用的系统 Provider 插件。同一 provider 没有可用实现、存在多个实现、入口越过插件目录、管理方法无效或 Provider 返回空值时均 fail-closed。Provider 模块按需加载，不在应用启动时解锁保险库或扫描凭据。

Provider factory 接收当前项目、插件 ID、有效非秘密配置和宿主分配的全局 `dataDir`。管理接口是可选能力；秘密值不得通过管理接口返回。可选 `approvalStatus(secretRef)` 只返回 `{ requiresUnlock, label? }`，供授权弹窗判断是否需要解锁；需要解锁的 Provider 可通过 `manage("unlock", { password })` 支持在该弹窗解锁。没有这一能力的 Provider 保持普通使用确认。

## 消费插件声明

需要使用秘密的 App 或插件必须在自己的 manifest 中声明允许的引用来源和动作。固定部署可以声明一个具体 `secretRef`；需要用户选择具体凭据的扩展可以声明 `secretRefConfig`；不应该要求扩展预先知道用户保险库中的 UUID 时，可以按 Provider 声明范围权限：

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

`secretRefProvider` 只放宽 SecretRef 的来源范围，不放宽动作范围。`"*"` 表示当前已注册的 Provider，扩展仍只能执行声明的动作，不能列出凭据或绕过 Broker 读取秘密。浏览器自动化插件使用这个模式，用户无需为每个网站预先绑定一个凭据。当前 Workflow 传入的 SecretRef 决定本次解析和消费的引用；操作授权遵循统一的“来源＋凭据类别＋范围”，不会默认逐网站或逐引用审批。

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

核心只从 manifest 明确声明的配置路径读取 SecretRef，并在生成 MCP runtime plan 时解析成精确权限。字段缺失、路径非法或值不是有效 SecretRef 时不会给 worker 注入 Broker 身份。Provider 范围权限不需要解析配置值，会原样传递给 Broker，由每次请求中的 SecretRef 再做 Provider 和动作校验。固定部署也可以直接在 permission 中使用 `secretRef` 声明完整引用；`secretRef`、`secretRefConfig` 和 `secretRefProvider` 不需要同时设置。

只有带声明的 stdio MCP worker 才会收到 Broker 地址、runtime ID 和随机 runtime token。未声明权限的插件、HTTP/SSE MCP 和普通 Agent 工具不会获得 Broker 凭据。

## Broker 流程

本地凭据是通用的秘密存储，可用于 API、命令行、数据库、浏览器等扩展已声明的操作，不限于网站登录。需要操作审批时只有一个授权弹窗：保险库锁定时在弹窗内输入主密码，点击“解锁并允许”；已解锁时直接允许。主密码只通过已认证管理通道临时提交，不写入配置、聊天或模型上下文；输错密码会保留待确认请求，允许在同一弹窗重试。

凭据使用转换为 `secret.use` 请求，与其他能力共用项目 Capability Broker 和持久授权记录。默认“仅这一次”只批准当前引用、动作与字段；选择“这个任务记住”或“这个项目记住”后，此来源在对应范围内换凭据、字段、网站或动作不再审批。App 与插件即使 ID 相同也不能互借权限。撤销可在统一权限页完成。

四种审批模式见 [权限系统](security.md)：完全信任直接通过操作授权；不等待确认在缺少授权时立即拒绝。它们都不会绕过 runtime 身份、manifest 声明或保险库锁定。完全信任或已有授权时不会为了保险库锁定另弹审批；应在凭据设置中解锁，锁定状态下解析会失败。

宿主在 `agent_start` 创建秘密交付的任务标识，在 `agent_end`、取消或 session 关闭时关闭。标识通过 MCP 请求 `_meta.pinorySecretTaskId` 传入，不属于模型工具参数。浏览器工作流首次需要秘密时创建子任务，完成、失败、取消或暂停交接后关闭。任务最长四小时；关闭任务会取消其待确认请求和 lease，项目类别授权仍保留。没有任务标识也可选择单次或项目范围。

浏览器输入额外绑定实际目标页面或当前 iframe 的 HTTP(S) `origin`（协议、主机和端口）；输入前及逐字符输入时复查，网站改变后停止当前输入。新的输入请求仍检查当前页面，已保存的类别权限可复用；这不是逐网站授权。非浏览器动作不要求网站。锁定、改密、删除、替换或重置凭据会撤销对应 Provider 的 lease 与单次确认、阻止进行中的秘密交付，不删除已保存的类别权限。解锁与权限授权是不同职责。

```text
MCP worker 发起 request（runtime token + 一次性 nonce）
-> Pinory 校验 project ID / plugin ID / runtime ID / SecretRef / action
-> 统一权限内核判断来源、凭据类别和范围
-> 需要审批时由 Web 用户解锁并确认或拒绝；已有授权或完全信任直接继续
-> worker 使用原 nonce 单次 consume
-> Provider 临时解析值
-> 值通过短期 lease 返回本次 worker 输入动作并加入当前 runtime 脱敏集合
-> worker 在动作 finally 中 release；忘记释放时 lease 最迟 60 秒自动过期
-> 待确认记录和值离开内存，不写入会话或配置
```

worker 私有接口只接受 TCP 连接的真实 remote address 为 `127.0.0.1` 或 `::1` 的请求，不信任 `X-Forwarded-For`。runtime token 只存在于内存和对应 worker 环境；worker 停止、崩溃、空闲关闭或插件更新时立即撤销。nonce 只能使用一次，确认请求默认两分钟过期，consume 只能成功一次。

worker 使用宿主注入的 `PINORY_SECRET_BROKER_URL`、`PINORY_SECRET_BROKER_RUNTIME_ID`、`PINORY_SECRET_BROKER_TOKEN`、`PINORY_SECRET_BROKER_PROJECT_ID` 和 `PINORY_SECRET_BROKER_PLUGIN_ID`。私有端点为 `/api/_secret-broker/request`、`/consume`、`/release`、`/task/start` 和 `/task/end`。`task/start` 接收 `{ runtimeId, parentTaskId? }` 并返回 `{ task: { id } }`；`task/end` 接收 `{ runtimeId, taskId }`，同时撤销子任务、待确认请求和 lease。`request` 可携带 `taskId` 和 `origin`；有任务标识的 `browser_type` 必须携带规范化的 HTTP(S) origin。`consume` 返回 `{ value, leaseId, expiresAt }`，调用方必须在动作完成或失败后的 `finally` 中用 `leaseId` 调用 `release`。未批准返回 409，可有限轮询；拒绝、过期、任务结束或已经消费返回 404，立即停止等待。当前模式或授权明确拒绝时返回 403；保险库锁定或 Provider 无法解析时返回 503，不能把解析失败当作审批成功后的秘密交付成功。

Web 确认使用 `POST /api/secrets/pending/:id/confirm`，请求为 `{ projectId, password?, scope?: "once" | "task" | "project" }`，默认 `once`。范围无效、选择任务但没有任务上下文、主密码缺失或错误返回 400，并保留未处理请求。类别授权写入同一项目 ledger，单次确认只绑定一个 pending 请求；相同的并发请求不能共享单次确认。

Web 确认接口沿用 Pinory 认证。前端只在当前项目存在启用的 SecretRef 消费插件时低频查询待确认项；详情只提供解锁状态和可用的凭据名称，不返回账号、主密码或秘密值。请求消失、项目切换或退出登录时关闭弹窗，网络失败不会将请求标记为已处理。查询不会创建 Agent session、调用模型、写聊天历史或进入 Token 上下文。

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

## 本地加密文件

保险库文件：

```text
userdata/.pi/data/pi-secrets-local/secrets.vault
```

Docker 或自定义 `PINORY_HOME` 时，`userdata` 替换为对应数据目录。保险库使用：

```text
scrypt（N=32768, r=8, p=1）派生 256 位密钥
AES-256-GCM 加密
随机 salt 和随机 96 位 IV
固定版本 AAD
```

主密码和派生密钥不写盘。派生密钥只在 Pinory 主进程内存中保留；锁定或替换密钥时覆盖 Buffer。服务重启后保险库恢复为锁定状态，可在凭据设置中解锁；本次确实需要审批时也可在授权弹窗解锁。遗失主密码无法恢复保险库内容。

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

`field` 只允许 `username` 或 `secret`；省略时等价于 `secret`。单次确认只批准当前字段；记住凭据类别后可复用到两个字段，但 Broker 仍把每个请求的规范化字段绑定到该次消费和 Provider 解析，不允许替换消费字段。Provider 每次只返回所选字符串，不返回完整凭据对象或名称、时间等元数据。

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

Docker Secret 引用仍必须由消费扩展 manifest 声明，并经过同一 Broker 身份与操作授权检查；挂载文件不会直接传给普通 MCP worker。

## 安全边界

- 本地保险库解决静态文件明文和消息流泄漏，不替代操作系统账号与磁盘权限。
- 同一操作系统用户下可调试 Pinory 主进程的程序仍可能读取进程内存。
- 模型供应商已经收到的请求、第三方 MCP server 绕过 Broker 写出的日志，以及绕过 SecretRef 契约的插件私有持久化不属于平台能够反向清除的范围。
- `pi-secrets-local` 是受信任系统插件；第三方插件不能注册同名 Provider，也不能通过 Provider 管理接口访问停用项目。
