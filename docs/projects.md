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

这不是操作系统级沙箱，主要用于降低助手误操作项目外文件的概率。

## 项目列表

PiAgentUI 的项目助手列表保存在：

```text
userdata\projects.json
```

项目改名只改这个文件，不改项目目录名。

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

## 默认目录

默认项目目录放在：

```text
userdata\default
```

或由 PiAgentUI 生成类似：

```text
userdata\pi-cwd-YYYYMMDD
```

默认目录不是“全局项目”，只是一个普通项目 cwd。
