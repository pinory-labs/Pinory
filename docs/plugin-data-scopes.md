# 扩展数据作用域

App、插件和 Skill 共用私有数据目录规则。宿主根据扩展身份、安装层和数据声明分配目录，包不需要重复拼接 `.pi/data` 路径。数据层决定私有数据归属，`directoryAccess` 决定一般工作目录范围，两者独立。合法声明的自有配置和数据在项目限制、父调用限制和隔离环境下仍可使用。

## 三层目录与默认值

| 数据层 | 目录 | 用途 |
| --- | --- | --- |
| 项目 `project` | `<project>/.pi/data/<kind>.<id>/` | 当前项目的业务数据、设置、运行状态 |
| 全局 `global` | `userdata/.pi/data/<kind>.<id>/` | 显式跨项目共享的记忆、账号等数据 |
| 系统 `system` | `resources/.pi/data/<kind>.<id>/` | 随程序发布的只读数据，不存用户写入 |

`kind` 是 `app`、`plugin` 或 `skill`。同 ID 的 App 与插件有不同的数据目录。`userdata` 表示部署的用户数据根，默认全局 owner 为 `dirname(agentDir)`；系统 owner 是 Pinory 的 `resources` 目录，不能由包代码的位置推测。

**未声明 `dataScopes` 时，一律使用 `["project"]`，系统安装和全局安装也不例外。** 安装在全局不代表业务数据自动全局共享。需要多个数据层时在 `app.json` 或 `plugin.json` 显式声明，例如：

```json
{"dataScopes": ["project", "global"]}
```

| 安装层 | 可声明的数据层 |
| --- | --- |
| 项目 | `project` |
| 全局 | `project`、`global` |
| 系统 | `project`、`global`、`system` |

越过安装上限的清单会被拒绝。项目包不能使用全局私有数据层；全局包可以同时拥有项目数据与全局数据；系统包也只有显式声明后才获得全局或系统数据层。`dataScopes: []` 表示不分配私有数据目录。

`data.default` 选择声明中的项目层，其次全局层，与声明数组的顺序无关。系统层只读，不能成为默认写入目录。只声明 `["global"]` 的包以全局层作为默认目录；只声明 `["system"]` 的包没有默认写入目录。宿主准备可写目录时拒绝链接父目录，不创建或修改系统数据。

## 宿主分配与扩展使用

原生 Pi 扩展、包内 MCP handler、业务 API 和项目服务使用共享 Host SDK 的 `pinory.data`。其中 `project`、`global`、`system`、`default` 都是可选路径：未声明的层不提供路径；系统数据不存在时，虚拟环境也不提供对应路径。合法声明的可写层由宿主准备并在隔离执行时挂载，挂载失败则拒绝启动。

```ts
import { join } from "node:path";
import { writeFileSync } from "node:fs";

export function start({ pinory }) {
  const directory = pinory.data.project;
  if (!directory) throw new Error("Project data directory is unavailable");
  writeFileSync(join(directory, "state.json"), JSON.stringify({ ready: true }));
}
```

其他 Node 入口可用共享 SDK 的 `getExtensionDataDirectories(id, projectDir, kind)`：在原生宿主中读取同一份 Host SDK 上下文，在受管子进程中读取宿主注入的目录。它的源码位于 `resources/extension-runtime/extension-context.ts`，独立发布时应纳入本包构建，不能从项目安装目录相对导入 Pinory 的 `resources` 或 Core 源码。`requireExtensionDataDirectory(data, scope)` 在请求的层不可用时抛错，省略 `scope` 使用 `default`；直接使用上例中的注入路径也遵循相同合同。

## 分层读取与写入

共享 SDK 的 `extensionDataSearchScopes(data)` 按项目、全局、系统返回当前可见层；`findExtensionDataRecord(data, undefined, read)` 在前一层没有记录时继续查下一层，返回 `{ value, scope }`，保留命中层。显式传入 `project`、`global`、`system` 或 `default` 时只查指定层，不跨层回退。宿主分配路径，扩展负责自己的文件格式、业务查询与同名覆盖规则；目录存在不代表该层已有目标记录。

读取回退不改变写入位置。新增记录使用明确指定层或 `data.default`；默认层未初始化、被锁定或不可用时报告问题，不能自动写入全局。按已有记录更新或删除时保留命中层，不能把全局记录意外复制或改写到项目。系统数据始终只读。

凭证等不能读取的层应明确返回锁定或不可用状态；扩展可以继续查找其他可读层，但不能把不完整查询报告成“所有层均无结果”。

## 受管进程

受管 stdio MCP 进程得到以下环境变量；App 与插件使用相同注入流程，包配置中的同名值会被宿主覆盖：

| 环境变量 | 值 |
| --- | --- |
| `PINORY_EXTENSION_ID` | 包 ID |
| `PINORY_EXTENSION_KIND` | `app` 或 `plugin` |
| `PINORY_PROJECT_DIR` | 当前执行环境可访问的项目路径；未挂载时为空 |
| `PINORY_DATA_DIR` | 默认写入目录 |
| `PINORY_PROJECT_DATA_DIR` | 项目数据目录 |
| `PINORY_GLOBAL_DATA_DIR` | 全局数据目录 |
| `PINORY_SYSTEM_DATA_DIR` | 系统只读数据目录 |

未分配的目录变量为空字符串，不能据此重新计算宿主路径。容器等虚拟执行环境只注入实际挂载后的路径。项目服务得到序列化后的 `pinory.data`；设置面板 Node RPC 的 JSON 输入包含同一结构的 `data` 和默认 `dataDir`，当前工作目录为默认数据目录。设置面板也获得上述目录变量。普通 MCP 未指定 `cwd` 时使用项目目录；归属扩展且声明 `directoryAccess: "data"` 时，默认使用自有默认数据目录，只有系统数据时使用其只读目录。显式指定的 `cwd` 仍需符合目录边界，不能因启动失败自动换到其他层。

MCP、项目服务、配置面板和浏览器 worker 使用同一数据挂载规划：仅挂载本扩展已分配的项目/全局私有目录，系统数据以只读方式挂载；不能为了读取全局数据而挂载整个 `userdata/.pi`。不存在或未挂载的系统数据不注入容器路径。

独立运行、没有宿主上下文时，SDK 默认只解析当前项目数据路径；测试或独立工具可显式提供 owner、安装层与数据声明。这种解析不代表宿主授权，也不自动创建目录。共享低层 helper `extensionDataPath`、`ensureExtensionDataDirectory` 留给宿主分配、路径规划与明确的独立运行场景；正式接入的包优先使用已分配的目录。

## 隔离与访问边界

目录边界分为两部分：一般业务目录按扩展声明、项目权限、父调用和隔离限制取交集；本扩展合法声明的自有数据独立分配，并在隔离环境内显式挂载。项目、全局数据可写，系统数据只读。父调用不能把自己的数据目录身份传给另一个扩展；每次执行按实际扩展重新绑定自有存储。

例如全局安装的记忆插件声明项目与全局层，在“仅当前项目”和严格隔离下仍能读写两层自己的记忆，读取项目未命中时可查全局。只声明全局层的扩展仍以全局自有数据为默认写入目录。无法准备目录或完成隔离挂载时报告错误，不改写到另一层，也不回退本机执行。缓存的宿主对象在使用时仍重新检查启用状态和数据声明。

`directoryAccess: "data"` 不授予一般业务目录，只能使用自有数据；`project` 的一般业务范围为项目根；默认 `unrestricted` 不额外收窄业务目录。后两者也保留自己的合法数据层。自动分配仅覆盖本扩展目录，不代表禁止访问其他目录：文件 App 管理项目 `.pi` 或其他扩展的数据时，按普通目录范围和操作确认处理，不需要文件 App 特例。推荐把扩展自身数据放在分配目录，用户选择的业务文件由实际业务处理。

受控的自有数据文件读写无需逐次审批；该规则不授予命令执行、网络、凭据解密或秘密使用权限。它们仍走各自的统一授权，保险库锁定也继续生效。其他扩展目录不享有自有数据的自动放行，普通审批也不能扩大业务目录硬边界。

可信 Node 扩展仍可直接使用普通 `fs`、网络和子进程能力，不要求每次内部操作调用宿主 API。目录 SDK 不劫持系统调用，也不能强制约束同进程代码。使用托管能力时对应入口检查策略；强制隔离由 Runner 实施，不支持该隔离的原生入口拒绝执行。系统数据按合同只读，受管环境将其作为只读资源挂载。

Skill 是 Agent 指令和资源，不是自动启动的独立 worker；共享 `skill.<id>` 命名和安装层上限，不意味着仅加载一个 Skill 就创建进程或获得 App/插件身份。执行 Skill 指令时沿用实际调用的工具或扩展执行边界。

## 数据保留与清理

自动准备的 Node/Python 依赖位于该层自己的 `dependencies/<language>/<hash>`，不是 `.pi/runtime` 或多个扩展共用的环境。默认数据层也决定依赖归属。更新锁文件或业务包产生新标识，旧环境不在活动执行中自动删除。卸载选择保留数据时保留它，删除对应层数据时一并删除。解释器放安装级 runtime，下载缓存放统一 cache；依赖、解释器和缓存的职责见 [多语言运行环境](runtime-environments.md)。

扩展应区分业务数据、运行状态、可重建缓存和凭据。数据文件名、schema、事务及业务升级由包负责；私有数据不自动使用宿主配置的全局与项目合并规则。凭据遵循 [Secret Broker](secrets.md)。

卸载默认保留数据。用户可在卸载确认中明确选择删除 `.pi/data/<kind>.<id>/` 中的数据：项目安装只允许删除当前项目层，全局安装可选择全局层及已登记项目的数据。目录由宿主按种类和包 ID 推导，独立 Skill 使用安装目录 ID；应用包含的全部界面使用包的数据目录。不会删除规则目录外的业务文件、其他种类/ID 的数据或系统只读数据；符号链接和 junction 不能把卸载重定向到其他目录。同名安装共享数据时明确提示，不默认勾选。卸载刷新失败会恢复包与选中数据。操作入口见 [插件管理](plugin-management.md#卸载)。

宿主不寻找旧目录、不提供旧字段兼容，也不自动迁移旧 storage。扩展只能清理自己拥有的运行状态和缓存，不能扫描共享 `.pi/tmp` 或其他扩展目录并按文件年龄删除。私有临时文件放在自己的数据目录，按本包记录清理；聊天附件由 Core 维护。

相关合同见 [扩展架构](extension-contract.md)、[目录权限](directory-access.md)、[App 开发](apps.md) 和 [MCP](mcp.md)。
