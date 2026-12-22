# HTTP 进程 App 示例

[English](README.md) · **简体中文**

此示例使用官方 MCP Apps UI 桥接、Python 标准库 HTTP 后端、可选 Go 原生后端和宿主通用 MCP 适配器。不需要自己编写 Node 后端，没有在 UI 数据读取前连接 MCP 的逻辑。它不会自动安装到常用应用。

## 构建与安装

1. 在下载的示例目录（`package.json` 所在目录）运行 `npm ci` 和 `npm run build` 生成 `client.mjs`，不需要 Pinory 源码。
2. 运行 `npm run stage`，生成只含清单、页面、构建后的客户端、Python 后端、图标和语言包的干净 `dist/`。不要带 `node_modules`、构建工具或 Go 源码。
3. 把 `dist/` 放到目标项目目录中，再按[预览、安装与验收](../../extension-contract.zh-CN.md#构建安装与验收)预览并安装该目录。首次业务请求使用 Pinory 管理的 Python 3.12，示例仅使用标准库。数据写入分配给 App 的项目目录，不写安装包。完整规则见[跨语言后端合同](../../extension-backends.zh-CN.md)。

UI 按“计算”直接向 `business/calculate` 发 HTTP 请求。Agent 调用 `calculate` 时，官方 MCP 适配器向同一个接口发 POST，并校验声明的 JSON Schema。在相同有效权限边界下两者共用一个后端。`/host` 演示后端通过 Host API 读取已绑定的身份和数据路径；这不需要业务端自己连接 MCP。

`/state`、`/stream`、`/crash` 用于验证进程复用、真实流式响应、故障恢复；生产包应删除这些诊断路由。业务服务器必须支持 chunked 请求体及有界输入。

## 后台回调

本包声明了 `projectServices.refresh.api:"business"`。启用“后台运行”后，宿主 POST `/background/register`；后端通过 Host API 登记一次工作。到期后宿主 POST `/background/run`，示例写入当前项目数据目录的 `latest-run.json`，返回五分钟后的 `nextRunAt`。Python 和 Go 成品使用同一声明，没有 Node 后台转接代码，也没有常驻轮询线程。不启用后台运行时，前台计算仍可使用。

后台回调中的 `X-Pinory-Context` 在调用 Host API 时原样传递。停止后台会取消本项目计划；数据目录和调度身份不会随安装在全局或系统层而变成其它项目的身份。完整调度及 Agent 接续规则见[后台工作](../../extension-background.zh-CN.md)。

## 改用 Go 成品

开发时使用统一 Go 工具链执行 `go build -o bin/backend-win32-x64.exe backend.go`，或设置 Go 的目标平台生成相应产物。然后运行 `npm run stage -- dist-native --native`；打包脚本会另建 `dist-native/`，把清单改为平台可执行文件入口，并用 `bin/` 替代 `backend.py`。使用 Rust、Java、.NET 或其它语言时，实现同一 HTTP/就绪合同即可，宿主没有四种语言的限制。

发布清单将 `serverApis.business.process` 改为：

```json
{ "entry": "./bin/backend-{platform}-{arch}{exe}" }
```

成品目录用 `bin/` 替换 `backend.py`，并按上面的示例删除 Python 的 `command` 和 `environment`。为每个声明的目标携带对应二进制。最终用户不用安装 Go；不能靠重命名把 Windows/Linux/macOS、x64/arm64 的成品互换。前端与 MCP 工具声明不变。

原生语言是业务执行方式，当前 UI 仍为 Web。原生桌面窗口及游戏串流没有在此示例中实现。
