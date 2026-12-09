# HTTP 进程 App 示例

[English](README.md) · **简体中文**

此示例使用官方 MCP Apps UI 桥接、Python 标准库 HTTP 后端、可选 Go 原生后端和宿主通用 MCP 适配器。不需要自己编写 Node 后端，没有在 UI 数据读取前连接 MCP 的逻辑。它不会自动安装到常用应用。

## 构建与安装

在 Pinory 源码仓库内执行 `node docs/public/examples/http-process-app/build.mjs` 构建浏览器资产。独立开发目录可复制公共 UI SDK 的所需文件到自己的源码并调整 `client.ts` 导入，再把 helper 打入前端成品；发布包不能保留指向 Pinory 源码的导入。构建使用本包声明的前端依赖，实际安装目录不需要 esbuild。

将 `app.json`、`ui.html`、构建好的 `client.mjs`、`backend.py` 放入项目 `.pi/apps/http-process-example/`，也可安装在允许的全局/系统层。首次业务请求使用共享 Python `3.12`；数据保存在该项目分配给 App 的目录中，不写安装包。完整规则见[跨语言后端合同](../../extension-backends.zh-CN.md)。

也可在仓库中运行 `node scripts/package-app.mjs docs/public/examples/http-process-app <新的输出目录> --skip-ui-build` 生成可移动安装包（先执行上面的前端构建）。清单用 `process.entry` 指向包内启动文件，例如 `./backend.py`；需要解释器时用 `command` 指定。业务进程仍以项目根为工作目录，入口定位不依赖工作目录。宿主打包器会验证入口、依赖锁及原生成品随包携带。

UI 按“计算”直接向 `business/calculate` 发 HTTP 请求。Agent 调用 `calculate` 时，官方 MCP 适配器向同一个接口发 POST，并校验声明的 JSON Schema。在相同有效权限边界下两者共用一个后端。`/host` 演示后端通过 Host API 读取已绑定的身份和数据路径；这不需要业务端自己连接 MCP。

`/state`、`/stream`、`/crash` 用于验证进程复用、真实流式响应、故障恢复；生产包应删除这些诊断路由。业务服务器必须支持 chunked 请求体及有界输入。

## 后台回调

本包声明了 `projectServices.refresh.api:"business"`。启用“后台运行”后，宿主 POST `/background/register`；后端通过 Host API 登记一次工作。到期后宿主 POST `/background/run`，示例写入当前项目数据目录的 `latest-run.json`，返回五分钟后的 `nextRunAt`。Python 和 Go 成品使用同一声明，没有 Node 后台转接代码，也没有常驻轮询线程。不启用后台运行时，前台计算仍可使用。

后台回调中的 `X-Pinory-Context` 在调用 Host API 时原样传递。停止后台会取消本项目计划；数据目录和调度身份不会随安装在全局或系统层而变成其它项目的身份。完整调度及 Agent 接续规则见[后台工作](../../extension-background.zh-CN.md)。

## 改用 Go 成品

开发时使用统一 Go 工具链执行 `go build -o bin/backend-win32-x64.exe backend.go`，或设置 Go 的目标平台生成相应产物。使用 Rust、Java、.NET 或其它语言时，实现同一 HTTP/就绪合同即可，宿主没有四种语言的限制。

发布清单将 `serverApis.business.process` 改为：

```json
{ "entry": "./bin/backend-{platform}-{arch}{exe}" }
```

发布包携带对应成品，移除 Python 的 `command` 和 `environment`；最终用户运行成品不会安装 Go。Windows/Linux/macOS、x64/arm64 是不同的目标，不能只重命名文件假装跨平台。前端与 MCP 工具声明完全相同。

原生语言是业务执行方式，当前 UI 仍为 Web。原生桌面窗口及游戏串流没有在此示例中实现。
