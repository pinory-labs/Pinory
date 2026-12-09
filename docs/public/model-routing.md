# Route an Auto model

**English** · [简体中文](model-routing.zh-CN.md)

Pinory uses Pi's `ModelRuntime.registerVirtualModel()` for optional routing. Configure `pinory.modelRouting` in global `userdata/.pi/settings.json` or the project's `.pi/settings.json`. Rules are checked in order: use the first match, or the configured default if none matches. Each target must already exist in `models.json` and have usable credentials. Rule matching itself is local and incurs no model call.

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

Use a classifier only when a semantic decision justifies an additional inference request for each virtual-model selection. It is disabled by default.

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
