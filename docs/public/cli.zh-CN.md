# Pinory 运维 CLI

[English](cli.md) · **简体中文**

CLI 用来维护 Pinory 宿主。即使网页打不开，也可以从终端诊断、看日志、重启服务。注册命令后，在任意目录即可执行。详见[安装手册](releasing.zh-CN.md)。

```powershell
pinory start
pinory status
pinory logs --follow
pinory --remote ops@nas --remote-root /srv/pinory doctor
```

原生发行包使用 `runtime/node` 里的 Node。Docker 包不附带宿主机 Node，只有需要用 `pinory` 命令时，宿主机才需要 Node.js 22.21.1 或更新版本；直接使用 Compose 不需要。从源码目录可以运行 `node scripts/pinory-cli.mjs`。镜像内可用 `pinory status`、`pinory doctor`。启停和读取容器日志请在 Docker 宿主机执行，容器停止后仍然能维护。

| 命令 | 行为 |
| --- | --- |
| `account-status` | 只读查看身份数据库路径、登录模式和在线账号绑定状态，支持 `--json`；恢复前先用它核对目标。 |
| `recover-owner` | 在交互终端重设本机所有者密码，也可以同时修改登录名。 |
| `status` / `health` | 不带凭据探测 Pinory 登录状态接口。Compose 和 systemd 部署还须确认选定的服务正在运行，两者都通过才报告就绪。 |
| `doctor` | 在就绪检查之外，检查部署配置；直接启动的宿主则检查本机安装路径。全程只读，不扫描项目、不启动扩展、不联系模型。 |
| `logs` | 按部署读取 Compose 日志、systemd 日志或宿主本机日志文件。`--lines 50` 只看末尾，`--follow` 持续跟踪。`--stderr` 在本机选择错误日志文件，在 systemd 选择错误及更高优先级；Compose 不支持这个筛选。 |
| `start`、`stop`、`restart` | 操作指定安装、Compose 服务或 systemd 单元。启动和重启会等到 Pinory 就绪。停止保留数据和 Compose 卷。 |
| `version`、`--help` | 查询**运维机本地**的 CLI 和 Node 版本，或查看帮助；这两个操作不连接 SSH。 |

## 选择要维护的实例

远程默认使用 **Docker Compose**。`--remote-root` 默认为 `/opt/pinory`，`--compose-file` 默认为该目录下的 `docker-compose.yml`，`--service` 默认为 `pinory`。`--port` 指**目标机器上 Pinory 的 HTTP 端口**，默认 `30143`；SSH 端口、密钥和跳板机在常用的 SSH 主机别名里配置。systemd 默认操作系统级 `pinory.service`，如果服务属于 SSH 用户，加 `--user-unit`。

```bash
node scripts/pinory-cli.mjs --remote ops@nas --remote-root /srv/pinory --port 30443 status --json
node scripts/pinory-cli.mjs --remote pinory-prod --deployment systemd --unit pinory.service restart
```

运维机需要 SSH 客户端。Windows 在 `PATH` 中找不到 `ssh.exe` 时，也会查找 Git 自带的 SSH；可用 `PINORY_SSH` 指定可执行文件路径。先用普通 `ssh` 核对主机密钥并配置密钥或代理认证，CLI 使用非交互连接。目标机需要 Compose 或 systemd，探测就绪需要 `curl`；SSH 账号须已有对应操作权限。无需额外安装 Pinory 运维服务，也不会转发凭据或自动提权。

本机自动模式依次识别容器、Windows 启动器、Linux 配置的 `PINORY_SYSTEMD_UNIT`、Compose 文件，其余使用本机进程跟踪。同一机器有多套部署时，请显式指定 `--deployment docker|systemd|windows|native`。Windows 启停的范围是**安装目录**；端口选择探测地址，不能用来单独停止同一安装里的某个进程。Linux/macOS 的 native 模式只停止或重启有匹配 CLI 记录的进程。`--root` 选择本地安装，`--home` 选择直接启动的宿主数据目录，远程命令不会使用运维机的数据目录。

## 自动化与超时

脚本加 `--json` 读取结构化结果，`logs --follow --json` 每行输出一个 JSON 事件。退出码 `0` 表示成功，`1` 表示服务、连接或检查失败，`2` 表示参数错误。`--timeout` 分别作用于服务管理命令和随后的就绪等待，每项默认 120 秒，可设为 100–300,000 毫秒。只读状态和诊断的单次探测最长 5 秒，持续跟踪日志不设总时限。

## 内存诊断

在 Pinory 服务环境中设置 `PINORY_MEMORY_DIAGNOSTICS=1` 后启动服务或重新创建容器。使用随附的 Compose 文件时，可写进 Compose 的 `.env` 文件或在启动命令的环境中设置。通过 `pinory logs --follow` 或 `docker compose logs -f pinory` 查看 `[Pinory] memory` 行。启动时采一次，之后每分钟一次。取消变量并重启服务或重新创建容器即可关闭。

`rssBytes` 是 Pinory Node 进程的内存，包含工作线程，不包含子进程和 Docker 文件缓存。堆指标只统计主线程。`heapAfterObservedMajorGcBytes` 是 Node 报告自然发生的大规模垃圾回收后采到的近似值，首次报告前为 `null`。应比较正常使用后多次新的采样，不要单凭一次 RSS 偏高判断泄漏。历史读取计数分别记录文件头定位、索引扫描、分页读取和缓存估算占用。诊断不会强制触发回收、开启调试端口，也不记录路径或对话内容。

宿主就绪仅说明它能接收请求；模型能否回答、Bot 任务是否成功、各扩展是否正常，需要分别验证。账号和项目设置仍在网页管理。日志可能含项目数据，请按项目权限处理。

## 核对本机登录模式

恢复前先运行 `pinory account-status` 核对身份数据库路径、登录模式和在线绑定状态。加 `--json` 可读取结构化结果。远程 Compose 可运行 `pinory --remote ops@nas --remote-root /srv/pinory account-status`。它只读取本机状态，不创建账号数据库，也不联系账号系统。

## 找回本机账号

在安装目录的交互终端运行 `pinory recover-owner`。原生服务使用自定义数据目录时运行 `pinory --deployment native --home <服务数据目录> recover-owner`；远程 Compose 部署运行 `pinory --remote ops@nas --remote-root /srv/pinory recover-owner`。systemd 部署先 SSH 登录主机，在那里指定服务的数据目录运行恢复命令。核对显示的路径，登录名可以回车保留，输入两遍新密码。旧会话将被撤销，项目保留。密码不通过命令参数或浏览器传递。
