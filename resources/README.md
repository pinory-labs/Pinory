# PiAgentUI 内置资源

这里放 PiAgentUI 程序内置的默认资源，不放用户数据。

加载关系：

```text
resources  <  userdata/.pi/agent  <  当前项目/.pi
```

也就是项目级配置优先级最高，全局配置其次，`resources` 只是内置默认层。

系统插件放在 `resources/extensions`，但启用状态不写绝对路径。PiAgentUI 只通过各作用域 `settings.json` 里的 `plugins.entries.<plugin-id>.enabled` 判断是否加载系统、全局或项目插件。

PiAgentUI 不通过 `settings.extensions` 加载插件。所有插件都必须放在系统、全局或项目插件目录，并通过 `plugins.entries.<plugin-id>.enabled` 启用。

内置提示词统一放在 `resources/prompts`。例如内置 `SYSTEM.md` 应放在 `resources/prompts/SYSTEM.md`，不要放在 `resources` 根目录。

`AGENTS.md` 例外：内置默认文件也放在 `resources/prompts/AGENTS.md`。PiAgentUI 只在 `userdata/.pi/agent/AGENTS.md` 和当前项目 `.pi/AGENTS.md` 都不存在时，才加载这个内置默认。

PiAgentUI 忽略项目根目录 `AGENTS.md`。项目级规则应写入当前项目 `.pi/AGENTS.md`。

PiAgentUI 不把 AGENTS 文件交给 PiAgent 原生 context file 包装，而是作为普通追加提示注入。

## 知识库资源边界

`resources/extensions/pi-knowledge` 是 PiAgentUI 内置系统插件。插件代码放在 `resources`，但知识源文件和索引数据都不写入 `resources`。

默认知识源目录：

```text
<project>\Knowledge
```

索引缓存目录：

```text
<project>\.pi\data\pi-knowledge
```

插件未启用时不会加载、扫描或注册工具。
