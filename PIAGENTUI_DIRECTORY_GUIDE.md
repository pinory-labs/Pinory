# PiAgentUI 目录规范

本文档定义 PiAgentUI 的目录边界。原则是：PiAgentUI 包一层 PiAgent，但不修改 PiAgent 本体；程序资源和用户数据分离；升级程序时不覆盖 `userdata`。

## 1. 总体结构

```text
F:\PiAgentUI
  app\                         # PiAgentUI 程序代码
    ui\                        # 前端界面
    server\                    # 后端适配层
  resources\                   # PiAgentUI 内置默认资源
    settings.json              # 内置资源启用声明
    skills\
    prompts\
      SYSTEM.md                # 内置 system prompt
      APPEND_SYSTEM.md         # 内置追加 system prompt（可选）
    extensions\
    apps\
    themes\
    presets\
  node_modules\                # 程序依赖，PiAgent 作为依赖包放这里
  runtime\                     # 绿色运行环境，例如 node / git / python
  scripts\                     # 启动、停止、诊断脚本
  docs\                        # 文档、参考资料、设计资料
  userdata\                    # 用户数据总入口
  package.json
  start.cmd
```

`userdata` 只放用户数据，不放 PiAgentUI 内置资源。PiAgentUI 自己的默认 prompt、skill、extension、theme，以及插件自带应用依赖放 `resources`。

## 2. PiAgent 本体

PiAgent 不再作为源码目录放在根目录，而是作为 npm 依赖：

```text
node_modules\@earendil-works\pi-coding-agent
```

PiAgentUI 只调用 PiAgent 暴露的 SDK / RPC 能力，不直接修改 PiAgent 本体文件。

## 3. userdata 的定位

`userdata` 是用户资产根目录，备份和迁移时优先保留它。

```text
userdata\
  .pi\agent\                  # PiAgent 原生全局配置/会话目录
  default\                    # 默认项目工作目录
  projects.json               # PiAgentUI 项目助手列表
  uploads\                    # 上传文件
  logs\                       # 日志
  tool-cache\                 # 工具缓存
```

PiAgent 官方默认全局配置目录是：

```text
~\.pi\agent
```

PiAgentUI 便携版中对应：

```text
F:\PiAgentUI\userdata\.pi\agent
```

它是 PiAgent 的全局配置/数据目录，不是某个名叫 `agent` 的项目助手目录。

## 4. 分层优先级

PiAgentUI 在 PiAgent 原生能力外面加一层内置默认层：

```text
resources                  # 程序内置默认
userdata\.pi\agent         # 用户全局
<cwd>\.pi                  # 当前项目
```

最终优先级：

```text
项目 > 用户全局 > resources
```

`resources` 只提供默认值。用户全局和项目配置可以覆盖或补充它。

## 5. System Prompt

PiAgentUI 运行时合成 system prompt，不再通过硬链接或软链接把内置 prompt 写进用户全局目录。

读取顺序：

```text
resources\prompts\SYSTEM.md
userdata\.pi\agent\SYSTEM.md
<cwd>\.pi\SYSTEM.md
```

`APPEND_SYSTEM.md` 同理：

```text
resources\prompts\APPEND_SYSTEM.md
userdata\.pi\agent\APPEND_SYSTEM.md
<cwd>\.pi\APPEND_SYSTEM.md
```

如果多个层级的 prompt 内容完全相同，PiAgentUI 会按内容去重，避免重复注入。

## 6. Skills / Prompts / Themes

内置资源：

```text
resources\skills
resources\prompts
resources\themes
```

用户全局资源：

```text
userdata\.pi\agent\skills
userdata\.pi\agent\prompts
userdata\.pi\agent\themes
```

项目资源：

```text
<cwd>\.pi\skills
<cwd>\.pi\prompts
<cwd>\.pi\themes
```

PiAgent 的资源冲突处理是“先加载者胜出”。PiAgentUI 传入内置资源时把 `resources` 放在最后，因此用户全局和项目资源优先。

## 7. Extensions

PiAgent 原生行为会自动扫描 `extensions` 目录并加载。PiAgentUI 的目标行为是：目录可以存在，但禁用的 extension 不 import、不进内存。

PiAgentUI 启动 PiAgent 时会关闭默认 extension 自动加载：

```text
noExtensions=true
```

然后只把启用的 extension 路径传给 PiAgent：

```text
additionalExtensionPaths=[启用项...]
```

目录仍然沿用 PiAgent 习惯：

```text
resources\extensions
userdata\.pi\agent\extensions
<cwd>\.pi\extensions
```

但是行为由 PiAgentUI 接管：

```text
目录里存在 != 自动加载
启用清单里存在 = 才加载
```

以后 UI 勾选启用插件时，应该同时写入显式启用路径和 `plugins.<plugin-name>.enabled=true`；禁用时同时移除显式启用路径并写入 `plugins.<plugin-name>.enabled=false`。也就是说，PiAgentUI 里“启用插件”就是“加载并打开插件”，“禁用插件”就是“不导入、不运行插件”。不要依赖“放进 extensions 目录就自动加载”。

### 7.1 内置插件依赖

PiAgentUI 自带的插件源码属于程序资源，不属于用户数据：

```text
resources\extensions\mempalace
resources\extensions\pi-tasks
```

它们默认只用于展示和待启用，不会因为放在 `resources\extensions` 就自动加载。

插件依赖的独立应用也属于程序资源：

```text
resources\apps\mempalace
```

示例：MemPalace 的 Python CLI 应用放在 `resources\apps\mempalace`，插件运行时通过 `PIAGENTUI_MEMPALACE_COMMAND` 找到：

```text
resources\apps\mempalace\Scripts\mempalace.exe
```

## 8. 插件数据

插件运行数据不要放进程序目录。

项目自己的插件数据放项目目录：

```text
<cwd>\.pi\data\<plugin-name>
```

真正跨项目的索引或登记表才放用户全局：

```text
userdata\.pi\agent\data\<plugin-name>
```

示例：

```text
<cwd>\.pi\data\pi-tasks
userdata\.pi\agent\data\pi-tasks\projects.json
```

## 9. 项目和 cwd

PiAgentUI 是多项目，不是 PiAgent 本体意义上的多 agent。

项目边界由 cwd 决定：

```text
<cwd>
  .pi\
    settings.json
    SYSTEM.md
    APPEND_SYSTEM.md
    skills\
    prompts\
    extensions\
```

PiAgentUI 的项目助手名称保存在：

```text
userdata\projects.json
```

项目助手名称是 PiAgentUI 的显示和身份补充；项目自己的规则仍然优先写在项目 `.pi` 目录。

## 10. package 和 runtime

PiAgent package 存储：

```text
userdata\.pi\agent\npm
userdata\.pi\agent\git
<cwd>\.pi\npm
<cwd>\.pi\git
```

这里的 `npm` / `git` 是 PiAgent package 来源缓存，不是 Node.js 或 Git Bash。

绿色运行环境：

```text
runtime\node
runtime\git
runtime\python
```

一句话：

```text
userdata\.pi\agent\npm/git 是 PiAgent package 存储。
runtime\node/git/python 是 PiAgentUI 运行工具层。
```

## 11. Git 管理边界

纳入 Git：

```text
app\
resources\
scripts\
docs\
package.json
package-lock.json
vite.config.ts
tsconfig.json
*.md
start.cmd
```

不纳入 Git：

```text
node_modules\
userdata\
runtime\
dist\
.vite\
```

## 12. 升级和删除

升级 PiAgentUI：

```text
保留 userdata
保留 runtime
替换 app / resources / scripts / docs / package
```

删除用户数据前先改名，不直接删除：

```text
xxx -> xxx.old-YYYYMMDD
```

尤其不要直接删除：

```text
userdata\.pi\agent\sessions
userdata\.pi\agent\models.json
userdata\.pi\agent\settings.json
userdata\.pi\agent\data
<cwd>\.pi\settings.json
```
