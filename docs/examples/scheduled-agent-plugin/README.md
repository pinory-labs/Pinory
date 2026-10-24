# 可恢复 Agent 后台示例

本目录可直接作为项目插件安装，无 npm 依赖。复制到项目的 `.pi/extensions/scheduled-agent-example/`，在项目 `.pi/settings.json` 设置：

```json
{
  "plugins": {
    "entries": {
      "scheduled-agent-example": {
        "enabled": true,
        "backgroundEnabled": true,
        "config": { "prompt": "用一句话回答本次后台检查已完成。" }
      }
    }
  }
}
```

需要项目已配置可用模型和相应权限；启用后会产生一次真实模型请求，费用由所选模型决定。留空 prompt 不运行。保存配置后重载插件，宿主调用 `register` 登记单次工作。

`run` 先提交稳定步骤 `reply`，立即返回 `waitFor`。等待模型期间不占业务分发槽，也不要求插件 Worker 常驻；完成后宿主以相同 executionId 再调用 `run`，附带 `continuation`。示例将结果原子写入当前项目 `.pi/data/plugin.scheduled-agent-example/result.json`，不重复请求模型。

临时会话不留完整聊天原文；此示例只需要最终简短文字。业务需要完整记录时应选择持久会话。回执文本有上限，不能把它当文件或长文传输通道。

宿主退出后不会自动重放尚未完成的模型调用，而是将其记为中断并交给同一结果处理分支。后台开关关闭会取消等待，不继续运行插件结果处理；业务插件可在再次启用时读取已保存的回执修复自己的状态。普通 JavaScript Promise 不具有此恢复能力。

宿主的 `app/core/extension-background-agent.integration.test.mjs` 会直接安装此目录，以本机免费测试服务验证：等待超过 Worker 空闲期限、Worker 自然退出、新 Worker 处理原回执，模型请求仍只有一次。
