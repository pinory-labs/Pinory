# 后台调度示例

[English](README.md) · **简体中文**

复制本目录到项目 `.pi/extensions/scheduled-example`，或全局扩展目录，启用后打开“后台运行”。示例每分钟更新自己的 `example.json`，等待期间不保留定时器或项目 Worker，不调用模型或 MCP。可在统一设置页调整间隔。

登记、执行接收同一宿主上下文，使用自己的 `pinory.data.default`；共享数据锁覆盖前台和后台 Worker。工作结束返回下一次时间；没有后续工作时返回 `{nextRunAt:null}`。项目停用、关闭后台或卸载后宿主取消计划。该示例使用 Node 标准库，无 npm 依赖和构建步骤。完整合同见 [扩展后台工作](../../extension-background.zh-CN.md)。
