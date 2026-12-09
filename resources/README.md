# Pinory 内置资源

本目录只存放程序随包分发的默认资源，不写入运行数据。覆盖顺序为系统资源、`PINORY_HOME/.pi` 全局资源、当前项目 `.pi` 资源。

系统模型供应商放在本目录的 `models.json`，Pi 设置放在 `settings.json`。发布时 `resources` 随包保留为独立文件目录，配置不会编译进 JavaScript；其中 App/扩展的源代码可在构建时单独处理。`resources` 始终是只读的系统默认层，不受 Agent 访问范围或运行位置影响；需要自定义时写入全局或项目 `.pi` 配置层。

| 目录 | 职责 |
| --- | --- |
| `apps` | 内置系统 App，与全局/项目 App 使用相同合同 |
| `extensions` | 内置系统插件，其 Skill 可随插件发布 |
| `extension-runtime` | App/插件共享 SDK 与宿主运行组件；独立包使用 helper 时将实现纳入自身构建 |
| `skills`、`prompts`、`themes` | 内置独立 Skill、默认提示词、主题 |
| `tools/<platform>/bin` | 随包通用工具 |
| `.pi/data` | 只读系统扩展数据 |

插件开关由 `plugins.entries.<id>.enabled` 管理，不使用 `settings.extensions` 注入安装路径。资源存在不等于启用。全局配置直接位于 `PINORY_HOME/.pi`，不再使用 `.pi/agent`。

内置默认 `AGENTS.md` 放在 `prompts/AGENTS.md`，仅在全局 `.pi/AGENTS.md` 与项目 `.pi/AGENTS.md` 都不存在时使用。项目根目录同名文件不参与 Pinory 规则加载。

扩展代码属于本目录，数据属于 `.pi/data/<kind>.<id>`，例如知识索引默认 `<project>/.pi/data/plugin.pi-knowledge`；知识源默认 `<project>/Knowledge`。未启用插件不扫描或注册工具。解释器与浏览器二进制属于安装级 `runtime`，不会从某个插件 vendor 提供公共环境。

完整规则见 [目录规范](../docs/public/directories.md)、[扩展合同](../docs/public/extension-contract.md)、[运行环境](../docs/public/runtime-environments.md)。
