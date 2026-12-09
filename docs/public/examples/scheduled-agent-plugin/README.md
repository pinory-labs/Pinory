# Resume a scheduled Agent request

**English** · [简体中文](README.zh-CN.md)

Copy this directory to the project's `.pi/extensions/scheduled-agent-example/`. There are no npm dependencies. Add the entry below to the project `.pi/settings.json`, configure a usable model and grant the necessary permissions. A nonempty prompt triggers **one real model request**, billed by the selected model; leave it empty to prevent execution.

```json
{
  "plugins": {
    "entries": {
      "scheduled-agent-example": {
        "enabled": true,
        "backgroundEnabled": true,
        "config": { "prompt": "Confirm in one sentence that the background check is complete." }
      }
    }
  }
}
```

Save and reload. `register` schedules a single run. `run` submits the stable `reply` step and returns `waitFor`. Waiting does not require a resident worker. On completion the host calls `run` with the same execution ID and a `continuation`; the plugin atomically writes `.pi/data/plugin.scheduled-agent-example/result.json`. It does not resubmit the model request.

The temporary session retains a bounded receipt rather than a complete transcript. Choose a persistent session when complete history is needed. On host exit, an unfinished request is marked interrupted, not automatically replayed. Disabling background operation cancels the wait; a plugin can reconcile its saved receipts when re-enabled. See [background work](../../extension-background.md).
