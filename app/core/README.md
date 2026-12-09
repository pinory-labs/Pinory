# Pinory Core

app/core 提供项目、会话和扩展运行能力，不处理 HTTP 路由或页面状态。Web 适配层位于 app/server，界面位于 app/ui，扩展业务位于 resources/apps 和 resources/extensions。

| 模块 | 职责 |
| --- | --- |
| paths.ts、project-store.ts、session-metadata.ts | 运行目录、项目、历史分页、可重建的会话列表索引 |
| rpc-manager.ts、session-events.ts | Pi 会话生命周期、命令、流式事件和有界断线回放 |
| resource-policy.ts、prompt-settings.ts | 规则、Skill 和扩展的分层资源合成 |
| agent-resources.ts、command-paths.ts、search-runtime.ts | 使用资料的只读授权、Shell 路径识别和原生递归搜索的逐文件过滤 |
| extension-*.ts | 扩展发现、按文件修订的解析索引、授权、业务运行环境、后台登记及释放 |
| apps/ | App 清单、页面和业务连接、文件打开、安装及独占入口 |
| model-config.ts、chat-provider-adapters.ts、input-budget.ts | 供应商配置、Pi 模型接入、完整输入预算和计数故障退避 |
| mcp-*.ts、pi-extensions/ | MCP 协议、工具缓存，以及宿主和 Pi 的内部桥接 |
| security/、workspace-*.ts、collaboration*.ts | 主体归属、权限、凭据边界、共享文件及 Agent 合作 |
| channel/、browser/ | 消息通道与浏览器连接、显示和资源生命周期 |

会话、工具循环、总结、模型流和工具搜索优先复用 Pi。不要另写 Agent 循环，也不要跨并发会话共享绑定了会话回调的整个 Pi services。扩展索引只缓存解析结果，每次授权仍检查当前启用状态和权限。

任务和记忆业务属于扩展，Core 提供通用后台调度、数据层和 Agent 调用。项目配置刷新只影响所属项目；全局安装或公共源码变更才扩大失效范围。独立 Worker 和动态模块有专门入口，不能仅因静态 import 图不可达而删除。

历史原文、模型上下文和界面传输各有边界：media-references 负责把 Pi 的图片输入记为文件引用或临时图片记录，并按有效上下文有界恢复；project-image-source 只负责校验和读取项目原图。history-images 与 session-message-projection 负责界面预览。session-events 向浏览器发增量，提供断线恢复状态，不改模型输入。

正式接口见[公开文档](../../docs/public/README.md)。维护规范与研究记录见[源码维护资料](../../development/README.md)，未整理的自动报告放 `reports/`。
