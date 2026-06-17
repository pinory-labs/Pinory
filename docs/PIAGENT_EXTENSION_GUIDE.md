# PiAgent 便携版拓展规范

本文档是这套便携版 PiAgent 的扩展规范。原则是:优先遵循 PiAgent 原生规范,只在需要"默认不加载、项目显式启用"时增加本地约定。

## 1. 当前目录关系

```text
F:\PiAgent
  PiAgent 程序本体。升级 PiAgent 时主要动这里。

F:\PiAgentWeb
  PiWeb 程序本体。升级 PiWeb 时主要动这里。

F:\PiAgentData
  便携版 HOME / USERPROFILE。所有用户配置、会话、插件数据都应在这里。

F:\PiAgentData\.pi\agent
  PiAgent 全局配置/数据目录。官方默认是 ~/.pi/agent。

F:\PiAgentData\pi-cwd-20260527
  当前使用的工作目录,也就是 cwd。

F:\PiAgentData\pi-cwd-20260527\.pi
  当前 cwd 的项目级 PiAgent 配置目录。
```

`F:\PiAgentData\.pi\agent` 不是"某个名叫 agent 的智能体目录",它是 PiAgent 的全局配置目录。

## 2. 全局和项目的关系

PiAgent 的配置是两层:

```text
全局配置:F:\PiAgentData\.pi\agent\settings.json
项目配置:<cwd>\.pi\settings.json
```

项目配置会覆盖或补充全局配置。

通俗理解:

```text
全局 = 所有项目通用
项目 = 只有当前 cwd 生效
```

当前 cwd 是:

```text
F:\PiAgentData\pi-cwd-20260527
```

所以当前项目配置是:

```text
F:\PiAgentData\pi-cwd-20260527\.pi\settings.json
```

## 3. 不要改的地方

正常扩展时不要改:

```text
F:\PiAgent
F:\PiAgentWeb
```

除非是在升级 PiAgent / PiWeb,或者明确要改包装脚本。

日常扩展只改:

```text
F:\PiAgentData\.pi\agent
F:\PiAgentData\<cwd>\.pi
F:\PiAgentData\apps
F:\PiAgentData\runtimes
```

## 4. 全局目录里放什么

```text
F:\PiAgentData\.pi\agent\settings.json
  全局设置。

F:\PiAgentData\.pi\agent\models.json
  自定义 provider / model 配置。

F:\PiAgentData\.pi\agent\auth.json
  认证信息。

F:\PiAgentData\.pi\agent\sessions
  会话记录。

F:\PiAgentData\.pi\agent\skills
  全局 skills。

F:\PiAgentData\.pi\agent\prompts
  全局 prompt templates。

F:\PiAgentData\.pi\agent\extensions
  PiAgent 官方全局自动发现 extension 目录。

F:\PiAgentData\.pi\agent\data
  插件数据、索引、长期记忆、运行缓存。

F:\PiAgentData\.pi\agent\npm
F:\PiAgentData\.pi\agent\git
  PiAgent package 的全局安装/存储目录。
  这里的 npm/git 表示 package 来源,不是 Node.js runtime 或 Git Bash runtime。
```

## 5. 项目目录里放什么

项目目录是当前 cwd 下的 `.pi`:

```text
F:\PiAgentData\pi-cwd-20260527\.pi
```

常见内容:

```text
.pi\settings.json
  当前项目设置,覆盖或补充全局设置。

.pi\AGENTS.md
  当前项目说明和约束。

.pi\SYSTEM.md
  替换系统提示词。谨慎使用。

.pi\APPEND_SYSTEM.md
  追加系统提示词。比 SYSTEM.md 更稳。

.pi\skills
  当前项目专用 skills。

.pi\prompts
  当前项目专用 prompt templates。

.pi\extensions
  当前项目专用 extensions。

.pi\npm
.pi\git
  当前项目安装的 PiAgent packages。
  这里的 npm/git 表示 package 来源,不是 Node.js runtime 或 Git Bash runtime。
```

项目目录不建议直接塞大型数据库、缓存、模型文件。插件数据优先放到:

```text
F:\PiAgentData\.pi\agent\data\<插件名>
```

## 6. cwd 如何理解

cwd 就是 PiAgent 当前工作的目录。

PiAgent 启动后,会以 cwd 为项目边界,读取:

```text
cwd\.pi\settings.json
cwd\.pi\skills
cwd\.pi\prompts
cwd\.pi\extensions
cwd\.pi\APPEND_SYSTEM.md
cwd\.pi\SYSTEM.md
```

同一个全局 PiAgent,可以在不同 cwd 下有不同项目配置。

这不是"多 agent"。这是:

```text
一个 PiAgent 全局配置
+ 多个工作目录 cwd
+ 每个 cwd 自己的 .pi 项目配置
```

## 7. Extensions 规范

PiAgent 官方 extension 目录:

```text
全局自动加载:
F:\PiAgentData\.pi\agent\extensions

项目自动加载:
<cwd>\.pi\extensions
```

官方规则是:放进这些目录后,PiAgent 会发现并加载。

但如果某个 extension 不希望默认加载,只希望某些项目显式启用,推荐使用本地约定:

```text
F:\PiAgentData\.pi\agent\available-extensions\<extension-name>
```

然后在项目 `.pi\settings.json` 里显式引用:

```json
{
  "extensions": [
    "../../.pi/agent/available-extensions/mempalace"
  ],
  "plugins": {
    "mempalace": {
      "enabled": true
    }
  }
}
```

这个 `available-extensions` 不是 PiAgent 官方自动发现目录,是本机约定。作用是"已安装,但不自动加载"。

## 8. Extensions 配置规范

插件配置优先写进 PiAgent 原生 settings:

```json
{
  "plugins": {
    "plugin-name": {
      "enabled": false
    }
  }
}
```

全局默认建议:

```json
{
  "plugins": {
    "plugin-name": {
      "enabled": false
    }
  }
}
```

项目启用:

```json
{
  "plugins": {
    "plugin-name": {
      "enabled": true
    }
  }
}
```

不要随便新增：

```text
<cwd>\.pi\<plugin-name>.json
```

除非插件无法使用 PiAgent settings。

### 重要原则：配置 vs 内容分离

settings.json 只存**配置开关**（布尔值、间隔、阈值等）。

**内容型数据**（prompt 文本、模板、规则描述等）存在项目自己的插件数据目录：

```text
<项目目录>/.pi/data/<plugin-name>/
```

参考示例（pi-tasks）：

| 内容 | 位置 |
|---|---|
| dream.enabled | settings.json |
| dream.intervalMs | settings.json |
| dream.govern | settings.json |
| dream 的 prompt 内容 | `<项目>/.pi/data/pi-tasks/prompts-override.json` |

这样做的好处：

- settings.json 保持简洁，不会因为长 prompt 变得臃肿
- 项目复制/迁移时，提示词和项目配置会跟着项目走
- 修改 prompt 不需要动 settings.json 的结构

## 9. Skills 规范

PiAgent 支持 Agent Skills 标准。

全局 skills:

```text
F:\PiAgentData\.pi\agent\skills
```

项目 skills:

```text
<cwd>\.pi\skills
```

单个 skill 推荐结构:

```text
skills\<skill-name>\SKILL.md
skills\<skill-name>\scripts
skills\<skill-name>\references
skills\<skill-name>\assets
```

`SKILL.md` 必须有 frontmatter:

```markdown
---
name: my-skill
description: 说明这个 skill 解决什么问题,什么时候应该使用。
---

# My Skill

这里写具体工作流。
```

命名规则:

```text
小写字母、数字、短横线
不要空格
不要中文名
```

推荐:

```text
pdf-tools
browser-automation
project-release
```

不推荐:

```text
PDFTools
我的技能
skill 1
```

## 10. Prompt Templates 规范

Prompt template 是可复用提示词,文件名就是命令名。

全局 prompts:

```text
F:\PiAgentData\.pi\agent\prompts
```

项目 prompts:

```text
<cwd>\.pi\prompts
```

示例:

```text
F:\PiAgentData\.pi\agent\prompts\review.md
```

使用时输入:

```text
/review
```

文件格式:

```markdown
---
description: Review staged git changes
argument-hint: "[extra instructions]"
---

Review the staged changes. Focus on bugs, regressions, security issues, and missing tests.
Extra instructions: $ARGUMENTS
```

参数:

```text
$1          第一个参数
$2          第二个参数
$@          所有参数
$ARGUMENTS  所有参数
```

## 11. AGENTS / SYSTEM / APPEND_SYSTEM 规范

全局说明:

```text
F:\PiAgentData\.pi\agent\AGENTS.md
```

项目说明:

```text
<cwd>\AGENTS.md
<cwd>\.pi\AGENTS.md
```

系统提示词:

```text
F:\PiAgentUI\resources\prompts\SYSTEM.md
F:\PiAgentData\.pi\agent\SYSTEM.md
<cwd>\.pi\SYSTEM.md
```

追加系统提示词:

```text
F:\PiAgentUI\resources\prompts\APPEND_SYSTEM.md
F:\PiAgentData\.pi\agent\APPEND_SYSTEM.md
<cwd>\.pi\APPEND_SYSTEM.md
```

推荐优先级:

```text
AGENTS.md          写项目规则、使用习惯、命令约束
APPEND_SYSTEM.md   需要稳定追加系统规则时使用
SYSTEM.md          谨慎使用,因为它会替换默认系统提示词
```

## 12. Packages 规范

PiAgent package 可以打包:

```text
extensions
skills
prompts
themes
```

全局安装位置:

```text
F:\PiAgentData\.pi\agent\npm
F:\PiAgentData\.pi\agent\git
```

项目安装位置:

```text
<cwd>\.pi\npm
<cwd>\.pi\git
```

这里容易和 runtime 混淆,按用途区分:

```text
F:\PiAgentData\.pi\agent\npm
  PiAgent 通过 npm 来源安装 package 的存储目录。

F:\PiAgentData\.pi\agent\git
  PiAgent 通过 git 来源安装 package 的存储目录。

F:\PiAgent\portable\node
  Node.js runtime,用来运行 PiAgent / PiWeb。

F:\PiAgent\portable\git
  Git Bash / Git 工具层,用来提供 bash、git 等命令。
```

一句话:

```text
.pi\agent\npm 和 .pi\agent\git 是 package 存储目录。
portable\node 和 portable\git 是运行工具层。
```

原则:

```text
常用、可信、所有项目都要用:全局安装
只属于某个项目:项目安装
不确定是否长期使用:先用 available-extensions 或本地路径显式引用
```

## 13. 插件数据规范

插件数据不要散落在项目目录，也不要放 PiAgent / PiWeb 本体。

推荐：

```text
F:\PiAgentData\.pi\agent\data\<plugin-name>
```

例如 MemPalace：

```text
F:\PiAgentData\.pi\agent\data\mempalace
```

项目隔离数据可以放：

```text
<项目目录>\.pi\data\<plugin-name>
```

例如：

```text
F:\PiAgentUI\userdata\<project-dir>\.pi\data\mempalace
```

### 数据类型细分

| 数据类型 | 推荐位置 | 示例 |
|---|---|---|
| 配置开关 | settings.json | `dream.enabled`, `dream.govern` |
| 内容文本 | `<项目>/.pi/data/<plugin>/prompts-override.json` | dream/heartbeat prompt |
| 运行时数据 | `<项目>/.pi/data/<plugin>/` | runs.jsonl, state.json |
| 缓存/索引 | `~/.pi/agent/data/<plugin>/` | 全局登记表、可重建索引 |
| 外部工具 HOME | `data/<plugin>/runtime-home/` | 隔离的环境变量 |

### 参考：pi-tasks 数据文件清单

```text
<项目目录>/.pi/data/pi-tasks/
  custom-tasks.json    -- 自定义任务定义
  state.json           -- 每个任务 lastRunAt / nextRunAt / lastStatus
  runs.jsonl           -- 每次 triggered / skipped 的运行流水
  prompts-override.json -- heartbeat / dream 的 prompt 覆盖

~/.pi/agent/data/pi-tasks/
  projects.json        -- 已登记的项目列表，仅做全局调度索引
```

`prompts-override.json` 是「配置 vs 内容分离」的典型实现：配置写项目 `.pi/settings.json`，内容写项目本地数据目录。

## 14. 外部 App 和 Runtime 规范

外部应用放:

```text
F:\PiAgentData\apps\<app-name>
```

例如:

```text
F:\PiAgentData\apps\mempalace
```

可复用运行时放:

```text
F:\PiAgentData\runtimes\<runtime-name>
```

例如:

```text
F:\PiAgentData\runtimes\python
F:\PiAgentData\runtimes\node
```

区别:

```text
apps      某个工具或应用自己的环境
runtimes  可被多个工具复用的运行时
packages  PiAgent 能加载的 extension / skill / prompt / theme 包
```

当前便携版里:

```text
F:\PiAgent\portable\node
  Node.js runtime。

F:\PiAgent\portable\git
  Git Bash / Git 工具层。

F:\PiAgentData\.pi\agent\npm
  PiAgent npm package 存储目录。

F:\PiAgentData\.pi\agent\git
  PiAgent git package 存储目录。
```

## 15. 缓存和 HOME 隔离

插件调用外部工具时,尽量把外部工具的 HOME / USERPROFILE 指到插件自己的 runtime-home。

推荐:

```text
F:\PiAgentData\.pi\agent\data\<plugin-name>\runtime-home
```

这样可以避免外部工具乱写:

```text
F:\PiAgentData\.cache
F:\PiAgentData\.mempalace
F:\PiAgentData\.cherrystudio
```

这些根目录隐藏文件夹如果出现,先判断是不是旧缓存。确认无引用后再改名备份,不要直接删。

## 16. MemPalace 当前范本

MemPalace 当前按这个结构：

```text
插件桥接代码：
F:\PiAgentData\.pi\agent\available-extensions\mempalace

MemPalace 应用：
F:\PiAgentData\apps\mempalace

MemPalace 数据：
F:\PiAgentData\.pi\agent\data\mempalace

当前项目启用配置：
F:\PiAgentData\pi-cwd-20260527\.pi\settings.json
```

### tools：mempalace_maintain

支持三个 action：

| action | 功能 |
|---|---|
| `list` | 扫描 global 和 local inbox，列出记忆文件数量 |
| `consolidate` | 归档旧 inbox 文件、写合并后的 inbox、备份 palace、清理 palace 内容、重建 palace |
| `rebuild` | 从已归档的 inbox 重建 palace（不清除已有 palace 内容） |

### commands：/mem-maintain

```text
/mem-maintain list
/mem-maintain rebuild
```

### 全局默认：

```json
{
  "plugins": {
    "mempalace": {
      "enabled": false,
      "autoSearch": true,
      "command": "~/apps/mempalace/Scripts/mempalace.exe",
      "globalPalace": "$PI_CODING_AGENT_DIR/data/mempalace/global-palace"
    }
  }
}
```

### 项目启用：

```json
{
  "extensions": [
    "../../.pi/agent/available-extensions/mempalace"
  ],
  "plugins": {
    "mempalace": {
      "enabled": true
    }
  }
}
```

### 关键规则：

```text
autoSearch 保持 true。
不要靠 false 逃避问题。
自动检索应放在 context 阶段。
before_agent_start 只注入记忆规则，不执行慢检索。
普通聊天不乱写记忆。
用户明确说"记住/以后默认/长期规则"时才写长期记忆。
敏感信息必须确认后才允许写入长期记忆。
```

### 数据目录结构

```text
~/.pi/agent/data/mempalace/
  inbox/global/              -- 全局 inbox 文件（.jsonl）
  projects/<project-key>/   -- 项目隔离数据
    inbox/                    -- 项目 inbox 文件（.jsonl）
    archive/                  -- 已归档 inbox 文件
    palace-backup/            -- palace 备份
  global-palace/             -- 全局 palace 缓存目录
  projects/<project-key>/palace/ -- 项目 palace 缓存目录
```

## 17. 升级规范

升级 PiAgent:

```text
主要更新 F:\PiAgent
不要删除 F:\PiAgentData
不要动 F:\PiAgentData\.pi\agent
```

升级 PiWeb:

```text
主要更新 F:\PiAgentWeb
不要删除 F:\PiAgentData
不要动 F:\PiAgentData\.pi\agent
```

升级插件:

```text
1. 先备份插件目录
2. 只替换插件自己的目录
3. 不改 PiAgent / PiWeb 本体
4. 不迁移数据,除非插件明确要求
5. 启动验证后再清理旧备份
```

## 18. 删除规范

不要直接删除,先改名:

```text
xxx -> xxx.old-YYYYMMDD
```

确认 PiAgent / PiWeb 正常后,再删除 `.old`。

尤其不要直接删:

```text
F:\PiAgentData\.pi\agent\sessions
F:\PiAgentData\.pi\agent\models.json
F:\PiAgentData\.pi\agent\settings.json
F:\PiAgentData\.pi\agent\data
<cwd>\.pi\settings.json
```

## 19. 新扩展落地检查表

新增 extension / skill / prompt / package 前,按这个顺序判断:

```text
1. PiAgent 是否已有原生目录支持?
2. 是全局使用,还是当前项目使用?
3. 是否需要默认自动加载?
4. 是否需要外部 app?
5. 是否会产生数据、缓存、数据库?
6. 是否有敏感信息写入风险?
7. 是否能通过 settings.json 管理?
8. 是否能不改 F:\PiAgent 和 F:\PiAgentWeb?
```

推荐落点:

```text
全局 skill:
F:\PiAgentData\.pi\agent\skills

项目 skill:
<cwd>\.pi\skills

全局 prompt:
F:\PiAgentData\.pi\agent\prompts

内置 prompt:
F:\PiAgentUI\resources\prompts

项目 prompt:
<cwd>\.pi\prompts

自动加载 extension:
F:\PiAgentData\.pi\agent\extensions
或 <cwd>\.pi\extensions

默认不自动加载、项目显式启用 extension:
F:\PiAgentData\.pi\agent\available-extensions

插件数据:
F:\PiAgentData\.pi\agent\data\<plugin-name>

外部应用:
F:\PiAgentData\apps\<app-name>

可复用 runtime:
F:\PiAgentData\runtimes\<runtime-name>
```
