# Pinory Server

app/server 将认证后的 HTTP、SSE 和 WebSocket 请求映射到 Core，负责请求解析、归属检查和响应传输，不实现插件业务，也不维护另一套 Agent 循环。

会话通过 POST /api/agent/new 创建，命令与状态通过 /api/agent/:id 访问，事件由 /api/agent/:id/events 推送。页面初始化、健康检查和 App HTTP 请求不得顺便创建隐藏的模型会话。历史管理使用 /api/sessions；配置、资源和权限使用各自管理路由。

server.ts 是路由入口。app-api.ts、platform-api.ts、workspace-api.ts 和 extension-server-api.ts 分别承接 App、平台能力、共享文件及声明式扩展 API。新增扩展业务通过清单声明的 API 接入，禁止增加某个插件专属的 Core 路由。完整接口以 [OpenAPI](../../docs/public/schemas/host-api-v1.openapi.json) 和 [开发文档](../../docs/public/README.md) 为准，避免另维护一份会失真的路由清单。

SSE 的实时回复传输文字、思考和工具事件增量；完成边界及断线恢复提供完整显示状态。sse-writer.ts 在 Socket 背压时使用有界队列，缓慢客户端追不上时断开重连，不能拖住模型和工具。客户端按事件游标去重，在服务端要求重置时重新同步历史。

App 页面、业务 HTTP 与 Agent MCP 相互独立。图片、视频和文件使用流式响应及相应文件授权，不能塞进事件 JSON。打开页面不意味着启动 Agent MCP；请求、页面所有权和后台服务按 Core 生命周期合同释放。

配置按实际范围更新：项目修改只影响该项目，全局资源修改才影响引用它的项目；活跃 Agent 在安全边界更新。退出时先停止扩展和会话，再等待安全审计写入完成。用户数据存放于运行布局指定的数据目录，内置资源放 resources。
