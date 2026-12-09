# 模型路由

[English](model-routing.md) · **简体中文**

Pinory 使用 Pi 的 `ModelRuntime.registerVirtualModel()` 提供可选的 Auto 模型。配置位于 `userdata/.pi/settings.json`，项目级配置位于 `<project>/.pi/settings.json`，两者都使用 `pinory.modelRouting`。

```json
{
  "pinory": {
    "modelRouting": {
      "enabled": true,
      "virtualModels": [
        {
          "provider": "pinory",
          "id": "auto",
          "name": "Auto",
          "default": { "provider": "openai", "modelId": "gpt-5-mini" },
          "rules": [
            { "when": "has_image", "provider": "openai", "modelId": "gpt-5-vision" },
            { "when": "thinking_high", "provider": "anthropic", "modelId": "claude-opus" }
          ]
        }
      ]
    }
  }
}
```

规则按顺序匹配，首个命中的规则生效；没有命中时使用 `default`。目标模型必须已经存在于 `models.json` 并有可用凭据。路由是本地判断，不产生额外模型调用。

Classifier 只有在确实需要语义判断时才应启用：

```json
{
  "pinory": {
    "modelRouting": {
      "classifier": {
        "enabled": true,
        "provider": "openai",
        "modelId": "route-judge",
        "trueTarget": { "provider": "anthropic", "modelId": "claude-opus" },
        "falseTarget": { "provider": "openai", "modelId": "gpt-5-mini" }
      }
    }
  }
}
```

启用 Classifier 后，每次虚拟模型路由会额外发送一次分类请求，因此默认关闭。它适合明确的任务分流，不适合所有普通聊天默认开启。
