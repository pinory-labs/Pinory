# 启动和运行时

PiAgentUI 默认使用项目内置绿色运行时启动，不依赖旧安装目录。

## 一键启动

```cmd
start.cmd
```

启动后打开：

```text
http://127.0.0.1:30142
```

## 开发启动

```cmd
set PATH=%CD%\runtime\node;%PATH%
runtime\node\npm.cmd run server
runtime\node\npm.cmd run dev
```

默认端口：

```text
前端：30142
后端：30143
```

## 运行时优先级

启动脚本应优先使用：

```text
runtime\node
runtime\git
runtime\python
```

只有明确没有绿色运行时时，才考虑系统环境。

## Git Bash

需要 bash/git 时优先使用：

```text
runtime\git
```

不要默认走系统 Git Bash。系统环境可能被 WSL、PATH 或其它软件污染，导致工具执行不稳定。

## 脚本边界

`scripts` 目录只放 PiAgentUI 自己的启动、安装、诊断和维护脚本。

脚本默认只读写当前 PiAgentUI 目录下的文件。导入旧数据必须做成显式导入脚本，不要在启动时自动扫描旧安装。

## 端口冲突

如果端口被占用，应提示占用进程并退出，或让用户显式选择其它端口。不要悄悄换端口后继续运行，否则前后端地址会混乱。
