# 架构

PiAgentUI 是一个图形界面和后端适配层。它把底层会话运行能力作为依赖接入，但对外只暴露 PiAgentUI 自己的项目、会话、模型、插件和任务模型。

## 组成

```text
app\ui       前端界面，负责三栏布局、聊天、项目、模型、插件、任务设置
app\server   后端适配层，负责 HTTP API、RPC 会话、资源加载、文件预览
resources    PiAgentUI 内置默认资源
userdata     用户配置、会话、项目、插件数据
runtime      绿色运行时，例如 node / git / python
```

## 端口

```text
前端：http://127.0.0.1:30142
后端：http://127.0.0.1:30143
```

前端开发服务只负责页面。所有真实数据和会话操作都走后端。

## 会话运行通道

PiAgentUI 只保留一套当前会话运行通道：

```text
POST /api/agent/new
GET  /api/agent/:id
POST /api/agent/:id
GET  /api/agent/:id/events
```

聊天、引导、停止、总结、模型切换、思考等级、工具预设、从这里编辑、分叉，都必须通过当前会话运行通道完成。

不要再增加隐藏的全局 client，也不要在管理接口里偷偷创建会话。

## 管理接口

管理接口只负责读取或修改配置、项目、文件、模型、任务等状态：

```text
GET    /api/bootstrap
GET    /api/projects
POST   /api/projects
GET    /api/sessions
GET    /api/sessions/:id/context
GET    /api/models-config
POST   /api/models-config/provider
GET    /api/resources
PATCH  /api/extensions
GET    /api/tasks-config
PATCH  /api/tasks-config
```

管理接口不应该直接触发模型回复。

## 资源合成

PiAgentUI 在运行时把三层资源合成为一次会话使用的配置：

```text
resources                  程序内置默认
userdata\.pi\agent         用户全局
<cwd>\.pi                  当前项目
```

最终行为以 PiAgentUI 合成后的结果为准。

## 升级边界

升级程序时可以替换：

```text
app
resources
scripts
docs
package.json
package-lock.json
```

不要覆盖：

```text
userdata
runtime
```
