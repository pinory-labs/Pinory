# Schedule a plugin without keeping a worker alive

**English** · [简体中文](README.zh-CN.md)

Copy this directory to `.pi/extensions/scheduled-example` in a project, or to the global extension directory. Enable the plugin and **background operation**. It needs only the Node standard library; no build, model or MCP server is required.

The example updates its own `example.json` once a minute. Change the interval in the settings form. Registration and execution use the same host context and `pinory.data.default`. A shared lock protects concurrent changes from different workers. Between updates, the plugin holds neither a timer nor a project worker.

Return the next due time when more work is needed, or `{nextRunAt:null}` to stop scheduling. Disable the project plugin, switch off background operation or uninstall it to cancel its schedule. See [background work](../../extension-background.md).
