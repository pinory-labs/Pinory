# Use the Browser app

**English** · [简体中文](browser.zh-CN.md)

Open **Browser** from the app list. Enter a URL and press Enter to navigate. You can use it directly, watch a page an Agent is operating, switch tabs or close an individual tab. The Browser app owns the panel and its tools; a theme does not get access to the browser account or its credentials.

Select the intended account and connection before opening a site. An explicitly configured executable or CDP endpoint identifies a specific browser; a connection to an existing browser is different from launching a managed one. For a managed launch, Pinory looks for the configured browser, managed Chromium, or a supported installed browser before preparing a runtime as applicable. The required binary must work in the actual project environment.

## Idle timeout

An unused managed browser can exit after five minutes of inactivity. Actual use, such as navigation or input, resets the idle timer. Passive display refresh, a poll or a heartbeat does not keep it alive indefinitely. Closing a tab removes that tab; closing a panel and terminating the entire browser are different operations. When diagnosing resource use, inspect the owning account and managed process instead of killing an arbitrary system browser.

For automation, discover the app's declared MCP tools in the current project and use the actual tab/account identifiers. Browser permission does not grant credential use. Use [secret references](secrets.md) for sensitive input. In an isolated project a host desktop browser and a browser inside the container have different environments. See [MCP](mcp.md), [runtime environments](runtime-environments.md) and [process management](process-management.md).
