# 扩展数据作用域

[English](plugin-data-scopes.md) · **简体中文**

App、插件和 Skill 共用私有数据目录规则。宿主根据扩展身份、安装层和数据声明分配目录，包不需要重复拼接 `.pi/data` 路径。数据层决定私有数据归属；一般业务文件访问统一由宿主权限设置决定。合法自有配置和数据在项目限制、父调用限制和隔离环境下仍可使用。

## 三层目录与默认值

| 数据层 | 目录 | 用途 |
| --- | --- | --- |
| 项目 `project` | `<project>/.pi/data/<kind>.<id>/` | 当前项目的业务数据、设置、运行状态 |
| 全局 `global` | `userdata/.pi/data/<kind>.<id>/` | 显式跨项目共享的记忆、账号等数据 |
| 系统 `system` | `resources/.pi/data/<kind>.<id>/` | 扩展自身只读的数据层，不存扩展写入 |

`kind` 是 `app`、`plugin` 或 `skill`。同 ID 的 App 与插件有不同的数据目录。`userdata` 表示部署的用户数据根，默认全局 owner 为 `dirname(agentDir)`；系统 owner 是 Pinory 的 `resources` 目录，不能由包代码的位置推测。

扩展不能写系统数据层。执行模式为“本机完整访问”时，Agent 可直接修改本机文件，包括此目录；这些文件写入仍遵循项目审批设置。严格隔离时系统数据仍只读。

**未声明 `dataScopes` 时，一律使用 `["project"]`，系统安装和全局安装也不例外。** 安装在全局不代表业务数据自动全局共享。需要多个数据层时在 `app.json` 或 `plugin.json` 显式声明，例如：

```json
{"dataScopes": ["project", "global"]}
```

| 安装层 | 可声明的数据层 |
| --- | --- |
| 项目 | `project` |
| 全局 | `project`、`global` |
| 系统 | `project`、`global`、`system` |

越过安装上限的清单会被拒绝。以上声明决定分配与写入范围。项目包可以读取同身份的全局、系统默认设置，但不能写入上层；全局包可以同时拥有项目与全局可写数据。`dataScopes: []` 表示不分配私有数据目录，也不提供默认设置目录。

`data.default` 选择声明中的项目层，其次全局层，与声明数组的顺序无关。系统层只读，不能成为默认写入目录。只声明 `["global"]` 的包以全局层作为默认目录；只声明 `["system"]` 的包没有默认写入目录。宿主准备可写目录时拒绝链接父目录，不创建或修改系统数据。

## 宿主分配与扩展使用

原生 Pi 扩展、包内 MCP handler、业务 API 和项目服务使用共享 Host SDK 的 `pinory.data`。`project`、`global`、`system`、`default` 都是可选路径；未分配的全局或系统层可通过 `globalDefaults`、`systemDefaults` 提供只读默认设置。只读路径不自动创建，在虚拟环境中只注入实际挂载的目录。合法声明的可写层由宿主准备，挂载失败则拒绝启动。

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

读取回退不改变写入位置。新增及默认编辑使用当前项目或 `data.default`；只有用户明确选择编辑全局且分配了全局可写层时，才写入全局。继承的设置修改形成项目覆盖，删除覆盖后恢复继承；不能按读取命中位置静默改写上层。系统数据始终只读。数据库、消息队列、执行历史与游标不自动合并，业务记录是否支持覆盖由包定义。

结构化设置使用 SDK `readLayeredExtensionSettings(data,"settings.json",{atomicPaths:["account"]})`，返回 `{value,sources}`。按字段应用系统、全局、项目值；`false`、`0`、空字符串与 `null` 都是明确值，数组整体覆盖。账号和凭据对象使用 `atomicPaths` 整体覆盖，禁止混合不同层的账号 ID 与密码。坏 JSON 或访问失败必须报告，只有文件不存在才视为未设置。`writeLayeredExtensionSettings` 写入显式可写层；省略的字段恢复继承。多个执行器写同一文件时使用 [宿主数据锁](extension-background.zh-CN.md#并发取消与恢复)。

凭证等不能读取的层应明确返回锁定或不可用状态；扩展可以继续查找其他可读层，但不能把不完整查询报告成“所有层均无结果”。

## 受管进程

App 和插件使用完全相同的数据接口。原生模块从 `context.pinory.data` 读取；运行在独立进程里的代码无法接收 JavaScript 对象，因此宿主把同一份映射序列化到一个环境变量 `PINORY_DATA_DIRS`。`PINORY_DATA_DIR` 这样的单路径副本不再提供，避免不同变量互相不一致。包配置中的同名变量会被宿主覆盖：

| 环境变量 | 值 |
| --- | --- |
| `PINORY_EXTENSION_ID` | 包 ID |
| `PINORY_EXTENSION_KIND` | `app` 或 `plugin` |
| `PINORY_PROJECT_DIR` | 当前受管进程可访问的项目根路径；普通项目文件应直接使用相对路径，无需拼接此变量 |
| `PINORY_DATA_DIRS` | `pinory.data` 的 JSON 序列化，字段为 `default`、`project`、`global`、`system`、`globalDefaults`、`systemDefaults` |

`PINORY_DATA_DIRS` 是宿主为当前扩展分配的数据目录 JSON；没有分配或没有挂载的层会省略。不能按包安装位置自行拼接宿主路径，容器中只注入实际挂载后的路径。Node 子进程可用共享 SDK 的 `getExtensionDataDirectories(id, projectDir, kind)` 读同一对象；Python、Go 等语言直接解析 JSON，例如 `json.loads(os.environ["PINORY_DATA_DIRS"])["default"]`。设置面板 Node RPC 的 JSON 输入也包含同一结构的 `data`。面板和普通 MCP 的默认工作目录均为项目根，读取自身数据须明确使用 `data.default`；在线依赖准备不改变业务工作目录。显式指定的子进程 `cwd` 必须符合宿主目录边界，且不影响其它任务。

`PINORY_PACKAGE_DIR` 只由宿主启动的独立业务进程后端注入，用于定位该进程自己的只读包目录；它不是所有扩展入口的通用变量。包内 handler、MCP handler 和模块 Worker 使用注入的 `context.packageDir`，原生模块使用对应的 Host API 上下文。扩展不得假定在任意入口都能从环境变量取得包路径。

Skill 没有独立进程或另一套数据 API。加载 Skill 时，Agent 会收到项目相对目录 `.pi/data/skill.<id>`；Skill 指令若要保存自己的数据，就使用这个目录。通过 `pinory.runtime.json` 声明并由 Pinory 管理运行环境的脚本也收到 `PINORY_DATA_DIRS`，但它继承实际调用方的项目、文件和配置权限：Agent 调用时可以使用 Agent 已获授权的项目范围，App 或插件调用时不能借 Skill 提升权限，访问 `.pi` 仍需调用链中相应的“修改项目配置”授权。数据目录用于归属和清理，不是同项目内的隔离。若脚本需要 Node/Python 依赖，在 Skill 根目录用 `pinory.runtime.json` 声明脚本、运行环境和平台锁文件；Pinory 用当前 Runner 对应的系统和架构准备依赖。具体格式见[运行环境](runtime-environments.zh-CN.md#skill-脚本依赖)。

MCP、项目服务、配置面板和浏览器 worker 使用同一挂载规划：开放当前执行身份已经获准的项目文件范围，额外挂载本扩展获分配的项目外数据和同身份的只读默认设置目录。目录映射不会把其他扩展的私有数据自动加入可见范围；项目外不能为了读取默认设置而挂载整个 `userdata/.pi`。不存在或未挂载的默认设置与系统数据不注入容器路径。

独立运行、没有宿主上下文时，SDK 默认只解析当前项目数据路径；测试或独立工具可显式提供 owner、安装层与数据声明。这种解析不代表宿主授权，也不自动创建目录。共享低层 helper `extensionDataPath`、`ensureExtensionDataDirectory` 留给宿主分配、路径规划与明确的独立运行场景；正式接入的包优先使用已分配的目录。

## 与宿主权限的关系

`dataScopes` 只选择扩展自己的私有数据层，不授予一般项目文件访问权限，也不限制扩展只能访问自己的数据目录。App、插件和 Skill 的普通项目文件操作统一遵循 [宿主项目访问范围、审批和隔离规则](security.zh-CN.md#文件与文件夹)。

宿主按扩展身份分配数据目录，SDK 只返回该身份获分配的目录；项目与全局层可写，系统层只读。受控入口对自有数据读写无需逐次审批；这不授予命令、网络和凭据能力。当前项目的普通业务文件是否可见由项目范围、父调用约束和执行模式决定；App、插件和 Skill 默认不能访问项目 `.pi` 配置、会话、安装内容或其他扩展私有数据。对 App/插件授予“修改项目配置”后，可访问当前项目整个 `.pi`，包括 `.pi/pinory` 项目运行状态。项目执行模式、来源权限、长期授权和共享关系位于项目目录外的宿主控制数据库，不挂入项目容器；修改项目本地状态不会直接改这些授权真值。扩展调用 Agent 时保留扩展身份，不能让 Agent 代为扩大访问范围。Skill 只继承调用链已有权限，不能自行取得授权。目录前缀服务于归属、接口和卸载清理，不替代项目间共享授权。项目外宿主状态和其他项目继续受边界约束，跨项目共享需另行授权。严格 Runner 挂载失败就拒绝执行，不回退到本机。

权限路径检查不会拦截可信 Node 扩展直接进行的任意 `fs`、网络和子进程调用；需要强制约束整个扩展时使用宿主支持的隔离 Runner。Skill 本身是 Agent 指令和资源，不会因加载而启动 worker；执行 Skill 指令时沿用实际调用的工具或扩展边界。完整规则见 [安全与隔离](security.zh-CN.md)。

## 数据保留与清理

本机安装时可准备在本体内的依赖，以及项目 `.pi/dependencies` 下的依赖，都与业务数据分开。切换本机或隔离模式按各自的目标平台选择。依赖回收和业务数据保留分别处理，详见[程序依赖](runtime-environments.zh-CN.md#私有依赖)。

扩展应区分业务数据、运行状态、可重建缓存和凭据。数据文件名、schema、事务及业务升级由包负责；私有数据不自动使用宿主配置的全局与项目合并规则。凭据遵循 [Secret Broker](secrets.zh-CN.md)。

卸载默认保留数据。用户可在卸载确认中明确选择删除 `.pi/data/<kind>.<id>/` 中的数据：项目安装只允许删除当前项目层，全局安装可选择全局层及已登记项目的数据。目录由宿主按种类和包 ID 推导，独立 Skill 使用安装目录 ID；应用包含的全部界面使用包的数据目录。不会删除规则目录外的业务文件、其他种类/ID 的数据或系统只读数据；符号链接和 junction 不能把卸载重定向到其他目录。同名安装共享数据时明确提示，不默认勾选。卸载刷新失败会恢复包与选中数据。操作入口见 [插件管理](plugin-management.zh-CN.md#卸载)。

宿主不寻找旧目录、不提供旧字段兼容，也不自动迁移旧 storage。扩展只能清理自己拥有的运行状态和缓存，不能扫描共享 `.pi/tmp` 或其他扩展目录并按文件年龄删除。私有临时文件放在自己的数据目录，按本包记录清理；聊天附件由 Core 维护。

相关合同见 [扩展架构](extension-contract.zh-CN.md)、[权限与执行隔离](security.zh-CN.md)、[App 开发](apps.zh-CN.md) 和 [MCP](mcp.zh-CN.md)。
