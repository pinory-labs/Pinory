# 执行环境中的路径

本页记录路径统一的目标设计、OpenClaw 源码对照和当前实现范围。项目只有项目隔离与本机完整访问两种模式；路径解析不增加第三种权限模式。

## 路径属于执行环境

同一项目的 Agent、App、插件和 Skill 使用相同的执行环境文件视图。容器项目根为 `/workspace`，宿主保留真实项目目录用于界面、持久化和管理。路径不同不代表复制了两份文件。

例如宿主项目为 `F:\projects\shop`：

| 文件 | 本机完整访问 | 容器执行视图 |
| --- | --- | --- |
| 项目文件 | `F:\projects\shop\order.json` | `/workspace/order.json` |
| 项目运行数据 | `F:\projects\shop\.pi\data\skill.fixture\run.json` | `/workspace/.pi/data/skill.fixture/run.json` |
| 容器临时文件 | 没有对应文件 | `/tmp/run.json` |

一个命令返回 `/workspace/.../run.json`，下一个容器命令直接使用这个路径。不得递归替换 stdout、JSON、业务字符串和历史消息。只有宿主确实要读取附件、预览文件或代办文件操作时，才能按该项目实际挂载关系反向解析。不能通过转换创建新授权或扩大挂载。

扩展使用 `PINORY_PROJECT_DIR` 以及平台分配的数据目录。需要持久化、跨任务或供 UI 读取的数据写入挂载目录；`/tmp` 用于当前容器临时数据，不承诺重建后保留。本机不限使用本机路径，不把宿主 `/workspace` 当成特殊别名。

## 一个挂载计划

统一入口应生成同一份执行上下文：执行环境身份、宿主项目根、执行项目根、工作目录以及已经授权的挂载。每项挂载包含宿主来源、执行环境目标和读写属性。容器创建、命令准备、文件工具、附件与文件预览共用这份计划，各入口不再硬编码各自的反向转换规则。

路径解析按完整目录边界和最长匹配挂载选择，遵循嵌套只读挂载的实际优先级；不能只用字符串前缀猜目录，也不能把宿主路径解析规则直接套在 Linux 路径上。相对路径按执行环境的工作目录解释。符号链接的含义取决于实际文件系统，宿主不能擅自跟随链接暴露未挂载文件。

网页地址和文件引用分开处理：`https://`、`http://`、`data:` 等 URL 原样传给网页或业务命令，不参与宿主路径映射；只有 `file://` 才按文件 URL 解码为本地文件引用。映射到容器后，文件 URL 仍保持 `file://` 形式，不能改写成网页 URL，也不能把网页 URL 猜成宿主文件。Windows 盘符只在明确的本地路径位置解析。

Shell 名称也属于执行环境合同。Agent、App、插件和 Skill 的统一命令入口是 Bash：Windows 本机使用 Pinory runtime 中版本化的 Bash/MSYS 环境，Linux/WSL/容器使用目标环境的 POSIX shell 和安装级 runtime。这样同一条命令不会因运行位置变成另一种脚本语法；需要 Windows 专有 API 时，由本机受管命令显式调用系统工具。所有入口仍经过同一个 Runner。Git 由系统 PATH 提供，不属于 Bash runtime。

跨任务保存的结构化文件引用应携带项目和相对路径；确需引用临时容器文件时还须绑定该次环境身份。切换模式或重建容器后重新解析引用，不自动解释历史消息里的任意路径，更不重放业务命令。普通扩展输出仍可返回当前环境的普通路径，不要求每个扩展自建转换逻辑。

项目执行模式切换会撤销该项目的文件交接、App 连接、浏览器与插件服务、RPC 会话和正在运行的执行任务，并关闭项目常驻容器。旧的 `/workspace`、共享挂载或临时文件引用不能跨边界继续使用；业务需要重新建立连接并取得新的执行环境引用。

## 文件工具与审批

文件工具统一调用执行环境文件桥。隔离模式对 Agent 只提供容器视图；文件桥可对真实挂载的文件进行受控宿主代办，对仅容器存在的文件使用该环境内的文件操作。宿主代办必须遵守挂载、读写属性及真实链接边界，不能把 `/tmp` 解释成宿主临时目录。本机模式直接使用当前系统用户的原生文件操作。

Shell 在已经授权的执行环境中执行，不扫描命令文本推测文件越界。容器挂载保护宿主，审批决定操作是否允许；两个职责分开。审批拒绝仍然生效，环境不可用必须报错，不能偷偷退回本机。

## OpenClaw 对照

2026-10-30 查看 upstream main 的以下源码：

- [workspace-mounts.ts](https://github.com/openclaw/openclaw/blob/main/src/agents/sandbox/workspace-mounts.ts)：同一个挂载选择结果供容器创建、文件视图和文件工具权限使用。
- [fs-paths.ts](https://github.com/openclaw/openclaw/blob/main/src/agents/sandbox/fs-paths.ts)：分别保存 hostPath、containerPath、relativePath、writable，按最长挂载匹配；对容器独有挂载明确报错，要求使用 exec。
- [fs-bridge.ts](https://github.com/openclaw/openclaw/blob/main/src/agents/sandbox/fs-bridge.ts)：文件桥集中解析路径，并使用后端运行命令与安全文件操作。
- [sandbox-paths.ts](https://github.com/openclaw/openclaw/blob/main/src/agents/sandbox-paths.ts)：媒体需要宿主读取时，按明确的容器工作目录转换，再做真实文件边界检查。

借鉴的是统一挂载计划和明确文件桥。Pinory 是否将容器独有文件接入文件工具是自身的实现选择，不能误称为 OpenClaw 已经支持。

## 当前实现范围

当前 Shell 已取消旧的命令文本目录扫描，保留授权和真实沙箱。Runner 统一准备挂载并保留容器路径。read/write/edit/grep/find/ls 当前仍是宿主工具，由目录扩展在项目隔离模式识别 `/workspace` 项目路径，转换后按项目及已授权资源检查；本机完整访问没有项目范围限制，审批保留。

完整挂载计划尚未贯通全部文件工具、附件与预览；容器独有文件尚不支持通过这些宿主文件工具访问。这些是继续统一文件桥的工作，不能把项目路径识别修复说成全部路径架构已经完成。
