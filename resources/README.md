# PiAgentUI 内置资源

这里放 PiAgentUI 程序内置的默认资源，不放用户数据。

加载关系：

```text
resources  <  userdata/.pi/agent  <  当前项目/.pi
```

也就是项目级配置优先级最高，全局配置其次，`resources` 只是内置默认层。

`resources/settings.json` 用来声明需要由 PiAgentUI 主动启用的内置 extension。没有写入该文件的 extension 即使放在 `resources/extensions` 下面，也不会被加载。

内置提示词统一放在 `resources/prompts`。例如内置 `SYSTEM.md` 应放在 `resources/prompts/SYSTEM.md`，不要放在 `resources` 根目录。

`AGENTS.md` 例外：内置默认文件也放在 `resources/prompts/AGENTS.md`。PiAgentUI 只在 `userdata/.pi/agent/AGENTS.md` 和当前项目 `.pi/AGENTS.md` 都不存在时，才加载这个内置默认。

PiAgentUI 忽略项目根目录 `AGENTS.md`。项目级规则应写入当前项目 `.pi/AGENTS.md`。

PiAgentUI 不把 AGENTS 文件交给 PiAgent 原生 context file 包装，而是作为普通追加提示注入。
