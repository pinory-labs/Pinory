# 项目和项目助手

PiAgentUI 是多项目助手。项目可以理解成不同工作目录下的独立助手配置，但对外仍然叫“项目助手”。

## 项目边界

项目边界由 cwd 决定：

```text
<cwd>
  .pi\
    settings.json
    AGENTS.md
    SYSTEM.md
    APPEND_SYSTEM.md
    skills\
    prompts\
    extensions\
    data\
```

项目拥有独立的：

- 项目规则
- skill
- prompt
- extension 启用状态
- 插件数据
- 长期记忆
- 任务配置

## 目录操作边界

目录操作边界是项目级运行设置，保存在：

```text
<cwd>\.pi\settings.json
```

默认是 `无限制`。切换为 `项目目录` 后，PiAgentUI 会给这个项目的 Web 会话、任务和 channel 会话追加运行提示，要求读写、删除、编辑、脚本和命令执行只作用于当前项目目录及其子目录。

同时，PiAgentUI 会在工具层做实际拦截：文件类工具 `read`、`write`、`edit`、`grep`、`find`、`ls` 不允许访问项目目录外路径；`bash` 会拒绝明显的项目外绝对路径、主目录引用和 `..` 路径跳转。已启动会话需要重新创建或重载后才能应用新的目录限制。

这不是操作系统级沙箱，也不是用户账号权限；它主要用于降低助手误操作项目外文件的概率。人工在界面里导入插件或 skill 属于用户主动管理操作，不受这个开关拦截。

## 项目列表

PiAgentUI 的项目助手列表保存在：

```text
userdata\projects.json
```

项目改名只改这个文件，不改项目目录名。

项目 ID 由规范化后的完整 cwd 生成。除系统默认项目保留 `default` 外，普通项目统一使用完整路径 hash，不使用路径前缀、目录名或随机值。PiAgentUI 读取 `userdata\projects.json` 时会自动规范化项目路径和 ID，同一个 cwd 只保留一个项目登记。

项目删除有两种方式：

- 保留数据：只从 `userdata\projects.json` 移除项目登记，工作目录、`.pi` 数据和会话文件保留。以后重新添加同一路径时还能继续看到原数据。
- 完全删除：先停止该项目插件、channel worker 和 Agent 会话，释放仍在启动中的会话及文件句柄，再移除项目登记、项目工作目录和对应会话文件。接口只有在工作目录已经确认不存在后才返回成功。为避免误删，PiAgentUI 不允许完全删除磁盘根目录、PiAgentUI 安装目录、`userdata` 根目录和全局 `.pi` 配置目录。

## 项目助手名称

项目助手名称是 PiAgentUI 管理的显示和运行时身份。

运行时由 PiAgentUI 单独追加：

```text
你的名字是：<项目助手名>。
```

不要把助手名称写入：

```text
<cwd>\.pi\AGENTS.md
<cwd>\.pi\APPEND_SYSTEM.md
```

这样改名时只需要改 `userdata\projects.json`，不会污染项目规则。

## 添加项目助手

PiAgentUI 支持两类添加方式：

- 添加助手：生成一个默认 cwd。
- 使用指定目录添加助手：选择已有目录作为 cwd。

两者都应该创建或使用项目自己的 `.pi` 配置目录。

## Git 工作区审核

Git 项目的未提交改动显示在右侧栏“审核”页。输入框下方只在存在改动时显示紧凑入口，标出文件数量和增删行数；它表示当前项目工作区状态，不宣称这些改动全部来自当前一轮回复。

审核页支持：

- 查看已暂存、未暂存、未跟踪、重命名、删除和冲突状态。
- 选择文件后按需读取统一 diff。
- 单文件或全部暂存、取消暂存。
- 经明确确认后放弃单文件或全部改动。

Git 状态只在项目切换、Agent 回合结束、用户刷新和审核操作后更新，不监听每个 Token，也不常驻轮询。diff 不进入聊天消息、会话导出或模型上下文。后端限制 Git 命令时间和输出大小，所有文件操作必须通过当前项目目录边界校验；当前目录不是 Git 仓库时，审核页只显示状态，不影响聊天。

接口：

```text
GET  /api/review
GET  /api/review/diff
POST /api/review/action
```

## 默认目录

默认项目目录放在：

```text
userdata\default
```

或由 PiAgentUI 生成类似：

```text
userdata\pi-YYYYMMDD
userdata\pi-YYYYMMDD-1
```

默认目录不是“全局项目”，只是一个普通项目 cwd。
如果当天目录已存在，PiAgentUI 会在目录名后追加 `-1`、`-2` 这类顺序码，避免重复路径。
