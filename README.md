# PiAgentUI

PiAgentUI 是一个全新的 PiAgent 图形界面项目。它把 PiAgent 作为依赖包接入，自带用户数据目录和绿色运行时目录，不依赖外部旧安装。

## 目录

```text
app\       PiAgentUI 程序代码
resources\ PiAgentUI 内置 prompt / skill / extension / theme 默认资源
docs\      设计稿和开发文档
node_modules\ 程序主体依赖，未纳入 Git
runtime\   绿色运行时，未纳入 Git
userdata\  用户配置、会话、插件数据，未纳入 Git
```

## 启动

```cmd
start.cmd
```

启动后打开：

```text
http://127.0.0.1:30142
```

开发时也可以分开启动：

```cmd
set PATH=%CD%\runtime\node;%PATH%
runtime\node\npm.cmd run server
runtime\node\npm.cmd run dev
```

默认地址：

```text
前端：http://127.0.0.1:30142
后端：http://127.0.0.1:30143
```

## PiAgent 接入

后端通过 PiAgent 官方 RPC 模式接入：

```text
node_modules\@earendil-works\pi-coding-agent
```

PiAgent 数据目录：

```text
userdata\.pi\agent
```

PiAgentUI 会在 PiAgent 原生配置外加一层程序内置资源：

```text
resources < userdata\.pi\agent < 当前项目\.pi
```

extension 默认不再因为位于 `extensions` 目录就自动加载，只有 PiAgentUI 传入的启用项才会加载。

模型配置文件：

```text
userdata\.pi\agent\models.json
```

默认已创建 `sub2api / gpt-5.5` 示例配置，API Key 使用环境变量占位：

```json
"apiKey": "$SUB2API_API_KEY"
```

如果模型列表为空，通常是 `SUB2API_API_KEY` 没有设置，或你还没有在“模型”弹窗里填入真实 key 后点击“保存并重载”。

## 已接入能力

- 项目列表、项目切换、项目改名、工作目录扫描。
- 会话列表、切换会话、新建会话、当前会话改名、安全归档会话。
- 真实 PiAgent RPC 聊天、引导、停止、总结、分叉、克隆、导出 HTML。
- 模型选择、思考等级、模型 provider/models 配置保存和重载。
- Skill/Prompt/Extension 资源扫描。
- 文件/图片附件上传，工作目录文件引用和右侧预览。
- 自动总结、自动重试动作、引导/跟进队列模式。
